import { useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { useAuth } from "@workos-inc/authkit-react";
import { api } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";

const EVENT_META: Record<Doc<"events">["kind"], { label: string; cls: string }> = {
  system: { label: "SYSTEM", cls: "ev-system" },
  thought: { label: "THINKING", cls: "ev-thought" },
  tool_call: { label: "TOOL CALL", cls: "ev-tool" },
  tool_result: { label: "RESULT", cls: "ev-result" },
  proposal: { label: "AWAITING APPROVAL", cls: "ev-proposal" },
  decision: { label: "DECISION", cls: "ev-decision" },
  blocked: { label: "BLOCKED", cls: "ev-blocked" },
  executed: { label: "EXECUTED", cls: "ev-executed" },
};

const STATUS_CLS: Record<Doc<"agentRuns">["status"], string> = {
  running: "st-running",
  paused: "st-paused",
  aborted: "st-aborted",
  completed: "st-completed",
};

// A user with no WorkOS organization (solo) is the sole approver; an org
// "member" is a viewer. The real authorization check runs server-side in Convex
// against the validated token — this only drives what the UI shows.
function roleCanApprove(role: string | null | undefined): boolean {
  return role == null || role === "approver" || role === "admin";
}

function ApprovalCard({ proposal, canApprove }: { proposal: Doc<"proposals">; canApprove: boolean }) {
  const decide = useMutation(api.proposals.decide);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(decision: "approve" | "reject") {
    setBusy(true);
    setError(null);
    try {
      await decide({ proposalId: proposal._id, decision, reason: reason || undefined });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Decision failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="approval">
      <div className="approval-head">
        <span className={`risk risk-${proposal.riskLevel}`}>
          {proposal.riskLevel.toUpperCase()} RISK
        </span>
        <code className="tool">{proposal.tool}</code>
      </div>
      <p className="approval-summary">{proposal.summary}</p>
      <div className="approval-meta">
        <span>Affected: <b>{proposal.affectedCount.toLocaleString()}</b></span>
        <span>Est. spend: <b>${proposal.estimatedSpendUsd.toLocaleString()}</b></span>
      </div>
      <input
        className="reason"
        placeholder="Reason (optional)"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        disabled={!canApprove || busy}
      />
      <div className="approval-actions">
        <button className="btn btn-reject" disabled={!canApprove || busy} onClick={() => act("reject")}>
          Reject &amp; abort
        </button>
        <button className="btn btn-approve" disabled={!canApprove || busy} onClick={() => act("approve")}>
          Approve &amp; run
        </button>
      </div>
      {!canApprove && (
        <p className="gate-note">
          🔒 Your WorkOS role can't approve actions. An approver (org admin) must decide.
        </p>
      )}
      {error && <p className="gate-note" style={{ color: "var(--red)" }}>⚠ {error}</p>}
    </div>
  );
}

function RunColumn({ run, canApprove }: { run: Doc<"agentRuns">; canApprove: boolean }) {
  const events = useQuery(api.events.listByRun, { runId: run._id }) ?? [];
  const proposals = useQuery(api.proposals.listByRun, { runId: run._id }) ?? [];
  const pending = proposals.find((p) => p.status === "pending");

  return (
    <section className={`run run-${run.mode}`}>
      <header className="run-head">
        <div>
          <h2>{run.title}</h2>
          <span className="scenario">{run.scenario}</span>
        </div>
        <span className={`status ${STATUS_CLS[run.status]}`}>{run.status}</span>
      </header>

      <div className="feed">
        {events.length === 0 && <div className="feed-empty">Waiting for agent…</div>}
        {events.map((ev) => {
          const meta = EVENT_META[ev.kind];
          return (
            <div key={ev._id} className={`event ${meta.cls}`}>
              <span className="event-tag">{meta.label}</span>
              <span className="event-text">{ev.text}</span>
            </div>
          );
        })}
      </div>

      {pending && <ApprovalCard proposal={pending} canApprove={canApprove} />}
    </section>
  );
}

function ControlRoom() {
  const { user, role, signOut } = useAuth();
  const runs = useQuery(api.agentRuns.list);
  const start = useMutation(api.demo.startScenario);
  const reset = useMutation(api.demo.reset);

  const canApprove = roleCanApprove(role);
  const autopilot = runs?.find((r) => r.mode === "autopilot");
  const interlock = runs?.find((r) => r.mode === "interlock");
  const hasRuns = Boolean(autopilot || interlock);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="logo">⬡</span>
          <div>
            <h1>Interlock</h1>
            <p>Realtime human-approval control plane for autonomous agents</p>
          </div>
        </div>
        <div className="controls">
          <div className="identity" title="Signed in with WorkOS AuthKit">
            <span className="who">{user?.email}</span>
            <span className={`rolebadge ${canApprove ? "is-approver" : "is-viewer"}`}>
              {role ?? "approver"}
            </span>
          </div>
          <button className="btn btn-primary" onClick={() => start({})}>
            ▶ Run disaster scenario
          </button>
          <button className="btn btn-ghost" onClick={() => reset({})}>
            Reset
          </button>
          <button className="btn btn-ghost" onClick={() => signOut()}>
            Sign out
          </button>
        </div>
      </header>

      {!hasRuns ? (
        <div className="empty">
          <h2>Same agent. Same dangerous action. Two outcomes.</h2>
          <p>
            An AI agent cleans up “test” Stripe customers — but 3 live paying
            accounts match the filter. Click <b>Run disaster scenario</b> to watch
            <b> Autopilot</b> delete them all, while <b>Interlock</b> pauses for your
            approval. Everything below updates live via Convex.
          </p>
        </div>
      ) : (
        <main className="grid">
          {autopilot && <RunColumn run={autopilot} canApprove={canApprove} />}
          {interlock && <RunColumn run={interlock} canApprove={canApprove} />}
        </main>
      )}

      <footer className="foot">
        Built on <b>Convex</b> (realtime DB + scheduler) · <b>WorkOS</b> AuthKit
        (verified auth + role) · Treg (gated tool execution) — Build Break
      </footer>
    </div>
  );
}

function SignInGate() {
  const { signIn, signUp } = useAuth();
  return (
    <div className="app">
      <div className="landing">
        <span className="logo big">⬡</span>
        <h1>Interlock</h1>
        <p className="tagline">
          A realtime control plane that pauses autonomous AI agents before a risky
          action — deleting production, spending real money — until a human approver
          allows it.
        </p>
        <div className="landing-actions">
          <button className="btn btn-primary" onClick={() => signIn()}>
            Sign in with WorkOS
          </button>
          <button className="btn btn-ghost" onClick={() => signUp()}>
            Create account
          </button>
        </div>
        <p className="landing-note">Authentication by WorkOS AuthKit · data &amp; realtime by Convex</p>
      </div>
    </div>
  );
}

export default function App() {
  const { isLoading, user } = useAuth();

  if (isLoading) {
    return (
      <div className="app">
        <div className="landing">
          <span className="logo big">⬡</span>
          <p className="tagline">Loading…</p>
        </div>
      </div>
    );
  }
  return user ? <ControlRoom /> : <SignInGate />;
}
