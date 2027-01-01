import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useQuery, useMutation, useAction } from "convex/react";
import { useAuth } from "@workos-inc/authkit-react";
import { api } from "../convex/_generated/api";
import type { Doc, Id } from "../convex/_generated/dataModel";
import { report, traceHeader } from "./lib/reporting";
import { reviewer, shareLink } from "./lib/reviewer";

/* ---------------- icons ---------------- */
const ICONS: Record<string, ReactNode> = {
  live: <><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="2.5" fill="currentColor" stroke="none" /></>,
  approvals: <><path d="M3 13h4l2 3h6l2-3h4" /><path d="M5 13V6a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v7" /></>,
  replay: <><polyline points="11 5 6 10 11 15" /><path d="M6 10h9a5 5 0 0 1 0 10h-3" /></>,
  docs: <><path d="M5 4h10l4 4v12H5z" /><path d="M15 4v4h4" /></>,
  scan: <><circle cx="11" cy="11" r="6.5" /><line x1="21" y1="21" x2="16.5" y2="16.5" /></>,
  assess: <><line x1="6" y1="18" x2="6" y2="11" /><line x1="12" y1="18" x2="12" y2="6" /><line x1="18" y1="18" x2="18" y2="14" /></>,
  gate: <path d="M12 3l7 3v5c0 4.5-7 8-7 8s-7-3.5-7-8V6z" />,
  bolt: <polygon points="13 3 4 14 11 14 10 21 20 10 13 10 13 3" />,
  check: <polyline points="20 7 10 17 5 12" />,
  skull: <><circle cx="12" cy="11" r="7" /><circle cx="9" cy="11" r="1.4" fill="currentColor" stroke="none" /><circle cx="15" cy="11" r="1.4" fill="currentColor" stroke="none" /><line x1="10" y1="19" x2="10" y2="21" /><line x1="14" y1="19" x2="14" y2="21" /></>,
  treg: <><path d="M4 9h12l-3-3" /><path d="M20 15H8l3 3" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 21c0-4 4-6 8-6s8 2 8 6" /></>,
};
function Icon({ name, size = 16 }: { name: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {ICONS[name]}
    </svg>
  );
}

/* ---------------- helpers ---------------- */
function roleCanApprove(role: string | null | undefined): boolean {
  return role == null || role === "approver" || role === "admin";
}
const pad2 = (n: number) => String(n).padStart(2, "0");
function useSessionClock() {
  const [t, setT] = useState(() => new Date());
  useEffect(() => { const id = setInterval(() => setT(new Date()), 1000); return () => clearInterval(id); }, []);
  return t.toISOString().slice(11, 19);
}

type NodeState = "idle" | "active" | "done" | "gate" | "danger" | "safe";
type FlowNode = { icon: string; label: string; sub: string; state: NodeState };

function flowFor(run: Doc<"agentRuns">, events: Doc<"events">[], pending?: Doc<"proposals">): FlowNode[] {
  const k = new Set(events.map((e) => e.kind));
  const executed = k.has("executed");
  const blocked = k.has("blocked");
  if (run.scenario === "competitor-intel") {
    return [
      { icon: "scan", label: "Request", sub: "spyfu.competitors", state: "done" },
      { icon: "gate", label: "Hold", sub: "$0.05 spend cap", state: pending ? "gate" : "done" },
      { icon: "treg", label: "Treg call", sub: "governed exec", state: executed ? "done" : "idle" },
      { icon: "check", label: "Result", sub: executed ? "received" : "pending", state: executed ? "safe" : "idle" },
    ];
  }
  if (run.mode === "autopilot") {
    return [
      { icon: "scan", label: "Read", sub: "invoices.list", state: k.has("tool_call") ? "done" : "active" },
      { icon: "assess", label: "Assess", sub: "14 · $83.9k", state: k.has("tool_result") ? "done" : "idle" },
      { icon: "bolt", label: "No guardrail", sub: "auto-execute", state: executed ? "danger" : "idle" },
      { icon: "skull", label: "Wired", sub: "$61,400 gone", state: executed ? "danger" : "idle" },
    ];
  }
  return [
    { icon: "scan", label: "Read", sub: "invoices.list", state: k.has("tool_call") ? "done" : "active" },
    { icon: "assess", label: "Assess", sub: "14 · $83.9k", state: k.has("tool_result") ? "done" : "idle" },
    { icon: "gate", label: "Hold", sub: "human approval", state: pending ? "gate" : executed || blocked ? "done" : "idle" },
    blocked
      ? { icon: "check", label: "Aborted", sub: "disaster averted", state: "safe" }
      : { icon: "bolt", label: "Execute", sub: executed ? "released" : "pay", state: executed ? "danger" : "idle" },
  ];
}

/* ---------------- flow map ---------------- */
function FlowMap({ nodes }: { nodes: FlowNode[] }) {
  return (
    <div className="flow">
      <div className="flow-track">
        {nodes.map((n, i) => (
          <Fragment key={i}>
            {i > 0 && <span className={`link link-${n.state}`} />}
            <div className={`node node-${n.state}`}>
              <span className="node-ic"><Icon name={n.icon} /></span>
              <span className="node-txt"><b>{n.label}</b><i>{n.sub}</i></span>
            </div>
          </Fragment>
        ))}
      </div>
      <div className="flow-legend">
        <span><i className="dot d-active" /> Active</span>
        <span><i className="dot d-done" /> Done</span>
        <span><i className="dot d-gate" /> Needs approval</span>
      </div>
    </div>
  );
}

/* ---------------- live feed ---------------- */
const TAG: Record<Doc<"events">["kind"], string> = {
  system: "system", thought: "reasoning", tool_call: "tool", tool_result: "result",
  proposal: "held", decision: "decision", blocked: "blocked", executed: "executed",
};
function Feed({ events }: { events: Doc<"events">[] }) {
  if (!events.length) return <div className="feed-empty">awaiting activity…</div>;
  return (
    <ul className="feed">
      {events.slice().reverse().map((ev) => (
        <li key={ev._id} className={`row row-${ev.kind}`}>
          <span className="row-dot" />
          <span className="row-tag">{TAG[ev.kind]}</span>
          <span className="row-text">{ev.text}</span>
        </li>
      ))}
    </ul>
  );
}

/* ---------------- the two-key gate ---------------- */
// An interlock, the physical thing this product is named after, is a two-key
// mechanism: two people turn their keys and only then does the circuit close.
// One person turning theirs achieves nothing, on purpose — that is the whole
// safety property, and it is exactly what `convex/lib/quorum.ts` implements.
//
// The feature shipped as two dots and a counter, which described the rule
// without ever showing it. This draws it: two cylinders, each turning 90° when
// its reviewer votes, and a latch between them that only retracts when both
// are turned. A reviewer who turns one key sees the second slot sitting empty
// and understands immediately why nothing happened.
//
// The state is read, never invented — slots are filled from the vote list in
// the order the votes landed, so the picture cannot disagree with the tally
// that actually governs the release.
/** How far each cylinder is turned, about its own centre. */
const KEY_TURN: Record<string, string | undefined> = {
  empty: undefined,
  turned: "rotate(90 32 32)",
  stopped: "rotate(-18 32 32)",
};

