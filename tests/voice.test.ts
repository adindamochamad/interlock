import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { extractKeywords, sharedKeywords } from "../convex/lib/keywords";

/**
 * The AssemblyAI dependency is sold as "the rejection reason is in the
 * reviewer's own words, deterministically, and it teaches the rule". The
 * contract tests have to pin three things:
 *
 *  1. Keyword extraction is deterministic. A worded rejection and a lightly
 *     reworded one produce the same tokens, which is what makes the overlap
 *     signal meaningful when two rejections are compared.
 *  2. Transcript + audio reference land on the `decisions` audit row; the
 *     trust ledger sees the keywords on `trustSignals`.
 *  3. The feature fails open: with no `ASSEMBLYAI_API_KEY` set (CI is that
 *     state), `voice.config` reports `configured: false`, and a rejection with
 *     no voice fields still records — the text-only path is never broken.
 *  4. Two rejections whose keyword sets overlap produce a policy carrying the
 *     shared tokens as `keywordConsensus`, the rationale names them, and a
 *     rejection with no shared keywords leaves the consensus empty.
 */

const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

const SANDBOX = "demo:voice-test";
const TOOL = "bank.payments.send";

async function seedRun(t: ReturnType<typeof convexTest>, orgId: string) {
  return await t.run(
    async (ctx) =>
      await ctx.db.insert("agentRuns", {
        title: "Payables agent",
        scenario: "pay-vendor-invoices",
        mode: "interlock",
        status: "running",
        orgId,
        createdBy: "seed",
      }),
  );
}

async function propose(t: ReturnType<typeof convexTest>, orgId: string) {
  const runId = await seedRun(t, orgId);
  const proposalId = (await t.mutation(api.proposals.propose, {
    runId,
    tool: TOOL,
    args: { invoiceCount: 14 },
    summary: "Pay 14 overdue invoices",
    riskLevel: "high",
    estimatedSpendUsd: 0,
    affectedCount: 14,
    simulated: true,
    confidence: 0.05,
  })) as Id<"proposals">;
  return { runId, proposalId };
}

describe("keyword extractor — deterministic, pure", () => {
  test("two rephrasings of the same reason collapse to the same tokens", () => {
    const a = extractKeywords("The bank account changed yesterday.");
    const b = extractKeywords("bank account changed yesterday");
    expect(a).toEqual(b);
    // Sorted, deduped, lowercased:
    expect(a).toEqual(["account", "bank", "changed", "yesterday"]);
  });

  test("stopwords and very short tokens are dropped, digits are ignored", () => {
    const k = extractKeywords("this is a very wrong vendor, it sent $61,400 again");
    // "this", "a", "is", "it" are filtered out; short "a" is filtered by length.
    // Digits and "$" become separators, not tokens.
    expect(k).not.toContain("this");
    expect(k).not.toContain("again"); // in the stopword list
    expect(k).toContain("wrong");
    expect(k).toContain("vendor");
    expect(k.every((w) => !/\d/.test(w))).toBe(true);
  });

  test("sharedKeywords returns the sorted intersection of two sets", () => {
    const shared = sharedKeywords(
      ["bank", "changed", "wrong"],
      ["wrong", "bank", "vendor"],
    );
    expect(shared).toEqual(["bank", "wrong"]);
  });

  test("an empty or missing transcript yields no keywords", () => {
    expect(extractKeywords("")).toEqual([]);
    expect(extractKeywords(undefined)).toEqual([]);
  });
});

describe("voice.config — the fail-open state is observable", () => {
  test("CI has no ASSEMBLYAI_API_KEY, so config reports off", async () => {
    // This is the same shape as `firecrawl.sources.configured` and
    // `reporting.address.dsn`: the UI reads ONE query to decide whether to
    // offer the feature or say "not configured on this deployment".
    const t = convexTest(schema, modules);
    const res = await t.query(api.voice.config, {});
    expect(res.configured).toBe(false);
  });
});

