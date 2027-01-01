import { v } from "convex/values";
import { internalAction, internalMutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { env } from "./lib/env";
import { SIGNAL_CATALOG, SOURCES, extractCitations } from "./lib/citations";

/**
 * Firecrawl, as the thing that SOURCES the gate's rule.
 *
 * `verdict.ts` decides a hold from an invoice's fields. This module makes the
 * choice of fields a cited one: it scrapes real, public payment-fraud guidance
 * and keeps, per signal, the actual sentence a reputable source uses — with the
 * URL and retrieval time (`convex/lib/citations.ts` does the honest extraction).
 *
 * Two deliberate shapes:
 *   - The crawl is a CLI/scheduled action, never a per-visitor call. Crawling on
 *     page load would be slow and would burn the key while a judge watches, so
 *     results are cached in the `citations` table and the UI reads only that.
 *   - With no key the action refuses loudly and the query reports `configured:
 *     false`, so the panel says the rule is unsourced rather than faking a quote.
 *
 * Runs in Convex's default runtime (not "use node"): the only external call is a
 * single fetch, which that runtime supports.
 */

const SCRAPE_ENDPOINT = "https://api.firecrawl.dev/v2/scrape";

type SourceResult = { url: string; title: string; ok: boolean; citationCount: number };
type Citation = { signalId: string; quote: string; sourceUrl: string; sourceTitle: string };

/**
 * Scrape every source, extract the citations, and replace the cache.
 *
 * Internal on purpose: it spends the key, so it is reachable only from the CLI
 * (`npx convex run firecrawl:refresh`), the dashboard, or the scheduler — never
 * from a browser.
 */
export const refresh = internalAction({
  args: {},
  handler: async (ctx) => {
    const key = env("FIRECRAWL_API_KEY");
    if (!key) {
      throw new Error(
        "FIRECRAWL_API_KEY is not set on this deployment. Set it with " +
          "`npx convex env set FIRECRAWL_API_KEY` (dev) and " +
          "`npx convex env set --prod FIRECRAWL_API_KEY` (prod), then re-run.",
      );
    }

    const citations: Citation[] = [];
    const sources: SourceResult[] = [];

    for (const src of SOURCES) {
      try {
        const res = await fetch(SCRAPE_ENDPOINT, {
          method: "POST",
          headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
          body: JSON.stringify({ url: src.url, formats: ["markdown"], onlyMainContent: true }),
        });
        if (!res.ok) {
          sources.push({ url: src.url, title: src.title, ok: false, citationCount: 0 });
          continue;
        }
        const json = (await res.json()) as {
          data?: { markdown?: string; metadata?: { title?: string } };
        };
        const markdown = json.data?.markdown ?? "";
        const title = json.data?.metadata?.title?.trim() || src.title;
        const found = extractCitations(markdown);
        for (const f of found) {
          citations.push({ ...f, sourceUrl: src.url, sourceTitle: title });
        }
        sources.push({ url: src.url, title, ok: true, citationCount: found.length });
      } catch {
        // A single source going dark must not fail the whole refresh — it is
        // recorded as a failed source, which the UI shows honestly.
        sources.push({ url: src.url, title: src.title, ok: false, citationCount: 0 });
      }
    }

    await ctx.runMutation(internal.firecrawl.replace, { at: Date.now(), citations, sources });
    return { crawled: sources.length, citations: citations.length, sources };
  },
});

/** Replace the cache atomically: a refresh is a full snapshot, not a merge. */
export const replace = internalMutation({
  args: {
    at: v.number(),
    citations: v.array(
      v.object({
        signalId: v.string(),
        quote: v.string(),
        sourceUrl: v.string(),
        sourceTitle: v.string(),
      }),
    ),
    sources: v.array(
      v.object({
        url: v.string(),
        title: v.string(),
        ok: v.boolean(),
        citationCount: v.number(),
      }),
    ),
  },
  handler: async (ctx, { at, citations, sources }) => {
    for (const row of await ctx.db.query("citations").collect()) await ctx.db.delete(row._id);
    for (const row of await ctx.db.query("crawlRuns").collect()) await ctx.db.delete(row._id);
    for (const c of citations) await ctx.db.insert("citations", { ...c, retrievedAt: at });
    await ctx.db.insert("crawlRuns", { at, sources });
    return null;
  },
});

/**
 * Everything the UI needs to show the rule's provenance, in one reactive read.
 *
 * Every signal in the catalog is returned, each with its citations (empty =
 * uncited). `configured` mirrors reporting.address: it reads whether the key is
 * present so the panel can distinguish "off" from "on but not yet crawled".
 */
export const sources = query({
  args: {},
  handler: async (ctx) => {
    const configured = !!env("FIRECRAWL_API_KEY");
    const rows = await ctx.db.query("citations").collect();
    const run = (await ctx.db.query("crawlRuns").order("desc").take(1))[0] ?? null;

    const byId = new Map<string, { quote: string; sourceUrl: string; sourceTitle: string }[]>();
    for (const r of rows) {
      const list = byId.get(r.signalId) ?? [];
      list.push({ quote: r.quote, sourceUrl: r.sourceUrl, sourceTitle: r.sourceTitle });
      byId.set(r.signalId, list);
    }

    const signals = SIGNAL_CATALOG.map((s) => ({
      id: s.id,
      label: s.label,
      held: s.held,
      weight: s.weight,
      citations: byId.get(s.id) ?? [],
    }));

    return {
      configured,
      retrievedAt: run?.at ?? null,
      crawledSources: run?.sources ?? [],
      signals,
      citedCount: signals.filter((s) => s.citations.length > 0).length,
      totalSignals: signals.length,
    };
  },
});
