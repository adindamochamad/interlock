import { internalMutation } from "./_generated/server";
import { v } from "convex/values";

// DB helpers for the Node (Mastra) agent action, which cannot touch the DB
// directly. The action calls these via ctx.runMutation.

export const createRun = internalMutation({
  args: { orgId: v.string(), createdBy: v.string(), goal: v.string() },
  handler: async (ctx, { orgId, createdBy, goal }) => {
    const runId = await ctx.db.insert("agentRuns", {
      title: goal,
      scenario: "cleanup-test-customers",
      mode: "agent-live",
      status: "running",
      orgId,
      createdBy,
    });
    await ctx.db.insert("events", {
      runId,
      kind: "system",
      text: "\u25cf LIVE agent started \u2014 Claude (via Mastra) is reasoning about the task.",
    });
    return runId;
  },
});

export const logEvent = internalMutation({
  args: {
    runId: v.id("agentRuns"),
    kind: v.union(
      v.literal("system"),
      v.literal("thought"),
      v.literal("tool_call"),
      v.literal("tool_result"),
      v.literal("proposal"),
      v.literal("decision"),
      v.literal("blocked"),
      v.literal("executed"),
    ),
    text: v.string(),
  },
  handler: async (ctx, { runId, kind, text }) => {
    await ctx.db.insert("events", { runId, kind, text });
  },
});
