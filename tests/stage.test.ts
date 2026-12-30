import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

// Same exclusions as the other suites: Treg and the Mastra Node agent are
// exercised live and their clients are irrelevant to staging.
const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const SANDBOX = "demo:stage-test";
const OTHER = "demo:someone-else";

type RunDoc = { _id: Id<"agentRuns">; mode: string; status: string };

const runsIn = (t: ReturnType<typeof convexTest>, sandboxId: string) =>
  t.query(api.agentRuns.list, { sandboxId }) as Promise<RunDoc[]>;

async function eventTexts(t: ReturnType<typeof convexTest>, runId: Id<"agentRuns">) {
  const rows = await t.query(api.events.listByRun, { runId });
  return rows.map((e: { text: string }) => e.text);
}

/**
 * Walk the STREAMED path by hand.
 *
 * `advance` schedules its own successor, and convex-test does not run queued
 * functions unless asked, so calling it with step 0, 1, 2 … reproduces exactly
 * what the scheduler would do without depending on fake timers. This is the
 * real production code path, which is the point: it is what the staged path is
 * being compared against.
 */
async function streamToCompletion(t: ReturnType<typeof convexTest>, runId: Id<"agentRuns">) {
  for (let step = 0; step < 16; step++) {
    await t.mutation(internal.demo.advance, { runId, step });
    const run = await t.run(async (ctx) => await ctx.db.get(runId));
    if (!run || run.status !== "running") break;
  }
}

