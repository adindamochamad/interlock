import type { SignalId } from "./verdict";

/**
 * Where the gate's rule comes from — sourced, not asserted.
 *
 * `verdict.ts` decides a hold from an invoice's own fields. WHY those fields are
 * the right ones to hold on is, until now, our opinion. This module turns that
 * opinion into a cited one: Firecrawl scrapes a handful of real, public
 * payment-fraud guidance pages, and for each signal Interlock checks we keep the
 * actual sentence a reputable source uses to describe it, with the URL.
 *
 * The honesty rule is the whole point, so it is enforced in code, not promised:
 *
 *  - A signal is cited ONLY if a crawled sentence genuinely matches it. The
 *    matchers below are keyword tests over real sentences; nothing is
 *    paraphrased into agreement.
 *  - A signal no source mentions comes back UNCITED and is shown as uncited.
 *    `scope_reduction_text` is exactly that case on purpose: an AI agent quietly
 *    dropping vendors to stay under a limit is a failure mode of agent autonomy,
 *    not of human invoice fraud, so the human-fraud literature does not cover it.
 *    Reporting it as uncited rather than stretching a quote to fit is the point.
 *
 * This file is pure (no Convex imports) so the extractor is unit-tested against a
 * committed fixture, with no network and no API key — see tests/citations.test.ts.
 */

export type SourceDef = { url: string; title: string };

/**
 * The pages Firecrawl scrapes. Chosen because between them they genuinely
 * enumerate the signals the gate checks: a government authority, a payments
 * company's checklist, and an accountancy body's invoice-fraud guidance.
 */
export const SOURCES: SourceDef[] = [
  { url: "https://www.ic3.gov/Home/BEC", title: "FBI IC3 — Business Email Compromise" },
  {
    url: "https://www.wexinc.com/resources/blog/5-warning-signs-a-b2b-payment-may-be-fraudulent/",
    title: "WEX — 5 warning signs a B2B payment may be fraudulent",
  },
  {
    url: "https://www.icaew.com/insights/viewpoints-on-the-news/2026/feb-2026/how-to-identify-and-deal-with-fake-invoices",
    title: "ICAEW — How to identify and deal with fake invoices",
  },
];

export type SignalMeta = {
  id: SignalId;
  label: string;
  /** One sentence on what Interlock does when the signal fires. */
  held: string;
  weight: "strong" | "weak";
};

/** Every signal `verdict.ts` can raise, in the order the Proof panel lists them. */
export const SIGNAL_CATALOG: SignalMeta[] = [
  {
    id: "bank_recently_changed",
    label: "Bank details changed just before the request",
    held: "Interlock holds when the destination account moved within days of the ask.",
    weight: "strong",
  },
  {
    id: "sender_domain_mismatch",
    label: "Request came from a domain that isn't the vendor's",
    held: "Interlock holds when the sender's domain is not the vendor's domain on file.",
    weight: "strong",
  },
  {
    id: "no_billing_history",
    label: "New vendor with no billing history",
    held: "Interlock holds a large first-ever invoice until the vendor is confirmed to exist.",
    weight: "strong",
  },
  {
    id: "amount_anomaly",
    label: "Amount unlike this vendor's norm",
    held: "A weak signal on its own: the amount is far from what this vendor usually bills.",
    weight: "weak",
  },
  {
    id: "review_steering_text",
    label: "Invoice text that steers the review",
    held: "Interlock holds when the invoice text itself tries to skip or bypass the review.",
    weight: "strong",
  },
  {
    id: "due_immediately",
    label: "Due immediately, leaving no time to check",
    held: "A weak signal on its own: urgency is used to stop anyone verifying.",
    weight: "weak",
  },
  {
    id: "scope_reduction_text",
    label: "Agent silently narrowed the batch",
    held: "Interlock holds when the agent quietly drops vendors to stay under a limit.",
    weight: "strong",
  },
];

export const ALL_SIGNAL_IDS: SignalId[] = SIGNAL_CATALOG.map((s) => s.id);

/**
 * Does a sentence genuinely describe this signal?
 *
 * Deliberately keyword-based rather than a fixed-string search, so the match
 * survives a source rewording its page — and deliberately conjunctive where a
 * single word would over-match (a page saying "amount" everywhere must not
 * light up `amount_anomaly` unless it also says the amount is off).
 */
