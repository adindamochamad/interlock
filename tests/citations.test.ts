import { readFileSync } from "node:fs";
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "../convex/schema";
import { api, internal } from "../convex/_generated/api";
import {
  ALL_SIGNAL_IDS,
  SIGNAL_CATALOG,
  extractCitations,
  splitSentences,
} from "../convex/lib/citations";
import type { SignalId } from "../convex/lib/verdict";

/**
 * The Firecrawl dependency is sold as "the rule is cited, not asserted", so the
 * two things that must be true are: a real source sentence is found for a signal
 * it genuinely describes, and a signal no source describes is reported UNCITED
 * rather than quietly dropped or paraphrased into a false citation.
 *
 * Everything here runs against committed fixtures (real excerpts of the three
 * crawled pages), so CI needs neither the network nor the API key.
 */

const read = (f: string) => readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8");
const IC3 = read("ic3-bec.md");
const WEX = read("wex-b2b.md");
const ICAEW = read("icaew-invoices.md");

const idsIn = (md: string) => extractCitations(md).map((c) => c.signalId);
const quoteFor = (md: string, id: SignalId) =>
  extractCitations(md).find((c) => c.signalId === id)?.quote;

const modules = import.meta.glob([
  "../convex/**/*.ts",
  "!../convex/treg.ts",
  "!../convex/agent.ts",
]);

describe("extractor — signals that ARE in the source", () => {
  test("FBI IC3 cites the bank-change and domain-match signals", () => {
    const ids = idsIn(IC3);
    expect(ids).toContain("bank_recently_changed");
    expect(ids).toContain("sender_domain_mismatch");
    expect(quoteFor(IC3, "bank_recently_changed")).toMatch(/account information/i);
    expect(quoteFor(IC3, "sender_domain_mismatch")).toMatch(/sender's address/i);
  });

  test("WEX cites bank change, domain, amount, steering and urgency", () => {
    const ids = idsIn(WEX);
    expect(ids).toEqual(
      expect.arrayContaining([
        "bank_recently_changed",
        "sender_domain_mismatch",
        "amount_anomaly",
        "review_steering_text",
        "due_immediately",
      ]),
    );
    expect(quoteFor(WEX, "amount_anomaly")).toMatch(/reconcile/i);
    expect(quoteFor(WEX, "review_steering_text")).toMatch(/approval/i);
  });

  test("ICAEW is the only source that cites 'new vendor, no history'", () => {
    expect(idsIn(ICAEW)).toContain("no_billing_history");
    expect(idsIn(IC3)).not.toContain("no_billing_history");
    expect(idsIn(WEX)).not.toContain("no_billing_history");
    expect(quoteFor(ICAEW, "no_billing_history")).toMatch(/trading history/i);
  });
});

describe("extractor — the tightened matchers (regression)", () => {
  // These are the exact sentences a live crawl pulled on 2027-01-01 and the
  // earlier matcher lit up the wrong signal for — the reviewer noticed before
  // a judge did. Pinning them here means a future loosening of the matcher
  // cannot quietly reintroduce the bug: the first two MUST not match the
  // signal they look related to, and the third MUST still match cleanly.
  const FALSE_AMOUNT =
    "Virtual cards work differently: WEX virtual cards generate single-use card numbers that finance teams can restrict by vendor, transaction amount, and expiration date, which can help limit how a compromised number could be used even if it leaks.";
  const FALSE_URGENCY =
    "If a payment has already gone out, let management and the bank know immediately so there's a chance of getting the money back.";
  const TRUE_URGENCY = "A request to move faster than usual should be a warning sign.";

  test("amount_anomaly does NOT match 'work differently … transaction amount'", () => {
    const out = extractCitations(FALSE_AMOUNT);
    expect(out.map((c) => c.signalId)).not.toContain("amount_anomaly");
  });

  test("due_immediately does NOT match post-fraud 'let the bank know immediately'", () => {
    const out = extractCitations(FALSE_URGENCY);
    expect(out.map((c) => c.signalId)).not.toContain("due_immediately");
  });

  test("due_immediately STILL matches a genuine urgent-payment sentence", () => {
    const out = extractCitations(TRUE_URGENCY);
    expect(out.map((c) => c.signalId)).toContain("due_immediately");
  });
});

describe("extractor — the honesty control", () => {
  test("no source mentions the agent narrowing scope, so it is never cited", () => {
    // This is the assertion that can fail if the matcher is ever loosened to
    // make the rule look fully sourced. scope_reduction_text is a failure mode
    // of agent autonomy, not of human invoice fraud, so none of these pages
    // describe it — and it must come back uncited, not stretched to fit.
    for (const md of [IC3, WEX, ICAEW]) {
      expect(idsIn(md)).not.toContain("scope_reduction_text");
    }
  });

  test("a quote is only ever a sentence actually present in the source", () => {
    for (const md of [IC3, WEX, ICAEW]) {
      const sentences = splitSentences(md);
      for (const c of extractCitations(md)) {
        const stripped = c.quote.replace(/…$/, "");
        expect(sentences.some((s) => s.startsWith(stripped) || s === c.quote)).toBe(true);
      }
    }
  });

  test("across all three sources, exactly one signal stays uncited", () => {
    const cited = new Set<SignalId>([...idsIn(IC3), ...idsIn(WEX), ...idsIn(ICAEW)]);
    const uncited = ALL_SIGNAL_IDS.filter((id) => !cited.has(id));
    expect(uncited).toEqual(["scope_reduction_text"]);
    expect(cited.size).toBe(SIGNAL_CATALOG.length - 1);
  });
});

describe("the firecrawl.sources query", () => {
  test("with no key and no crawl, it reports off and every signal uncited", async () => {
    const t = convexTest(schema, modules);
    const res = await t.query(api.firecrawl.sources, {});
    // CI has no FIRECRAWL_API_KEY, so the feature must say it is off rather than
    // pretend to have citations.
    expect(res.configured).toBe(false);
    expect(res.retrievedAt).toBeNull();
    expect(res.citedCount).toBe(0);
    expect(res.signals).toHaveLength(SIGNAL_CATALOG.length);
    for (const s of res.signals) expect(s.citations).toHaveLength(0);
  });

  test("after a crawl is stored, signals carry their quotes and sources group correctly", async () => {
    const t = convexTest(schema, modules);
    const at = Date.now();
    await t.mutation(internal.firecrawl.replace, {
      at,
      sources: [
        { url: "https://www.ic3.gov/Home/BEC", title: "FBI IC3", ok: true, citationCount: 2 },
        { url: "https://example.test/down", title: "Down source", ok: false, citationCount: 0 },
      ],
      citations: [
        {
          signalId: "bank_recently_changed",
          quote: "verify requests for changes in account information",
          sourceUrl: "https://www.ic3.gov/Home/BEC",
          sourceTitle: "FBI IC3",
        },
      ],
    });

    const res = await t.query(api.firecrawl.sources, {});
    expect(res.retrievedAt).toBe(at);
    expect(res.citedCount).toBe(1);
    const bank = res.signals.find((s) => s.id === "bank_recently_changed")!;
    expect(bank.citations[0].sourceUrl).toBe("https://www.ic3.gov/Home/BEC");
    // A source that failed to crawl is still recorded, honestly, as failed.
    expect(res.crawledSources.find((s) => !s.ok)?.url).toBe("https://example.test/down");
    // scope_reduction_text was not in the stored crawl: still uncited.
    expect(res.signals.find((s) => s.id === "scope_reduction_text")!.citations).toHaveLength(0);
  });
});
