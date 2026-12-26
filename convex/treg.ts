import { Treg } from "@listeningkit/treg";
import { components, internal } from "./_generated/api";
import {
  mutation,
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { v } from "convex/values";
import { actorOrgOf } from "./proposals";

// Official treg.to Convex component. Reads TREG_TOKEN at the component boundary
// (set via `npx convex env set`), enforces a per-call spend cap, and logs an
// isolated audit receipt per call.
const treg = new Treg(components.treg);

// The agent asks to run a REAL, metered external tool (live competitor intel).
// Interlock pauses it for human approval before anything is spent.
export const requestLiveTool = mutation({
  args: { domain: v.string(), sandboxId: v.optional(v.string()) },
  handler: async (ctx, { domain, sandboxId }) => {
    const clean = domain.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || "convex.dev";
    const identity = await ctx.auth.getUserIdentity();
    const orgId = identity ? actorOrgOf(identity as never) : (sandboxId ?? "demo:anon");
    const createdBy = identity?.email ?? identity?.subject ?? "guest";
    const runId = await ctx.db.insert("agentRuns", {
      title: "Live tool request",
      scenario: "competitor-intel",
      mode: "interlock",
      status: "running",
      orgId,
      createdBy,
    });
    await ctx.db.insert("events", { runId, kind: "system", text: `Agent needs live competitor intel for ${clean}.` });
    await ctx.db.insert("events", { runId, kind: "tool_call", text: `treg.call → spyfu.google.domain.competitors { domain: "${clean}" }` });
    await ctx.db.insert("proposals", {
      runId,
      tool: "spyfu.google.domain.competitors",
      args: { domain: clean },
      summary: `Run a real, spend-capped Treg tool call for ${clean}`,
      riskLevel: "medium",
      estimatedSpendUsd: 0.01,
      affectedCount: 0,
      simulated: false,
      confidence: 0.86,
      status: "pending",
    });
    await ctx.db.insert("events", { runId, kind: "proposal", text: "⏸ Awaiting approval to spend on a live external tool call (Treg, $0.05 cap)." });
    await ctx.db.patch(runId, { status: "paused" });
    return runId;
  },
});

export const getProposal = internalQuery({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => ctx.db.get(proposalId),
});

export const finish = internalMutation({
  args: { runId: v.id("agentRuns"), ok: v.boolean(), text: v.string() },
  handler: async (ctx, { runId, ok, text }) => {
    await ctx.db.insert("events", { runId, kind: ok ? "executed" : "blocked", text });
    await ctx.db.patch(runId, { status: ok ? "completed" : "aborted" });
  },
});

// Runs (via the scheduler) after a human approves a non-simulated proposal:
// performs the REAL, spend-capped Treg call and records the outcome + cost.
export const execute = internalAction({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const proposal = await ctx.runQuery(internal.treg.getProposal, { proposalId });
    if (!proposal) return;
    try {
      const res = await treg.call<unknown>(ctx, {
        owner: "interlock-demo",
        endpoint: proposal.tool,
        params: (proposal.args ?? {}) as Record<string, string | number | boolean>,
        maxCostUsd: 0.05,
      });
      const preview = JSON.stringify(res).slice(0, 220);
      await ctx.runMutation(internal.treg.finish, {
        runId: proposal.runId,
        ok: true,
        text: `✅ Executed live via Treg (spend cap $0.05). Response: ${preview}`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await ctx.runMutation(internal.treg.finish, {
        runId: proposal.runId,
        ok: false,
        text: `Treg call stopped by a guardrail (no funds charged on a 402 spend-cap / provider error): ${msg.slice(0, 180)}`,
      });
    }
  },
});
