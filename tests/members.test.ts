import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";

const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

/**
 * In-app approver grants (convex/members.ts).
 *
 * The one invariant everything else rests on: **a grant can delegate the power
 * to approve, and can never grant the power to delegate.** If any test in here
 * starts passing when it should fail, the overlay has become a privilege
 * escalation path and WorkOS has stopped being the root of trust.
 */

const ORG = "org_acme";
const OTHER_ORG = "org_rival";

const admin = { subject: "u_admin", email: "Admin@Acme.com", orgId: ORG, role: "admin" };
const member = { subject: "u_member", email: "member@acme.com", orgId: ORG, role: "viewer" };
const rivalAdmin = { subject: "u_rival", email: "boss@rival.com", orgId: OTHER_ORG, role: "admin" };

async function insertPending(
  t: ReturnType<typeof convexTest>,
  orgId: string,
): Promise<Id<"proposals">> {
  return await t.run(async (ctx) => {
    const runId = await ctx.db.insert("agentRuns", {
      title: "Payables agent",
      scenario: "pay-vendor-invoices",
      mode: "interlock",
      status: "paused",
      orgId,
      createdBy: "seed",
    });
    return await ctx.db.insert("proposals", {
      runId,
      tool: "bank.payments.send",
      args: { invoiceCount: 14, amountUsd: 83900 },
      summary: "Pay 14 overdue vendor invoices",
      riskLevel: "high",
      estimatedSpendUsd: 0,
      affectedCount: 14,
      simulated: true,
      status: "pending",
    });
  });
}

describe("who may manage roles", () => {
  test("an anonymous caller cannot grant anything", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(api.members.grantRole, { email: "x@acme.com", role: "approver" }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test("a viewer cannot grant, even to themselves", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t
        .withIdentity(member)
        .mutation(api.members.grantRole, { email: member.email, role: "approver" }),
    ).rejects.toThrow(/Only a WorkOS admin/);
  });

  test("an in-app approver still cannot grant — the overlay never confers that", async () => {
    const t = convexTest(schema, modules);
    // An admin promotes the member to approver...
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: member.email, role: "approver" });
    // ...and the member, now an approver, still cannot hand that power on.
    await expect(
      t
        .withIdentity(member)
        .mutation(api.members.grantRole, { email: "someone@acme.com", role: "approver" }),
    ).rejects.toThrow(/Only a WorkOS admin/);
  });

  test("a grant cannot name a role of admin at all", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t
        .withIdentity(admin)
        // @ts-expect-error - the validator must reject this, not just the UI
        .mutation(api.members.grantRole, { email: "x@acme.com", role: "admin" }),
    ).rejects.toThrow();
  });
});

describe("grants are scoped to one organization", () => {
  test("an admin of another org cannot see this org's grants", async () => {
    const t = convexTest(schema, modules);
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: member.email, role: "approver" });

    expect(await t.withIdentity(admin).query(api.members.listGrants, {})).toHaveLength(1);
    expect(await t.withIdentity(rivalAdmin).query(api.members.listGrants, {})).toHaveLength(0);
  });

  test("an admin of another org cannot revoke this org's grant by id", async () => {
    const t = convexTest(schema, modules);
    const id = await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: member.email, role: "approver" });

    await expect(
      t.withIdentity(rivalAdmin).mutation(api.members.revokeGrant, { grantId: id }),
    ).rejects.toThrow(/another organization/);
    // And it really is still there.
    expect(await t.withIdentity(admin).query(api.members.listGrants, {})).toHaveLength(1);
  });

  test("email is stored lower-cased, so case cannot create a second identity", async () => {
    const t = convexTest(schema, modules);
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: "Member@ACME.com", role: "approver" });
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: "member@acme.com", role: "viewer" });
    const rows = await t.withIdentity(admin).query(api.members.listGrants, {});
    expect(rows).toHaveLength(1);
    expect(rows[0].role).toBe("viewer");
  });

  test("a malformed email is refused", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.withIdentity(admin).mutation(api.members.grantRole, { email: "not-an-email", role: "approver" }),
    ).rejects.toThrow(/not an email/);
  });
});

describe("a grant actually changes who can decide", () => {
  test("a viewer is refused before the grant and allowed after it", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await insertPending(t, ORG);

    await expect(
      t.withIdentity(member).mutation(api.proposals.decide, { proposalId, decision: "reject" }),
    ).rejects.toThrow(/cannot approve/);

    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: member.email, role: "approver" });

    await t.withIdentity(member).mutation(api.proposals.decide, { proposalId, decision: "reject" });
    const after = await t.run(async (ctx) => await ctx.db.get(proposalId));
    expect(after?.status).toBe("rejected");
  });

  test("the audit trail says the role was granted in-app, not by WorkOS", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await insertPending(t, ORG);
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: member.email, role: "approver" });
    await t.withIdentity(member).mutation(api.proposals.decide, { proposalId, decision: "reject" });

    const decision = await t.run(async (ctx) =>
      await ctx.db
        .query("decisions")
        .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
        .unique(),
    );
    expect(decision?.actorRole).toBe("approver (granted in-app)");
  });

  test("revoking the grant takes the power away again", async () => {
    const t = convexTest(schema, modules);
    const grantId = await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: member.email, role: "approver" });
    await t.withIdentity(admin).mutation(api.members.revokeGrant, { grantId });

    const proposalId = await insertPending(t, ORG);
    await expect(
      t.withIdentity(member).mutation(api.proposals.decide, { proposalId, decision: "reject" }),
    ).rejects.toThrow(/cannot approve/);
  });

  test("a viewer grant pins an otherwise-approver down to viewer", async () => {
    const t = convexTest(schema, modules);
    const approverByToken = {
      subject: "u_app",
      email: "app@acme.com",
      orgId: ORG,
      role: "approver",
    };
    const proposalId = await insertPending(t, ORG);
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: approverByToken.email, role: "viewer" });

    await expect(
      t
        .withIdentity(approverByToken)
        .mutation(api.proposals.decide, { proposalId, decision: "reject" }),
    ).rejects.toThrow(/cannot approve/);
  });

  test("a WorkOS admin keeps admin even if someone pins them to viewer", async () => {
    const t = convexTest(schema, modules);
    const proposalId = await insertPending(t, ORG);
    await t
      .withIdentity(admin)
      .mutation(api.members.grantRole, { email: admin.email, role: "viewer" });

    // The token is the root of trust: the overlay cannot demote it either.
    await t.withIdentity(admin).mutation(api.proposals.decide, { proposalId, decision: "reject" });
    const after = await t.run(async (ctx) => await ctx.db.get(proposalId));
    expect(after?.status).toBe("rejected");
  });
});

describe("myAccess tells the UI the truth", () => {
  test("it is null for a guest", async () => {
    const t = convexTest(schema, modules);
    expect(await t.query(api.members.myAccess, {})).toBeNull();
  });

  test("a viewer sees canApprove false and canManage false", async () => {
    const t = convexTest(schema, modules);
    const a = await t.withIdentity(member).query(api.members.myAccess, {});
    expect(a?.canApprove).toBe(false);
    expect(a?.canManage).toBe(false);
    expect(a?.hasWorkosOrg).toBe(true);
  });

  test("an admin sees canManage true", async () => {
    const t = convexTest(schema, modules);
    const a = await t.withIdentity(admin).query(api.members.myAccess, {});
    expect(a?.canManage).toBe(true);
    expect(a?.canApprove).toBe(true);
  });
});
