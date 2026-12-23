import { query } from "./_generated/server";
import { v } from "convex/values";

// Realtime: the activity feed for a single run. Every connected client
// re-renders automatically as the agent streams new events.
export const listByRun = query({
  args: { runId: v.id("agentRuns") },
  handler: async (ctx, { runId }) => {
    return await ctx.db
      .query("events")
      .withIndex("by_run", (q) => q.eq("runId", runId))
      .order("asc")
      .collect();
  },
});
