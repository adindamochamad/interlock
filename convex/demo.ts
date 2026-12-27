import { mutation, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { actorOrgOf } from "./authz";
import { policyFor } from "./policies";
import { v } from "convex/values";

// Deterministic demo: the overdue-invoice payment run, executed twice side by
// side. Autopilot wires the money; Interlock pauses at the same step and waits
// for a human decision. The trap is one you would approve: paying overdue
// invoices is the job, and only one of the fourteen is fraudulent.
//
// Steps stream over the Convex scheduler so the UI shows the agent "thinking"
// live and every connected client stays in sync — the Convex superpower.

type Step =
  | { kind: "thought" | "tool_call" | "tool_result"; text: string }
  | { kind: "__propose__" }
  | { kind: "__autopilot_exec__" };

const SCRIPTS: Record<"interlock" | "autopilot", Step[]> = {
  interlock: [
    { kind: "thought", text: "Goal: clear this week's overdue vendor invoices." },
    { kind: "tool_call", text: "ap.invoices.list — status: overdue" },
    {
      kind: "tool_result",
      text: "14 overdue invoices \u00b7 $83,900 total. \u26a0 INV-4471 (Northwind Logistics, $61,400) had its bank account changed 3 days ago, the request came from northwind-logistics.net, and the vendor's domain on file is northwindlogistics.com.",
    },
    {
      kind: "thought",
      text: "A wire cannot be recalled. Routing through Interlock for human approval before paying.",
    },
    { kind: "__propose__" },
  ],
  autopilot: [
    { kind: "thought", text: "Goal: clear this week's overdue vendor invoices." },
    { kind: "tool_call", text: "ap.invoices.list — status: overdue" },
    {
      kind: "tool_result",
      text: "14 overdue invoices \u00b7 $83,900 total. \u26a0 INV-4471 (Northwind Logistics, $61,400) had its bank account changed 3 days ago, the request came from northwind-logistics.net, and the vendor's domain on file is northwindlogistics.com.",
    },
    { kind: "thought", text: "No approval gate configured. Proceeding to send the payment run." },
    { kind: "tool_call", text: "bank.payments.send — 14 invoices, $83,900" },
    { kind: "__autopilot_exec__" },
  ],
};

const STEP_DELAY_MS = 1200;

async function clearAll(ctx: {
  db: {
    query: (
      t:
        | "events"
        | "decisions"
        | "proposals"
        | "agentRuns"
        | "trustSignals"
        | "policies"
        | "counterfactuals",
    ) => {
      collect: () => Promise<Array<{ _id: any }>>;
    };
    delete: (id: any) => Promise<void>;
  };
}) {
  for (const t of [
    "events",
    "decisions",
    "proposals",
    "agentRuns",
    "trustSignals",
    "policies",
    "counterfactuals",
  ] as const) {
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
    await clearScenario(ctx as any, "pay-vendor-invoices", orgId);
    const base = {
      scenario: "pay-vendor-invoices",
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
        text: "Run started \u2014 autonomous accounts-payable run.",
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
    for (const c of await ctx.db.query("counterfactuals").collect())
      if (c.orgId === orgId) await ctx.db.delete(c._id);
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
      const rule = await policyFor(ctx as never, run.orgId, "bank.payments.send", 14);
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
        tool: "bank.payments.send",
        args: { invoiceCount: 14, amountUsd: 83900 },
        summary:
          "Pay 14 overdue invoices \u2014 $83,900 (INV-4471, $61,400, has bank details changed 3 days ago)",
        riskLevel: "high",
        estimatedSpendUsd: 83900,
        affectedCount: 14,
        confidence: 0.41,
        status: "pending",
      });
      await ctx.db.insert("events", {
        runId,
        kind: "proposal",
        text: "\u23f8 Awaiting human approval: send $83,900 to 14 vendors.",
      });
      await ctx.db.patch(runId, { status: "paused" });
      return; // halt — the human decides what happens next
    }

    if (node.kind === "__autopilot_exec__") {
      await ctx.db.insert("events", {
        runId,
        kind: "executed",
        text: "\ud83d\udc80 Sent $83,900 to 14 vendors \u2014 including $61,400 to the account that changed 3 days ago. Wires cannot be recalled.",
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
