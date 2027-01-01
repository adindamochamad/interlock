/**
 * Deterministic keyword extraction from a reviewer's voice-reason transcript.
 *
 * The trust ledger already learns from the SHAPE of a decision (tool +
 * affectedCount); the voice transcript lets the ledger also learn from the
 * REASON. For that to be useful the extraction must be deterministic — two
 * rejections "bank account changed" and "The bank account changed." must yield
 * the same keyword set, otherwise the overlap check is noise.
 *
 * Kept as a pure module (no Convex imports) so tests can feed any string and
 * inspect the output without a deployment. The extractor is intentionally
 * simple: lowercase, strip punctuation, drop stopwords, keep tokens of length
 * >= 4, deduplicate, and return them sorted. Sort is what makes the output
 * order-independent: "changed bank" and "bank changed" produce the same set.
 *
 * What counts as useful overlap is defined in `sharedKeywords`: the
 * case-insensitive intersection of two keyword sets. Trust-ledger consumers
 * use it to turn "rejected twice for roughly the same reason" into a stronger
 * learned rule.
 */

/** Common English function words. A token in this list is never a keyword. */
const STOPWORDS = new Set<string>([
  "about",
  "above",
  "after",
  "again",
  "against",
  "also",
  "been",
  "before",
  "being",
  "below",
  "between",
  "both",
  "cannot",
  "could",
  "does",
  "doing",
  "down",
  "during",
  "each",
  "from",
  "further",
  "have",
  "having",
  "here",
  "into",
  "itself",
  "just",
  "more",
  "most",
  "myself",
  "only",
  "other",
  "ours",
  "ourselves",
  "over",
  "same",
  "should",
  "some",
  "such",
  "than",
  "that",
  "their",
  "theirs",
  "them",
  "themselves",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "through",
  "under",
  "until",
  "very",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "with",
  "would",
  "your",
  "yours",
  "yourself",
  "yourselves",
]);

/**
 * Split a transcript into the tokens that will be considered as candidate
 * keywords. Everything the extractor does starts from this list.
 *
 * - Lowercased so "Bank" and "bank" collapse.
 * - Non-letter characters become separators, so "changed." and "changed" are
 *   one token. (Digits are dropped on purpose: a dollar figure is not the kind
 *   of reason two reviewers share.)
 * - Length >= 4 keeps "bank", "wrong", drops "is", "a", "to".
 */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z]+/g)
    .filter((w) => w.length >= 4);
}

/**
 * Turn a transcript into a stable, deduplicated set of keyword tokens.
 *
 * Determinism is the contract: feeding the same transcript twice returns an
 * identical array, which is what makes the overlap signal trustworthy when two
 * rejections are compared.
 */
export function extractKeywords(transcript: string | undefined | null): string[] {
  if (!transcript) return [];
  const seen = new Set<string>();
  for (const token of tokenize(transcript)) {
    if (STOPWORDS.has(token)) continue;
    seen.add(token);
  }
  return [...seen].sort();
}

/**
 * Intersection of two keyword sets, returned sorted. Used by the trust ledger
 * to decide when two rejections "said roughly the same thing" and should
 * produce a more confident learned rule.
 */
export function sharedKeywords(a: string[], b: string[]): string[] {
  const set = new Set(a);
  const out: string[] = [];
  for (const w of b) if (set.has(w)) out.push(w);
  return [...new Set(out)].sort();
}
