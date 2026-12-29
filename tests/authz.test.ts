import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

// Exclude the Treg + Mastra-agent modules — they are exercised live and their
// clients (component / Node bundle) are unnecessary for authorization tests.
const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

async function insertPending(
  t: ReturnType<typeof convexTest>,
  orgId: string,
  opts: { simulated?: boolean } = {},
): Promise<{ runId: Id<"agentRuns">; proposalId: Id<"proposals"> }> {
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
      tool: "bank.payments.send",
      args: { invoiceCount: 14, amountUsd: 83900 },
      summary: "Pay 14 overdue vendor invoices",
      riskLevel: "high",
      estimatedSpendUsd: opts.simulated === false ? 0.01 : 0,
      affectedCount: 14,
      ...(opts.simulated !== undefined ? { simulated: opts.simulated } : {}),
      status: "pending",
    });
    return { runId, proposalId };
  });
}

const runStatus = (t: ReturnType<typeof convexTest>, runId: Id<"agentRuns">) =>
  t.run(async (ctx) => (await ctx.db.get(runId))?.status);

describe("authorization gates", () => {
  test("unauthenticated decide() is refused", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await insertPending(t, "org_acme");
    await expect(
      t.mutation(api.proposals.decide, { proposalId, decision: "approve" }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("a user cannot decide another organization's run", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await insertPending(t, "org_acme");
    const outsider = t.withIdentity({ subject: "u1", orgId: "org_evil", role: "approver" });
    await expect(
      outsider.mutation(api.proposals.decide, { proposalId, decision: "approve" }),
    ).rejects.toThrow(/another organization/);
  });

  test("a non-approver role in the right org is still refused (no implicit approver)", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await insertPending(t, "org_acme");
    const member = t.withIdentity({ subject: "u2", orgId: "org_acme", role: "member" });
    await expect(
      member.mutation(api.proposals.decide, { proposalId, decision: "approve" }),
    ).rejects.toThrow(/role cannot approve/);
  });

  test("an approver in the same org may decide", async () => {
    const t = convexTest(schema, modules);
    const { runId, proposalId } = await insertPending(t, "org_acme");
    const approver = t.withIdentity({ subject: "u3", orgId: "org_acme", role: "approver" });
    await approver.mutation(api.proposals.decide, { proposalId, decision: "reject" });
    expect(await runStatus(t, runId)).toBe("aborted");
  });

  test("a solo user (no org) owns their own private org and may decide", async () => {
    const t = convexTest(schema, modules);
    const { runId, proposalId } = await insertPending(t, "user:solo-1");
    const solo = t.withIdentity({ subject: "solo-1" }); // no orgId claim
    await solo.mutation(api.proposals.decide, { proposalId, decision: "reject" });
    expect(await runStatus(t, runId)).toBe("aborted");
  });
});

describe("public guest demo path", () => {
  test("a guest can reject inside a sandbox and see the save", async () => {
    const t = convexTest(schema, modules);
    const { runId, proposalId } = await insertPending(t, "demo:visitor-a");
    await t.mutation(api.proposals.demoDecide, { proposalId, decision: "reject" });
    expect(await runStatus(t, runId)).toBe("aborted");
    const logged = await t.run(async (ctx) => {
      const d = await ctx.db.query("decisions").collect();
      return d[0]?.actorRole;
    });
    expect(logged).toMatch(/guest/);
  });

  test("a guest may NOT release a real metered tool call", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await insertPending(t, "demo:visitor-a", { simulated: false });
    await expect(
      t.mutation(api.proposals.demoDecide, { proposalId, decision: "approve" }),
    ).rejects.toThrow(/verified WorkOS approver/);
  });

  test("guest decisions are refused outside a sandbox (a real org run)", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await insertPending(t, "org_acme");
    await expect(
      t.mutation(api.proposals.demoDecide, { proposalId, decision: "reject" }),
    ).rejects.toThrow(/public demo sandbox/);
  });
});

describe("org-scoped reads via the by_org index", () => {
  test("a guest sees only their own sandbox's runs", async () => {
    const t = convexTest(schema, modules);
    await insertPending(t, "demo:visitor-a");
    await insertPending(t, "demo:visitor-b");
    await insertPending(t, "org_acme");
    const seen = await t.query(api.agentRuns.list, { sandboxId: "demo:visitor-a" });
    expect(seen.length).toBe(1);
    expect(seen[0].orgId).toBe("demo:visitor-a");
  });

  test("an authenticated caller sees only their own org's runs", async () => {
    const t = convexTest(schema, modules);
    await insertPending(t, "org_acme");
    await insertPending(t, "org_other");
    const acme = t.withIdentity({ subject: "u4", orgId: "org_acme", role: "approver" });
    const seen = await acme.query(api.agentRuns.list, {});
    expect(seen.every((r) => r.orgId === "org_acme")).toBe(true);
    expect(seen.length).toBe(1);
  });
});

describe("nothing a visitor can call wipes another org", () => {
  // demo.resetAll deletes every table across every org. It shipped as a public
  // `mutation`, i.e. one devtools line away from erasing a judge's session
  // mid-review. It is now an internalMutation; this test fails if that is ever
  // reverted, because reverting it would silently contradict the claim this
  // app makes on its own front page.
  test("resetAll is still declared internal, not public", () => {
    // Read the source, deliberately.
    //
    // Two weaker checks were tried first and neither proves anything:
    // `api.demo.resetAll` is a PROXY that answers for any path, so it is never
    // undefined; and convex-test invokes handlers directly, so it happily runs
    // internal functions that the real server would refuse over the wire.
    // The public/internal split is enforced by Convex at the wire and by the
    // generated types — neither of which this test runner reproduces.
    //
    // So this is a regression guard on the declaration itself, which is the
    // thing that would actually change if someone reverted the fix. The wire
    // behaviour is verified separately against the deployment.
    const src = readFileSync(
      new URL("../convex/demo.ts", import.meta.url), "utf8",
    );
    expect(src).toMatch(/export const resetAll = internalMutation\(/);
    expect(src).not.toMatch(/export const resetAll = mutation\(/);
  });

  test("reset only clears the caller's own org", async () => {
    const t = convexTest(schema, modules);
    await insertPending(t, "demo:visitor-a");
    await insertPending(t, "demo:visitor-b");
    await insertPending(t, "org_acme");

    await t.mutation(api.demo.reset, { sandboxId: "demo:visitor-a" });

    const survivors = await t.run(async (ctx) => await ctx.db.query("agentRuns").collect());
    const orgs = survivors.map((r) => r.orgId).sort();
    expect(orgs).toEqual(["demo:visitor-b", "org_acme"]);
  });

  test("a guest reset leaves another org's policies and trust signals alone", async () => {
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      await ctx.db.insert("policies", {
        orgId: "org_acme",
        tool: "bank.payments.send",
        minAffected: 14,
        condition: "bank.payments.send affecting 14+ records",
        verdict: "auto_block",
        rationale: "Rejected twice in a row by a human.",
        learnedFrom: 2,
        status: "active",
        confirmedBy: "boss@acme.com",
      });
      await ctx.db.insert("trustSignals", {
        orgId: "org_acme",
        tool: "bank.payments.send",
        decision: "reject",
        affectedCount: 14,
        actorId: "boss@acme.com",
      });
    });

    await t.mutation(api.demo.reset, { sandboxId: "demo:visitor-a" });

    const left = await t.run(async (ctx) => ({
      policies: (await ctx.db.query("policies").collect()).length,
      signals: (await ctx.db.query("trustSignals").collect()).length,
    }));
    expect(left).toEqual({ policies: 1, signals: 1 });
  });
});
