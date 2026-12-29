import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import {
  ESCALATE_AFTER_MS,
  PRESENCE_TTL_MS,
  liveReviewers,
  quorumReason,
  requiredApprovals,
  shouldEscalate,
  tally,
} from "../convex/lib/quorum";

const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const SANDBOX = "demo:visitor-a";

async function pendingProposal(
  t: ReturnType<typeof convexTest>,
  opts: { spend?: number; affected?: number; simulated?: boolean; orgId?: string } = {},
): Promise<Id<"proposals">> {
  return await t.run(async (ctx) => {
    const runId = await ctx.db.insert("agentRuns", {
      title: "Payables agent",
      scenario: "pay-vendor-invoices",
      mode: "interlock",
      status: "paused",
      orgId: opts.orgId ?? SANDBOX,
      createdBy: "guest",
    });
    return await ctx.db.insert("proposals", {
      runId,
      tool: "bank.payments.send",
      args: { invoiceCount: opts.affected ?? 14, amountUsd: opts.spend ?? 83900 },
      summary: "Pay 14 overdue vendor invoices",
      riskLevel: "high",
      estimatedSpendUsd: opts.spend ?? 83900,
      affectedCount: opts.affected ?? 14,
      simulated: opts.simulated ?? true,
      status: "pending",
    });
  });
}

/* ------------------------------------------------------------ the rule ---- */

describe("how many approvals an action needs", () => {
  test("a simulated call obeys the SAME threshold as a real one", () => {
    // Regression guard on a real design mistake: `simulated` used to drop the
    // requirement to 1. That made the public demo — which is entirely
    // simulated — a place where quorum could never once engage, and made the
    // rehearsal rehearse a weaker rule than production.
    expect(requiredApprovals({ estimatedSpendUsd: 1e9, affectedCount: 999, simulated: true }))
      .toBe(2);
    expect(requiredApprovals({ estimatedSpendUsd: 10, affectedCount: 1, simulated: true }))
      .toBe(1);
  });

  test("a small real call needs one", () => {
    expect(requiredApprovals({ estimatedSpendUsd: 400, affectedCount: 2, simulated: false }))
      .toBe(1);
  });

  test("big money needs two", () => {
    expect(requiredApprovals({ estimatedSpendUsd: 25_000, affectedCount: 1, simulated: false }))
      .toBe(2);
  });

  test("a wide blast radius needs two even when it is cheap", () => {
    expect(requiredApprovals({ estimatedSpendUsd: 0, affectedCount: 10, simulated: false }))
      .toBe(2);
  });

  test("the threshold ignores the agent's own risk rating entirely", () => {
    // riskLevel and confidence are not arguments to requiredApprovals at all.
    // If they were, an agent reading attacker-written invoice text could lower
    // its own quorum by claiming the action is safe.
    const facts = { estimatedSpendUsd: 30_000, affectedCount: 1, simulated: false };
    expect(requiredApprovals({ ...facts, ...({ riskLevel: "low", confidence: 0.01 } as object) }))
      .toBe(2);
  });

  test("the reason names the fields a reviewer can check", () => {
    expect(quorumReason({ estimatedSpendUsd: 83_900, affectedCount: 14, simulated: false }))
      .toBe("$83,900 at stake · 14 records affected");
    expect(quorumReason({ estimatedSpendUsd: 10, affectedCount: 1, simulated: false })).toBeNull();
  });
});

/* ---------------------------------------------------------- the tally ----- */

const facts2 = { estimatedSpendUsd: 50_000, affectedCount: 20, simulated: false };

describe("counting votes", () => {
  test("one approval is not enough when two are required", () => {
    const t = tally([{ reviewerId: "a", decision: "approve", at: 1 }], facts2);
    expect(t.outcome).toBe("pending");
    expect(t.missing).toBe(1);
  });

  test("two distinct approvals release it", () => {
    const t = tally(
      [
        { reviewerId: "a", decision: "approve", at: 1 },
        { reviewerId: "b", decision: "approve", at: 2 },
      ],
      facts2,
    );
    expect(t.outcome).toBe("approved");
    expect(t.missing).toBe(0);
  });

  test("the SAME reviewer voting twice does not reach quorum", () => {
    const t = tally(
      [
        { reviewerId: "a", decision: "approve", at: 1 },
        { reviewerId: "a", decision: "approve", at: 2 },
      ],
      facts2,
    );
    expect(t.approvals).toBe(1);
    expect(t.outcome).toBe("pending");
  });

  test("one rejection stops it immediately, even against two approvals", () => {
    // Quorum gates releasing, never stopping. A gate that needed two people to
    // agree on "don't" would fail open while you went looking for a colleague.
    const t = tally(
      [
        { reviewerId: "a", decision: "approve", at: 1 },
        { reviewerId: "b", decision: "approve", at: 2 },
        { reviewerId: "c", decision: "reject", at: 3 },
      ],
      facts2,
    );
    expect(t.outcome).toBe("rejected");
  });

  test("changing your mind replaces your vote rather than adding one", () => {
    const t = tally(
      [
        { reviewerId: "a", decision: "reject", at: 1 },
        { reviewerId: "a", decision: "approve", at: 2 },
        { reviewerId: "b", decision: "approve", at: 3 },
      ],
      facts2,
    );
    expect(t.rejections).toBe(0);
    expect(t.outcome).toBe("approved");
  });
});

/* -------------------------------------------------------- presence/TTL ---- */

describe("presence ages out instead of needing a disconnect", () => {
  test("a stale heartbeat stops counting as present", () => {
    const now = 1_000_000;
    const rows = [
      { reviewerId: "fresh", lastSeenAt: now - 1_000 },
      { reviewerId: "gone", lastSeenAt: now - PRESENCE_TTL_MS - 1 },
    ];
    expect(liveReviewers(rows, now).map((r) => r.reviewerId)).toEqual(["fresh"]);
  });
});

