import { query, mutation } from "./_generated/server";
import { v } from "convex/values";

export const start = mutation({
  args: {
    title: v.string(),
    scenario: v.string(),
    mode: v.union(v.literal("autopilot"), v.literal("interlock")),
    orgId: v.string(),
    createdBy: v.string(),
  },
  handler: async (ctx, a) => {
    return await ctx.db.insert("agentRuns", { ...a, status: "running" });
  },
});

export const get = query({
  args: { runId: v.id("agentRuns") },
  handler: async (ctx, { runId }) => ctx.db.get(runId),
});

export const list = query({
  args: {},
  handler: async (ctx) => ctx.db.query("agentRuns").order("desc").take(50),
});
