import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { isSandbox } from "./authz";
import {
  ESCALATE_AFTER_MS,
  PRESENCE_TTL_MS,
  displayLabels,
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
    const here = liveReviewers(presenceRows, now);

    // Name everyone from ONE map built over votes AND presence together. Built
    // per-list instead, a reviewer whose name is contested among voters but not
    // among watchers would appear under two different names on the same screen,
    // which reads as two people.
    const names = displayLabels([
      ...rows.map((r) => ({ reviewerId: r.reviewerId, label: r.reviewerLabel })),
      ...here.map((p) => ({ reviewerId: p.reviewerId, label: p.label })),
    ]);

    return {
      required: t.required,
      approvals: t.approvals,
      rejections: t.rejections,
      missing: t.missing,
      outcome: t.outcome,
      reason: quorumReason(facts),
      escalatedAt: proposal.escalatedAt ?? null,
      status: proposal.status,
      // `reviewerId` is what the client matches "is this me?" on. It used to be
      // absent, leaving the UI to compare display labels — and two sessions
      // that drew the same animal from the pool then looked like one reviewer
      // who had already voted. See tests/labels.test.ts.
      votes: rows
        .sort((a, b) => a.at - b.at)
        .map((r) => ({
          reviewerId: r.reviewerId,
          label: names.get(r.reviewerId) ?? r.reviewerLabel,
          decision: r.decision,
          at: r.at,
        })),
      // Everyone currently on this proposal, voted or not. Seeing a colleague
      // arrive before they decide is the whole point of showing presence.
      watching: here.map((p) => ({
        reviewerId: p.reviewerId,
        label: names.get(p.reviewerId) ?? p.label,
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
    // Optional voice reason — the same bundle `proposals.decide` and
    // `proposals.demoDecide` take, here per-reviewer so two rejections can
    // BOTH carry a transcript (and its deterministic keywords) into the
    // learned policy. A voice reason is only meaningful on a reject — the
    // trust ledger learns only from those — so it is ignored on an approve
    // vote rather than rejected at the mutation's edge.
    voiceTranscript: v.optional(v.string()),
    voiceAudioId: v.optional(v.id("_storage")),
    voiceKeywords: v.optional(v.array(v.string())),
  },
  handler: async (
    ctx,
    { proposalId, reviewerId, label, decision, voiceTranscript, voiceAudioId, voiceKeywords },
  ) => {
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
    // Only persist the voice bundle when the vote is a reject AND a transcript
    // is present. An approve vote ignores voice by design (the trust ledger
    // learns only from rejections), and clearing stale voice on a revoted
    // approve avoids a transcript outliving the rejection that produced it.
    const persistVoice = decision === "reject" && !!voiceTranscript;
    const voiceFields = persistVoice
      ? { voiceTranscript, voiceAudioId, voiceKeywords }
      : { voiceTranscript: undefined, voiceAudioId: undefined, voiceKeywords: undefined };

    if (mine) {
      await ctx.db.patch(mine._id, {
        decision,
        at: Date.now(),
        reviewerLabel: label,
        ...voiceFields,
      });
    } else {
      await ctx.db.insert("reviews", {
        proposalId,
        reviewerId,
        reviewerLabel: label,
        decision,
        at: Date.now(),
        ...voiceFields,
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
      // Name them the same way the screen does. Two reviewers who drew the
      // same animal would otherwise produce an audit row reading "Reviewer
      // Falcon + Reviewer Falcon", which looks like a double-count of one
      // person and hides that two sessions were genuinely required.
      const names = displayLabels(
        [...latest.values()].map((r) => ({ reviewerId: r.reviewerId, label: r.reviewerLabel })),
      );
      const deciding = [...latest.values()]
        .filter((r) => r.decision === (t.outcome === "approved" ? "approve" : "reject"))
        .map((r) => names.get(r.reviewerId) ?? r.reviewerLabel);

      // Aggregate voice reasons from every REJECT row that carried one. The
      // audit transcript joins each reviewer's line so a later reader sees who
      // said what; the keywords feed the learned policy's `keywordConsensus`
      // so two rejections with overlapping tokens produce a stronger rule (one
      // reviewer's tokens still travel, just without consensus). The audio
      // storage id is kept only when a single reviewer recorded — an audit row
      // cannot point at two files in one column honestly.
      let aggTranscript: string | undefined;
      let aggAudioId: Id<"_storage"> | undefined;
      let aggKeywords: string[] | undefined;
      if (t.outcome === "rejected") {
        const rejectRows = [...latest.values()]
          .filter((r) => r.decision === "reject" && r.voiceTranscript)
          .sort((a, b) => a.at - b.at);
        if (rejectRows.length > 0) {
          aggTranscript = rejectRows
            .map((r) => `${names.get(r.reviewerId) ?? r.reviewerLabel}: "${r.voiceTranscript}"`)
            .join(" · ");
          aggKeywords = Array.from(
            new Set(rejectRows.flatMap((r) => r.voiceKeywords ?? [])),
          );
          if (rejectRows.length === 1) aggAudioId = rejectRows[0].voiceAudioId;
        }
      }

      await ctx.runMutation(internal.proposals.resolveQuorum, {
        proposalId,
        decision: t.outcome === "approved" ? "approve" : "reject",
        actorId: deciding.join(" + "),
        actorRole:
          t.outcome === "approved"
            ? `quorum ${t.approvals}/${t.required} · public demo`
            : `rejected by ${deciding.length === 1 ? "one reviewer" : `${deciding.length} reviewers`} · public demo`,
        voiceTranscript: aggTranscript,
        voiceAudioId: aggAudioId,
        voiceKeywords: aggKeywords,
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
