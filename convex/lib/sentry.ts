/**
 * Sentry, from inside a Convex action.
 *
 * WHY THIS IS NOT `@sentry/node`
 * ------------------------------
 * A Convex action is a short-lived isolate: there is no process to attach a
 * global client to, no long-lived event loop to flush on exit, and the Node
 * SDK's OpenTelemetry auto-instrumentation has nothing to hook. Calling
 * `Sentry.init()` per invocation and then `flush()` would work but drags a
 * large dependency into every cold start for two calls we can make ourselves.
 *
 * So this file speaks Sentry's documented **envelope** ingestion format over
 * plain `fetch`. The events land in the same Sentry project as the browser's
 * (which does use the official `@sentry/react`), and they carry the browser's
 * trace id when it sends one — so an agent run shows up as part of the visitor
 * session that started it, not as an orphan.
 *
 * Everything here is best-effort and silent on failure: telemetry must never
 * be the reason a gate decision fails.
 */

import { env } from "./env";

type Dsn = { host: string; projectId: string; publicKey: string };

function parseDsn(raw: string | undefined): Dsn | null {
  if (!raw) return null;
  try {
    // https://<publicKey>@<host>/<projectId>
    const u = new URL(raw);
    const projectId = u.pathname.replace(/^\//, "");
    if (!u.username || !projectId) return null;
    return { host: u.host, projectId, publicKey: u.username };
  } catch {
    return null;
  }
}

/** 32 hex chars for a trace id, 16 for a span id. */
function hex(bytes: number): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function newTraceId(): string {
  return hex(16);
}
export function newSpanId(): string {
  return hex(8);
}

/**
 * A browser sends `sentry-trace` as `<traceId>-<spanId>-<sampled>`. Accepting
 * it is what links "the visitor clicked Run LIVE agent" to "the agent run took
 * 19s in a Convex action" inside one Sentry trace.
 */
export function parseSentryTrace(header: string | undefined | null): {
  traceId: string;
  parentSpanId?: string;
} {
  const m = /^([0-9a-f]{32})-([0-9a-f]{16})/i.exec(header ?? "");
  if (!m) return { traceId: newTraceId() };
  return { traceId: m[1].toLowerCase(), parentSpanId: m[2].toLowerCase() };
}

async function send(payload: Record<string, unknown>, type: "event" | "transaction") {
  const dsn = parseDsn(env("SENTRY_DSN"));
  if (!dsn) return; // Sentry not configured: do nothing, say nothing.
  const eventId = hex(16);
  const body =
    JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() }) +
    "\n" +
    JSON.stringify({ type }) +
    "\n" +
    JSON.stringify({ ...payload, event_id: eventId });
  try {
    await fetch(`https://${dsn.host}/api/${dsn.projectId}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=interlock-convex/1.0`,
      },
      body,
    });
  } catch {
    /* telemetry is never allowed to break the gate */
  }
}

const COMMON = {
  platform: "node",
  server_name: "convex-action",
  environment: env("CONVEX_CLOUD_URL")?.includes("harmless-goat") ? "production" : "dev",
  tags: { runtime: "convex-node-action" as const },
};

/**
 * Report a thrown error from inside an action. `where` is the logical step, so
 * Sentry groups "the model call failed" apart from "the summariser failed"
 * rather than lumping every agent fault into one issue.
 */
export async function captureActionError(
  err: unknown,
  where: string,
  extra: Record<string, unknown> = {},
): Promise<void> {
  const e = err as { message?: string; name?: string; stack?: string };
  await send(
    {
      ...COMMON,
      level: "error",
      transaction: where,
      exception: {
        values: [
          {
            type: e?.name ?? "Error",
            value: String(e?.message ?? err).slice(0, 500),
            stacktrace: e?.stack
              ? {
                  frames: String(e.stack)
                    .split("\n")
                    .slice(1, 20)
                    .map((line) => ({ function: line.trim().slice(0, 200) })),
                }
              : undefined,
          },
        ],
      },
      extra,
    },
    "event",
  );
}

export type SpanRecord = { op: string; description: string; startMs: number; endMs: number };

/**
 * Send one agent run as a Sentry transaction with a span per step.
 *
 * This is the part that makes Sentry load-bearing rather than decorative: an
 * approval gate whose own latency is invisible cannot be audited, and Replay
 * already claims to price the gate in seconds. Those seconds are measured
 * here, so the number in the UI and the number in Sentry come from one clock.
 */
export async function captureAgentRunTransaction(args: {
  name: string;
  traceId: string;
  parentSpanId?: string;
  startMs: number;
  endMs: number;
  status: "ok" | "internal_error";
  spans: SpanRecord[];
  data?: Record<string, unknown>;
}): Promise<void> {
  const rootSpanId = newSpanId();
  await send(
    {
      ...COMMON,
      type: "transaction",
      transaction: args.name,
      start_timestamp: args.startMs / 1000,
      timestamp: args.endMs / 1000,
      contexts: {
        trace: {
          trace_id: args.traceId,
          span_id: rootSpanId,
          parent_span_id: args.parentSpanId,
          op: "ai.agent.run",
          status: args.status,
          data: args.data,
        },
      },
      spans: args.spans.map((s) => ({
        trace_id: args.traceId,
        parent_span_id: rootSpanId,
        span_id: newSpanId(),
        op: s.op,
        description: s.description.slice(0, 200),
        start_timestamp: s.startMs / 1000,
        timestamp: s.endMs / 1000,
      })),
    },
    "transaction",
  );
}