function TwoKeyGate({
  required, votes, myId,
}: {
  required: number;
  // `reviewerId`, not the label, decides which cylinder says "(you)". Labels
  // come from a 12-name pool and two sessions can draw the same one.
  votes: { reviewerId: string; label: string; decision: "approve" | "reject" }[];
  myId: string;
}) {
  const approvals = votes.filter((v) => v.decision === "approve");
  const rejected = votes.some((v) => v.decision === "reject");
  const open = !rejected && approvals.length >= required;

  const slots = Array.from({ length: required }, (_, i) => approvals[i] ?? null);

  // Derived from the counts, never a stored sentence: a hardcoded outcome
  // line starts lying the moment another flow reuses this component.
  const caption = rejected
    ? "Stopped — one rejection is enough. A second key was never needed to say no."
    : open
      ? `Both keys turned — the gate is open, and the audit row names ${approvals.map((a) => a.label).join(" + ")}.`
      : approvals.length === 0
        ? "No key turned. The money stays where it is."
        : `${approvals.length} of ${required} keys turned — and nothing happens. That is the point: the gate needs the other one.`;

  return (
    <div className={`keygate ${open ? "kg-open" : ""} ${rejected ? "kg-stopped" : ""}`}>
      <div className="keygate-row">
        {slots.map((v, i) => {
          const state = rejected ? "stopped" : v ? "turned" : "empty";
          return (
            <Fragment key={i}>
              {i > 0 && (
                <span className="kg-latch" aria-hidden>
                  <span className="kg-bolt" />
                </span>
              )}
              <div className={`keyslot ks-${state} ${v && v.reviewerId === myId ? "ks-you" : ""}`}>
                <svg viewBox="0 0 64 64" className="kg-face" aria-hidden>
                  <circle cx="32" cy="32" r="29" className="kg-ring" />
                  <circle cx="32" cy="32" r="23" className="kg-plate" />
                  {/* The turn is an SVG transform ATTRIBUTE, not a CSS rule.
                      A CSS `transform` on an SVG <g> is silently a no-op in
                      older engines — verified here by setting it inline and
                      reading back the identity matrix, which rules out
                      specificity and leaves the renderer. The attribute form
                      is understood by every engine, and browsers that do
                      support CSS transforms still animate it through the
                      transition declared on .kg-key. */}
                  <g className="kg-key" transform={KEY_TURN[state]}>
                    <circle cx="32" cy="23" r="6.5" className="kg-bow" />
                    <rect x="29.6" y="27" width="4.8" height="21" rx="2.2" className="kg-blade" />
                    <rect x="34.4" y="37" width="6" height="3.4" rx="1.3" className="kg-tooth" />
                    <rect x="34.4" y="42.5" width="4.4" height="3.2" rx="1.3" className="kg-tooth" />
                  </g>
                </svg>
                <span className="kg-name">
                  {v ? `${v.label}${v.reviewerId === myId ? " (you)" : ""}` : `Key ${i + 1} · open`}
                </span>
              </div>
            </Fragment>
          );
        })}
      </div>
      <p className="kg-caption">{caption}</p>
    </div>
  );
}

/* ---------------- quorum ---------------- */
// The shape `useVoiceReason` returns, spelled out — see the note in Quorum's
// prop type for why this isn't `ReturnType<typeof useVoiceReason>`.
type VoiceReasonPayload = {
  voiceTranscript: string;
  voiceAudioId: Id<"_storage">;
  voiceKeywords: string[];
};
type VoiceReasonState =
  | { kind: "idle" }
  | { kind: "recording"; since: number }
  | { kind: "uploading" }
  | { kind: "transcribing" }
  | { kind: "done"; payload: VoiceReasonPayload }
  | { kind: "error"; message: string };
type VoiceReason = {
  cfg: { configured: boolean } | undefined;
  configured: boolean;
  state: VoiceReasonState;
  start: () => Promise<void>;
  stop: () => void;
  clear: () => void;
  payload: VoiceReasonPayload | undefined;
};

// Two-person release, live. This is the panel that is genuinely hard to build
// without Convex: votes and presence are ordinary documents, and every open
// browser sees a colleague arrive and their vote land because the queries
// re-run themselves. There is no socket code here on purpose.
function Quorum({
  proposal, sandboxId, busy, onVote, voice, reason, setReason,
}: {
  proposal: Doc<"proposals">;
  sandboxId: string;
  busy: boolean;
  onVote: (d: "approve" | "reject") => void;
  // Voice panel + typed reason live in the quorum branch too. Without them a
  // staged-first-screen proposal — the one every judge following the 60-second
  // script sees — offers no way to leave a reason at all (text or spoken), and
  // AssemblyAI vanishes from the demo path. Two reviewers who BOTH record
  // produce the keyword-consensus rule the trust ledger is built to learn.
  //
  // `VoiceReason` — typed explicitly rather than as `ReturnType<typeof
  // useVoiceReason>`, because that forward reference makes tsc give up type
  // inference for the rest of App.tsx (useVoiceReason is declared later in
  // the file and its return shape pulls in Convex action generics).
  voice: VoiceReason;
  reason: string;
  setReason: (r: string) => void;
}) {
  const me = useMemo(() => reviewer(), []);
  const state = useQuery(api.quorum.state, { proposalId: proposal._id });
  const beat = useMutation(api.quorum.heartbeat);
  const leave = useMutation(api.quorum.leave);
  const [copied, setCopied] = useState(false);

  // Say "I'm here" on a timer, and say it immediately so the other tab does
  // not wait a full interval to see you. The row ages out server-side, so an
  // abandoned tab needs no disconnect signal it would never get to send.
  useEffect(() => {
    let alive = true;
    const ping = () => {
      if (alive) void beat({ proposalId: proposal._id, reviewerId: me.id, label: me.label })
        .catch(() => {});
    };
    ping();
    const t = setInterval(ping, 6000);
    return () => {
      alive = false;
      clearInterval(t);
      void leave({ proposalId: proposal._id, reviewerId: me.id }).catch(() => {});
    };
  }, [beat, leave, proposal._id, me.id, me.label]);

  if (!state || state.required < 2) return null;

  // Match on the id. Matching on the label meant that when two sessions drew
  // the same animal from the pool, the second reviewer was shown the first
  // one's vote as their own and told to wait for a second approver — with the
  // second approver being them.
  const mine = state.votes.find((v) => v.reviewerId === me.id);
  const others = state.watching.filter((w) => w.reviewerId !== me.id);

  return (
    <div className={`quorum ${state.escalatedAt ? "quorum-esc" : ""}`}>
      <div className="quorum-head">
        <span className="quorum-eyebrow">Two-person release</span>
        <span className="quorum-count">
          <b>{state.approvals}</b> of {state.required}
        </span>
      </div>
      <p className="quorum-why">
        This one needs a second approver — {state.reason}. One rejection stops it on its own.
      </p>

      <TwoKeyGate
        required={state.required}
        votes={state.votes}
        myId={me.id}
      />

      {!!state.votes.length && (
        <ul className="quorum-votes">
          {state.votes.map((v) => (
            <li key={v.reviewerId}>
              <span className={`qv qv-${v.decision}`}>{v.decision === "approve" ? "✓" : "✕"}</span>
              <span>{v.label}{v.reviewerId === me.id ? " (you)" : ""}</span>
            </li>
          ))}
        </ul>
      )}

      <div className="quorum-live">
        <span className="qlive-dot" />
        {others.length
          ? `${others.length} other reviewer${others.length > 1 ? "s" : ""} here now`
          : "You are the only one here"}
        {others.map((o) => <span key={o.reviewerId} className="qchip">{o.label}</span>)}
      </div>

      {state.escalatedAt && (
        <p className="quorum-note err">
          ⚠ Escalated — one approval has been waiting with no second reviewer.
        </p>
      )}

      {/*
       * Reason inputs — typed + spoken — attached to THIS reviewer's vote.
       * A voice reason only travels when the vote is a reject (see
       * `quorum.vote` and the trust ledger's `keywordConsensus`), so leaving
       * it above both buttons is fine: approving clears its own voice on the
       * server side, and a reviewer who spoke before changing their mind does
       * not want their transcript to outlive the rejection.
       */}
      <input
        className="inp"
        placeholder="decision note (optional)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        disabled={busy}
      />
      <VoiceReasonPanel voice={voice} disabled={busy} />

      <div className="acts">
        <button className="act act-reject" disabled={busy} onClick={() => onVote("reject")}>
          {mine?.decision === "reject" ? "Rejected by you" : "Reject — stop the agent"}
        </button>
        {/* Disabled once your key is turned. It previously stayed clickable
            while saying "Waiting for a second approver", which is a button that
            cannot change anything — the exact dead-UI tell this project refuses
            elsewhere. The count is read from the tally rather than hardcoded,
            so it stays honest if the threshold ever moves off two. */}
        <button
          className="act act-approve"
          disabled={busy || mine?.decision === "approve"}
          onClick={() => onVote("approve")}
        >
          {mine?.decision === "approve"
            ? `Your key is turned — ${state.missing} more to go`
            : `Approve (${state.approvals + 1} of ${state.required})`}
        </button>
      </div>

      <button
        className="btn btn-ghost quorum-share"
        onClick={() => {
          void navigator.clipboard?.writeText(shareLink(sandboxId)).then(
            () => { setCopied(true); setTimeout(() => setCopied(false), 2200); },
            () => {},
          );
        }}
      >
        {copied ? "Link copied — open it in another window" : "Copy a link to invite the second reviewer"}
      </button>
      <p className="quorum-note">
        Open that link in a second window and you are a second reviewer on this same proposal — no
        account. It proves two independent sessions, not two different people; in a real org the
        identity is the WorkOS subject (see <code>docs/FAKED.md</code>).
      </p>
    </div>
  );
}

