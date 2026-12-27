// REPLAY — the branch not taken.
//
// A gate that only ever says "blocked" teaches nobody anything: the human never
// finds out whether the interruption was worth it. So at the moment a human
// decides, Interlock records BOTH branches side by side — what actually
// happened, and what the other choice would have done.
//
// Every value is derived from the proposal row and the audit trail (including
// how long the human really took to decide). Nothing here is a written-in
// claim, so it stays true when the scenario, the tool or the numbers change.

import { v } from "convex/values";
import { query, internalMutation } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { actorOrgOf, isSandbox, DEMO_ORG } from "./authz";

export type CfRow = {
  label: string;
  taken: string;
  untaken: string;
  tone: "safe" | "danger" | "neutral";
};

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
const items = (n: number) => `${n.toLocaleString("en-US")} ${n === 1 ? "item" : "items"}`;

/** Human-readable duration: how long the dangerous action sat waiting. */
export function humanMs(ms: number): string {
  if (ms < 1000) return `${Math.max(ms, 0)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  return `${m}m ${Math.round((ms % 60_000) / 1000)}s`;
}

/**
 * What undoing this tool would actually involve. Keyed off the tool id rather
 * than the scenario, so a new tool gets an honest answer instead of inheriting
 * someone else's recovery story.
 */
function recoveryFor(tool: string, spend: number, count: number): string {
  if (/payment|payout|transfer|wire/i.test(tool)) {
    return "file a recall with the bank — once a wire settles it is the recipient's goodwill, not a transaction you can revert";
  }
  if (/delete|purge|drop|destroy/i.test(tool)) {
    return `restore ${items(count)} from the last backup, losing anything written since`;
  }
  if (spend > 0) return `absorb ${usd(spend)} of spend; refunds are at the vendor's discretion`;
  return "no documented undo path for this tool";
}

/**
 * Build the two-column diff. `decision` is what the human chose; the `untaken`
 * column is the branch they closed off.
 */
export function buildCounterfactual(
  proposal: Pick<
    Doc<"proposals">,
    "tool" | "affectedCount" | "estimatedSpendUsd" | "simulated" | "confidence"
  >,
  decision: "approve" | "reject",
  heldMs: number,
): CfRow[] {
  const { tool, affectedCount: n, estimatedSpendUsd: spend } = proposal;
  const rejected = decision === "reject";
  const executed = `${tool} ran on ${items(n)}`;
  const nothing = "nothing executed";
  const rows: CfRow[] = [];

  rows.push({
    label: "Irreversible effect",
    taken: rejected ? nothing : executed,
    untaken: rejected ? executed : nothing,
    tone: rejected ? "safe" : "danger",
  });

  if (spend > 0) {
    rows.push({
      label: "Money out the door",
      taken: rejected ? usd(0) : usd(spend),
      untaken: rejected ? usd(spend) : usd(0),
      tone: rejected ? "safe" : "danger",
    });
  }

  rows.push({
    label: "To undo it you would",
    taken: rejected ? "nothing to undo" : recoveryFor(tool, spend, n),
    untaken: rejected ? recoveryFor(tool, spend, n) : "nothing to undo",
    tone: rejected ? "safe" : "danger",
  });

  // The honest cost of the gate itself. Most human-in-the-loop demos only show
  // the upside; this row prices the interruption so the trade is visible.
  rows.push({
    label: "Human time spent",
    taken: `${humanMs(heldMs)} — one decision`,
    untaken: "0s — nobody was asked",
    tone: "neutral",
  });

  if (typeof proposal.confidence === "number") {
    const pct = `${Math.round(proposal.confidence * 100)}%`;
    // Always neutral: red is reserved for damage that actually happened, and
    // this number describes the agent on BOTH branches, not the human's choice.
    rows.push({
      label: "Agent's own confidence",
      taken: `${pct} — it asked instead of acting`,
      untaken: `${pct} — it would have acted anyway`,
      tone: "neutral",
    });
  }

  return rows;
}

/** Called from proposals.applyDecision, inside the same mutation. */
export async function recordCounterfactual(
  ctx: any,
  proposal: Doc<"proposals">,
  proposalId: Doc<"proposals">["_id"],
  runId: Doc<"agentRuns">["_id"],
  orgId: string,
  decision: "approve" | "reject",
): Promise<void> {
  const heldMs = Math.max(Date.now() - proposal._creationTime, 0);
  await ctx.db.insert("counterfactuals", {
    proposalId,
    runId,
    orgId,
    tool: proposal.tool,
    decision,
    summary: proposal.summary,
    heldMs,
    rows: buildCounterfactual(proposal, decision, heldMs),
  });
}

/** Claude's one-sentence read, attached after the fact on agent-live runs. */
export const attachNarrative = internalMutation({
  args: { proposalId: v.id("proposals"), narrative: v.string() },
  handler: async (ctx, { proposalId, narrative }) => {
    const row = await ctx.db
      .query("counterfactuals")
      .withIndex("by_proposal", (q: any) => q.eq("proposalId", proposalId))
      .first();
    if (row) await ctx.db.patch(row._id, { narrative: narrative.slice(0, 400) });
  },
});

/**
 * Most recent decisions the caller is allowed to see. Same scoping rule as
 * every other read: your own org, plus the public sandbox you are using.
 */
export const recent = query({
  args: { sandboxId: v.optional(v.string()) },
  handler: async (ctx, { sandboxId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const orgs = new Set<string>([DEMO_ORG]);
    if (sandboxId && isSandbox(sandboxId)) orgs.add(sandboxId);
    if (identity) orgs.add(actorOrgOf(identity as never));

    const out: Doc<"counterfactuals">[] = [];
    for (const orgId of orgs) {
      const rows = await ctx.db
        .query("counterfactuals")
        .withIndex("by_org", (q) => q.eq("orgId", orgId))
        .collect();
      out.push(...rows);
    }
    return out.sort((a, b) => b._creationTime - a._creationTime).slice(0, 4);
  },
});
