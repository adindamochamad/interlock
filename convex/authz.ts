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
