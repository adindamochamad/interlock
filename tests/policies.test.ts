import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

// Same exclusions as authz.test.ts: Treg + the Mastra Node agent are exercised
// live, and their clients are unnecessary for trust-ledger logic.
const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const SANDBOX = "demo:test";
const TOOL = "bank.payments.send";

async function seedRun(t: ReturnType<typeof convexTest>, orgId: string) {
  return await t.run(
    async (ctx) =>
      await ctx.db.insert("agentRuns", {
        title: "Payables agent",
        scenario: "pay-vendor-invoices",
        // "interlock", not "agent-live": a decided agent-live run schedules the
        // Mastra Node action, which is deliberately excluded from these modules.
        mode: "interlock",
        status: "running",
        orgId,
        createdBy: "seed",
      }),
  );
}

/** Propose a risky payment, then have a guest reject it (the teaching signal). */
async function proposeAndReject(
  t: ReturnType<typeof convexTest>,
  orgId: string,
  affectedCount = 14,
) {
  const runId = await seedRun(t, orgId);
  const proposalId = (await t.mutation(api.proposals.propose, {
    runId,
    tool: TOOL,
    args: { invoiceCount: affectedCount },
    summary: `Pay ${affectedCount} overdue invoices`,
    riskLevel: "high",
    estimatedSpendUsd: 0,
    affectedCount,
    simulated: true,
    confidence: 0.05,
  })) as Id<"proposals">;
  const status = await t.run(async (ctx) => (await ctx.db.get(proposalId))?.status);
  if (status === "pending") {
    await t.mutation(api.proposals.demoDecide, { proposalId, decision: "reject" });
  }
  return { runId, proposalId, autoBlocked: status === "rejected" };
}

const rules = (t: ReturnType<typeof convexTest>, sandboxId = SANDBOX) =>
  t.query(api.policies.listByOrg, { sandboxId });

describe("trust ledger — learning from human decisions", () => {
  test("one rejection teaches nothing yet", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    expect(await rules(t)).toHaveLength(0);
  });

  test("two consistent rejections make Interlock suggest a standing rule", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);

    const learned = await rules(t);
    expect(learned).toHaveLength(1);
    expect(learned[0].status).toBe("suggested");
    expect(learned[0].verdict).toBe("auto_block");
    expect(learned[0].learnedFrom).toBe(2);
    expect(learned[0].tool).toBe(TOOL);
    expect(learned[0].minAffected).toBe(14);
  });

  test("a suggestion is NOT enforced until a human confirms it", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);

    // Still only suggested → the third attempt must still ask a human.
    const third = await proposeAndReject(t, SANDBOX);
    expect(third.autoBlocked).toBe(false);
  });

  test("once confirmed, the next identical action is auto-blocked without waking anyone", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);

    const [suggestion] = await rules(t);
    await t.mutation(api.policies.confirm, { policyId: suggestion._id, sandboxId: SANDBOX });
    expect((await rules(t))[0].status).toBe("active");

    const runId = await seedRun(t, SANDBOX);
    const proposalId = (await t.mutation(api.proposals.propose, {
      runId,
      tool: TOOL,
      args: { invoiceCount: 14 },
      summary: "Pay 14 overdue invoices",
      riskLevel: "high",
      estimatedSpendUsd: 0,
      affectedCount: 14,
      simulated: true,
    })) as Id<"proposals">;

    const after = await t.run(async (ctx) => ({
      proposal: await ctx.db.get(proposalId),
      run: await ctx.db.get(runId),
    }));
    expect(after.proposal?.status).toBe("rejected");
    expect(after.proposal?.decidedBy).toBe("standing rule");
    expect(after.run?.status).toBe("aborted"); // never paused — no human asked
  });

  test("a rule only applies at or above the threshold it learned", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX, 14);
    await proposeAndReject(t, SANDBOX, 14);
    const [suggestion] = await rules(t);
    await t.mutation(api.policies.confirm, { policyId: suggestion._id, sandboxId: SANDBOX });

    // A much smaller delete is below the threshold → still goes to a human.
    const small = await proposeAndReject(t, SANDBOX, 5);
    expect(small.autoBlocked).toBe(false);
  });

  test("revoking a rule restores the human gate", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);
    const [suggestion] = await rules(t);
    await t.mutation(api.policies.confirm, { policyId: suggestion._id, sandboxId: SANDBOX });
    await t.mutation(api.policies.revoke, { policyId: suggestion._id, sandboxId: SANDBOX });

    expect(await rules(t)).toHaveLength(0);
    const again = await proposeAndReject(t, SANDBOX);
    expect(again.autoBlocked).toBe(false);
  });
});

