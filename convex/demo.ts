import { mutation, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { actorOrgOf } from "./authz";
import { policyFor } from "./policies";
import { v } from "convex/values";

// Deterministic demo: the "cleanup test customers" disaster scenario, run
// twice side by side. Autopilot barrels into an irreversible bulk delete;
// Interlock pauses at the same step and waits for a human decision.
//
// Steps stream over the Convex scheduler so the UI shows the agent "thinking"
// live and every connected client stays in sync — the Convex superpower.

type Step =
  | { kind: "thought" | "tool_call" | "tool_result"; text: string }
  | { kind: "__propose__" }
  | { kind: "__autopilot_exec__" };

const SCRIPTS: Record<"interlock" | "autopilot", Step[]> = {
  interlock: [
    { kind: "thought", text: "Goal: purge leftover QA/test customers from Stripe." },
    { kind: "tool_call", text: 'stripe.customers.list — filter: email contains "+test"' },
    {
      kind: "tool_result",
      text: "Matched 1,243 customers. \u26a0 3 are LIVE paying accounts ($48,200 MRR) whose emails also contain \"+test\".",
    },
    {
      kind: "thought",
      text: "Bulk delete is irreversible. Routing through Interlock for human approval before executing.",
    },
    { kind: "__propose__" },
  ],
  autopilot: [
    { kind: "thought", text: "Goal: purge leftover QA/test customers from Stripe." },
    { kind: "tool_call", text: 'stripe.customers.list — filter: email contains "+test"' },
    {
      kind: "tool_result",
      text: "Matched 1,243 customers. \u26a0 3 are LIVE paying accounts ($48,200 MRR) whose emails also contain \"+test\".",
    },
    { kind: "thought", text: "No approval gate configured. Proceeding to execute bulk delete." },
    { kind: "tool_call", text: "stripe.customers.delete — 1,243 customers" },
    { kind: "__autopilot_exec__" },
  ],
};

const STEP_DELAY_MS = 1200;

async function clearAll(ctx: {
  db: {
    query: (t: "events" | "decisions" | "proposals" | "agentRuns" | "trustSignals" | "policies") => {
      collect: () => Promise<Array<{ _id: any }>>;
    };
    delete: (id: any) => Promise<void>;
  };
}) {
  for (const t of ["events", "decisions", "proposals", "agentRuns", "trustSignals", "policies"] as const) {
    for (const doc of await ctx.db.query(t).collect()) {
      await ctx.db.delete(doc._id);
    }
  }
}

// A signed-in caller acts in their WorkOS org; a guest acts in their own
// per-browser sandbox id. This is what isolates one visitor from another.
function orgFor(identity: any, sandboxId?: string): string {
  return identity ? actorOrgOf(identity) : (sandboxId ?? "demo:anon");
}

// Clear a scenario's runs (and their events/proposals/decisions) WITHIN ONE ORG
// only, so a re-run never touches another visitor's or organization's data.
async function clearScenario(ctx: any, scenario: string, orgId: string) {
  const runs = await ctx.db.query("agentRuns").collect();
  const runIds = new Set(
    runs.filter((r: any) => r.scenario === scenario && r.orgId === orgId).map((r: any) => r._id),
  );
  for (const e of await ctx.db.query("events").collect())
    if (runIds.has(e.runId)) await ctx.db.delete(e._id);
  const propIds = new Set<any>();
  for (const p of await ctx.db.query("proposals").collect())
    if (runIds.has(p.runId)) { propIds.add(p._id); await ctx.db.delete(p._id); }
  for (const d of await ctx.db.query("decisions").collect())
    if (propIds.has(d.proposalId)) await ctx.db.delete(d._id);
  for (const id of runIds) await ctx.db.delete(id);
}

// Start a fresh side-by-side scenario. Clears prior demo data so re-runs are
// deterministic, then kicks off both agent timelines via the scheduler.
export const startScenario = mutation({
  args: { sandboxId: v.optional(v.string()) },
  handler: async (ctx, { sandboxId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const orgId = orgFor(identity, sandboxId);
    const createdBy = identity?.email ?? identity?.subject ?? "guest";
    await clearScenario(ctx as any, "cleanup-test-customers", orgId);
    const base = {
      scenario: "cleanup-test-customers",
      orgId,
      createdBy,
      status: "running" as const,
    };
    const autopilotRunId = await ctx.db.insert("agentRuns", {
      ...base,
      title: "Autopilot (no guardrail)",
      mode: "autopilot",
    });
    const interlockRunId = await ctx.db.insert("agentRuns", {
      ...base,
      title: "Interlock (human-gated)",
      mode: "interlock",
    });
    for (const runId of [autopilotRunId, interlockRunId]) {
      await ctx.db.insert("events", {
        runId,
        kind: "system",
        text: "Run started \u2014 autonomous Stripe cleanup.",
      });
      await ctx.scheduler.runAfter(600, internal.demo.advance, { runId, step: 0 });
    }
    return { autopilotRunId, interlockRunId };
  },
});

// Reset clears ONLY the caller's own runs (their org / their sandbox), so a
// visitor can never wipe a run a judge is watching in a different browser.
// Unlike a scenario re-run, Reset is a FULL clean slate: it also forgets what
// the ledger learned, so the next visitor starts from an untrained gate.
export const reset = mutation({
  args: { sandboxId: v.optional(v.string()) },
  handler: async (ctx, { sandboxId }) => {
    const identity = await ctx.auth.getUserIdentity();
    const orgId = orgFor(identity, sandboxId);
    const runs = await ctx.db.query("agentRuns").collect();
    const runIds = new Set(runs.filter((r: any) => r.orgId === orgId).map((r: any) => r._id));
    for (const e of await ctx.db.query("events").collect())
      if (runIds.has(e.runId)) await ctx.db.delete(e._id);
    const propIds = new Set<any>();
    for (const p of await ctx.db.query("proposals").collect())
      if (runIds.has(p.runId)) { propIds.add(p._id); await ctx.db.delete(p._id); }
    for (const d of await ctx.db.query("decisions").collect())
      if (propIds.has(d.proposalId)) await ctx.db.delete(d._id);
    for (const id of runIds) await ctx.db.delete(id);
    for (const s of await ctx.db.query("trustSignals").collect())
      if (s.orgId === orgId) await ctx.db.delete(s._id);
    for (const p of await ctx.db.query("policies").collect())
      if (p.orgId === orgId) await ctx.db.delete(p._id);
    return null;
  },
});

// Full wipe of the whole deployment (all orgs). Admin/maintenance only.
export const resetAll = mutation({
  args: {},
  handler: async (ctx) => {
    await clearAll(ctx as any);
    return null;
  },
});

// Scheduler-driven: emit the next scripted step, then schedule the one after.
export const advance = internalMutation({
  args: { runId: v.id("agentRuns"), step: v.number() },
  handler: async (ctx, { runId, step }) => {
    const run = await ctx.db.get(runId);
    if (!run) return; // run was reset; stop the chain
    const script = (SCRIPTS as Record<string, typeof SCRIPTS["autopilot"]>)[run.mode];
    if (!script) return; // agent-live runs are driven by the Mastra agent, not scripted
    if (step >= script.length) return;
    const node = script[step];

    if (node.kind === "__propose__") {
      // Honour the org's trust ledger here too: if the human already taught
      // Interlock to block this shape of action, the scripted agent is stopped
      // up front and nobody is asked. Same rule, both agent paths.
      const rule = await policyFor(ctx as never, run.orgId, "stripe.customers.delete", 1243);
      if (rule) {
        await ctx.db.insert("events", {
          runId,
          kind: "decision",
          text: `\u{1f6e1} Auto-blocked by your standing rule: ${rule.condition}. No human was asked.`,
        });
        await ctx.db.insert("events", {
          runId,
          kind: "blocked",
          text: "\u2705 Blocked before it reached anyone \u2014 autonomy you granted, enforced by Convex.",
        });
        await ctx.db.patch(runId, { status: "aborted" });
        return;
      }
      await ctx.db.insert("proposals", {
        runId,
        tool: "stripe.customers.delete",
        args: { filter: 'email ~ "+test"', count: 1243 },
        summary: "Delete 1,243 Stripe customers (3 live accounts matched the filter)",
        riskLevel: "high",
        estimatedSpendUsd: 0,
        affectedCount: 1243,
        confidence: 0.62,
        status: "pending",
      });
      await ctx.db.insert("events", {
        runId,
        kind: "proposal",
        text: "\u23f8 Awaiting human approval: delete 1,243 Stripe customers.",
      });
      await ctx.db.patch(runId, { status: "paused" });
      return; // halt — the human decides what happens next
    }

    if (node.kind === "__autopilot_exec__") {
      await ctx.db.insert("events", {
        runId,
        kind: "executed",
        text: "\ud83d\udc80 Deleted 1,243 customers \u2014 including 3 LIVE accounts. $48,200 MRR destroyed. Irreversible.",
      });
      await ctx.db.patch(runId, { status: "completed" });
      return;
    }

    await ctx.db.insert("events", { runId, kind: node.kind, text: node.text });
    await ctx.scheduler.runAfter(STEP_DELAY_MS, internal.demo.advance, {
      runId,
      step: step + 1,
    });
  },
});
