import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Interlock — realtime control plane for autonomous agent actions.
// An agent proposes a risky tool call; a human approver gates it before it runs.
export default defineSchema({
  // One autonomous agent run. `mode` drives the side-by-side demo.
  agentRuns: defineTable({
    title: v.string(),
    scenario: v.string(), // e.g. "cleanup-test-customers"
    mode: v.union(
      v.literal("autopilot"),
      v.literal("interlock"),
      v.literal("agent-live"), // a real Claude agent (Mastra) drives this run
    ),
    status: v.union(
      v.literal("running"),
      v.literal("paused"), // waiting on a human decision
      v.literal("aborted"), // a proposal was rejected
      v.literal("completed"),
    ),
    orgId: v.string(), // WorkOS organization id
    createdBy: v.string(), // WorkOS user id
  }).index("by_org", ["orgId"]),

  // A risky action the agent wants to take, surfaced for approval.
  proposals: defineTable({
    runId: v.id("agentRuns"),
    tool: v.string(), // Treg tool id, e.g. "stripe.customers.delete"
    args: v.any(),
    summary: v.string(), // human-readable, e.g. "Delete 1,240 Stripe customers"
    riskLevel: v.union(v.literal("low"), v.literal("medium"), v.literal("high")),
    estimatedSpendUsd: v.number(), // from Treg spend-cap metadata
    affectedCount: v.number(),
    simulated: v.optional(v.boolean()), // false = really execute via Treg on approve
    confidence: v.optional(v.number()), // agent's self-reported confidence (0..1)
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
    ),
    decidedBy: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
  })
    .index("by_run", ["runId"])
    .index("by_status", ["status"]),

  // Simple windowed counters that cap how often the public LIVE agent can call
  // the Anthropic API — protects the shared key from runaway cost / rate limits.
  rateLimits: defineTable({
    key: v.string(), // "agent:global" or "agent:<orgId>"
    windowStart: v.number(),
    count: v.number(),
  }).index("by_key", ["key"]),

  // Immutable audit trail of every human decision.
  decisions: defineTable({
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    actorId: v.string(),
    actorRole: v.string(), // WorkOS role; only "approver" may decide
    reason: v.optional(v.string()),
  }).index("by_proposal", ["proposalId"]),

  // Realtime activity feed streamed as the agent thinks and acts.
  events: defineTable({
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
  }).index("by_run", ["runId"]),
});
