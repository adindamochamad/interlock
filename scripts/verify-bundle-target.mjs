#!/usr/bin/env node
/**
 * Refuse to publish a bundle that talks to the wrong Convex deployment.
 *
 * This exists because of a real incident, not a hypothetical one. Probing a
 * feature with `npx convex dev --once` REWRITES `.env.local`, pointing
 * `VITE_CONVEX_URL` at the dev deployment. Every `npm run build` after that
 * bakes the dev URL into the bundle, and publishing it leaves the production
 * site serving a frontend whose data plane is dev: the pages render, the demo
 * works, nothing errors — and a backend fix pushed with `convex deploy` has no
 * effect on what a visitor sees, because the visitor is not on that backend.
 * It cost an hour of debugging a fix that was already correct.
 *
 * The check deliberately reads the BUILT ARTEFACT rather than the environment.
 * Checking `.env.local` would be circular: that file is the thing that gets
 * corrupted. Only the bundle is evidence of what was actually compiled in.
 *
 * The expected deployment is written here rather than read from the env for
 * the same reason. It is public information (it is the live URL in the README).
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const PROD = "harmless-goat-127";

/**
 * Names that appear in the bundle without being a target.
 *
 * `happy-otter-123` is the placeholder inside the Convex SDK's own error text
 * ("requires a URL like 'https://happy-otter-123.convex.cloud'"), so it is
 * present in every build and means nothing. It is listed rather than filtered
 * by a loose pattern, so a genuine deployment that happens to look like an
 * example still fails the check.
 */
const BENIGN = new Set(["happy-otter-123"]);
const DIST = new URL("../dist/assets/", import.meta.url).pathname;

const bundles = readdirSync(DIST).filter((f) => f.endsWith(".js"));
if (bundles.length === 0) {
  console.error("verify-bundle-target: no JS in dist/assets — run the build first.");
  process.exit(1);
}

const source = bundles.map((f) => readFileSync(join(DIST, f), "utf8")).join("\n");
const found = [...new Set([...source.matchAll(/https:\/\/([a-z]+-[a-z]+-\d+)\.convex\.(cloud|site)/g)]
  .map((m) => m[1]))];

const wrong = found.filter((d) => d !== PROD && !BENIGN.has(d));

if (!found.includes(PROD) || wrong.length > 0) {
  console.error(
    `verify-bundle-target: FAIL\n` +
      `  expected the bundle to target ${PROD} and nothing else\n` +
      `  deployments found in dist: ${found.length ? found.join(", ") : "(none)"}\n` +
      (wrong.length ? `  wrong target(s): ${wrong.join(", ")}\n` : "") +
      `\n  Most likely cause: a 'convex dev' run rewrote .env.local.\n` +
      `  Fix VITE_CONVEX_URL / VITE_CONVEX_SITE_URL to ${PROD}, rebuild, retry.`,
  );
  process.exit(1);
}

console.log(`verify-bundle-target: ok — dist targets ${PROD} only`);
