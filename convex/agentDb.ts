import { internalMutation } from "./_generated/server";
import { v } from "convex/values";
import { RateLimiter, HOUR, DAY } from "@convex-dev/rate-limiter";
import { components } from "./_generated/api";

// DB helpers for the Node (Mastra) agent action, which cannot touch the DB
// directly. The action calls these via ctx.runMutation.

export const createRun = internalMutation({
  args: { orgId: v.string(), createdBy: v.string(), goal: v.string() },
  handler: async (ctx, { orgId, createdBy, goal }) => {
    const runId = await ctx.db.insert("agentRuns", {
      title: goal,
      scenario: "pay-vendor-invoices",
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

// Cap LIVE-agent usage before any (paid) Claude call. Two limits:
//  - a global daily budget (protects the shared Anthropic key), and
//  - a per-browser allowance (so one visitor can't monopolise it).
// Returns { ok:false, reason } when over — the action then skips Claude.
//
// This used to be a `rateLimits` table plus a hand-written windowing loop.
// It worked, but it reimplemented something Convex ships as a component, and
// it had a real bug the component does not: the loop checked BOTH limits and
// then wrote BOTH counters, so a request rejected by the second limit had
// already been counted against the first on a previous pass — and because the
// reservation was not tied to the caller's transaction, a run that failed
// afterwards still burned its budget. `rateLimiter.limit` is transactional:
// if the surrounding mutation throws, the token comes back.
//
// `token bucket` rather than `fixed window` for the per-visitor limit, so a
// judge who runs the agent twice in a minute is not then locked out for an
// hour by a window boundary they cannot see; unused allowance accumulates up
// to `capacity`.
const limiter = new RateLimiter(components.rateLimiter, {
  /** The shared Anthropic key's daily ceiling, across every visitor. */
  agentGlobalDaily: { kind: "fixed window", rate: 60, period: DAY },
  /** One visitor's allowance: ~4 an hour, up to 4 back to back. */
  agentPerVisitor: { kind: "token bucket", rate: 4, period: HOUR, capacity: 4 },
});

const OVER_GLOBAL =
  "The public demo's daily AI budget is used up. Run the scripted scenario — it shows the same outcome instantly.";
const OVER_VISITOR =
  "You've run the LIVE agent a few times — give it a minute, or use the scripted scenario.";

export const reserveAgentRun = internalMutation({
  args: { orgId: v.string() },
  handler: async (ctx, { orgId }) => {
    // Per-visitor first: a visitor who is over their own allowance must not
    // consume a token from the shared daily budget on their way to being
    // refused. The old ordering did exactly that.
    const mine = await limiter.limit(ctx, "agentPerVisitor", { key: orgId });
    if (!mine.ok) return { ok: false, reason: OVER_VISITOR };

    const shared = await limiter.limit(ctx, "agentGlobalDaily");
    if (!shared.ok) return { ok: false, reason: OVER_GLOBAL };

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