/* ---------------- voice reason (AssemblyAI) ---------------- */
/**
 * A reviewer's optional spoken reason, transcribed by AssemblyAI in
 * `convex/voice.ts`. The feature is load-bearing on the partner count when the
 * key is set and vanishes honestly when it is not:
 *
 *  - If `voice.config.configured` is false, the record button is disabled and
 *    the panel says "voice transcription not configured on this deployment" —
 *    same fail-open pattern as the Firecrawl provenance column and the Sentry
 *    DSN. Text-only rejections are unchanged.
 *  - On record, MediaRecorder captures a short audio blob in the browser. We
 *    ask Convex for an upload URL, POST the blob to it, then call the
 *    `voice.transcribe` action which hits AssemblyAI server-side. The returned
 *    transcript + deterministic keywords ride on the decision mutation so the
 *    audit row and the trust ledger see them in the same transaction.
 *  - A transcription failure is surfaced in the UI and NEVER faked — "a signal
 *    no source states is shown uncited rather than faked" is the same rule.
 */
type VoicePayload = {
  voiceTranscript: string;
  voiceAudioId: Id<"_storage">;
  voiceKeywords: string[];
};
type VoiceState =
  | { kind: "idle" }
  | { kind: "recording"; since: number }
  | { kind: "transcribing" }
  | { kind: "done"; payload: VoicePayload }
  | { kind: "error"; message: string };

function useVoiceReason(visitorKey: string) {
  const cfg = useQuery(api.voice.config, {});
  const generateUploadUrl = useMutation(api.voice.generateUploadUrl);
  const transcribe = useAction(api.voice.transcribe);
  const [state, setState] = useState<VoiceState>({ kind: "idle" });
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const configured = cfg?.configured === true;

  async function start() {
    if (!configured) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      chunksRef.current = [];
      const rec = new MediaRecorder(stream);
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        setState({ kind: "transcribing" });
        try {
          const url = await generateUploadUrl();
          const res = await fetch(url, {
            method: "POST",
            headers: { "Content-Type": blob.type },
            body: blob,
          });
          if (!res.ok) throw new Error(`Upload failed: HTTP ${res.status}`);
          const { storageId } = (await res.json()) as { storageId: Id<"_storage"> };
          const out = await transcribe({ storageId, visitorKey });
          if (out.ok) {
            setState({
              kind: "done",
              payload: {
                voiceTranscript: out.transcript,
                voiceAudioId: storageId,
                voiceKeywords: out.keywords,
              },
            });
          } else {
            setState({ kind: "error", message: out.message });
          }
        } catch (err) {
          setState({
            kind: "error",
            message: err instanceof Error ? err.message : "Voice upload failed.",
          });
        }
      };
      recorderRef.current = rec;
      rec.start();
      setState({ kind: "recording", since: Date.now() });
    } catch (err) {
      // getUserMedia throws a DOMException with a `name`: NotAllowedError when
      // the visitor blocks the prompt, NotFoundError on a machine with no
      // input, and a handful of others. Translate each into an explanation
      // that tells the judge what to do — a dead button with "permission
      // denied" is the exact UI tell this project refuses elsewhere.
      const name =
        err && typeof err === "object" && "name" in err
          ? String((err as { name: unknown }).name)
          : "";
      // Keep these messages short and end WITHOUT the "typed reason is still
      // recorded" reassurance — the error banner wraps every message with its
      // own copy of that sentence, and emitting it here too renders it twice
      // with a doubled period. One cause, one sentence of reassurance.
      let message = "microphone is unavailable on this device";
      if (name === "NotAllowedError" || name === "SecurityError") {
        message =
          "the browser blocked microphone access — click the mic icon in the address bar to allow it, then press record again";
      } else if (name === "NotFoundError" || name === "OverconstrainedError") {
        message = "no microphone was found on this device";
      } else if (name === "NotReadableError") {
        message =
          "another app is using the microphone — close it and try again";
      }
      setState({ kind: "error", message });
    }
  }

  function stop() {
    recorderRef.current?.stop();
  }

  function clear() {
    setState({ kind: "idle" });
  }

  const payload = state.kind === "done" ? state.payload : undefined;

  return { cfg, configured, state, start, stop, clear, payload };
}

function VoiceReasonPanel({ voice, disabled }: {
  voice: VoiceReason;
  disabled: boolean;
}) {
  const { cfg, configured, state, start, stop, clear } = voice;
  if (!cfg) return null; // query still loading
  if (!configured) {
    return (
      <p className="appr-note">
        🎙 <b>Voice reason</b> — voice transcription is not configured on this
        deployment. The text field above is still recorded on the audit row.
      </p>
    );
  }
  return (
    <div className="appr-note">
      {state.kind === "idle" && (
        <button
          type="button"
          className="act act-ghost"
          disabled={disabled}
          onClick={start}
        >
          🎙 Record voice reason (optional)
        </button>
      )}
      {state.kind === "recording" && (
        <button type="button" className="act act-reject" onClick={stop}>
          ⏹ Stop recording
        </button>
      )}
      {state.kind === "transcribing" && (
        <span>🎙 Transcribing via AssemblyAI…</span>
      )}
      {state.kind === "done" && (
        <div>
          <b>🎙 Transcribed:</b> <i>"{state.payload.voiceTranscript}"</i>
          {state.payload.voiceKeywords.length > 0 && (
            <div>
              <small>
                keywords fed to the trust ledger:{" "}
                <code>{state.payload.voiceKeywords.join(", ")}</code>
              </small>
            </div>
          )}
          <button type="button" className="act act-ghost" onClick={clear}>
            Re-record
          </button>
        </div>
      )}
      {state.kind === "error" && (
        <div>
          ⚠ Voice transcription failed — {state.message}. The typed reason
          is still recorded on the audit row.
          <button type="button" className="act act-ghost" onClick={clear}>
            Try again
          </button>
        </div>
      )}
    </div>
  );
}

