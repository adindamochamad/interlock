import { defineApp } from "convex/server";
import { v } from "convex/values";
import treg from "@listeningkit/treg/convex.config";
import staticHosting from "@convex-dev/static-hosting/convex.config";
import rateLimiter from "@convex-dev/rate-limiter/convex.config.js";

// The secrets this backend may read. Values live only in the Convex deployment
// (`npx convex env set`), never in this repository. Every key is optional so a
// fresh clone still deploys and runs: a feature without its key says it is off
// rather than crashing, which is what lets a reviewer run this themselves.
const app = defineApp({
  // Interlock has no HTTP routes of its own today. If it gets any they live
  // under /api, so that the site itself can own the root address.
  httpPrefix: "/api",
  env: {
    /** Governed external execution under a spend ceiling (Treg). */
    TREG_TOKEN: v.optional(v.string()),
    /** The live agent's model (Anthropic Claude, via Mastra). */
    ANTHROPIC_API_KEY: v.optional(v.string()),
    /** AuthKit client id (WorkOS). Public by design, not a secret. */
    WORKOS_CLIENT_ID: v.optional(v.string()),
    /**
     * Where error reports and agent-run traces go (Sentry). A DSN is public by
     * design — it is write-only ingestion — but it is served to the browser by
     * `reporting.address` rather than baked into the bundle, so rotating it is
     * a deployment change and not a rebuild.
     */
    SENTRY_DSN: v.optional(v.string()),
    /**
     * Firecrawl scrapes the public payment-fraud guidance that SOURCES the
     * gate's rule (convex/firecrawl.ts). A real server-side secret, read only in
     * the refresh action; never bundled. With no key the Proof panel says the
     * rule is unsourced rather than inventing a citation.
     */
    FIRECRAWL_API_KEY: v.optional(v.string()),
    /**
     * AssemblyAI transcribes a reviewer's optional voice-reason when they
     * reject a proposal, so the audit trail carries the words the human
     * actually said. Read only inside the `voice.transcribe` action; never
     * bundled. With no key the reviewer UI says "voice transcription not
     * configured" and the text-only rejection path still works — same fail-open
     * pattern as FIRECRAWL_API_KEY and SENTRY_DSN.
     */
    ASSEMBLYAI_API_KEY: v.optional(v.string()),
  },
});

// Convex serves the built site at https://<deployment>.convex.site, so the
// pages and the backend are one deployment with no third-party web host.
app.use(staticHosting, { httpPrefix: "/" });

// Register the official treg.to Convex component. Components are isolated from
// the app's environment, so the deployment's TREG_TOKEN must be bound into the
// component here. It exposes spend-capped tool execution + an audit ledger.
app.use(treg, { env: { TREG_TOKEN: app.env.TREG_TOKEN } });

// The public "Run LIVE agent" button spends real Anthropic money, so it has
// always been capped. The cap used to be a `rateLimits` table and a windowing
// loop written here — correct, but a reimplementation of a problem Convex has
// already solved properly. The official component does it transactionally
// (a limit consumed inside a mutation that later fails is rolled back, which
// the hand-rolled version got wrong), stores state that does not grow with
// request count, and fails closed.
app.use(rateLimiter);

export default app;
