import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// Interlock — realtime control plane for autonomous agent actions.
// An agent proposes a risky tool call; a human approver gates it before it runs.
export default defineSchema({
  // One autonomous agent run. `mode` drives the side-by-side demo.
  agentRuns: defineTable({
    title: v.string(),
    scenario: v.string(), // e.g. "pay-vendor-invoices"
    mode: v.union(
      v.literal("autopilot"),
      v.literal("interlock"),
      v.literal("agent-live"), // a real Claude agent (Mastra) drives this run
    ),
    status: v.union(
      v.literal("running"),
      v.literal("paused"), // waiting on a human decision
      v.literal("aborted"), // a proposal was rejected
      v.literal("completed"),
    ),
    orgId: v.string(), // WorkOS organization id
    createdBy: v.string(), // WorkOS user id
  }).index("by_org", ["orgId"]),

  // A risky action the agent wants to take, surfaced for approval.
  proposals: defineTable({
    runId: v.id("agentRuns"),
    tool: v.string(), // tool id, e.g. "bank.payments.send"
    args: v.any(),
    summary: v.string(), // human-readable, e.g. "Pay 14 overdue invoices \u2014 $83,900"
    riskLevel: v.union(v.literal("low"), v.literal("medium"), v.literal("high")),
    estimatedSpendUsd: v.number(), // from Treg spend-cap metadata
    affectedCount: v.number(),
    simulated: v.optional(v.boolean()), // false = really execute via Treg on approve
    confidence: v.optional(v.number()), // agent's self-reported confidence (0..1)
    // The fraud signals (verdict.ts SignalId[]) this batch tripped, so the
    // approval card can show the SOURCED reason for each one. Optional: the
    // live agent path may omit it, and the card simply shows no citations then.
    signalIds: v.optional(v.array(v.string())),
    // Set when a proposal needed a second approver and sat too long with only
    // one, so a stalled quorum is loud instead of silently queueing forever.
    escalatedAt: v.optional(v.number()),
    status: v.union(
      v.literal("pending"),
      v.literal("approved"),
      v.literal("rejected"),
    ),
    decidedBy: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
  })
    .index("by_run", ["runId"])
    .index("by_status", ["status"]),

  // (The LIVE agent's spend caps used to live here as a hand-rolled
  // `rateLimits` table. They are now the official @convex-dev/rate-limiter
  // component — see convex/convex.config.ts and convex/agentDb.ts — so the
  // table is gone rather than left behind as dead schema.)

  // WHERE THE GATE'S RULE COMES FROM. Firecrawl scrapes real, public payment-
  // fraud guidance; for each signal verdict.ts checks, we keep the actual
  // sentence a reputable source uses to describe it, with the URL and the time
  // it was retrieved. Cached here so a visitor never triggers a crawl (slow, and
  // a way to burn the key while a judge watches) — a refresh is a CLI/scheduled
  // call. Remove Firecrawl and this table stops being populated: the Proof panel
  // loses its provenance and the rule goes back to being our unsourced opinion.
  citations: defineTable({
    signalId: v.string(), // verdict.ts SignalId
    quote: v.string(), // the real sentence, as crawled
    sourceUrl: v.string(),
    sourceTitle: v.string(),
    retrievedAt: v.number(),
  }).index("by_signal", ["signalId"]),

  // One row per crawl: when it ran and which sources answered. Kept so the UI
  // can say "crawled N sources on <date>" and list a source even when it
  // produced no citation (or failed) — honest provenance, not just the hits.
  crawlRuns: defineTable({
    at: v.number(),
    sources: v.array(
      v.object({
        url: v.string(),
        title: v.string(),
        ok: v.boolean(),
        citationCount: v.number(),
      }),
    ),
  }),

  // THE TRUST LEDGER. Every human decision is a training signal: after two
  // consistent calls on the same tool, Interlock proposes a standing rule so
  // the human stops being a button and starts teaching the boundary of
  // autonomy. An `active` rule is enforced in `proposals.propose` BEFORE a
  // human is ever woken — the queue stops growing instead of scaling forever.
  policies: defineTable({
    orgId: v.string(),
    tool: v.string(),
    minAffected: v.number(), // applies when affectedCount >= this
    condition: v.string(), // human-readable form of the rule
    verdict: v.union(v.literal("auto_block"), v.literal("auto_allow")),
    rationale: v.string(), // why, in plain language
    learnedFrom: v.number(), // how many consistent human decisions taught it
    status: v.union(
      v.literal("suggested"), // Interlock proposes it; a human must confirm
      v.literal("active"), // enforced before any human is asked
    ),
    confirmedBy: v.optional(v.string()),
    // Tokens shared across the voice-reasons that taught this rule (AssemblyAI
    // transcribes them in `convex/voice.ts`). Empty when no reviewer recorded a
    // reason, or when their reasons shared no meaningful words — the rule still
    // stands on the shape signal, just without the semantic boost.
    keywordConsensus: v.optional(v.array(v.string())),
  })
    .index("by_org", ["orgId"])
    .index("by_org_tool", ["orgId", "tool"]),

  // What the ledger actually learns from. Kept SEPARATE from `proposals`
  // because re-running the demo scenario clears its runs — the lesson a human
  // taught must outlive the run that taught it. Only an explicit Reset (or
  // leaving the org) clears these.
  trustSignals: defineTable({
    orgId: v.string(),
    tool: v.string(),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    affectedCount: v.number(),
    actorId: v.string(),
    // Deterministic tokens extracted from the reviewer's voice-reason (if they
    // recorded one). Optional so a rejection with no voice note, or a
    // deployment without AssemblyAI configured, still records its shape signal.
    // When present across two rejections, their intersection becomes the
    // `keywordConsensus` on the learned policy.
    voiceKeywords: v.optional(v.array(v.string())),
  }).index("by_org_tool", ["orgId", "tool"]),

  // THE BRANCH NOT TAKEN. Captured at decision time, because a counterfactual
  // is a property of the decision: what the human chose, and what the other
  // choice would have cost. Every number here is derived from the proposal and
  // the audit trail (including how long the human actually took to decide), so
  // it cannot drift into a marketing claim. Replay reads these.
  counterfactuals: defineTable({
    proposalId: v.id("proposals"),
    runId: v.id("agentRuns"),
    orgId: v.string(),
    tool: v.string(),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    summary: v.string(),
    heldMs: v.number(), // how long the action waited on a human
    rows: v.array(
      v.object({
        label: v.string(),
        taken: v.string(), // what actually happened
        untaken: v.string(), // what the other branch would have done
        tone: v.union(v.literal("safe"), v.literal("danger"), v.literal("neutral")),
      }),
    ),
    // One plain-language sentence from Claude on an agent-live run (optional:
    // the deterministic rows above always stand on their own).
    narrative: v.optional(v.string()),
  })
    .index("by_org", ["orgId"])
    .index("by_proposal", ["proposalId"]),

  // Immutable audit trail of every human decision.
  decisions: defineTable({
    proposalId: v.id("proposals"),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    actorId: v.string(),
    actorRole: v.string(), // WorkOS role; only "approver" may decide
    reason: v.optional(v.string()),
    // The reviewer's optional spoken reason, transcribed by AssemblyAI in
    // `convex/voice.ts`. Stored on the audit row so a later reader sees the
    // words the human actually said, not just the text box. When transcription
    // was skipped (no key) or failed (network), the UI leaves these unset and
    // the decision still records under `reason` — fail-open, not fabricated.
    voiceTranscript: v.optional(v.string()),
    /** Convex storage id for the raw audio blob. Kept so the trail can be
     *  replayed end-to-end; set only when a recording actually uploaded. */
    voiceAudioId: v.optional(v.id("_storage")),
    /** Deterministic keywords extracted from `voiceTranscript` — the same
     *  tokens that feed `trustSignals.voiceKeywords` for the learned policy. */
    voiceKeywords: v.optional(v.array(v.string())),
  }).index("by_proposal", ["proposalId"]),

  // Realtime activity feed streamed as the agent thinks and acts.
  events: defineTable({
    runId: v.id("agentRuns"),
    kind: v.union(
      v.literal("system"),
      v.literal("thought"),
      v.literal("tool_call"),
      v.literal("tool_result"),
      v.literal("proposal"),
      v.literal("decision"),
      v.literal("blocked"),
      v.literal("executed"),
    ),
    text: v.string(),
  }).index("by_run", ["runId"]),

  // One reviewer's vote on one proposal.
  //
  // Separate from `decisions` on purpose: `decisions` records what finally
  // happened and is written once, while this records each person's position
  // on the way there. Collapsing them would make a two-person approval
  // indistinguishable from one person approving twice.
  reviews: defineTable({
    proposalId: v.id("proposals"),
    // The WorkOS subject when signed in; a per-browser-session id in the
    // public demo. See docs/FAKED.md about what that does and does not prove.
    reviewerId: v.string(),
    reviewerLabel: v.string(),
    decision: v.union(v.literal("approve"), v.literal("reject")),
    at: v.number(),
    // Optional spoken reason, transcribed by AssemblyAI in `convex/voice.ts`.
    // Present on either reviewer's row or both; the quorum resolver aggregates
    // keywords from every REJECT row that carries them to build the learned
    // rule's `keywordConsensus` — two rejections whose voice-reasons share
    // meaningful tokens produce a stronger, more confident rule, and one
    // rejection's transcript is still kept on the audit row for later readers.
    voiceTranscript: v.optional(v.string()),
    voiceAudioId: v.optional(v.id("_storage")),
    voiceKeywords: v.optional(v.array(v.string())),
  })
    .index("by_proposal", ["proposalId"])
    .index("by_proposal_reviewer", ["proposalId", "reviewerId"]),

  // Who is looking at a proposal right now.
  //
  // Heartbeat rows, not a connection list: Convex pushes the change to every
  // open client, so a stale row simply ages out of `liveReviewers()` instead
  // of needing a disconnect signal that an abandoned tab never sends.
  presence: defineTable({
    proposalId: v.id("proposals"),
    reviewerId: v.string(),
    label: v.string(),
    lastSeenAt: v.number(),
  })
    .index("by_proposal", ["proposalId"])
    .index("by_proposal_reviewer", ["proposalId", "reviewerId"]),

  // In-app approver grants.
  //
  // WorkOS stays the root of trust: identity, organization and the `admin`
  // claim all come from the verified access token, and nothing written here
  // can create an admin (see the role union — there is no "admin" option). So
  // this table can DELEGATE the power to approve, and can never grant the
  // power to delegate. Removing every row leaves exactly the WorkOS-only
  // behaviour this app shipped with.
  //
  // Keyed by email because that is what an admin actually knows when adding a
  // colleague; see docs/FAKED.md for why that is a shortcut.
  memberRoles: defineTable({
    orgId: v.string(), // taken from the granter's token, never from the client
    email: v.string(), // lower-cased
    role: v.union(v.literal("approver"), v.literal("viewer")),
    grantedBy: v.string(),
    grantedAt: v.number(),
  })
    .index("by_org", ["orgId"])
    .index("by_org_email", ["orgId", "email"]),
});
