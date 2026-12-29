import type { ConvexReactClient } from "convex/react";
import { api } from "../../convex/_generated/api";
import { scrubBreadcrumb, scrubEvent } from "./scrub";

/**
 * Error reporting and tracing for the browser (Sentry).
 *
 * The page does not know where reports go until the backend tells it
 * (`convex/reporting.ts`), so nothing is bundled with a DSN in it and a fork
 * with no Sentry project simply never loads the SDK. Until the backend answers
 * — and forever, if `SENTRY_DSN` is unset — `report()` is a no-op and
 * `traceHeader()` returns undefined, which the Convex action treats as "start
 * a new trace".
 *
 * Why an approval gate needs this at all: Interlock's whole claim is that a
 * human sees the dangerous action *before* it runs. If the page that is
 * supposed to show them that proposal throws on a browser we do not own, the
 * gate has failed open in the only way that matters, and nobody here would
 * ever know. That is the failure Sentry is carrying.
 */

type SentryModule = typeof import("./sentry");

let sentry: SentryModule | null = null;
let starting = false;

declare global {
  interface Window {
    /**
     * Sends one deliberate error and resolves true if Sentry accepted it.
     * Open the console on the live site and run `__interlockTestReport()` —
     * that is the proof the integration works, instead of a claim that it does.
     */
    __interlockTestReport?: () => Promise<boolean>;
  }
}

const TEST_MESSAGE = "Interlock test error (sent on purpose)";

/** Ask the backend where reports go and, if it says, load and start Sentry. */
export function startReporting(convex: ConvexReactClient): void {
  if (starting) return;
  starting = true;

  window.__interlockTestReport = async () => {
    if (!sentry) return false;
    const id = sentry.captureMessage(TEST_MESSAGE, "error");
    return Boolean(id);
  };

  void (async () => {
    try {
      const { dsn } = await convex.query(api.reporting.address, {});
      if (!dsn) return;
      const loaded = await import("./sentry");
      loaded.init({
        dsn,
        environment: import.meta.env.DEV ? "local" : window.location.hostname,
        // Tracing is on so an agent run started here can be stitched to the
        // Convex action that executes it (see traceHeader below). Sample every
        // trace: this is a demo app whose traffic is a handful of judges, and
        // a missing trace during review is worse than the quota.
        tracesSampleRate: 1,
        integrations: (defaults) => [
          // Console and session tracking can carry the proposal text; dom
          // breadcrumbs carry vendor names and amounts.
          ...defaults.filter(
            (one) => !["Console", "Breadcrumbs", "BrowserSession"].includes(one.name),
          ),
          loaded.breadcrumbsIntegration({ dom: false }),
        ],
        beforeSend: (event) =>
          scrubEvent(event as unknown as Record<string, unknown>) as unknown as typeof event,
        beforeBreadcrumb: (crumb) =>
          scrubBreadcrumb(crumb as unknown as Record<string, unknown>) as unknown as
            | typeof crumb
            | null,
      });
      sentry = loaded;
    } catch {
      // A broken reporter must never break the gate it is reporting on.
    }
  })();
}

/** Report a handled error. Silent when Sentry is not configured. */
export function report(err: unknown, context?: Record<string, unknown>): void {
  if (!sentry) return;
  try {
    sentry.captureException(err, context ? { extra: context } : undefined);
  } catch {
    /* ignore */
  }
}

/**
 * The `sentry-trace` header for the current page, handed to the Convex action
 * that runs the agent so both halves land in one Sentry trace. Returns
 * undefined when Sentry is off, and the action then starts its own trace.
 */
export function traceHeader(): string | undefined {
  if (!sentry) return undefined;
  try {
    return sentry.getTraceData()["sentry-trace"];
  } catch {
    return undefined;
  }
}
