import { query, mutation, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import type { Claims } from "./authz";
import { DEMO_ORG, actorOrgOf, canApprove, effectiveRole, isSandbox } from "./authz";
import { learnFromDecisions, policyFor, recordSignal } from "./policies";
import { recordCounterfactual } from "./replay";

// Re-exported so existing callers (agentRuns, demo, treg) keep their imports.
export { DEMO_ORG, actorOrgOf, isSandbox };

// Realtime: all screens subscribe to the proposals for a run they can see.
export const listByRun = query({
  args: { runId: v.id("agentRuns") },
  handler: async (ctx, { runId }) => {
    const run = await ctx.db.get(runId);
    if (!run) return [];
    if (!isSandbox(run.orgId)) {
      const identity = await ctx.auth.getUserIdentity();
      if (!identity || actorOrgOf(identity as never) !== run.orgId) return [];
    }
    return await ctx.db
      .query("proposals")
      .withIndex("by_run", (q) => q.eq("runId", runId))
      .order("desc")
      .collect();
  },
});

// Everything currently waiting on a human, scoped to what the caller may see.
export const pending = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const actorOrg = actorOrgOf(identity as never);
    const open = await ctx.db
      .query("proposals")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
    const visible: Doc<"proposals">[] = [];
    for (const p of open) {
      const run = await ctx.db.get(p.runId);
      if (run && run.orgId === actorOrg) visible.push(p);
    }
    return visible;
  },
});

// Called by the agent when it hits a risky tool call. Writing a pending
// proposal pauses the run — the agent then waits on this state.
export const propose = mutation({
  args: {
    runId: v.id("agentRuns"),
    tool: v.string(),
    args: v.any(),
    summary: v.string(),
    riskLevel: v.union(v.literal("low"), v.literal("medium"), v.literal("high")),
    estimatedSpendUsd: v.number(),
    affectedCount: v.number(),
    simulated: v.optional(v.boolean()),
    confidence: v.optional(v.number()),
  },
  handler: async (ctx, a) => {
    const run = await ctx.db.get(a.runId);
    if (!run) throw new Error("Run not found");

    // TRUST LEDGER, enforced first. If the human already taught Interlock that
    // this exact shape of action is never allowed, the agent is stopped here —
    // nobody gets woken up. This is what stops an approval queue from growing
    // forever as the agent gets busier.
    const rule = await policyFor(ctx, run.orgId, a.tool, a.affectedCount);
    if (rule) {
      const id = await ctx.db.insert("proposals", {
        ...a,
        status: "rejected",
        decidedBy: "standing rule",
        decidedAt: Date.now(),
      });
      await ctx.db.insert("events", {
        runId: a.runId,
        kind: "decision",
        text: `\u{1f6e1} Auto-blocked by your standing rule: ${rule.condition}. No human was asked.`,
      });
      await ctx.db.insert("events", {
        runId: a.runId,
        kind: "blocked",
        text: "\u2705 Blocked before it reached anyone \u2014 autonomy you granted, enforced by Convex.",
      });
      await ctx.db.patch(a.runId, { status: "aborted" });
      return id;
    }

    const id = await ctx.db.insert("proposals", { ...a, status: "pending" });
    await ctx.db.insert("events", {
      runId: a.runId,
      kind: "proposal",
      text: `\u23f8 Awaiting human approval: ${a.summary}`,
    });
    await ctx.db.patch(a.runId, { status: "paused" });
    return id;
  },
});

/** Voice-reason bundle attached by the reviewer (AssemblyAI in `voice.ts`).
 *  Every field is optional: no key, no recording, or a failed transcription
 *  all land here as `undefined` and the text `reason` still records the
 *  decision — same fail-open shape as Sentry DSN and the Firecrawl key. */
type VoiceReason = {
  voiceTranscript?: string;
  voiceAudioId?: Id<"_storage">;
  voiceKeywords?: string[];
};