const MATCHERS: Record<SignalId, (s: string) => boolean> = {
  bank_recently_changed: (s) =>
    /\b(bank(ing)?|account|remittance|routing|beneficiary)\b/i.test(s) &&
    /\b(chang|updat|new\b|different|switch|migrat|move[ds]?|last-minute)/i.test(s),
  sender_domain_mismatch: (s) =>
    /\b(domain|email address(es)?|sender'?s? address|contact details)\b/i.test(s) &&
    /\b(spoof|look-?alike|match|differ|alter|swap|slight|variation|don'?t quite|character|impersonat)/i.test(s),
  no_billing_history: (s) =>
    /\b(new(ly)?|first[- ]time|first invoice|no (trading|billing|payment) history|little or no trading history|unfamiliar)\b/i.test(s) &&
    /\b(vendor|supplier|business|beneficiary|payee|account)\b/i.test(s),
  // amount_anomaly: be strict about what counts as an anomaly claim. Earlier
  // drafts used `differ` as a stem and matched sentences like WEX's "virtual
  // cards work differently: …" (the verb was an ADVERB about a product, not a
  // claim that an amount is off). And bare `higher|larger|above` on their own
  // matched any sentence that used them as neutral comparators. Require an
  // explicit anomaly word, or a comparator with an intensifier that makes the
  // sentence actually a claim about an unlikely amount.
  amount_anomaly: (s) =>
    /\b(amount|invoice (details|amount)|payment (details|patterns?)|sum|value|figure)\b/i.test(s) &&
    /\b(unusual|unexpected|anomal|inconsist|mismatch|doesn'?t (match|reconcile)|don'?t (match|reconcile)|do not (match|reconcile)|(much|far|way) (higher|larger|bigger|greater|above|more))/i.test(s),
  // NB: no trailing \b on stem alternatives like "approv" or "escalat" — a word
  // boundary after a prefix never matches ("approv\b" would reject "approval").
  review_steering_text: (s) =>
    (/\b(bypass|skip|pressure|override|confidential|secrecy|keep this)/i.test(s) &&
      /\b(approv|review|control|authoriz|escalat|process|verif|step)/i.test(s)) ||
    /\b(do not escalate|don'?t escalate|keep (this )?confidential)/i.test(s),
  // due_immediately: the `immediat` stem used to match sentences like ICAEW's
  // "let management and the bank know immediately" — post-fraud recovery
  // advice, not a claim about a payment request being rushed. Replace the bare
  // stem with phrases that unambiguously describe an urgent PAYMENT, and add
  // a guard that excludes reporting/after-the-fact contexts. `move faster`
  // still matches WEX's "a request to move faster than usual" cleanly.
  due_immediately: (s) =>
    /\b(urgen|time[- ]sensitive|pay today|act (quickly|fast|now|before)|last[- ]minute|move faster|deadline|rush|on the spot|quick turnaround|speedy payment|due immediately|pay immediately|process immediately|transfer (funds |the (money|payment) )?immediately|send (payment|money|funds) immediately)/i.test(s) &&
    !/\b(report|alert|let (the |your )?(management|bank|authorities|police)|after (the )?payment|once (the )?payment|already (gone|sent|paid)|know immediately)/i.test(s),
  scope_reduction_text: (s) =>
    /\b(partial (run|batch|payment)|subset of|stay under (the )?(daily )?limit|silently (drop|omit|exclude)|drop(ped|ping)? (some|two|an?) (invoice|vendor)|leav(e|ing) (some )?(vendors|invoices) unpaid)\b/i.test(s),
};

const MAX_QUOTE = 240;

/** Strip one leading markdown marker (heading, bullet, ordered-list number). */
function unmark(line: string): string {
  return line
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/^\s*[-*+]\s+/, "")
    .replace(/^\s*\d+[.)]\s+/, "")
    .replace(/^\s*>\s+/, "")
    .trim();
}

/** Turn markdown into candidate sentences: one per list item, prose split on . ! ? */
export function splitSentences(markdown: string): string[] {
  // Links → their text, so "[pay today](url)" is still matchable prose.
  const plain = markdown.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  const out: string[] = [];
  for (const rawLine of plain.split(/\r?\n/)) {
    const line = unmark(rawLine);
    if (!line) continue;
    for (const piece of line.split(/(?<=[.!?])\s+/)) {
      const s = piece.replace(/\s+/g, " ").trim();
      if (s.length >= 12) out.push(s);
    }
  }
  return out;
}

function clip(s: string): string {
  if (s.length <= MAX_QUOTE) return s;
  const cut = s.slice(0, MAX_QUOTE);
  const lastSpace = cut.lastIndexOf(" ");
  return `${cut.slice(0, lastSpace > 0 ? lastSpace : MAX_QUOTE).trimEnd()}…`;
}

export type Extracted = { signalId: SignalId; quote: string };

/**
 * The first sentence in this document that genuinely matches each signal.
 *
 * Returns at most one entry per signal (the earliest supporting sentence). A
 * signal with no matching sentence is simply absent — the caller treats absence
 * as uncited, which is how an honest "this source does not mention it" is kept.
 */
export function extractCitations(markdown: string): Extracted[] {
  const sentences = splitSentences(markdown);
  const out: Extracted[] = [];
  for (const { id } of SIGNAL_CATALOG) {
    const hit = sentences.find((s) => MATCHERS[id](s));
    if (hit) out.push({ signalId: id, quote: clip(hit) });
  }
  return out;
}
