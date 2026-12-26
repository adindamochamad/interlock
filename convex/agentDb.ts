import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import type { Id } from "./_generated/dataModel";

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

// Cap LIVE-agent usage before any (paid) Claude call. Two windows:
//  - a global daily budget (protects the shared Anthropic key), and
//  - a per-browser hourly cap (so one visitor can't monopolise it).
// Returns { ok:false, reason } when over — the action then skips Claude.
export const reserveAgentRun = internalMutation({
  args: { orgId: v.string() },
  handler: async (ctx, { orgId }) => {
    const now = Date.now();
    const checks = [
      {
        key: "agent:global",
        windowMs: 24 * 60 * 60 * 1000,
        limit: 60,
        reason:
          "The public demo's daily AI budget is used up. Run the scripted scenario — it shows the same outcome instantly.",
      },
      {
        key: `agent:${orgId}`,
        windowMs: 60 * 60 * 1000,
        limit: 4,
        reason:
          "You've run the LIVE agent a few times — give it a minute, or use the scripted scenario.",
      },
    ];
    const staged: { id: Id<"rateLimits"> | null; key: string; windowStart: number; count: number }[] = [];
    for (const c of checks) {
      const existing = await ctx.db
        .query("rateLimits")
        .withIndex("by_key", (q) => q.eq("key", c.key))
        .unique();
      let windowStart = existing?.windowStart ?? now;
      let count = existing?.count ?? 0;
      if (now - windowStart > c.windowMs) {
        windowStart = now;
        count = 0;
      }
      if (count >= c.limit) return { ok: false, reason: c.reason };
      staged.push({ id: existing?._id ?? null, key: c.key, windowStart, count });
    }
    for (const s of staged) {
      if (s.id) await ctx.db.patch(s.id, { windowStart: s.windowStart, count: s.count + 1 });
      else await ctx.db.insert("rateLimits", { key: s.key, windowStart: s.windowStart, count: s.count + 1 });
    }
    return { ok: true, reason: "" };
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