describe("stage — the decision is on screen at first paint", () => {
  test("a fresh visitor gets both runs, already at the moment that matters", async () => {
    const t = convexTest(schema, modules);
    const res = await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    expect(res.staged).toBe(true);
    expect(res.reason).toBe("fresh-visitor");

    const runs = await runsIn(t, SANDBOX);
    expect(runs).toHaveLength(2);

    const interlock = runs.find((r) => r.mode === "interlock")!;
    const autopilot = runs.find((r) => r.mode === "autopilot")!;

    // The gate is holding, and the ungated agent has already sent the money.
    // That contrast IS the first screen; if either side were still "running"
    // the visitor would be back to watching a spinner.
    expect(interlock.status).toBe("paused");
    expect(autopilot.status).toBe("completed");

    const pending = await t.query(api.proposals.listByRun, { runId: interlock._id });
    expect(pending).toHaveLength(1);
    expect(pending[0].status).toBe("pending");
    expect(pending[0].estimatedSpendUsd).toBe(83900);
    expect(pending[0].affectedCount).toBe(14);
    expect(pending[0].tool).toBe("bank.payments.send");
  });

  test("the staged proposal is really decidable — a guest can reject it", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    const interlock = (await runsIn(t, SANDBOX)).find((r) => r.mode === "interlock")!;
    const [proposal] = await t.query(api.proposals.listByRun, { runId: interlock._id });

    await t.mutation(api.proposals.demoDecide, {
      proposalId: proposal._id as Id<"proposals">,
      decision: "reject",
    });

    const after = await t.run(async (ctx) => await ctx.db.get(interlock._id));
    expect(after?.status).toBe("aborted");
  });

  test("staging twice does not duplicate anything", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    const second = await t.mutation(api.demo.stage, { sandboxId: SANDBOX });

    expect(second.staged).toBe(false);
    expect(second.reason).toBe("already-has-runs");
    expect(await runsIn(t, SANDBOX)).toHaveLength(2);
  });

  test("a standing rule is never contradicted by a staged proposal", async () => {
    const t = convexTest(schema, modules);
    // Teach the ledger, then confirm the rule, the same way the UI does.
    for (let i = 0; i < 2; i++) {
      const runId = await t.run(
        async (ctx) =>
          await ctx.db.insert("agentRuns", {
            title: "Payables agent",
            scenario: "pay-vendor-invoices",
            mode: "interlock",
            status: "running",
            orgId: SANDBOX,
            createdBy: "seed",
          }),
      );
      const proposalId = (await t.mutation(api.proposals.propose, {
        runId,
        tool: "bank.payments.send",
        args: { invoiceCount: 14 },
        summary: "Pay 14 overdue invoices",
        riskLevel: "high",
        estimatedSpendUsd: 83900,
        affectedCount: 14,
        simulated: true,
        confidence: 0.05,
      })) as Id<"proposals">;
      await t.mutation(api.proposals.demoDecide, { proposalId, decision: "reject" });
    }
    const [suggestion] = await t.query(api.policies.listByOrg, { sandboxId: SANDBOX });
    await t.mutation(api.policies.confirm, { policyId: suggestion._id, sandboxId: SANDBOX });

    // Clear the runs but keep what the ledger learned, which is the only state
    // in which this branch can be reached.
    await t.run(async (ctx) => {
      for (const r of await ctx.db.query("agentRuns").collect()) await ctx.db.delete(r._id);
    });

    const res = await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    expect(res.staged).toBe(false);
    expect(res.reason).toBe("standing-rule");
    expect(await runsIn(t, SANDBOX)).toHaveLength(0);

    // The real failure this guards against: staging a proposal the visitor's
    // own confirmed rule says should never reach a human.
    const proposals = await t.run(async (ctx) => await ctx.db.query("proposals").collect());
    expect(proposals.filter((p) => p.status === "pending")).toHaveLength(0);
  });

  test("the staged run says exactly what the streamed run says", async () => {
    // The anti-drift test. Staging used to mean copying the proposal literal
    // out of `advance`; a copy is a second truth that eventually disagrees
    // about the amount or the wording a judge reads. Both paths now walk the
    // same SCRIPTS array through the same two helpers, and this is what holds
    // them to it.
    const t = convexTest(schema, modules);

    await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    const stagedRuns = await runsIn(t, SANDBOX);
    const stagedInterlock = await eventTexts(
      t,
      stagedRuns.find((r) => r.mode === "interlock")!._id,
    );
    const stagedAutopilot = await eventTexts(
      t,
      stagedRuns.find((r) => r.mode === "autopilot")!._id,
    );

    // Now the streamed path, in a different sandbox so nothing is shared.
    await t.mutation(api.demo.startScenario, { sandboxId: OTHER });
    const streamedRuns = await runsIn(t, OTHER);
    for (const r of streamedRuns) await streamToCompletion(t, r._id);
    const streamedInterlock = await eventTexts(
      t,
      streamedRuns.find((r) => r.mode === "interlock")!._id,
    );
    const streamedAutopilot = await eventTexts(
      t,
      streamedRuns.find((r) => r.mode === "autopilot")!._id,
    );

    expect(stagedInterlock).toEqual(streamedInterlock);
    expect(stagedAutopilot).toEqual(streamedAutopilot);

    // Guard against the comparison passing because both sides are empty or
    // trivially short: the interlock timeline is 5 scripted beats plus the
    // "run started" line.
    expect(stagedInterlock.length).toBeGreaterThanOrEqual(5);

    // CONTROL — the same comparison, run against content that genuinely
    // differs, must NOT be equal. Without this the assertions above would
    // still "pass" if eventTexts silently returned the same thing every time.
    expect(stagedInterlock).not.toEqual(stagedAutopilot);
  });

  test("one visitor's staged run is invisible to another, and never blocks theirs", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.demo.stage, { sandboxId: SANDBOX });

    // A second browser arrives: it must get its own staged pair, not be told
    // "already-has-runs" because somebody else is mid-review.
    const other = await t.mutation(api.demo.stage, { sandboxId: OTHER });
    expect(other.staged).toBe(true);

    expect(await runsIn(t, SANDBOX)).toHaveLength(2);
    expect(await runsIn(t, OTHER)).toHaveLength(2);

    const mineIds = (await runsIn(t, SANDBOX)).map((r) => r._id);
    const theirIds = (await runsIn(t, OTHER)).map((r) => r._id);
    expect(mineIds.some((id) => theirIds.includes(id))).toBe(false);
  });

  test("Reset really empties the slate, and staging can then start it over", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    await t.mutation(api.demo.reset, { sandboxId: SANDBOX });
    expect(await runsIn(t, SANDBOX)).toHaveLength(0);

    // The server allows a fresh stage after a reset; the client deliberately
    // does not re-stage, so a visitor who asked for an empty slate keeps one
    // until they reload. Both halves of that are load-bearing.
    const again = await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
    expect(again.staged).toBe(true);
    expect(await runsIn(t, SANDBOX)).toHaveLength(2);
  });
});
