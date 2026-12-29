/**
 * How many people have to agree before an irreversible action is released.
 *
 * Two rules shape everything here, and both are deliberate:
 *
 * 1. **Quorum gates releasing, never stopping.** One reject ends a proposal
 *    immediately; a second reviewer is not required to NOT spend money. The
 *    asymmetry is the same one `verdict.ts` uses: a signal may always hold an
 *    action, and may never be what lets it through. A gate that needed two
 *    people to agree on "don't" would be a gate that fails open while you look
 *    for a colleague.
 *
 * 2. **The threshold reads only fields the agent cannot author.** Amount and
 *    affected-count come from the tool arguments; `riskLevel` and `confidence`
 *    are the model's own self-report and are ignored here, because the model
 *    reads invoice text written by whoever sent the invoice. If the agent
 *    could lower its own quorum by claiming "low risk", the quorum would be
 *    advisory.
 *
 * 3. **A simulated run obeys the same threshold as a real one.** The first
 *    version of this file dropped a dry run to one approver, reasoning that a
 *    simulation is reversible. That was wrong twice over: a rehearsal that
 *    uses a weaker rule rehearses nothing, and because the public demo is
 *    entirely simulated it meant quorum could never once engage where anyone
 *    would see it. `simulated` still governs whether a guest may release the
 *    call at all — that check lives in `quorum.vote` — but it does not move
 *    the bar.
 */

export type QuorumVote = {
  reviewerId: string;
  decision: "approve" | "reject";
  at: number;
};

export type QuorumFacts = {
  /** Money the call would move, from the tool arguments. */
  estimatedSpendUsd?: number;
  /** How many records it would touch, from the tool arguments. */
  affectedCount?: number;
  /**
   * Whether the call is a dry run. Carried for callers that need it, but it
   * does NOT lower the threshold; see rule 3.
   */
  simulated?: boolean;
};

/** Spend at or above this needs a second pair of eyes. */
export const TWO_EYES_USD = 25_000;
/** Touching this many records needs a second pair of eyes. */
export const TWO_EYES_RECORDS = 10;

/**
 * How many approvals this proposal needs.
 *
 * Returns 1 for everything small, so the common case keeps the single-approver
 * flow and quorum does not become the thing people route around. Deliberately
 * does NOT look at `simulated` — see rule 3 above.
 */
export function requiredApprovals(facts: QuorumFacts): number {
  const spend = facts.estimatedSpendUsd ?? 0;
  const count = facts.affectedCount ?? 0;
  if (spend >= TWO_EYES_USD || count >= TWO_EYES_RECORDS) return 2;
  return 1;
}

/** Why a proposal needs more than one approval, in words a reviewer can check. */
export function quorumReason(facts: QuorumFacts): string | null {
  if (requiredApprovals(facts) < 2) return null;
  const spend = facts.estimatedSpendUsd ?? 0;
  const count = facts.affectedCount ?? 0;
  const parts: string[] = [];
  if (spend >= TWO_EYES_USD) parts.push(`$${spend.toLocaleString("en-US")} at stake`);
  if (count >= TWO_EYES_RECORDS) parts.push(`${count} records affected`);
  return parts.join(" · ");
}

export type Tally = {
  required: number;
  approvals: number;
  rejections: number;
  /** Distinct reviewers who have voted, in the order they first voted. */
  reviewers: string[];
  /** What the votes add up to right now. */
  outcome: "pending" | "approved" | "rejected";
  /** How many more approvals are still needed. 0 once satisfied. */
  missing: number;
};

/**
 * Count the votes.
 *
 * One reviewer gets one vote: a later vote from the same `reviewerId` replaces
 * the earlier one rather than adding to the count, so nobody reaches quorum by
 * clicking twice or by opening a second tab.
 */
export function tally(votes: QuorumVote[], facts: QuorumFacts): Tally {
  const required = requiredApprovals(facts);

  const latest = new Map<string, QuorumVote>();
  const order: string[] = [];
  for (const v of [...votes].sort((a, b) => a.at - b.at)) {
    if (!latest.has(v.reviewerId)) order.push(v.reviewerId);
    latest.set(v.reviewerId, v);
  }
  const current = [...latest.values()];
  const approvals = current.filter((v) => v.decision === "approve").length;
  const rejections = current.filter((v) => v.decision === "reject").length;

  // Stopping wins, and wins immediately — see rule 1 at the top of this file.
  const outcome: Tally["outcome"] =
    rejections > 0 ? "rejected" : approvals >= required ? "approved" : "pending";

  return {
    required,
    approvals,
    rejections,
    reviewers: order,
    outcome,
    missing: Math.max(required - approvals, 0),
  };
}

/** Presence entries older than this are treated as gone. */
export const PRESENCE_TTL_MS = 20_000;

/** Who is actually looking at this proposal right now. */
export function liveReviewers<T extends { reviewerId: string; lastSeenAt: number }>(
  rows: T[],
  now: number,
): T[] {
  return rows.filter((r) => now - r.lastSeenAt <= PRESENCE_TTL_MS);
}

/**
 * A proposal that needs two people but only ever found one is the failure mode
 * this whole feature introduces: it would sit pending forever and quietly
 * become a queue nobody drains. After this long with at least one approval and
 * no quorum, it is escalated — surfaced loudly rather than left waiting.
 */
export const ESCALATE_AFTER_MS = 45_000;

export function shouldEscalate(t: Tally, firstVoteAt: number | null, now: number): boolean {
  if (t.outcome !== "pending") return false;
  if (t.approvals < 1 || firstVoteAt === null) return false;
  return now - firstVoteAt >= ESCALATE_AFTER_MS;
}