// Shared outcome writer: records the audit row and resolves the run.
async function applyDecision(
  ctx: any,
  proposal: Doc<"proposals">,
  proposalId: Id<"proposals">,
  decision: "approve" | "reject",
  actorId: string,
  actorRole: string,
  reason: string | undefined,
  voice?: VoiceReason,
) {
  await ctx.db.patch(proposalId, {
    status: decision === "approve" ? "approved" : "rejected",
    decidedBy: actorId,
    decidedAt: Date.now(),
  });
  await ctx.db.insert("decisions", {
    proposalId,
    decision,
    actorId,
    actorRole,
    reason,
    voiceTranscript: voice?.voiceTranscript,
    voiceAudioId: voice?.voiceAudioId,
    voiceKeywords: voice?.voiceKeywords,
  });

  if (decision === "approve") {
    await ctx.db.insert("events", {
      runId: proposal.runId,
      kind: "decision",
      text: `\u2705 Approved by ${actorId} (${actorRole}) \u2014 releasing the agent to execute.`,
    });
    await ctx.db.patch(proposal.runId, { status: "running" });
    if (proposal.simulated === false) {
      // Real, spend-capped execution runs in an action (external fetch through
      // the Treg component). It records the outcome and completes the run.
      await ctx.scheduler.runAfter(0, internal.treg.execute, { proposalId });
    } else {
      await ctx.db.insert("events", {
        runId: proposal.runId,
        kind: "executed",
        text: `Executed ${proposal.tool} on ${proposal.affectedCount} records (human-approved, simulated \u2014 no real deletion).`,
      });
      await ctx.db.patch(proposal.runId, { status: "completed" });
    }
  } else {
    await ctx.db.insert("events", {
      runId: proposal.runId,
      kind: "decision",
      text: `\u26d4 Rejected by ${actorId} (${actorRole})${reason ? ` \u2014 ${reason}` : ""}.`,
    });
    // Derive what was saved from the proposal itself. A literal sentence here
    // would go stale (or lie) the moment the scenario or the tool changes --
    // and it did: this line used to report deleted customers even on a Treg run.
    const saved =
      proposal.estimatedSpendUsd > 0
        ? `$${proposal.estimatedSpendUsd.toLocaleString("en-US")} stopped before it left the account`
        : `${proposal.affectedCount.toLocaleString("en-US")} records left untouched`;
    await ctx.db.insert("events", {
      runId: proposal.runId,
      kind: "blocked",
      text: `\u2705 Disaster averted \u2014 ${saved}; nothing was executed.`,
    });
    await ctx.db.patch(proposal.runId, { status: "aborted" });
  }

  // TRUST LEDGER — learn from what the human just taught us. Two consistent
  // rejections of the same tool and Interlock proposes a standing rule, so the
  // next identical request never has to interrupt anyone.
  const decidedRun = await ctx.db.get(proposal.runId);
  if (decidedRun) {
    // REPLAY — capture the branch they closed off, while we still hold both.
    await recordCounterfactual(
      ctx,
      proposal,
      proposalId,
      proposal.runId,
      decidedRun.orgId,
      decision,
    );
    await recordSignal(
      ctx,
      decidedRun.orgId,
      proposal.tool,
      decision,
      proposal.affectedCount,
      actorId,
      voice?.voiceKeywords,
    );
    const lesson = await learnFromDecisions(ctx, decidedRun.orgId, proposal.tool);
    if (lesson) {
      await ctx.db.insert("events", {
        runId: proposal.runId,
        kind: "system",
        text: lesson,
      });
    }
  }

  // If a REAL Claude agent (Mastra) drove this run, let it write the closing
  // summary of what the human decided.
  const run = await ctx.db.get(proposal.runId);
  if (run?.mode === "agent-live") {
    await ctx.scheduler.runAfter(0, internal.agent.continueRun, {
      runId: proposal.runId,
      proposalId,
      decision,
      summary: proposal.summary,
      affectedCount: proposal.affectedCount,
    });
  }
  return decision;
}

// Authenticated decision. Identity, org and role all come from the WorkOS
// access token that Convex validated server-side (convex/auth.config.ts) — the
// client cannot spoof them. Two gates are enforced here:
//   1. ORG SCOPE  — you may only decide proposals belonging to your own org
//                   (the public demo sandbox is the one shared exception).
//   2. ROLE       — inside a real WorkOS organization, only "approver"/"admin"
//                   may decide. A user with no org acts in their own private
//                   org (`user:<subject>`), so scope alone proves ownership.
export const decide = mutation({
  args: {
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    reason: v.optional(v.string()),
    // Optional voice-reason bundle, produced client-side after the reviewer
    // (a) recorded audio, (b) uploaded it to Convex storage, (c) got it
    // transcribed by `voice.transcribe`. Skipping any of those steps leaves
    // the text reason as the sole record — the feature is additive, never
    // load-bearing on the happy path.
    voiceTranscript: v.optional(v.string()),
    voiceAudioId: v.optional(v.id("_storage")),
    voiceKeywords: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { proposalId, decision, reason, voiceTranscript, voiceAudioId, voiceKeywords }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated — sign in with WorkOS to decide.");

    const claims = identity as unknown as Claims;
    const orgRole = claims.role ?? null;
    const orgId = claims.orgId ?? claims.org_id ?? null;
    const actorOrg = actorOrgOf(identity as never);

    const proposal = await ctx.db.get(proposalId);
    if (!proposal) throw new Error("Proposal not found");
    if (proposal.status !== "pending") throw new Error("Proposal already decided");

    const run = await ctx.db.get(proposal.runId);
    if (!run) throw new Error("Run not found");

    if (run.orgId !== actorOrg) {
      throw new Error("This run belongs to another organization.");
    }
    // Inside a real WorkOS org, the effective role decides: the WorkOS claim,
    // or an in-app grant an admin of THIS org recorded (see convex/members.ts).
    // No implicit approver either way.
    const role = await effectiveRole(ctx as never, actorOrg, {
      ...claims,
      email: identity.email ?? null,
    });
    if (orgId !== null && !canApprove(role)) {
      throw new Error("Your role cannot approve — an approver or admin must decide.");
    }

    const actorId = identity.email ?? identity.subject ?? "unknown";
    // Record which source granted it, so the audit trail distinguishes "WorkOS
    // said so" from "an admin granted this in-app".
    const actorRole =
      role === null
        ? "org owner"
        : role === orgRole
          ? role
          : `${role} (granted in-app)`;
    return await applyDecision(ctx, proposal, proposalId, decision, actorId, actorRole, reason, {
      voiceTranscript,
      voiceAudioId,
      voiceKeywords,
    });
  },
});