describe("a stalled quorum escalates", () => {
  const t1 = tally([{ reviewerId: "a", decision: "approve", at: 0 }], facts2);

  test("it escalates once one approval has waited too long", () => {
    expect(shouldEscalate(t1, 0, ESCALATE_AFTER_MS + 1)).toBe(true);
  });

  test("it does not escalate before the window", () => {
    expect(shouldEscalate(t1, 0, ESCALATE_AFTER_MS - 1)).toBe(false);
  });

  test("a proposal nobody has touched is new, not stalled", () => {
    const none = tally([], facts2);
    expect(shouldEscalate(none, null, ESCALATE_AFTER_MS + 1)).toBe(false);
  });

  test("a resolved proposal never escalates", () => {
    const done = tally(
      [
        { reviewerId: "a", decision: "approve", at: 0 },
        { reviewerId: "b", decision: "approve", at: 1 },
      ],
      facts2,
    );
    expect(shouldEscalate(done, 0, ESCALATE_AFTER_MS + 1)).toBe(false);
  });
});

/* ------------------------------------------------------- end to end ------- */

describe("voting through Convex", () => {
  test("one session is not enough; the second releases it", async () => {
    const t = convexTest(schema, modules);
    // the real demo proposal: 14 records, simulated, so a guest may release it
    const proposalId = await pendingProposal(t);

    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s1", label: "Reviewer 1", decision: "approve",
    });
    let st = await t.query(api.quorum.state, { proposalId });
    expect(st?.required).toBe(2);
    expect(st?.outcome).toBe("pending");
    expect(st?.missing).toBe(1);
    expect(await t.run(async (ctx) => (await ctx.db.get(proposalId))?.status)).toBe("pending");

    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s2", label: "Reviewer 2", decision: "approve",
    });
    st = await t.query(api.quorum.state, { proposalId });
    expect(st?.outcome).toBe("approved");
    expect(await t.run(async (ctx) => (await ctx.db.get(proposalId))?.status)).toBe("approved");
  });

  test("a guest can never release a REAL metered call, quorum or not", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t, { simulated: false });
    await expect(
      t.mutation(api.quorum.vote, {
        proposalId, reviewerId: "s1", label: "Reviewer 1", decision: "approve",
      }),
    ).rejects.toThrow(/verified WorkOS approvers/);
  });

  test("a guest may always REJECT a real metered call", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t, { simulated: false });
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s1", label: "Reviewer 1", decision: "reject",
    });
    expect(await t.run(async (ctx) => (await ctx.db.get(proposalId))?.status)).toBe("rejected");
  });

  test("one reject resolves it no matter how many approvals exist", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s1", label: "Reviewer 1", decision: "approve",
    });
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s2", label: "Reviewer 2", decision: "reject",
    });
    const after = await t.run(async (ctx) => await ctx.db.get(proposalId));
    expect(after?.status).toBe("rejected");
  });

  test("open voting is refused outside the demo sandbox", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t, { orgId: "org_acme" });
    await expect(
      t.mutation(api.quorum.vote, {
        proposalId, reviewerId: "s1", label: "Reviewer 1", decision: "approve",
      }),
    ).rejects.toThrow(/public demo sandbox/);
  });

  test("a decided proposal takes no further votes", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s1", label: "Reviewer 1", decision: "reject",
    });
    await expect(
      t.mutation(api.quorum.vote, {
        proposalId, reviewerId: "s2", label: "Reviewer 2", decision: "approve",
      }),
    ).rejects.toThrow(/already decided/);
  });

  test("heartbeats show colleagues, and leaving removes them", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);

    await t.mutation(api.quorum.heartbeat, {
      proposalId, reviewerId: "s1", label: "Reviewer 1",
    });
    await t.mutation(api.quorum.heartbeat, {
      proposalId, reviewerId: "s2", label: "Reviewer 2",
    });
    let st = await t.query(api.quorum.state, { proposalId });
    expect(st?.watching.map((w) => w.reviewerId).sort()).toEqual(["s1", "s2"]);

    // a repeated heartbeat refreshes rather than duplicating
    await t.mutation(api.quorum.heartbeat, {
      proposalId, reviewerId: "s1", label: "Reviewer 1",
    });
    st = await t.query(api.quorum.state, { proposalId });
    expect(st?.watching.length).toBe(2);

    await t.mutation(api.quorum.leave, { proposalId, reviewerId: "s2" });
    st = await t.query(api.quorum.state, { proposalId });
    expect(st?.watching.map((w) => w.reviewerId)).toEqual(["s1"]);
  });

  test("the audit row names every reviewer, not just whoever clicked last", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s1", label: "Reviewer Wren", decision: "approve",
    });
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "s2", label: "Reviewer Otter", decision: "approve",
    });

    const p = await t.run(async (ctx) => await ctx.db.get(proposalId));
    // "Reviewer Otter" alone would hide that two people were required.
    expect(p?.decidedBy).toBe("Reviewer Wren + Reviewer Otter");

    const d = await t.run(async (ctx) =>
      await ctx.db
        .query("decisions")
        .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
        .unique(),
    );
    expect(d?.actorRole).toBe("quorum 2/2 · public demo");
  });

  test("state explains the rule before anyone votes", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t, { simulated: false, spend: 83900, affected: 14 });
    const rule = await t.query(api.quorum.ruleFor, { proposalId });
    expect(rule).toEqual({
      required: 2,
      reason: "$83,900 at stake · 14 records affected",
    });
  });
});
