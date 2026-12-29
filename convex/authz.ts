// Shared authorization helpers. Kept in their own module so both
// `proposals.ts` and `policies.ts` can use them without a circular import.

// Legacy shared sandbox id (kept so any old rows stay readable).
export const DEMO_ORG = "demo-org";

export type Claims = { role?: string | null; orgId?: string | null; org_id?: string | null };

// A "sandbox" org is public and guest-decidable, isolated PER VISITOR
// (`demo:<random>`), so two judges opening the URL never collide and a guest's
// Reset only clears their own sandbox. Everything else is a private WorkOS org.
export function isSandbox(orgId: string): boolean {
  return orgId === DEMO_ORG || orgId.startsWith("demo:");
}

// The org a caller acts in: their WorkOS organization, or a private per-user
// org when they have none. Used to scope every read and every decision.
export function actorOrgOf(identity: { subject: string } & Claims): string {
  return identity.orgId ?? identity.org_id ?? `user:${identity.subject}`;
}

/* ------------------------- effective role -------------------------------
 * The role that actually decides, which is the WorkOS claim PLUS any in-app
 * grant recorded in `memberRoles`.
 *
 * The split matters. WorkOS is the root of trust and stays that way:
 *   - identity, email and organization come from the verified access token;
 *   - `admin` can ONLY come from that token — `memberRoles.role` has no admin
 *     option, so the overlay can hand out the power to approve but never the
 *     power to hand out power;
 *   - a grant is scoped to the granter's own org, so an admin of one org can
 *     never reach into another.
 * Delete every row and the behaviour collapses back to WorkOS-only.
 * ------------------------------------------------------------------------ */

export type Role = "admin" | "approver" | "viewer" | null;

type RoleReader = {
  db: {
    query: (table: "memberRoles") => {
      withIndex: (
        name: "by_org_email",
        fn: (q: {
          eq: (field: "orgId" | "email", value: string) => any;
        }) => any,
      ) => { unique: () => Promise<{ role: "approver" | "viewer" } | null> };
    };
  };
};

export function tokenRole(claims: Claims): Role {
  const r = claims.role;
  return r === "admin" || r === "approver" || r === "viewer" ? r : null;
}

/** Does this role let someone decide a proposal? */
export function canApprove(role: Role): boolean {
  return role === "approver" || role === "admin";
}

/**
 * Resolve the caller's effective role in `orgId`.
 *
 * An in-app grant can only ever RAISE a non-admin to approver, or pin someone
 * to viewer. It is read after the token so that revoking a WorkOS admin in
 * WorkOS immediately removes their admin powers here too — the overlay cannot
 * keep an admin alive.
 */
export async function effectiveRole(
  ctx: RoleReader,
  orgId: string,
  identity: { email?: string | null } & Claims,
): Promise<Role> {
  const fromToken = tokenRole(identity);
  if (fromToken === "admin") return "admin"; // only the token can say this
  const email = identity.email?.toLowerCase();
  if (!email) return fromToken;
  const grant = await ctx.db
    .query("memberRoles")
    .withIndex("by_org_email", (q: any) => q.eq("orgId", orgId).eq("email", email))
    .unique();
  return grant ? grant.role : fromToken;
}