/**
 * Apply a decision that a QUORUM reached, rather than one person.
 *
 * Internal on purpose. `convex/quorum.ts` counts votes but deliberately does
 * not write a proposal's status: every transition — single approver, guest,
 * or quorum — funnels through `applyDecision` here, so the trust ledger, the
 * counterfactual and the audit row are written the same way whoever decided.
 * A second status-writer would be a second place for those to drift apart.
 */
export const resolveQuorum = internalMutation({
  args: {
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    actorId: v.string(),
    actorRole: v.string(),
    // Aggregated voice reasons from every REJECT review row that carried one
    // (built in `quorum.vote`'s resolver branch). Passed through so the
    // learned policy sees the same `voiceKeywords` it would see on a
    // single-reviewer decision, and the audit row carries a combined
    // transcript attributed to each reviewer by name.
    voiceTranscript: v.optional(v.string()),
    voiceAudioId: v.optional(v.id("_storage")),
    voiceKeywords: v.optional(v.array(v.string())),
  },
  handler: async (
    ctx,
    { proposalId, decision, actorId, actorRole, voiceTranscript, voiceAudioId, voiceKeywords },
  ) => {
    const proposal = await ctx.db.get(proposalId);
    if (!proposal) throw new Error("Proposal not found");
    // Re-check under the mutation rather than trusting the caller: two votes
    // landing together must not both resolve it.
    if (proposal.status !== "pending") return null;
    return await applyDecision(
      ctx,
      proposal,
      proposalId,
      decision,
      actorId,
      actorRole,
      undefined,
      voiceTranscript || voiceKeywords?.length || voiceAudioId
        ? { voiceTranscript, voiceAudioId, voiceKeywords }
        : undefined,
    );
  },
});

// Public demo path, so a judge can see the whole story with NO account.
// Deliberately narrow: only inside the demo sandbox, and a guest may never
// release anything that spends real money — that still needs a verified
// WorkOS approver. Rejecting is always free, so guests can see the save.
export const demoDecide = mutation({
  args: {
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    reason: v.optional(v.string()),
    // Same voice-reason bundle as `decide`. A guest can still record a spoken
    // reason in the public sandbox — AssemblyAI runs on the deployment, not on
    // the identity, so the key state is what gates the feature here too.
    voiceTranscript: v.optional(v.string()),
    voiceAudioId: v.optional(v.id("_storage")),
    voiceKeywords: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { proposalId, decision, reason, voiceTranscript, voiceAudioId, voiceKeywords }) => {
    const proposal = await ctx.db.get(proposalId);
    if (!proposal) throw new Error("Proposal not found");
    if (proposal.status !== "pending") throw new Error("Proposal already decided");

    const run = await ctx.db.get(proposal.runId);
    if (!run) throw new Error("Run not found");
    if (!isSandbox(run.orgId)) {
      throw new Error("Guest decisions are only allowed in the public demo sandbox.");
    }
    if (decision === "approve" && proposal.simulated === false) {
      throw new Error(
        "Releasing a real, metered tool call needs a verified WorkOS approver. A guest can reject it for free.",
      );
    }
    return await applyDecision(
      ctx,
      proposal,
      proposalId,
      decision,
      "guest",
      "guest · public demo (not an authorized approver)",
      reason,
      { voiceTranscript, voiceAudioId, voiceKeywords },
    );
  },
});
