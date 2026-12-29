import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { isSandbox } from "./authz";
import {
  ESCALATE_AFTER_MS,
  PRESENCE_TTL_MS,
  liveReviewers,
  quorumReason,
  requiredApprovals,
  tally,
  type QuorumVote,
} from "./lib/quorum";

/**
 * Two-person release, with everyone watching it happen.
 *
 * This is the part of Interlock that is hardest to build without Convex: every
 * open client has to see a colleague arrive, see their vote land, and see the
 * proposal resolve, without anyone refreshing. Presence and votes are ordinary
 * documents here; the realtime behaviour comes from queries re-running.
 *
 * **Why a guest can demo it.** The reviewer identity is per *browser session*,
 * while the sandbox is shared through the URL. Open the share link in a second
 * window and you are genuinely a second reviewer against the same proposal —
 * no account, no mock. What that does NOT prove is that two different *people*
 * voted; in a real org `reviewerId` is the WorkOS subject. Said plainly in
 * docs/FAKED.md rather than implied away.
 */

async function votesFor(ctx: any, proposalId: Id<"proposals">): Promise<QuorumVote[]> {
  const rows = await ctx.db
    .query("reviews")
    .withIndex("by_proposal", (q: any) => q.eq("proposalId", proposalId))
    .collect();
  return rows.map((r: any) => ({
    reviewerId: r.reviewerId,
    decision: r.decision,
    at: r.at,
  }));
}

/** Everything a client needs to render the quorum strip, in one reactive read. */
export const state = query({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const proposal = await ctx.db.get(proposalId);
    if (!proposal) return null;

    const facts = {
      estimatedSpendUsd: proposal.estimatedSpendUsd,
      affectedCount: proposal.affectedCount,
      simulated: proposal.simulated,
    };
    const votes = await votesFor(ctx, proposalId);
    const rows = await ctx.db
      .query("reviews")
      .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
      .collect();
    const presenceRows = await ctx.db
      .query("presence")
      .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
      .collect();

    const t = tally(votes, facts);
    const now = Date.now();
    return {
      required: t.required,
      approvals: t.approvals,
      rejections: t.rejections,
      missing: t.missing,
      outcome: t.outcome,
      reason: quorumReason(facts),
      escalatedAt: proposal.escalatedAt ?? null,
      status: proposal.status,
      votes: rows
        .sort((a, b) => a.at - b.at)
        .map((r) => ({ label: r.reviewerLabel, decision: r.decision, at: r.at })),
      // Everyone currently on this proposal, voted or not. Seeing a colleague
      // arrive before they decide is the whole point of showing presence.
      watching: liveReviewers(presenceRows, now).map((p) => ({
        reviewerId: p.reviewerId,
        label: p.label,
      })),
      ttlMs: PRESENCE_TTL_MS,
      escalateAfterMs: ESCALATE_AFTER_MS,
    };
  },
});

/** "I am looking at this." Called on a timer by every open client. */
export const heartbeat = mutation({
  args: {
    proposalId: v.id("proposals"),
    reviewerId: v.string(),
    label: v.string(),
  },
  handler: async (ctx, { proposalId, reviewerId, label }) => {
    const existing = await ctx.db
      .query("presence")
      .withIndex("by_proposal_reviewer", (q) =>
        q.eq("proposalId", proposalId).eq("reviewerId", reviewerId),
      )
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { lastSeenAt: Date.now(), label });
      return existing._id;
    }
    return await ctx.db.insert("presence", {
      proposalId,
      reviewerId,
      label,
      lastSeenAt: Date.now(),
    });
  },
});

/** Leave deliberately, so the other reviewers see it immediately. */
export const leave = mutation({
  args: { proposalId: v.id("proposals"), reviewerId: v.string() },
  handler: async (ctx, { proposalId, reviewerId }) => {
    const existing = await ctx.db
      .query("presence")
      .withIndex("by_proposal_reviewer", (q) =>
        q.eq("proposalId", proposalId).eq("reviewerId", reviewerId),
      )
      .unique();
    if (existing) await ctx.db.delete(existing._id);
    return null;
  },
});

/**
 * Cast or change one reviewer's vote.
 *
 * Returns the tally rather than the decision, because reaching quorum is what
 * releases the proposal — and that is applied by `proposals.resolveQuorum`,
 * which owns every status transition so there is exactly one place where a
 * proposal can change state.
 */