describe("audit trail — transcript, audio ref, and keywords all persist", () => {
  test("a rejection with a voice-reason lands all three on the decisions row", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await propose(t, SANDBOX);

    // Simulate the client side of the flow: upload completes, then the
    // `voice.transcribe` action would hand back { transcript, keywords }. The
    // mutation just takes those values and pins them to the audit row.
    const storageId = await t.run(async (ctx) => {
      // convex-test stores blobs by any unique string id; using an arbitrary
      // blob is enough for the schema validator.
      return await ctx.storage.store(new Blob([new Uint8Array([1, 2, 3])]));
    });
    const transcript = "The bank account changed three days ago.";
    const keywords = extractKeywords(transcript);

    await t.mutation(api.proposals.demoDecide, {
      proposalId,
      decision: "reject",
      reason: "bank-change",
      voiceTranscript: transcript,
      voiceAudioId: storageId,
      voiceKeywords: keywords,
    });

    const decision = await t.run(async (ctx) =>
      (await ctx.db
        .query("decisions")
        .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
        .first()),
    );
    expect(decision?.voiceTranscript).toBe(transcript);
    expect(decision?.voiceAudioId).toBe(storageId);
    expect(decision?.voiceKeywords).toEqual(keywords);

    // And the trust ledger sees the same keywords, so the next decision can
    // compare against them.
    const signals = await t.run(async (ctx) =>
      ctx.db
        .query("trustSignals")
        .withIndex("by_org_tool", (q) => q.eq("orgId", SANDBOX).eq("tool", TOOL))
        .collect(),
    );
    expect(signals).toHaveLength(1);
    expect(signals[0].voiceKeywords).toEqual(keywords);
  });

  test("a text-only rejection still records — the feature is additive", async () => {
    const t = convexTest(schema, modules);
    const { proposalId } = await propose(t, SANDBOX);

    // No voice fields at all — the fail-open path every deployment gets when
    // ASSEMBLYAI_API_KEY isn't set, or when the reviewer just didn't record.
    await t.mutation(api.proposals.demoDecide, {
      proposalId,
      decision: "reject",
      reason: "wrong vendor",
    });

    const decision = await t.run(async (ctx) =>
      (await ctx.db
        .query("decisions")
        .withIndex("by_proposal", (q) => q.eq("proposalId", proposalId))
        .first()),
    );
    expect(decision?.decision).toBe("reject");
    expect(decision?.reason).toBe("wrong vendor");
    expect(decision?.voiceTranscript).toBeUndefined();
    expect(decision?.voiceAudioId).toBeUndefined();
    expect(decision?.voiceKeywords).toBeUndefined();
  });
});

describe("learned policy — keyword overlap boosts the rule", () => {
  async function rejectWithVoice(
    t: ReturnType<typeof convexTest>,
    orgId: string,
    transcript: string | undefined,
  ) {
    const { proposalId } = await propose(t, orgId);
    const keywords = transcript ? extractKeywords(transcript) : undefined;
    await t.mutation(api.proposals.demoDecide, {
      proposalId,
      decision: "reject",
      voiceTranscript: transcript,
      voiceKeywords: keywords,
    });
  }

  test("two rejections whose voice-reasons overlap make the rule name the shared words", async () => {
    const t = convexTest(schema, modules);
    await rejectWithVoice(t, SANDBOX, "The bank account changed three days ago, wrong.");
    await rejectWithVoice(t, SANDBOX, "Wrong vendor, their bank account just changed.");

    const [rule] = await t.query(api.policies.listByOrg, { sandboxId: SANDBOX });
    expect(rule).toBeTruthy();
    expect(rule.keywordConsensus).toBeDefined();
    // Shared tokens across both transcripts: account, bank, changed, wrong.
    // (`days`, `three`, `vendor`, `ago`, `just` appear in only one of them.)
    expect(rule.keywordConsensus).toEqual(["account", "bank", "changed", "wrong"]);
    expect(rule.rationale).toMatch(/voice-reasons agreed on/i);
    expect(rule.rationale).toMatch(/bank/);
  });

  test("a rule still forms without any voice-reason, just without the consensus", async () => {
    // The headline claim: AssemblyAI off = feature gracefully degrades. The
    // shape signal (tool + affectedCount) alone still learns the rule — the
    // rule just does not carry the semantic boost.
    const t = convexTest(schema, modules);
    await rejectWithVoice(t, SANDBOX, undefined);
    await rejectWithVoice(t, SANDBOX, undefined);

    const [rule] = await t.query(api.policies.listByOrg, { sandboxId: SANDBOX });
    expect(rule).toBeTruthy();
    expect(rule.learnedFrom).toBe(2);
    expect(rule.keywordConsensus).toBeUndefined();
    expect(rule.rationale).not.toMatch(/voice-reasons/i);
  });

  test("when the two voice-reasons share no meaningful words, consensus is empty", async () => {
    // Honesty control: we MUST NOT invent an overlap where none exists. Two
    // unrelated reasons → consensus stays empty, rationale stays base.
    const t = convexTest(schema, modules);
    await rejectWithVoice(t, SANDBOX, "The bank account changed yesterday.");
    await rejectWithVoice(t, SANDBOX, "The urgency language smells wrong.");

    const [rule] = await t.query(api.policies.listByOrg, { sandboxId: SANDBOX });
    expect(rule.keywordConsensus).toBeUndefined();
    expect(rule.rationale).not.toMatch(/voice-reasons/i);
  });
});
