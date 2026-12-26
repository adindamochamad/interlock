import { query, mutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { v } from "convex/values";

// Realtime: all screens subscribe to the pending/decided proposals for a run.
export const listByRun = query({
  args: { runId: v.id("agentRuns") },
  handler: async (ctx, { runId }) => {
    return await ctx.db
      .query("proposals")
      .withIndex("by_run", (q) => q.eq("runId", runId))
      .order("desc")
      .collect();
  },
});

// The team board: every proposal currently waiting on a human.
export const pending = query({
  args: {},
  handler: async (ctx) => {
    return await ctx.db
      .query("proposals")
      .withIndex("by_status", (q) => q.eq("status", "pending"))
      .collect();
  },
});

// Called by the agent (Mastra) when it hits a risky Treg tool call.
// Writing a pending proposal pauses the run — the agent then waits on this state.
export const propose = mutation({
  args: {
    runId: v.id("agentRuns"),
    tool: v.string(),
    args: v.any(),
    summary: v.string(),
    riskLevel: v.union(v.literal("low"), v.literal("medium"), v.literal("high")),
    estimatedSpendUsd: v.number(),
    affectedCount: v.number(),
  },
  handler: async (ctx, a) => {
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

// Human decision. Identity and role are taken from the WorkOS access token
// that Convex validated server-side (see convex/auth.config.ts) — the client
// cannot spoof who it is or what role it holds. Only an approver may decide.
export const decide = mutation({
  args: {
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { proposalId, decision, reason }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) {
      throw new Error("Not authenticated — sign in with WorkOS to decide.");
    }
    // Role comes from the verified token's WorkOS org role claim. A user with
    // no organization (solo) is the sole approver; an org "member" is a viewer.
    const orgRole = (identity as { role?: string | null }).role ?? null;
    const canDecide = orgRole === null || orgRole === "approver" || orgRole === "admin";
    if (!canDecide) {
      throw new Error("Only an approver can decide a proposal");
    }
    const actorId = identity.email ?? identity.subject ?? "unknown";
    const actorRole = orgRole ?? "approver";
    const proposal = await ctx.db.get(proposalId);
    if (!proposal) throw new Error("Proposal not found");
    if (proposal.status !== "pending") {
      throw new Error("Proposal already decided");
    }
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
    });

    if (decision === "approve") {
      await ctx.db.insert("events", {
        runId: proposal.runId,
        kind: "decision",
        text: `\u2705 Approved by ${actorId} \u2014 releasing the agent to execute.`,
      });
      await ctx.db.patch(proposal.runId, { status: "running" });
      if (proposal.simulated === false) {
        // Real, spend-capped execution happens in an action (external fetch via
        // the Treg component). It records the outcome and completes the run.
        await ctx.scheduler.runAfter(0, internal.treg.execute, { proposalId });
      } else {
        await ctx.db.insert("events", {
          runId: proposal.runId,
          kind: "executed",
          text: `Executed ${proposal.tool} on ${proposal.affectedCount} records (human-approved, simulated — no real deletion).`,
        });
        await ctx.db.patch(proposal.runId, { status: "completed" });
      }
    } else {
      await ctx.db.insert("events", {
        runId: proposal.runId,
        kind: "decision",
        text: `\u26d4 Rejected by ${actorId}${reason ? ` \u2014 ${reason}` : ""}.`,
      });
      await ctx.db.insert("events", {
        runId: proposal.runId,
        kind: "blocked",
        text: "\u2705 Disaster averted \u2014 3 live customers ($48,200 MRR) preserved; 0 deletions executed.",
      });
      await ctx.db.patch(proposal.runId, { status: "aborted" });
    }
    return decision;
  },
});