export const vote = mutation({
  args: {
    proposalId: v.id("proposals"),
    reviewerId: v.string(),
    label: v.string(),
    decision: v.union(v.literal("approve"), v.literal("reject")),
  },
  handler: async (ctx, { proposalId, reviewerId, label, decision }) => {
    const proposal = await ctx.db.get(proposalId);
    if (!proposal) throw new Error("Proposal not found");
    if (proposal.status !== "pending") throw new Error("Proposal already decided");

    const run = await ctx.db.get(proposal.runId);
    if (!run) throw new Error("Run not found");

    // The public multiplayer path is sandbox-only, for the same reason
    // demoDecide is: a per-session id is not an authenticated identity, and it
    // must never be able to release real spend. Inside a real org, quorum runs
    // on WorkOS subjects through proposals.decide.
    if (!isSandbox(run.orgId)) {
      throw new Error("Open voting is only available in the public demo sandbox.");
    }
    if (decision === "approve" && proposal.simulated === false) {
      throw new Error(
        "Releasing a real, metered tool call needs verified WorkOS approvers, not demo sessions.",
      );
    }

    // One reviewer, one vote: changing your mind replaces your vote instead of
    // adding a second one, so nobody reaches quorum by clicking twice.
    const mine = await ctx.db
      .query("reviews")
      .withIndex("by_proposal_reviewer", (q) =>
        q.eq("proposalId", proposalId).eq("reviewerId", reviewerId),
      )
      .unique();
    if (mine) {
      await ctx.db.patch(mine._id, { decision, at: Date.now(), reviewerLabel: label });
    } else {
      await ctx.db.insert("reviews", {
        proposalId,
        reviewerId,
        reviewerLabel: label,
        decision,
        at: Date.now(),
      });
    }

    const votes = await votesFor(ctx, proposalId);
    const facts = {
      estimatedSpendUsd: proposal.estimatedSpendUsd,
      affectedCount: proposal.affectedCount,
      simulated: proposal.simulated,
    };
    const t = tally(votes, facts);

    if (t.outcome !== "pending") {
      // Name EVERY reviewer whose vote produced this, not just whoever
      // happened to click last. An audit row reading "decided by Reviewer
      // Otter" would hide that two people were required and understate the
      // first approver's part — in a product whose whole claim is an honest
      // trail, attributing a joint decision to one person is a lie of
      // omission.
      const rows = await ctx.db
        .query("reviews")
        .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
        .collect();
      const latest = new Map<string, (typeof rows)[number]>();
      for (const r of [...rows].sort((a, b) => a.at - b.at)) latest.set(r.reviewerId, r);
      const deciding = [...latest.values()]
        .filter((r) => r.decision === (t.outcome === "approved" ? "approve" : "reject"))
        .map((r) => r.reviewerLabel);

      await ctx.runMutation(internal.proposals.resolveQuorum, {
        proposalId,
        decision: t.outcome === "approved" ? "approve" : "reject",
        actorId: deciding.join(" + "),
        actorRole:
          t.outcome === "approved"
            ? `quorum ${t.approvals}/${t.required} · public demo`
            : `rejected by ${deciding.length === 1 ? "one reviewer" : `${deciding.length} reviewers`} · public demo`,
      });
    } else if (t.approvals >= 1) {
      // Only arm the escalation once there is something to stall ON. A
      // proposal nobody has touched is not stalled, it is just new.
      await ctx.scheduler.runAfter(ESCALATE_AFTER_MS, internal.quorum.escalate, {
        proposalId,
      });
    }

    return {
      required: t.required,
      approvals: t.approvals,
      missing: t.missing,
      outcome: t.outcome,
    };
  },
});

/** Mark a proposal that found one approver and then stalled. */
export const escalate = internalMutation({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const proposal = await ctx.db.get(proposalId);
    if (!proposal || proposal.status !== "pending" || proposal.escalatedAt) return null;

    const votes = await votesFor(ctx, proposalId);
    const t = tally(votes, {
      estimatedSpendUsd: proposal.estimatedSpendUsd,
      affectedCount: proposal.affectedCount,
      simulated: proposal.simulated,
    });
    // Re-check rather than trusting the schedule: the second approval may have
    // landed in the meantime, in which case there is nothing to escalate.
    if (t.outcome !== "pending" || t.approvals < 1) return null;

    await ctx.db.patch(proposalId, { escalatedAt: Date.now() });
    await ctx.db.insert("events", {
      runId: proposal.runId,
      kind: "system",
      text: `Escalated \u2014 ${t.approvals} of ${t.required} approvals and no second reviewer.`,
    });
    return null;
  },
});

/** Exposed so the UI can explain the rule before anyone votes. */
export const ruleFor = query({
  args: { proposalId: v.id("proposals") },
  handler: async (ctx, { proposalId }) => {
    const p = await ctx.db.get(proposalId);
    if (!p) return null;
    const facts = {
      estimatedSpendUsd: p.estimatedSpendUsd,
      affectedCount: p.affectedCount,
      simulated: p.simulated,
    };
    return { required: requiredApprovals(facts), reason: quorumReason(facts) };
  },
});
