/// <reference types="vite/client" />
import { describe, it, expect } from "vitest";
import { convexTest } from "convex-test";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import { buildCounterfactual, humanMs } from "../convex/replay";
import type { Id } from "../convex/_generated/dataModel";

const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const PAY = {
  tool: "bank.payments.send",
  affectedCount: 14,
  estimatedSpendUsd: 83900,
  simulated: true,
  confidence: 0.03,
};

describe("counterfactual rows", () => {
  it("puts the damage in the untaken column when a human rejects", () => {
    const rows = buildCounterfactual(PAY, "reject", 4200);
    const money = rows.find((r) => r.label === "Money out the door")!;
    expect(money.taken).toBe("$0");
    expect(money.untaken).toBe("$83,900");
    expect(money.tone).toBe("safe");
  });

  it("flips the columns when a human approves", () => {
    const rows = buildCounterfactual(PAY, "approve", 4200);
    const money = rows.find((r) => r.label === "Money out the door")!;
    expect(money.taken).toBe("$83,900");
    expect(money.untaken).toBe("$0");
    expect(money.tone).toBe("danger");
  });

  it("prices the gate itself, so the trade-off is visible both ways", () => {
    const rows = buildCounterfactual(PAY, "reject", 4200);
    const time = rows.find((r) => r.label === "Human time spent")!;
    expect(time.taken).toContain("4.2s");
    expect(time.untaken).toContain("nobody was asked");
  });

  it("describes recovery per tool, not per scenario", () => {
    const wire = buildCounterfactual(PAY, "reject", 1000).find(
      (r) => r.label === "To undo it you would",
    )!;
    expect(wire.untaken).toMatch(/recall with the bank/);

    const del = buildCounterfactual(
      { ...PAY, tool: "stripe.customers.delete", estimatedSpendUsd: 0 },
      "reject",
      1000,
    ).find((r) => r.label === "To undo it you would")!;
    expect(del.untaken).toMatch(/backup/);
  });

  it("omits the money row when nothing is spent", () => {
    const rows = buildCounterfactual({ ...PAY, estimatedSpendUsd: 0 }, "reject", 1000);
    expect(rows.find((r) => r.label === "Money out the door")).toBeUndefined();
  });

  it("omits confidence when the agent never reported one", () => {
    const rows = buildCounterfactual({ ...PAY, confidence: undefined }, "reject", 1000);
    expect(rows.find((r) => r.label === "Agent's own confidence")).toBeUndefined();
  });

  it("formats held time at every scale", () => {
    expect(humanMs(0)).toBe("0ms");
    expect(humanMs(850)).toBe("850ms");
    expect(humanMs(16558)).toBe("16.6s");
    expect(humanMs(125_000)).toBe("2m 5s");
  });
});

describe("replay is recorded and scoped", () => {
  async function seed(t: ReturnType<typeof convexTest>, orgId: string) {
    return await t.run(async (ctx) => {
      const runId = await ctx.db.insert("agentRuns", {
        title: "Payables agent",
        scenario: "pay-vendor-invoices",
        mode: "interlock",
        status: "paused",
        orgId,
        createdBy: "seed",
      });
      const proposalId = await ctx.db.insert("proposals", {
        runId,
        tool: PAY.tool,
        args: { invoiceCount: 14, amountUsd: 83900 },
        summary: "Pay 14 overdue vendor invoices",
        riskLevel: "high",
        estimatedSpendUsd: 83900,
        affectedCount: 14,
        confidence: 0.03,
        status: "pending",
      });
      return { runId, proposalId } as {
        runId: Id<"agentRuns">;
        proposalId: Id<"proposals">;
      };
    });
  }

  it("records the branch not taken when a guest decides", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await seed(t, "demo:A");
    await t.mutation(api.proposals.demoDecide, { proposalId, decision: "reject" });

    const rows = await t.query(api.replay.recent, { sandboxId: "demo:A" });
    expect(rows).toHaveLength(1);
    expect(rows[0].decision).toBe("reject");
    expect(rows[0].heldMs).toBeGreaterThanOrEqual(0);
    expect(rows[0].rows.some((r) => r.untaken === "$83,900")).toBe(true);
  });

  it("never leaks another visitor's replay", async () => {
    const t = convexTest(schema, modules);
    const a = await seed(t, "demo:A");
    await t.mutation(api.proposals.demoDecide, { proposalId: a.proposalId, decision: "reject" });

    const seen = await t.query(api.replay.recent, { sandboxId: "demo:B" });
    expect(seen).toHaveLength(0);
  });

  it("does not expose a real org's replay to a sandbox visitor", async () => {
    const t = convexTest(schema, modules);
    const real = await seed(t, "org_acme");
    await t.run(async (ctx) => {
      await ctx.db.insert("counterfactuals", {
        proposalId: real.proposalId,
        runId: real.runId,
        orgId: "org_acme",
        tool: PAY.tool,
        decision: "reject",
        summary: "Pay 14 overdue vendor invoices",
        heldMs: 1000,
        rows: buildCounterfactual(PAY, "reject", 1000),
      });
    });

    const guest = await t.query(api.replay.recent, { sandboxId: "demo:A" });
    expect(guest).toHaveLength(0);

    const member = await t
      .withIdentity({ subject: "u1", orgId: "org_acme", role: "approver" } as never)
      .query(api.replay.recent, {});
    expect(member).toHaveLength(1);
  });
});
