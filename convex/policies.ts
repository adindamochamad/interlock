import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { actorOrgOf, isSandbox } from "./authz";
import { sharedKeywords } from "./lib/keywords";

// ---------------------------------------------------------------------------
// The trust ledger.
//
// An approval queue that only ever asks does not scale — the human eventually
// rubber-stamps everything. Interlock treats each decision as a training
// signal instead: after LEARN_AFTER consistent calls on the same tool it
// SUGGESTS a standing rule, a human confirms it once, and from then on the
// rule is enforced in `proposals.propose` before anyone is woken up.
//
// Autonomy is therefore *earned and revocable*, not hard-coded.
// ---------------------------------------------------------------------------

export const LEARN_AFTER = 2;

type Ctx = {
  db: any;
  auth: { getUserIdentity: () => Promise<any> };
};

/** Rules the caller is allowed to see, newest first. */
export const listByOrg = query({
  args: { sandboxId: v.optional(v.string()) },
  handler: async (ctx, { sandboxId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const orgId = identity ? actorOrgOf(identity as never) : sandboxId;
    if (!orgId) return [];
    return await ctx.db
      .query("policies")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .order("desc")
      .collect();
  },
});

/**
 * Enforcement hook, called from `proposals.propose` before a proposal is
 * written. Returns the active rule that covers this action, or null.
 */
export async function policyFor(
  ctx: Ctx,
  orgId: string,
  tool: string,
  affectedCount: number,
): Promise<Doc<"policies"> | null> {
  const rules = (await ctx.db
    .query("policies")
    .withIndex("by_org_tool", (q: any) => q.eq("orgId", orgId).eq("tool", tool))
    .collect()) as Doc<"policies">[];
  return (
    rules.find((r) => r.status === "active" && affectedCount >= r.minAffected) ??
    null
  );
}

/**
 * Records what a human just decided, durably. Called from `applyDecision`.
 * This is the ledger's memory: it deliberately does NOT live on the proposal,
 * because re-running the demo scenario deletes those rows and a lesson must
 * survive the run that taught it.
 */
export async function recordSignal(
  ctx: Ctx,
  orgId: string,
  tool: string,
  decision: "approve" | "reject",
  affectedCount: number,
  actorId: string,
  voiceKeywords?: string[],
): Promise<void> {
  await ctx.db.insert("trustSignals", {
    orgId,
    tool,
    decision,
    affectedCount,
    actorId,
    voiceKeywords,
  });
}

/**
 * Learning hook, called from `applyDecision` after every human decision.
 * Looks for N consistent rejections of the same tool inside this org and, when
 * it finds them, writes a *suggested* rule. Never auto-activates: a human
 * confirms. Returns a feed line to show, or null.
 */
export async function learnFromDecisions(
  ctx: Ctx,
  orgId: string,
  tool: string,
): Promise<string | null> {
  const existing = (await ctx.db
    .query("policies")
    .withIndex("by_org_tool", (q: any) => q.eq("orgId", orgId).eq("tool", tool))
    .collect()) as Doc<"policies">[];
  if (existing.length > 0) return null; // already suggested or active

  const signals = (await ctx.db
    .query("trustSignals")
    .withIndex("by_org_tool", (q: any) => q.eq("orgId", orgId).eq("tool", tool))
    .collect()) as Doc<"trustSignals">[];

  const rejected = signals.filter((s) => s.decision === "reject");
  const approvals = signals.filter((s) => s.decision === "approve").length;

  // Only learn from an unambiguous pattern.
  if (rejected.length < LEARN_AFTER || approvals > 0) return null;

  const minAffected = Math.min(...rejected.map((s) => s.affectedCount));
  const condition = `${tool} affecting ${minAffected.toLocaleString()}+ records`;

  // SEMANTIC BOOST. When two rejections came with voice-reasons that share
  // meaningful words (AssemblyAI transcribed them, `lib/keywords` extracted
  // them deterministically), the rule carries that overlap as `keywordConsensus`
  // and says so in its rationale. It is pure enrichment: the shape signal
  // (tool + affectedCount) is still what the rule enforces, so a rejection
  // with no voice-note — or a deployment with no AssemblyAI key set — still
  // produces the same rule, just without the extra confidence.
  const rejectedWithVoice = rejected.filter(
    (s) => s.voiceKeywords && s.voiceKeywords.length > 0,
  );
  let consensus: string[] = [];
  if (rejectedWithVoice.length >= 2) {
    consensus = rejectedWithVoice
      .slice(1)
      .reduce<string[]>(
        (acc, s) => sharedKeywords(acc, s.voiceKeywords ?? []),
        rejectedWithVoice[0].voiceKeywords ?? [],
      );
  }

  const baseRationale = `You rejected this ${rejected.length}× in a row. Interlock can block it up front so the agent never has to ask again.`;
  const rationale =
    consensus.length > 0
      ? `${baseRationale} The voice-reasons agreed on: ${consensus.join(", ")}.`
      : baseRationale;

  await ctx.db.insert("policies", {
    orgId,
    tool,
    minAffected,
    condition,
    verdict: "auto_block" as const,
    rationale,
    learnedFrom: rejected.length,
    status: "suggested" as const,
    keywordConsensus: consensus.length > 0 ? consensus : undefined,
  });
  const voiceSuffix =
    consensus.length > 0
      ? ` Reviewers agreed on: ${consensus.join(", ")}.`
      : "";
  return `\u{1f9e0} Pattern learned — you rejected ${condition} ${rejected.length}\u00d7.${voiceSuffix} Interlock suggests making it a standing rule.`;
}

/** A human promotes a suggested rule to enforced. */
export const confirm = mutation({
  args: { policyId: v.id("policies"), sandboxId: v.optional(v.string()) },
  handler: async (ctx, { policyId, sandboxId }) => {
    const policy = await ctx.db.get(policyId);
    if (!policy) throw new Error("Rule not found");
    const actor = await requireOwner(ctx, policy, sandboxId);
    if (policy.status === "active") return policy._id;
    await ctx.db.patch(policyId, { status: "active", confirmedBy: actor });
    return policy._id;
  },
});

/** Revoke a rule (suggested or active). Autonomy is always revocable. */
export const revoke = mutation({
  args: { policyId: v.id("policies"), sandboxId: v.optional(v.string()) },
  handler: async (ctx, { policyId, sandboxId }) => {
    const policy = await ctx.db.get(policyId);
    if (!policy) throw new Error("Rule not found");
    await requireOwner(ctx, policy, sandboxId);
    await ctx.db.delete(policyId);
  },
});

// Same two gates as `proposals.decide`: you may only touch rules in your own
// org, and a guest may only touch rules inside their own public sandbox.
async function requireOwner(
  ctx: Ctx,
  policy: Doc<"policies">,
  sandboxId: string | undefined,
): Promise<string> {
  const identity = await ctx.auth.getUserIdentity();
  if (identity) {
    if (actorOrgOf(identity as never) !== policy.orgId) {
      throw new Error("This rule belongs to another organization.");
    }
    return identity.email ?? identity.subject ?? "unknown";
  }
  if (!isSandbox(policy.orgId) || policy.orgId !== sandboxId) {
    throw new Error("Sign in with WorkOS to change this organization's rules.");
  }
  return "guest";
}

export type PolicyId = Id<"policies">;