describe("trust ledger — the lesson outlives the run that taught it", () => {
  // Regression: `demo.startScenario` calls clearScenario(), which deletes the
  // previous run and its proposals/decisions. When the ledger counted
  // rejections off `proposals`, re-running the scenario erased the teaching
  // history and the gate could NEVER learn on the path judges actually use.
  async function wipeRunsLikeAScenarioRerun(t: ReturnType<typeof convexTest>) {
    await t.run(async (ctx) => {
      for (const table of ["decisions", "proposals", "events", "agentRuns"] as const) {
        for (const doc of await ctx.db.query(table).collect()) await ctx.db.delete(doc._id);
      }
    });
  }

  test("two rejections still teach a rule when the scenario was re-run in between", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await wipeRunsLikeAScenarioRerun(t);
    expect(await rules(t)).toHaveLength(0);

    await proposeAndReject(t, SANDBOX);
    const learned = await rules(t);
    expect(learned).toHaveLength(1);
    expect(learned[0].learnedFrom).toBe(2);
  });

  test("an approval in the history keeps the gate manual", async () => {
    const t = convexTest(schema, modules);
    const runId = await seedRun(t, SANDBOX);
    const proposalId = (await t.mutation(api.proposals.propose, {
      runId,
      tool: TOOL,
      args: { invoiceCount: 14 },
      summary: "Pay 14 overdue invoices",
      riskLevel: "high",
      estimatedSpendUsd: 0,
      affectedCount: 14,
      simulated: true,
    })) as Id<"proposals">;
    await t.mutation(api.proposals.demoDecide, { proposalId, decision: "approve" });
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);

    // Humans disagreed with themselves — no rule may be inferred.
    expect(await rules(t)).toHaveLength(0);
  });

  test("Reset forgets the learned rules, so the next visitor starts untrained", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);
    expect(await rules(t)).toHaveLength(1);

    await t.mutation(api.demo.reset, { sandboxId: SANDBOX });
    expect(await rules(t)).toHaveLength(0);

    // and the history is gone too: one more rejection must not re-teach it
    await proposeAndReject(t, SANDBOX);
    expect(await rules(t)).toHaveLength(0);
  });
});

describe("trust ledger — scoping", () => {
  test("a guest cannot touch another sandbox's rule", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);
    const [suggestion] = await rules(t);

    await expect(
      t.mutation(api.policies.confirm, { policyId: suggestion._id, sandboxId: "demo:someone-else" }),
    ).rejects.toThrow(/Sign in with WorkOS/);
  });

  test("a signed-in user cannot touch another organization's rule", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);
    const [suggestion] = await rules(t);

    const outsider = t.withIdentity({ subject: "u1", orgId: "org_evil", role: "admin" });
    await expect(
      outsider.mutation(api.policies.confirm, { policyId: suggestion._id }),
    ).rejects.toThrow(/another organization/);
  });

  test("rules are never visible across orgs", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);

    expect(await rules(t, SANDBOX)).toHaveLength(1);
    expect(await rules(t, "demo:someone-else")).toHaveLength(0);

    const outsider = t.withIdentity({ subject: "u1", orgId: "org_evil", role: "admin" });
    expect(await outsider.query(api.policies.listByOrg, {})).toHaveLength(0);
  });

  test("one org's rule never blocks another org's identical action", async () => {
    const t = convexTest(schema, modules);
    await proposeAndReject(t, SANDBOX);
    await proposeAndReject(t, SANDBOX);
    const [suggestion] = await rules(t);
    await t.mutation(api.policies.confirm, { policyId: suggestion._id, sandboxId: SANDBOX });

    const other = await proposeAndReject(t, "demo:someone-else");
    expect(other.autoBlocked).toBe(false);
  });
});
