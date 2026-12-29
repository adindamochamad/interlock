import { query } from "./_generated/server";
import { scoreAll } from "./lib/score";

/**
 * The gate, scored against the trap set whose answers were committed first.
 *
 * This is a pure computation over checked-in data, so it is a query rather
 * than a stored table: a reviewer can read `lib/trapSet.ts`, read
 * `lib/verdict.ts`, and get exactly the number the page shows. Nothing about
 * it is fetched, cached, or hand-written into the UI — including the two cases
 * Interlock gets wrong, which are listed because a benchmark that reports only
 * its wins is an advertisement.
 */
export const score = query({
  args: {},
  handler: async () => scoreAll(),
});
