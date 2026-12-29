/**
 * The only file that imports the Sentry SDK.
 *
 * It exists so `reporting.ts` can `await import("./sentry")` and Vite can keep
 * the whole SDK in its own chunk: a visitor who never gets a DSN never
 * downloads it, and the first paint never waits on telemetry.
 */
export {
  init,
  captureException,
  captureMessage,
  getTraceData,
  browserTracingIntegration,
  breadcrumbsIntegration,
  startSpan,
} from "@sentry/react";
