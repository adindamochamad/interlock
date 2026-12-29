import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import {
  actorOrgOf,
  canApprove,
  effectiveRole,
  isSandbox,
  tokenRole,
  type Claims,
} from "./authz";

/**
 * Who may approve in this organization — managed in the app instead of only in
 * the WorkOS dashboard.
 *
 * `docs/FAKED.md` used to admit "there is no in-app screen for assigning roles;
 * you set them in the WorkOS dashboard". This closes that, without taking on a
 * WorkOS API key: identity still comes from the verified access token, and the
 * grants are Convex rows layered on top.
 *
 * The invariant that makes this safe to ship publicly:
 * **a grant can delegate the power to approve, and can never grant the power
 * to delegate.** `admin` is only ever a token claim.
 */

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** The caller's own access, for the UI to render honestly. */
export const myAccess = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return null;
    const claims = identity as unknown as Claims;
    const orgId = actorOrgOf(identity as never);
    const role = await effectiveRole(ctx as never, orgId, {
      ...claims,
      email: identity.email ?? null,
    });
    return {
      email: identity.email ?? null,
      orgId,
      /** Whether this org is a real WorkOS organization or a private one. */
      hasWorkosOrg: Boolean(claims.orgId ?? claims.org_id),
      tokenRole: tokenRole(claims),
      role,
      canApprove: canApprove(role),
      /** Only a token-level admin may change who approves. */
      canManage: tokenRole(claims) === "admin",
    };
  },
});

/** Every in-app grant in the caller's own org. Never another org's. */
export const listGrants = query({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) return [];
    const orgId = actorOrgOf(identity as never);
    const rows = await ctx.db
      .query("memberRoles")
      .withIndex("by_org", (q) => q.eq("orgId", orgId))
      .collect();
    return rows.sort((a, b) => b.grantedAt - a.grantedAt);
  },
});

/**
 * Grant or change someone's role inside the caller's org.
 *
 * Refused unless the caller's **token** says admin. That is deliberate: if a
 * Convex grant could confer the right to write grants, the first approver
 * could quietly make the whole org approvers and WorkOS would stop being the
 * root of trust.
 */
export const grantRole = mutation({
  args: {
    email: v.string(),
    role: v.union(v.literal("approver"), v.literal("viewer")),
  },
  handler: async (ctx, { email, role }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated — sign in with WorkOS.");
    const claims = identity as unknown as Claims;

    if (tokenRole(claims) !== "admin") {
      throw new Error("Only a WorkOS admin can change who may approve.");
    }
    const orgId = actorOrgOf(identity as never);
    if (isSandbox(orgId)) {
      throw new Error("The public demo sandbox has no members to manage.");
    }
    // An org must exist for a grant to mean anything; a private `user:<id>`
    // org is one person by definition.
    if (!(claims.orgId ?? claims.org_id)) {
      throw new Error("Roles only apply inside a real WorkOS organization.");
    }

    const normalised = email.trim().toLowerCase();
    if (!EMAIL.test(normalised)) throw new Error("That is not an email address.");

    const existing = await ctx.db
      .query("memberRoles")
      .withIndex("by_org_email", (q) => q.eq("orgId", orgId).eq("email", normalised))
      .unique();

    const grantedBy = identity.email ?? identity.subject;
    if (existing) {
      await ctx.db.patch(existing._id, { role, grantedBy, grantedAt: Date.now() });
      return existing._id;
    }
    return await ctx.db.insert("memberRoles", {
      orgId,
      email: normalised,
      role,
      grantedBy,
      grantedAt: Date.now(),
    });
  },
});

/** Remove a grant, falling the person back to whatever WorkOS says. */
export const revokeGrant = mutation({
  args: { grantId: v.id("memberRoles") },
  handler: async (ctx, { grantId }) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new Error("Not authenticated — sign in with WorkOS.");
    if (tokenRole(identity as unknown as Claims) !== "admin") {
      throw new Error("Only a WorkOS admin can change who may approve.");
    }
    const row = await ctx.db.get(grantId);
    if (!row) return;
    // Scope check, not just a role check: an admin of one org must not be able
    // to delete another org's grant by guessing an id.
    if (row.orgId !== actorOrgOf(identity as never)) {
      throw new Error("That grant belongs to another organization.");
    }
    await ctx.db.delete(grantId);
  },
});
