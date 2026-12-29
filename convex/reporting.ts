import { v } from "convex/values";
import { query } from "./_generated/server";
import { env } from "./lib/env";

/**
 * Where the browser should send error reports.
 *
 * The DSN is NOT compiled into the frontend bundle. The page asks the backend
 * for it at startup, so:
 *
 *  - rotating the DSN is `npx convex env set SENTRY_DSN`, not a rebuild + redeploy;
 *  - a fork of this repo with no Sentry project gets `null` and simply never
 *    loads Sentry, instead of shipping a dead integration that errors;
 *  - the key never sits in git.
 *
 * A DSN is public by design — it is a write-only ingestion address, it cannot
 * read anything out of Sentry — so serving it to any visitor is safe. This is
 * the one "secret" in Interlock that is deliberately not secret.
 */
export const address = query({
  args: {},
  returns: v.object({ dsn: v.union(v.string(), v.null()) }),
  handler: async () => {
    const dsn = env("SENTRY_DSN");
    // Treat an empty or placeholder value as "not configured" so a half-set
    // environment variable can never put the browser into a broken state.
    if (!dsn || !dsn.startsWith("https://")) return { dsn: null };
    return { dsn };
  },
});