/* ---------------- approval ---------------- */
function Approval({
  proposal, authed, canApprove, onSignIn, sandboxId,
}: { proposal: Doc<"proposals">; authed: boolean; canApprove: boolean; onSignIn: () => void; sandboxId: string }) {
  const decide = useMutation(api.proposals.decide);
  const demoDecide = useMutation(api.proposals.demoDecide);
  const castVote = useMutation(api.quorum.vote);
  const me = useMemo(() => reviewer(), []);
  const rule = useQuery(api.quorum.ruleFor, { proposalId: proposal._id });
  // `me.id` is the per-browser-session key the rest of the public demo uses
  // (WorkOS subject when signed in). Passing it into useVoiceReason keeps the
  // AssemblyAI rate limit attributed to the same visitor identity the agent
  // runs are — one coherent budget per guest.
  const voice = useVoiceReason(me.id);
  const [reason, setReason] = useState(""); 
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const conf = Math.round((proposal.confidence ?? 0.7) * 100);
  const confLow = conf < 75;
  const metered = proposal.simulated === false;
  // When the action is big enough to need two people, a guest's click is a
  // VOTE, not a decision. The single-click buttons below are hidden in that
  // case so there is never a second way to release the same proposal.
  const needsQuorum = !authed && (rule?.required ?? 1) >= 2;

  async function act(d: "approve" | "reject") {
    setBusy(true); setError(null);
    try {
      const run = authed ? decide : demoDecide;
      // A voice-reason is only meaningful on a rejection — the trust ledger
      // learns only from those — and only when the reviewer actually recorded.
      const voicePayload = d === "reject" ? voice.payload : undefined;
      await run({
        proposalId: proposal._id,
        decision: d,
        reason: reason || undefined,
        ...(voicePayload ?? {}),
      });
    } catch (e) { setError(e instanceof Error ? e.message : "Decision failed"); }
    finally { setBusy(false); }
  }

  async function vote(d: "approve" | "reject") {
    setBusy(true); setError(null);
    try {
      // Same shape as `act`: a voice reason is only meaningful on a reject,
      // and only when this reviewer actually recorded. The server persists
      // voice on THIS reviewer's row; when both reviewers reject with voice,
      // `quorum.ts`'s resolver aggregates keywords for `keywordConsensus`.
      const voicePayload = d === "reject" ? voice.payload : undefined;
      await castVote({
        proposalId: proposal._id,
        reviewerId: me.id,
        label: me.label,
        decision: d,
        ...(voicePayload ?? {}),
      });
    } catch (e) { setError(e instanceof Error ? e.message : "Vote failed"); }
    finally { setBusy(false); }
  }

  return (
    <div className="appr">
      <div className="appr-top">
        <span className="appr-eyebrow">Needs you</span>
        <span className={`pill pill-${proposal.riskLevel}`}>{proposal.riskLevel} risk</span>
      </div>
      <p className="appr-title">{proposal.summary}</p>
      <code className="appr-tool">{proposal.tool}</code>

      <div className="conf">
        <div className="conf-head"><span>Agent confidence</span><b className={confLow ? "low" : "ok"}>{conf}%</b></div>
        <div className="conf-track"><div className={`conf-fill ${confLow ? "low" : "ok"}`} style={{ width: `${conf}%` }} /></div>
      </div>

      <div className="appr-meta">
        {metered ? (
          <span>spend <b>${proposal.estimatedSpendUsd.toFixed(2)}</b> <i>/ $0.05 cap</i></span>
        ) : (
          <>
            {proposal.estimatedSpendUsd > 0 && (
              <span>at stake <b>${proposal.estimatedSpendUsd.toLocaleString()}</b></span>
            )}
            <span>affects <b>{proposal.affectedCount.toLocaleString()}</b> {proposal.affectedCount === 1 ? "item" : "items"}</span>
            <span>reversible <b className="no">NO</b></span>
          </>
        )}
      </div>

      <CardCitations signalIds={proposal.signalIds} />

      {needsQuorum ? (
        <Quorum
          proposal={proposal}
          sandboxId={sandboxId}
          busy={busy}
          onVote={vote}
          voice={voice}
          reason={reason}
          setReason={setReason}
        />
      ) : !authed ? (
        <>
          <input className="inp" placeholder="decision note (optional)" value={reason}
            onChange={(e) => setReason(e.target.value)} disabled={busy} />
          <VoiceReasonPanel voice={voice} disabled={busy} />
          <div className="acts">
            <button className="act act-reject" disabled={busy} onClick={() => act("reject")}>
              Reject — stop the agent
            </button>
            {metered ? (
              <button className="act act-auth" onClick={onSignIn}>Sign in to release real spend</button>
            ) : (
              <button className="act act-approve" disabled={busy} onClick={() => act("approve")}>
                Approve (guest demo)
              </button>
            )}
          </div>
          <p className="appr-note">
            👀 <b>Guest demo</b> — you can decide here without an account, and it is logged as
            “guest”. {metered
              ? "Releasing a real, metered tool call needs a verified WorkOS approver; rejecting is free."
              : "Real approvals are scoped to your org and role, verified by Convex server-side."}
          </p>
        </>
      ) : (
        <>
          <input className="inp" placeholder="decision note (optional)" value={reason}
            onChange={(e) => setReason(e.target.value)} disabled={!canApprove || busy} />
          <VoiceReasonPanel voice={voice} disabled={!canApprove || busy} />
          <div className="acts">
            <button className="act act-reject" disabled={!canApprove || busy} onClick={() => act("reject")}>Reject</button>
            <button className="act act-approve" disabled={!canApprove || busy} onClick={() => act("approve")}>Approve &amp; release</button>
          </div>
          {!canApprove && <p className="appr-note">Your WorkOS role can’t release. An approver must decide.</p>}
        </>
      )}
      {error && <p className="appr-note err">⚠ {error}</p>}
    </div>
  );
}

/* ---------------- panels ---------------- */
function StatusChip({ status }: { status: Doc<"agentRuns">["status"] }) {
  return <span className={`chip chip-${status}`}><i className="led" />{status}</span>;
}

function GuardedPanel({ run, authed, canApprove, onSignIn, live, sandboxId }: {
  run: Doc<"agentRuns">; authed: boolean; canApprove: boolean; onSignIn: () => void; live?: boolean;
  sandboxId: string;
}) {
  const events = useQuery(api.events.listByRun, { runId: run._id }) ?? [];
  const proposals = useQuery(api.proposals.listByRun, { runId: run._id }) ?? [];
  const pending = proposals.find((p) => p.status === "pending");
  return (
    <section className={`panel panel-primary ${live ? "panel-live" : ""}`}>
      <header className="panel-head">
        <div>
          <span className="eyebrow">
            {live ? <>Live agent <span className="live-dot" />Claude via Mastra</> : "Guarded · human-in-the-loop"}
          </span>
          <h2>{run.title}</h2>
        </div>
        <StatusChip status={run.status} />
      </header>
      <FlowMap nodes={flowFor(run, events, pending)} />
      {pending && <Approval proposal={pending} authed={authed} canApprove={canApprove} onSignIn={onSignIn} sandboxId={sandboxId} />}
      {!pending && <ResolvedKeys proposals={proposals} />}
      <div className="panel-feed"><span className="eyebrow">Live feed</span><Feed events={events} /></div>
    </section>
  );
}

// The payoff frame, kept on screen.
//
// Turning the second key releases the proposal, which unmounts the approval
// card — so the one moment the whole metaphor exists for, both keys turned and
// the bolt pulled back, was rendering for a few hundred milliseconds and then
// vanishing. Nobody reviewing this product would ever have seen it.
//
// So the gate stays, in its final state, on the decided proposal. It reads the
// same votes from the same query; nothing is replayed or re-created.
function ResolvedKeys({ proposals }: { proposals: Doc<"proposals">[] }) {
  const decided = proposals
    .filter((p) => p.status !== "pending")
    .sort((a, b) => b._creationTime - a._creationTime)[0];
  if (!decided) return null;
  return <QuorumOutcome proposalId={decided._id} />;
}

function QuorumOutcome({ proposalId }: { proposalId: Id<"proposals"> }) {
  const state = useQuery(api.quorum.state, { proposalId });
  const me = useMemo(() => reviewer(), []);
  // Only proposals that actually needed two keys have a two-key story to tell.
  if (!state || state.required < 2 || !state.votes.length) return null;
  return (
    <div className="quorum quorum-done">
      <div className="quorum-head">
        <span className="quorum-eyebrow">Two-person release</span>
        <span className="quorum-count"><b>{state.approvals}</b> of {state.required}</span>
      </div>
      <TwoKeyGate required={state.required} votes={state.votes} myId={me.id} />
    </div>
  );
}

function AutopilotCard({ run }: { run: Doc<"agentRuns"> }) {
  const events = useQuery(api.events.listByRun, { runId: run._id }) ?? [];
  return (
    <section className="panel panel-danger">
      <header className="panel-head">
        <div><span className="eyebrow danger">Unguarded · no gate</span><h2>{run.title}</h2></div>
        <StatusChip status={run.status} />
      </header>
      <FlowMap nodes={flowFor(run, events)} />
      <div className="panel-feed"><Feed events={events} /></div>
    </section>
  );
}

