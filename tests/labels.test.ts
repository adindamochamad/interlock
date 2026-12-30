import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

/**
 * Two reviewers, one name.
 *
 * The display label is drawn client-side from a 12-animal pool, so two
 * genuinely independent sessions collide about 8% of the time — it happened on
 * the first attempt while filming. The server was always right (`tally` dedupes
 * by `reviewerId`), but the quorum `state` query did not return `reviewerId`
 * at all, so the UI had nothing to match on but the label: the second reviewer
 * was shown the first one's vote as their own, told "waiting for a second
 * approver", and the headline feature of the week looked finished-but-stuck.
 *
 * These tests pin the contract the UI needs: identity travels as an id, and no
 * two reviewers on one proposal are ever shown the same name.
 */

const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const SANDBOX = "demo:label-clash";
const CLASH = "Reviewer Falcon";

async function pendingProposal(t: ReturnType<typeof convexTest>) {
  await t.mutation(api.demo.stage, { sandboxId: SANDBOX });
  const runs = await t.query(api.agentRuns.list, { sandboxId: SANDBOX });
  const interlock = runs.find((r: { mode: string }) => r.mode === "interlock")!;
  const [proposal] = await t.query(api.proposals.listByRun, { runId: interlock._id });
  return proposal._id as Id<"proposals">;
}

describe("two reviewers who drew the same name", () => {
  test("the state query hands the client an id to match on, not a label", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);

    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_aaa111", label: CLASH, decision: "approve",
    });

    const state = await t.query(api.quorum.state, { proposalId });
    expect(state!.votes).toHaveLength(1);
    // The whole bug in one assertion: without this field the UI can only
    // compare names, and names are not identities.
    expect(state!.votes[0].reviewerId).toBe("rev_aaa111");
  });

  test("both votes count, and the two are shown as different people", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);

    // Same label, different sessions — exactly what the pool collision produces.
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_aaa111", label: CLASH, decision: "approve",
    });
    const second = await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_bbb222", label: CLASH, decision: "approve",
    });

    // Server arithmetic was never wrong: two ids, two approvals, quorum met.
    expect(second.approvals).toBe(2);
    expect(second.outcome).toBe("approved");

    const state = await t.query(api.quorum.state, { proposalId });
    const names = state!.votes.map((v) => v.label);
    expect(names).toHaveLength(2);
    // CONTROL for the regression: before the fix both of these read
    // "Reviewer Falcon" and this assertion failed.
    expect(new Set(names).size).toBe(2);
    for (const n of names) expect(n.startsWith(CLASH)).toBe(true);
  });

  test("a reviewer with an uncontested name keeps it clean", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);

    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_aaa111", label: "Reviewer Heron", decision: "approve",
    });

    const state = await t.query(api.quorum.state, { proposalId });
    // No suffix when there is nothing to disambiguate: the common case must
    // not pay for the rare one.
    expect(state!.votes[0].label).toBe("Reviewer Heron");
  });

  test("presence and votes agree on what to call the same person", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);

    for (const id of ["rev_aaa111", "rev_bbb222"]) {
      await t.mutation(api.quorum.heartbeat, { proposalId, reviewerId: id, label: CLASH });
    }
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_aaa111", label: CLASH, decision: "approve",
    });

    const state = await t.query(api.quorum.state, { proposalId });
    const watching = new Map(state!.watching.map((w) => [w.reviewerId, w.label]));
    const voted = new Map(state!.votes.map((v) => [v.reviewerId, v.label]));

    // A reviewer renamed in one list and not the other reads as two people.
    expect(watching.get("rev_aaa111")).toBe(voted.get("rev_aaa111"));
    expect(new Set(watching.values()).size).toBe(2);
  });

  test("the audit trail does not credit one name twice", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await pendingProposal(t);

    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_aaa111", label: CLASH, decision: "approve",
    });
    await t.mutation(api.quorum.vote, {
      proposalId, reviewerId: "rev_bbb222", label: CLASH, decision: "approve",
    });

    const decisions = await t.run(async (ctx) => await ctx.db.query("decisions").collect());
    const actor = decisions.at(-1)!.actorId;
    // "Reviewer Falcon + Reviewer Falcon" looks like a bug to a judge reading
    // the trail, and hides that two distinct sessions were required.
    expect(actor).toContain("+");
    const [left, right] = actor.split(" + ");
    expect(left).not.toBe(right);
  });
});
