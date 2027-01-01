import { v } from "convex/values";
import { action, mutation, query } from "./_generated/server";
import { internal } from "./_generated/api";
import { env } from "./lib/env";
import { extractKeywords } from "./lib/keywords";
import { transcriptRequestBody } from "./lib/assemblyai";

/**
 * AssemblyAI, as the thing that PERSISTS the reviewer's reason in their own
 * words.
 *
 * The text reason field is a typed summary. The voice-reason is what the human
 * actually said — and, once transcribed deterministically by `lib/keywords`,
 * it is what the trust ledger uses to decide when two rejections "said roughly
 * the same thing" and should become a more confident learned rule. The raw
 * audio is stored in Convex storage so the audit trail can be replayed
 * end-to-end; the transcript is written onto the `decisions` row in the same
 * mutation as the decision itself (see `proposals.ts`).
 *
 * Fail-open, same shape as `firecrawl.sources` and `reporting.address`:
 *  - With no `ASSEMBLYAI_API_KEY` set on the deployment, `config` returns
 *    `configured: false` and the UI says "voice transcription not configured";
 *    the text-only rejection path still works.
 *  - A network or API failure inside `transcribe` returns `ok: false` with a
 *    message; the UI must surface it and not fabricate a transcript. This is
 *    the analog of "a signal no source states is shown uncited".
 */

const API = "https://api.assemblyai.com/v2";
const POLL_INTERVAL_MS = 1_000;
const POLL_TIMEOUT_MS = 60_000;

/**
 * Whether this deployment has an AssemblyAI key set. Mirrors the shape of
 * `firecrawl.sources.configured` so the reviewer UI can distinguish "off" from
 * "configured but transcription just failed right now".
 */
export const config = query({
  args: {},
  returns: v.object({ configured: v.boolean() }),
  handler: async () => {
    return { configured: !!env("ASSEMBLYAI_API_KEY") };
  },
});

/**
 * Hand the browser a short-lived URL it can POST the recorded audio blob to.
 *
 * Convex storage is the right home for it: the file sits on the same backend
 * as the audit row that will point at it, and a `storageId` is what the
 * decision mutation takes. The browser never talks to AssemblyAI directly —
 * that would require shipping a secret to every visitor.
 */
export const generateUploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Transcribe the audio stored at `storageId` via AssemblyAI.
 *
 * Returns a discriminated union so the UI can tell the three outcomes apart:
 *  - `ok: true` with transcript + deterministic keywords → attach to decide().
 *  - `ok: false, reason: "not-configured"` → show "voice transcription not
 *    configured on this deployment"; the text-only path still works.
 *  - `ok: false, reason: "failed"` with a message → show it verbatim so the
 *    reviewer can retry or proceed text-only. Never fabricate a transcript.
 *
 * Shape: plain `action` in the default runtime (fetch + setTimeout are
 * supported there), kept off "use node" for the same reason `firecrawl.ts` is.
 */
export const transcribe = action({
  args: {
    storageId: v.id("_storage"),
    // Per-visitor rate-limit key. For signed-in reviewers this is the WorkOS
    // subject; for guests it is the per-browser-session id that everything
    // else in the public demo already uses. Pass it explicitly from the
    // caller — an action cannot read the calling visitor from context.
    visitorKey: v.string(),
  },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      transcript: v.string(),
      keywords: v.array(v.string()),
    }),
    v.object({
      ok: v.literal(false),
      reason: v.union(
        v.literal("not-configured"),
        v.literal("rate-limited"),
        v.literal("failed"),
      ),
      message: v.string(),
    }),
  ),
  handler: async (ctx, { storageId, visitorKey }) => {
    const key = env("ASSEMBLYAI_API_KEY");
    if (!key) {
      return {
        ok: false as const,
        reason: "not-configured" as const,
        message:
          "ASSEMBLYAI_API_KEY is not set on this deployment — the reviewer's typed reason was recorded; the spoken one was not transcribed.",
      };
    }

    // Reserve a transcription slot BEFORE touching AssemblyAI. The record
    // button is public, and without this a single visitor clicking a thousand
    // times burns the shared partner quota. Reservation is transactional
    // (`convex/agentDb.ts`) — if it refuses, no partner call is made.
    // Explicit type annotation: the action's own return type is declared via
    // `returns:` above, so tsc tries to infer `reservation` from a chain that
    // loops through this action — break the loop by naming the shape.
    const reservation: { ok: boolean; reason: string } = await ctx.runMutation(
      internal.agentDb.reserveVoiceTranscribe,
      { visitorKey },
    );
    if (!reservation.ok) {
      return {
        ok: false as const,
        reason: "rate-limited" as const,
        message: reservation.reason,
      };
    }

    const audioUrl = await ctx.storage.getUrl(storageId);
    if (!audioUrl) {
      return {
        ok: false as const,
        reason: "failed" as const,
        message: "The uploaded audio could not be read back from Convex storage.",
      };
    }

    try {
      // Kick off the job. AssemblyAI accepts a URL it can fetch itself, which
      // is exactly what `ctx.storage.getUrl` returns.
      const submit = await fetch(`${API}/transcript`, {
        method: "POST",
        headers: { Authorization: key, "Content-Type": "application/json" },
        // `speech_model` (singular) was deprecated by AssemblyAI and now
        // returns HTTP 400 — caught on 2027-01-01 by a real-browser run against
        // prod while every mocked test stayed green. `speech_models` is an
        // ordered preference list; the provider falls back down it.
        body: JSON.stringify(transcriptRequestBody(audioUrl)),
      });
      if (!submit.ok) {
        const text = await submit.text();
        return {
          ok: false as const,
          reason: "failed" as const,
          message: `AssemblyAI refused the job (HTTP ${submit.status}): ${text.slice(0, 200)}`,
        };
      }
      const job = (await submit.json()) as { id?: string; error?: string };
      if (!job.id) {
        return {
          ok: false as const,
          reason: "failed" as const,
          message: job.error ?? "AssemblyAI did not return a job id.",
        };
      }

      // Poll for completion. A voice-reason is seconds long, so a minute is
      // generous; beyond that we return a failure instead of hanging the UI.
      const deadline = Date.now() + POLL_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
        const poll = await fetch(`${API}/transcript/${job.id}`, {
          headers: { Authorization: key },
        });
        if (!poll.ok) continue;
        const status = (await poll.json()) as {
          status?: string;
          text?: string;
          error?: string;
        };
        if (status.status === "completed") {
          const transcript = (status.text ?? "").trim();
          return {
            ok: true as const,
            transcript,
            keywords: extractKeywords(transcript),
          };
        }
        if (status.status === "error") {
          return {
            ok: false as const,
            reason: "failed" as const,
            message: status.error ?? "AssemblyAI reported an error.",
          };
        }
      }

      return {
        ok: false as const,
        reason: "failed" as const,
        message: "Transcription timed out after 60s.",
      };
    } catch (err) {
      return {
        ok: false as const,
        reason: "failed" as const,
        message:
          err instanceof Error
            ? `Transcription failed: ${err.message}`
            : "Transcription failed.",
      };
    }
  },
});