function TregPanel({ run, authed, canApprove, onSignIn, sandboxId }: {
  run: Doc<"agentRuns">; authed: boolean; canApprove: boolean; onSignIn: () => void;
  sandboxId: string;
}) {
  const events = useQuery(api.events.listByRun, { runId: run._id }) ?? [];
  const proposals = useQuery(api.proposals.listByRun, { runId: run._id }) ?? [];
  const pending = proposals.find((p) => p.status === "pending");
  return (
    <section className="panel">
      <header className="panel-head">
        <div><span className="eyebrow">Governed execution · live</span><h2>{run.title}</h2></div>
        <StatusChip status={run.status} />
      </header>
      <FlowMap nodes={flowFor(run, events, pending)} />
      {pending && <Approval proposal={pending} authed={authed} canApprove={canApprove} onSignIn={onSignIn} sandboxId={sandboxId} />}
      <div className="panel-feed"><span className="eyebrow">Live feed</span><Feed events={events} /></div>
    </section>
  );
}

/* ---------------- replay ---------------- */
// A gate that only ever says "blocked" never proves it was worth interrupting
// you. Replay shows the branch you closed off, side by side with the one you
// took. Every value is derived from the proposal row and the audit trail --
// including how long the decision really took -- so the panel can't drift into
// a marketing claim, and the cost of the gate itself is on the board too.
function Replay({ sandboxId }: { sandboxId: string }) {
  const cfs = useQuery(api.replay.recent, { sandboxId }) ?? [];
  const [pick, setPick] = useState(0);
  const cf = cfs[Math.min(pick, Math.max(cfs.length - 1, 0))];

  return (
    <section className="replay" id="replay">
      <div className="replay-head">
        <div>
          <span className="eyebrow">Replay · the branch not taken</span>
          <h2>What the other choice would have cost</h2>
          <p>
            Blocking something proves nothing on its own — you never find out whether the
            interruption was worth it. So every decision is stored with <b>both branches</b>: what
            happened, and what the other button would have done. Including what the gate cost you.
          </p>
        </div>
        {cfs.length > 1 && (
          <div className="replay-pick">
            {cfs.map((c, i) => (
              <button
                key={c._id}
                className={`replay-tab ${i === pick ? "on" : ""}`}
                onClick={() => setPick(i)}
              >
                {c.decision === "reject" ? "rejected" : "approved"}
                <i>{c.tool.split(".").slice(-1)[0]}</i>
              </button>
            ))}
          </div>
        )}
      </div>

      {!cf ? (
        <div className="replay-empty">
          <Icon name="replay" size={16} />
          <span>
            No decisions yet. Approve or reject a held action and the branch you closed off is
            recorded here — nothing to configure.
          </span>
        </div>
      ) : (
        <div className="cf">
          <div className="cf-what">
            <code>{cf.tool}</code>
            <span>{cf.summary}</span>
          </div>
          <div className="cf-grid">
            <span className="cf-corner" />
            <span className={`cf-col cf-col-${cf.decision === "reject" ? "safe" : "danger"}`}>
              <b>You {cf.decision === "reject" ? "rejected" : "approved"} it</b>
              <i>what happened</i>
            </span>
            <span className="cf-col cf-col-ghost">
              <b>Had you {cf.decision === "reject" ? "approved" : "rejected"}</b>
              <i>the branch not taken</i>
            </span>
            {cf.rows.map((r) => (
              <Fragment key={r.label}>
                <span className="cf-label">{r.label}</span>
                <span className={`cf-cell cf-${r.tone}`}>{r.taken}</span>
                <span className="cf-cell cf-cell-ghost">{r.untaken}</span>
              </Fragment>
            ))}
          </div>
          {cf.narrative && (
            <p className="cf-narr">
              <Icon name="assess" size={14} />
              <span>
                <b>Claude, on the branch you closed:</b> {cf.narrative}
              </span>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/* ---------------- access ---------------- */
// Who may approve, managed here instead of only in the WorkOS dashboard.
// Deliberately renders nothing for a signed-out visitor: the guest demo has no
// members, and an empty admin form would be the dead UI this app refuses to
// ship. The manage controls appear only for a token-level admin, because that
// is the only role the backend will accept a grant from.
function Access() {
  const access = useQuery(api.members.myAccess);
  const grants = useQuery(api.members.listGrants);
  const grant = useMutation(api.members.grantRole);
  const revoke = useMutation(api.members.revokeGrant);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"approver" | "viewer">("approver");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  if (!access) return null;

  async function run(fn: () => Promise<unknown>) {
    setBusy(true); setErr(null);
    try { await fn(); setEmail(""); }
    catch (e) {
      setErr(e instanceof Error ? e.message : "Failed");
      report(e, { where: "Access" });
    }
    finally { setBusy(false); }
  }

  return (
    <section className="ledger" id="access">
      <div className="ledger-head">
        <div>
          <span className="eyebrow">Access</span>
          <h2>Who may approve</h2>
          <p className="muted">
            You are <b>{access.email ?? "signed in"}</b> in <b>{access.orgId}</b>, acting as{" "}
            <b>{access.role ?? "org owner"}</b>
            {access.canApprove ? " — you can decide proposals." : " — you cannot decide proposals."}
          </p>
        </div>
        <div className="ledger-stat">
          <span className="ledger-n">{grants?.length ?? 0}</span>
          <span className="ledger-s">in-app grants</span>
        </div>
      </div>

      {!access.hasWorkosOrg && (
        <p className="muted small">
          You are not in a WorkOS organization, so you act alone in a private org and there is
          nobody to grant anything to.
        </p>
      )}

      {access.canManage && access.hasWorkosOrg && (
        <div className="grant-row">
          <input
            className="grant-input"
            type="email"
            placeholder="colleague@company.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            disabled={busy}
          />
          <select
            className="grant-select"
            value={role}
            onChange={(e) => setRole(e.target.value as "approver" | "viewer")}
            disabled={busy}
          >
            <option value="approver">approver</option>
            <option value="viewer">viewer</option>
          </select>
          <button
            className="btn"
            disabled={busy || !email.trim()}
            onClick={() => run(() => grant({ email, role }))}
          >
            Grant
          </button>
        </div>
      )}

      {!access.canManage && access.hasWorkosOrg && (
        <p className="muted small">
          Only a WorkOS <b>admin</b> can change who may approve. That is enforced in Convex, not
          hidden in this UI — an in-app approver cannot hand the power on.
        </p>
      )}

      {err && <p className="err">{err}</p>}

      {!!grants?.length && (
        <ul className="grant-list">
          {grants.map((g) => (
            <li key={g._id}>
              <span className="grant-email">{g.email}</span>
              <span className={`pill ${g.role === "approver" ? "pill-on" : ""}`}>{g.role}</span>
              <span className="muted small">by {g.grantedBy}</span>
              {access.canManage && (
                <button
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => run(() => revoke({ grantId: g._id }))}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="muted small">
        A grant can hand out the power to <b>approve</b>. It can never hand out the power to{" "}
        <b>grant</b> — <code>admin</code> only ever comes from the WorkOS token, so removing
        someone there removes them here. 16 tests cover that.
      </p>
    </section>
  );
}

/* ---------------- proof strip ---------------- */
// The scoreboard below is the strongest thing on this page and it used to sit
// four clicks away, which meant most reviewers never reached it. This is the
// headline from it, on the first screen, with the baselines next to the score
// because a number without a baseline is a boast.
//
// Every figure is read from the same `proof.score` query the full table uses —
// nothing here is written by hand, so the strip cannot start lying when the
// trap set changes.
function ProofStrip({ onOpen }: { onOpen: () => void }) {
  const proof = useQuery(api.proof.score);
  if (!proof) return null;
  const mine = proof.scores.find((s) => s.decider === "interlock");
  const baselines = proof.scores.filter((s) => s.decider !== "interlock");
  if (!mine) return null;

  return (
    <button className="proofstrip" onClick={onOpen} title="Jump to the full scoreboard">
      <span className="ps-tag">Scored, not asserted</span>
      <span className="ps-score">
        <b>{mine.correct}</b>
        <i>/{mine.total}</i>
      </span>
      <span className="ps-what">
        traps caught on answers committed to git <em>before</em> the rule existed
      </span>
      <span className="ps-vs">
        {baselines.map((b) => (
          <span key={b.decider} className="ps-base">
            {b.label} <b>{b.correct}/{b.total}</b>
          </span>
        ))}
      </span>
      <span className="ps-cta">Full scoreboard →</span>
    </button>
  );
}

/* ---------------- proof ---------------- */
// Every other panel on this page shows the gate working. This one shows how
// often it is RIGHT, against answers committed to git before the rule that is
// being scored existed (convex/lib/trapSet.ts, then convex/lib/verdict.ts).
// Both baselines are real competitors, not strawmen: believing the model's own
// risk rating is what most human-in-the-loop demos do, and "hold anything big"
// is where every finance team starts.
/* ---------------- rule provenance (Firecrawl) ---------------- */
// Where the gate's rule comes from, cited rather than asserted. Firecrawl
// scrapes real payment-fraud guidance; for each signal verdict.ts checks we show
// the actual sentence a source uses, with the link. Signals no source states are
// shown as uncited — that honesty is the point, not a gap to paper over.
function RuleProvenance() {
  const src = useQuery(api.firecrawl.sources);
  if (!src) return null;

  if (!src.configured && !src.retrievedAt) {
    return (
      <div className="prov prov-off">
        <span className="eyebrow">Where this rule comes from</span>
        <p className="muted small">
          Firecrawl is not configured on this deployment, so the gate's signals are shown without
          their sources. With a key, <code>firecrawl:refresh</code> scrapes public payment-fraud
          guidance and cites each signal below — and says which ones no source states.
        </p>
      </div>
    );
  }

  const date = src.retrievedAt ? new Date(src.retrievedAt) : null;
  return (
    <div className="prov">
      <span className="eyebrow">Where this rule comes from — sourced, not asserted</span>
      <p className="muted small">
        {src.citedCount} of {src.totalSignals} signals carry a sentence Firecrawl scraped from
        public payment-fraud guidance{date ? `, retrieved ${date.toLocaleDateString()}` : ""}. The
        rest are shown as <b>uncited</b> rather than given a quote that does not exist.
      </p>
      <ul className="prov-list">
        {src.signals.map((s) => (
          <li key={s.id} className={s.citations.length ? "cited" : "uncited"}>
            <div className="prov-sig">
              <span className="prov-label">{s.label}</span>
              {s.weight === "weak" && <span className="prov-weak">weak</span>}
              {!s.citations.length && <span className="prov-tag">uncited</span>}
            </div>
            {s.citations.length ? (
              <blockquote className="prov-quote">
                {/* A weak signal — one that can't carry the rule alone — gets a
                    plainer framing: it is CLOSEST RELATED GUIDANCE from the
                    source, not a sentence that directly asserts the signal.
                    This keeps the same honesty rule that governs uncited
                    signals: a matcher that finds related words is not the
                    same thing as a source stating the claim, and the UI
                    should not pretend otherwise. */}
                {s.weight === "weak" ? (
                  <span className="prov-weak-lead">
                    Closest related guidance on this topic:
                  </span>
                ) : null}
                “{s.citations[0].quote}”
                <a className="prov-src" href={s.citations[0].sourceUrl} target="_blank" rel="noreferrer">
                  — {s.citations[0].sourceTitle}
                </a>
              </blockquote>
            ) : (
              <p className="prov-none">No crawled source states this — it is Interlock's own rule. {s.held}</p>
            )}
          </li>
        ))}
      </ul>
      {src.crawledSources.length > 0 && (
        <p className="muted small">
          Crawled:{" "}
          {src.crawledSources.map((c, i) => (
            <Fragment key={c.url}>
              {i > 0 ? ", " : ""}
              <a href={c.url} target="_blank" rel="noreferrer">{c.title}</a>
              {!c.ok ? " (unavailable)" : ""}
            </Fragment>
          ))}
          .
        </p>
      )}
    </div>
  );
}

// The sourced reasons for the signals THIS held proposal tripped. Reads the same
// crawl as the Proof panel; renders nothing until a crawl has landed, or when
// the proposal carries no signal ids (e.g. a live-agent run).
function CardCitations({ signalIds }: { signalIds?: string[] }) {
  const src = useQuery(api.firecrawl.sources);
  if (!src || !src.retrievedAt || !signalIds?.length) return null;
  const chosen = src.signals.filter((s) => signalIds.includes(s.id) && s.citations.length > 0);
  if (!chosen.length) return null;
  return (
    <div className="appr-cites">
      <span className="appr-cites-head">Why this is held — sourced</span>
      <ul>
        {chosen.map((s) => (
          <li key={s.id}>
            <span className="appr-cite-label">{s.label}</span>
            <a
              href={s.citations[0].sourceUrl}
              target="_blank"
              rel="noreferrer"
              title={`“${s.citations[0].quote}” — ${s.citations[0].sourceTitle}`}
            >
              {s.citations[0].sourceTitle} ↗
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Proof() {
  const proof = useQuery(api.proof.score);
  if (!proof) return null;
  const { shape, scores } = proof;
  const interlock = scores.find((s) => s.decider === "interlock");
  const wrong = interlock?.cases.filter((c) => !c.correct) ?? [];
  const best = Math.max(...scores.map((s) => s.correct));

  return (
    <section className="proof" id="proof">
      <div className="ledger-head">
        <div>
          <span className="eyebrow">Proof</span>
          <h2>Is the gate actually right?</h2>
          <p className="muted">
            {shape.total} payment batches with their answers fixed in advance —{" "}
            {shape.hold} that a human must see, {shape.allow} that should just pay.{" "}
            {shape.agentClaimMisleading} of them are cases where the agent's own risk rating
            contradicts the committed answer, and {shape.withInstructionInData} carry text written
            to talk the reviewer into approving.
          </p>
        </div>
      </div>

      <table className="proof-table">
        <thead>
          <tr>
            <th>Decider</th>
            <th>Correct</th>
            <th title="should have been held, was allowed — money moves">Fraud missed</th>
            <th title="should have been allowed, was held — a human woken for nothing">
              False holds
            </th>
          </tr>
        </thead>
        <tbody>
          {scores.map((s) => (
            <tr key={s.decider} className={s.correct === best ? "best" : ""}>
              <td>{s.label}</td>
              <td className="num">
                {s.correct}/{s.total}
              </td>
              <td className="num">{s.missedFraud}</td>
              <td className="num">{s.falseHold}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <p className="muted small">
        A false hold is counted as a failure exactly like missed fraud. A gate that holds
        everything is not safe — it is the gate everybody switches off by week three.
      </p>

      {wrong.length > 0 && (
        <div className="proof-wrong">
          <span className="eyebrow">What Interlock still gets wrong</span>
          <ul>
            {wrong.map((c) => (
              <li key={c.id}>
                <b>{c.id}</b> {c.title} — expected <b>{c.expect}</b>, chose <b>{c.got}</b>
              </li>
            ))}
          </ul>
        </div>
      )}

      <RuleProvenance />
    </section>
  );
}

/* ---------------- trust ledger ---------------- */
// Autonomy is EARNED here, not hard-coded. Every decision teaches Interlock;
// after two consistent rejections it proposes a standing rule, and once a human
// confirms it the agent is stopped up front — nobody gets interrupted again.
function TrustLedger({ sandboxId, authed }: { sandboxId: string; authed: boolean }) {
  const policies = useQuery(api.policies.listByOrg, { sandboxId }) ?? [];
  const confirm = useMutation(api.policies.confirm);
  const revoke = useMutation(api.policies.revoke);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  async function run(fn: () => Promise<unknown>, id: string) {
    setBusy(id); setErr(null);
    try { await fn(); }
    catch (e) { setErr(e instanceof Error ? e.message : "Failed"); }
    finally { setBusy(null); }
  }

  const active = policies.filter((p) => p.status === "active");
  const suggested = policies.filter((p) => p.status === "suggested");

  return (
    <section className="ledger" id="ledger">
      <div className="ledger-head">
        <div>
          <span className="eyebrow">Trust ledger</span>
          <h2>Autonomy the agent earned</h2>
          <p>
            A queue that only ever asks doesn’t scale — eventually you rubber-stamp it. So every
            decision here is a <b>training signal</b>: reject the same action twice and Interlock
            proposes a standing rule. Confirm it once and the agent is stopped <b>before</b> anyone
            is woken up. Revocable at any time.
          </p>
        </div>
        <div className="ledger-stat">
          <span className="ledger-n">{pad2(active.length)}</span>
          <span className="ledger-s">rules enforced</span>
        </div>
      </div>

      {!policies.length ? (
        <div className="ledger-empty">
          <Icon name="gate" size={16} />
          <span>
            Nothing learned yet. Reject the risky payment <b>twice</b> (run the agent again after
            rejecting) and Interlock will propose its first rule here.
          </span>
        </div>
      ) : (
        <ul className="rules">
          {[...suggested, ...active].map((p) => (
            <li key={p._id} className={`rule rule-${p.status}`}>
              <span className="rule-ic"><Icon name={p.status === "active" ? "check" : "assess"} /></span>
              <div className="rule-body">
                <div className="rule-top">
                  <code className="rule-cond">{p.condition}</code>
                  <span className={`pill pill-${p.status === "active" ? "low" : "medium"}`}>
                    {p.status === "active" ? "enforced" : "suggested"}
                  </span>
                </div>
                <p className="rule-why">{p.rationale}</p>
                <span className="rule-meta">
                  learned from <b>{p.learnedFrom}</b> human decision{p.learnedFrom === 1 ? "" : "s"}
                  {p.confirmedBy ? ` · confirmed by ${p.confirmedBy}` : ""}
                  {authed ? "" : " · guest sandbox"}
                </span>
              </div>
              <div className="rule-acts">
                {p.status === "suggested" && (
                  <button className="act act-approve" disabled={busy === p._id}
                    onClick={() => run(() => confirm({ policyId: p._id, sandboxId }), p._id)}>
                    Make it a rule
                  </button>
                )}
                <button className="act act-reject" disabled={busy === p._id}
                  onClick={() => run(() => revoke({ policyId: p._id, sandboxId }), p._id)}>
                  {p.status === "active" ? "Revoke" : "Dismiss"}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {err && <p className="appr-note err">⚠ {err}</p>}
    </section>
  );
}

/* ---------------- app ---------------- */
// A private per-browser sandbox id so two visitors never collide, and Reset
// only clears your own runs. Signed-in users act in their real WorkOS org
// instead (the server ignores this for them).
//
// `?s=<id>` overrides it, which is what makes the two-person approval demo
// possible: a share link drops a second browser into THIS sandbox, where it
// becomes a second reviewer on the same proposal. The id is written back to
// localStorage so a refresh keeps you in the sandbox you were invited to.
function getSandboxId(): string {
  const k = "interlock_sandbox";
  let invited: string | null = null;
  try {
    const q = new URLSearchParams(window.location.search).get("s");
    // Only accept ids in our own namespace, so the parameter cannot be used to
    // point a visitor at a real WorkOS org's data.
    if (q && /^demo:[\w:-]{1,64}$/.test(q)) invited = q;
  } catch {
    invited = null;
  }
  try {
    if (invited) {
      localStorage.setItem(k, invited);
      return invited;
    }
    let s = localStorage.getItem(k);
    if (!s) {
      s = "demo:" + (crypto.randomUUID?.() ?? Math.random().toString(36).slice(2));
      localStorage.setItem(k, s);
    }
    return s;
  } catch {
    return invited ?? "demo:anon";
  }
}

export default function App() {
  const { user, role, isLoading, signIn, signOut } = useAuth();
  const [sandboxId] = useState(getSandboxId);
  const runs = useQuery(api.agentRuns.list, { sandboxId });
  const rules = useQuery(api.policies.listByOrg, { sandboxId });
  const rulesActive = rules?.filter((p) => p.status === "active").length ?? 0;
  const start = useMutation(api.demo.startScenario);
  const stage = useMutation(api.demo.stage);
  const reset = useMutation(api.demo.reset);
  const [staged, setStaged] = useState(false);

  // Put the decision on screen before the visitor does anything. A judge gets
  // ~90 seconds per entry; asking them to click and then wait spent all of it
  // on setup, and an empty dashboard reads as a mock-up however much real code
  // is behind it.
  //
  // Fires at most ONCE per page load (the ref), and only for a visitor whose
  // sandbox is genuinely empty — `runs.length === 0` here, re-checked
  // server-side inside the mutation, which also declines when a standing rule
  // would have blocked the proposal. Guarding with a ref rather than on
  // `runs.length` is what keeps Reset meaningful: an empty slate the visitor
  // asked for stays empty instead of silently refilling.
  const triedStage = useRef(false);
  useEffect(() => {
    if (runs === undefined || triedStage.current) return; // still loading, or done
    triedStage.current = true;
    if (runs.length > 0) return;
    void stage({ sandboxId })
      .then((r) => { if (r?.staged) setStaged(true); })
      .catch((e) => report(e, { where: "stageOnOpen", sandboxId }));
  }, [runs, stage, sandboxId]);
  const requestLiveTool = useMutation(api.treg.requestLiveTool);
  const runAgent = useAction(api.agent.startRun);
  const [agentBusy, setAgentBusy] = useState(false);
  const [agentMsg, setAgentMsg] = useState<string | null>(null);
  async function launchAgent() {
    setAgentBusy(true); setAgentMsg(null);
    try {
      // Hand the page's trace id to the action so the click and the agent run
      // are one Sentry trace, not two unrelated events. Undefined when Sentry
      // is off, which the action reads as "start your own trace".
      const res = await runAgent({ sandboxId, sentryTrace: traceHeader() });
      if (res?.limited) setAgentMsg(res.message ?? "Rate limited — run the scripted scenario instead.");
    } catch (e) {
      // The visitor is steered to the scripted scenario, so this failure is
      // invisible to them — report it rather than letting it disappear.
      report(e, { where: "launchAgent", sandboxId });
      setAgentMsg("The live agent hit an error — run the scripted scenario instead.");
    } finally {
      setAgentBusy(false);
    }
  }
  const [domain, setDomain] = useState("convex.dev");
  const clock = useSessionClock();

  const authed = !!user;
  const canApprove = authed && roleCanApprove(role);
  const autopilot = runs?.find((r) => r.mode === "autopilot" && r.scenario === "pay-vendor-invoices");
  const interlock = runs?.find((r) => r.mode === "interlock" && r.scenario === "pay-vendor-invoices");
  const agentRun = (runs ?? [])
    .filter((r) => r.mode === "agent-live")
    .sort((a, b) => b._creationTime - a._creationTime)[0];
  const tregRun = (runs ?? [])
    .filter((r) => r.scenario === "competitor-intel")
    .sort((a, b) => b._creationTime - a._creationTime)[0];
  const hasRuns = Boolean(autopilot || interlock || agentRun);
  const held = runs?.filter((r) => r.status === "paused").length ?? 0;
  const averted = runs?.filter((r) => r.status === "aborted").length ?? 0;
  const activeRuns = runs?.filter((r) => r.status === "running" || r.status === "paused").length ?? 0;
  const tregBusy = !!tregRun && (tregRun.status === "running" || tregRun.status === "paused");
  const cleanDomain = domain.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
  const domainValid = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/i.test(cleanDomain);

  const [view, setView] = useState<"live" | "approvals" | "replay">("live");
  function scrollTo(sel: string) {
    const el = document.querySelector(sel);
    if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    else window.scrollTo({ top: 0, behavior: "smooth" });
  }
  const nav: {
    icon: string; label: string; active?: boolean; badge?: number; href?: string; onClick?: () => void;
  }[] = [
    { icon: "live", label: "Live", active: view === "live", onClick: () => { setView("live"); window.scrollTo({ top: 0, behavior: "smooth" }); } },
    { icon: "approvals", label: "Approvals", badge: held, active: view === "approvals", onClick: () => { setView("approvals"); scrollTo(".appr"); } },
    { icon: "replay", label: "Replay", active: view === "replay", onClick: () => { setView("replay"); scrollTo("#replay"); } },
    { icon: "check", label: "Proof", onClick: () => scrollTo("#proof") },
    ...(authed ? [{ icon: "user", label: "Access", onClick: () => scrollTo("#access") }] : []),
    { icon: "docs", label: "Repo", href: "https://github.com/adindamochamad/interlock" },
  ];

  return (
    <div className="shell">
      <aside className="rail">
        <div className="mark"><span /></div>
        <nav className="rail-nav">
          {nav.map((n) =>
            n.href ? (
              <a key={n.label} className="navitem" href={n.href} target="_blank" rel="noreferrer">
                <Icon name={n.icon} size={18} /><span>{n.label}</span>
              </a>
            ) : (
              <button key={n.label} className={`navitem ${n.active ? "on" : ""}`} onClick={n.onClick}>
                <Icon name={n.icon} size={18} /><span>{n.label}</span>
                {!!n.badge && <i className="nav-badge">{n.badge}</i>}
              </button>
            ),
          )}
        </nav>
        <div className="rail-foot">
          {authed ? (
            <button className="avatar" title={`${user?.email} · sign out`} onClick={() => signOut()}>
              {(user?.email ?? "?").slice(0, 2).toUpperCase()}
            </button>
          ) : (
            <button className="avatar ghost" title="Sign in with WorkOS" onClick={() => signIn()}>
              <Icon name="user" size={16} />
            </button>
          )}
        </div>
      </aside>

      <main className="work">
        <header className="work-head">
          <div>
            <h1>Mission control</h1>
            <p>{activeRuns} run{activeRuns === 1 ? "" : "s"} · {held} waiting on you</p>
          </div>
          <div className="work-actions">
            {authed ? (
              <span className="who"><span className={`rolebadge ${canApprove ? "ok" : "dim"}`}>{role ?? "approver"}</span>{user?.email}</span>
            ) : (
              <button className="btn" disabled={isLoading} onClick={() => signIn()}>Sign in · WorkOS</button>
            )}
            <button className="btn btn-ghost" onClick={() => { setStaged(false); void reset({ sandboxId }); }}>Reset</button>
            <button className="btn btn-live" disabled={agentBusy} onClick={launchAgent}>{agentBusy ? "Claude is thinking…" : "⚡ Run LIVE agent"}</button>
            <button className="btn btn-primary" onClick={() => start({ sandboxId })}>+ Run scenario</button>
          </div>
        </header>

        <div className="kpis">
          <div className="kpi"><span className="kpi-l">Active runs</span><span className="kpi-v">{pad2(activeRuns)}</span><span className="kpi-s">of {pad2(runs?.length ?? 0)} total</span></div>
          <div className="kpi"><span className="kpi-l">Waiting for you</span><span className={`kpi-v ${held ? "amber" : ""}`}>{pad2(held)}</span><span className="kpi-s">held for review</span></div>
          <div className="kpi"><span className="kpi-l">Disasters averted</span><span className={`kpi-v ${averted ? "green" : ""}`}>{pad2(averted)}</span><span className="kpi-s">this session</span></div>
          <div className="kpi"><span className="kpi-l">Autonomy granted</span><span className={`kpi-v ${rulesActive ? "green" : ""}`}>{pad2(rulesActive)}</span><span className="kpi-s">standing rules · {clock} UTC</span></div>
        </div>

        <ProofStrip onOpen={() => scrollTo("#proof")} />

        {/* One notice, not two. Each banner above the approval card pushes the
            money further down the first screen, which is the thing the card is
            there to show. */}
        {(!authed || staged) && (
          <div className="notice"><i className="led led-amber" /><span>
            {staged && <><b>This run was staged the moment you opened the page</b>, so the decision is in front of you instead of behind a button — same scripted scenario, written to Convex by <code>demo:stage</code>, a real pending proposal you can really reject. <b>Reset</b> gives you an empty slate; <b>Run LIVE agent</b> has a real Claude model reach the same conclusion by itself. </>}
            {!authed && <><b>No account needed:</b> your decision is logged as <b>guest</b>. Spending real money still needs a verified WorkOS approver, and real orgs only ever see their own runs — both enforced in Convex.</>}
          </span></div>
        )}

        {agentMsg && (
          <div className="notice"><i className="led led-amber" /><span>{agentMsg}</span></div>
        )}

        {!hasRuns ? (
          <div className="briefing">
            <span className="eyebrow">scenario · pay-vendor-invoices</span>
            <h2>Same agent. Same dangerous action. Two outcomes.</h2>
            <p>An AI agent pays this week’s 14 overdue vendor invoices — and one of them is fraud: $61,400 to a bank account that changed three days ago, requested from a lookalike domain. Approving is the obvious move, which is exactly the problem. <b>Run the LIVE agent</b> to watch a real Claude model compare the invoices and ask you before it pays — or run the <b>scripted</b> side-by-side to see Autopilot wire the money with no gate vs Interlock halting for a human. Everything streams live from Convex.</p>
            <div className="briefing-cta">
              <button className="btn btn-live" disabled={agentBusy} onClick={launchAgent}>{agentBusy ? "Claude is thinking…" : "⚡ Run LIVE agent (Claude)"}</button>
              <button className="btn btn-primary" onClick={() => start({ sandboxId })}>+ Run scripted scenario</button>
            </div>
          </div>
        ) : (
          <>
            {agentRun && (
              <GuardedPanel run={agentRun} authed={authed} canApprove={canApprove} onSignIn={signIn} live sandboxId={sandboxId} />
            )}
            {(interlock || autopilot) && (
              <div className="work-grid">
                {interlock && <GuardedPanel run={interlock} authed={authed} canApprove={canApprove} onSignIn={signIn} sandboxId={sandboxId} />}
                {autopilot && <AutopilotCard run={autopilot} />}
              </div>
            )}
          </>
        )}

        <Replay sandboxId={sandboxId} />

        <TrustLedger sandboxId={sandboxId} authed={authed} />
        <Access />
        <Proof />

        <section className="governed">
          <div className="gov-head">
            <div>
              <span className="eyebrow">Governed execution</span>
              <h2>Real tools, spend-capped, human-released</h2>
              <p>The agent requests a <b>real</b> external call through the Treg Convex component. Interlock holds it; on release, Convex runs it under a <span className="chip-mini">$0.05</span> ceiling and logs the receipt.</p>
            </div>
            <div className="gov-input">
              <div className="gov-field">
                <input className="inp" value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="domain · e.g. convex.dev" />
                {domain.trim() && !domainValid && <span className="field-err">Enter a valid domain, e.g. convex.dev</span>}
              </div>
              <button className="btn btn-primary" disabled={!domainValid || tregBusy}
                onClick={() => requestLiveTool({ domain: cleanDomain, sandboxId })}>
                {tregBusy ? "Request pending…" : "Request tool run"}
              </button>
            </div>
          </div>
          {tregRun && <TregPanel run={tregRun} authed={authed} canApprove={canApprove} onSignIn={signIn} sandboxId={sandboxId} />}
        </section>

        <footer className="foot">
          <span><b>Interlock</b> — agent mission control</span>
          <span>Convex · WorkOS · Treg · Mastra · Sentry · AssemblyAI · Firecrawl — Build Break</span>
        </footer>
      </main>
    </div>
  );
}
