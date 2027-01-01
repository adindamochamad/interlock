import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

// Same excludes as the rest of the test suite: the Treg component and the
// Node Mastra agent are exercised live, their clients are unnecessary here.
const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const SANDBOX = "demo:gate-test";
const PRIVATE_ORG = "org_acme";
const TOOL = "bank.payments.send";

/** Teach the ledger two consistent rejections, then confirm the rule. */
async function teachAutoBlockRule(
  t: ReturnType<typeof convexTest>,
  orgId: string,
  affectedCount: number,
) {
  const reject = async () => {
    const decision = await t.mutation(api.gate.request, {
      org: orgId,
      action: TOOL,
      args: { invoiceCount: affectedCount },
      reason: `Pay ${affectedCount} invoices`,
      affectedCount,
      riskLevel: "high",
    });
    if (decision.status === "pending") {
      await t.mutation(api.proposals.demoDecide, {
        proposalId: decision.decisionId,
        decision: "reject",
      });
    }
    return decision;
  };
  await reject();
  await reject();
  const [suggestion] = await t.query(api.policies.listByOrg, {
    sandboxId: orgId,
  });
  await t.mutation(api.policies.confirm, {
    policyId: suggestion._id,
    sandboxId: orgId,
  });
}

describe("interlock.gate — the drop-in approval surface", () => {
  test("happy path: an approved decision returns a decisionId the caller can run against", async () => {
    // A fresh org with no learned rule → the gate returns pending + a
    // decisionId, a human approves, and the caller-visible status flips.
    const t = convexTest(schema, modules);
    const approver = t.withIdentity({
      subject: "u1",
      orgId: PRIVATE_ORG,
      role: "approver",
    });

    const decision = await approver.mutation(api.gate.request, {
      org: PRIVATE_ORG,
      action: TOOL,
      args: { invoiceCount: 14, amountUsd: 83900 },
      reason: "Pay 14 overdue invoices",
      affectedCount: 14,
      estimatedSpendUsd: 83900,
      riskLevel: "high",
    });

    expect(decision.status).toBe("pending");
    expect(decision.decisionId).toBeTruthy();
    expect(decision.policy).toBeUndefined();

    // Same approver releases it. The gate does not itself decide — decide()
    // stays the single source of truth, so the audit trail looks the same
    // whether a call came through the UI or through the gate.
    await approver.mutation(api.proposals.decide, {
      proposalId: decision.decisionId,
      decision: "approve",
    });

    const polled = await approver.query(api.gate.poll, {
      decisionId: decision.decisionId,
    });
    expect(polled.status).toBe("approved");
    expect(polled.decidedBy).toBe("u1"); // no email in identity → subject
  });

  test("a standing rule pre-empts with `rejected` and no human is woken", async () => {
    const t = convexTest(schema, modules);
    await teachAutoBlockRule(t, SANDBOX, 14);

    const before = await t
      .run(async (ctx) => await ctx.db.query("events").collect())
      .then((es) => es.length);

    const decision = await t.mutation(api.gate.request, {
      org: SANDBOX,
      action: TOOL,
      args: { invoiceCount: 14 },
      reason: "Pay 14 invoices",
      affectedCount: 14,
    });

    expect(decision.status).toBe("rejected");
    expect(decision.policy).toBeTruthy();
    expect(decision.policy?.condition).toMatch(/bank\.payments\.send/);

    // No "⏸ Awaiting human" event was written — the short-circuit path only
    // inserts a `blocked` event. This is the difference between a dashboard
    // that routes every call to a human and infrastructure that enforces
    // what the human already taught.
    const after = await t.run(
      async (ctx) => await ctx.db.query("events").collect(),
    );
    const newEvents = after.slice(before);
    expect(newEvents.map((e) => e.kind)).toContain("blocked");
    expect(newEvents.map((e) => e.kind)).not.toContain("proposal");
  });

  test("a rule's learned threshold is a floor, not a ceiling — a smaller call still asks", async () => {
    // The ledger learned from 14-record rejections. A 5-record call is not
    // covered by that rule, and must still route to a human. This is the
    // property the test for the threshold would miss if the rule was applied
    // by tool id alone.
    const t = convexTest(schema, modules);
    await teachAutoBlockRule(t, SANDBOX, 14);

    const decision = await t.mutation(api.gate.request, {
      org: SANDBOX,
      action: TOOL,
      args: { invoiceCount: 5 },
      reason: "Pay 5 invoices",
      affectedCount: 5,
    });
    expect(decision.status).toBe("pending");
    expect(decision.policy).toBeUndefined();
  });

  test("unauthenticated + private org fails closed — no implicit approver", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.gate.request, {
        org: PRIVATE_ORG,
        action: TOOL,
        args: {},
        reason: "Pay something",
      }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("signed-in caller cannot gate into someone else's org", async () => {
    // The verified org on the token wins. A caller who passes a different
    // `org` is refused rather than silently rewritten — the alternative is a
    // JWT misconfig turning into cross-org writes.
    const t = convexTest(schema, modules);
    const stranger = t.withIdentity({
      subject: "u9",
      orgId: "org_other",
      role: "approver",
    });
    await expect(
      stranger.mutation(api.gate.request, {
        org: PRIVATE_ORG,
        action: TOOL,
        args: {},
        reason: "Pay something",
      }),
    ).rejects.toThrow(/disagrees with the signed-in identity/);
  });

  test("a guest in a public sandbox is allowed (no WorkOS, demo:* org)", async () => {
    const t = convexTest(schema, modules);
    const decision = await t.mutation(api.gate.request, {
      org: SANDBOX,
      action: TOOL,
      args: { invoiceCount: 14 },
      reason: "Pay 14 invoices",
      affectedCount: 14,
    });
    expect(decision.status).toBe("pending");
    expect(decision.decisionId).toBeTruthy();
  });

  test("pending state roundtrips: poll returns pending, then the human's decision", async () => {
    const t = convexTest(schema, modules);
    const decision = await t.mutation(api.gate.request, {
      org: SANDBOX,
      action: TOOL,
      args: { invoiceCount: 14 },
      reason: "Pay 14 invoices",
      affectedCount: 14,
    });
    expect(decision.status).toBe("pending");

    const first = await t.query(api.gate.poll, {
      decisionId: decision.decisionId,
    });
    expect(first.status).toBe("pending");
    expect(first.decidedBy).toBeUndefined();

    await t.mutation(api.proposals.demoDecide, {
      proposalId: decision.decisionId,
      decision: "reject",
    });

    const second = await t.query(api.gate.poll, {
      decisionId: decision.decisionId,
    });
    expect(second.status).toBe("rejected");
    expect(second.decidedBy).toBe("guest");
    expect(typeof second.decidedAt).toBe("number");
  });

  test("polling an unknown decisionId returns { status: 'unknown' }, not a throw", async () => {
    // A polling loop should not crash on a stale id — say, an old proposal
    // a reset cleared. The caller decides what to do with `unknown`.
    const t = convexTest(schema, modules);
    const fake = await t.run(async (ctx) => {
      const id = await ctx.db.insert("proposals", {
        runId: await ctx.db.insert("agentRuns", {
          title: "tmp",
          scenario: "tmp",
          mode: "interlock",
          status: "running",
          orgId: SANDBOX,
          createdBy: "seed",
        }),
        tool: "x",
        args: {},
        summary: "tmp",
        riskLevel: "low",
        estimatedSpendUsd: 0,
        affectedCount: 0,
        status: "pending",
      });
      await ctx.db.delete(id);
      return id as Id<"proposals">;
    });
    const polled = await t.query(api.gate.poll, { decisionId: fake });
    expect(polled.status).toBe("unknown");
  });
});
