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

function ApprovalCard({
  proposal,
  authed,
  canApprove,
  onSignIn,
}: {
  proposal: Doc<"proposals">;
  authed: boolean;
  canApprove: boolean;
  onSignIn: () => void;
}) {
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

      {!authed ? (
        <>
          <p className="gate-note">
            🔒 This action is gated. Sign in with WorkOS to approve or reject —
            Convex verifies your identity and role server-side.
          </p>
          <button className="btn btn-primary" style={{ width: "100%" }} onClick={onSignIn}>
            Sign in with WorkOS to decide
          </button>
        </>
      ) : (
        <>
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
              🔒 Your WorkOS role can't approve. An approver (org admin) must decide.
            </p>
          )}
        </>
      )}
      {error && <p className="gate-note" style={{ color: "var(--red)" }}>⚠ {error}</p>}
    </div>
  );
}

function RunColumn({
  run,
  authed,
  canApprove,
  onSignIn,
}: {
  run: Doc<"agentRuns">;
  authed: boolean;
  canApprove: boolean;
  onSignIn: () => void;
}) {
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

      {pending && (
        <ApprovalCard proposal={pending} authed={authed} canApprove={canApprove} onSignIn={onSignIn} />
      )}
    </section>
  );
}

export default function App() {
  const { user, role, isLoading, signIn, signOut } = useAuth();
  const runs = useQuery(api.agentRuns.list);
  const start = useMutation(api.demo.startScenario);
  const reset = useMutation(api.demo.reset);
  const requestLiveTool = useMutation(api.treg.requestLiveTool);
  const [domain, setDomain] = useState("convex.dev");

  const authed = !!user;
  const canApprove = authed && roleCanApprove(role);
  const autopilot = runs?.find((r) => r.mode === "autopilot" && r.scenario === "cleanup-test-customers");
  const interlock = runs?.find((r) => r.mode === "interlock" && r.scenario === "cleanup-test-customers");
  const tregRun = runs?.find((r) => r.scenario === "competitor-intel");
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
          {authed ? (
            <>
              <div className="identity" title="Signed in with WorkOS AuthKit">
                <span className="who">{user?.email}</span>
                <span className={`rolebadge ${canApprove ? "is-approver" : "is-viewer"}`}>
                  {role ?? "approver"}
                </span>
              </div>
              <button className="btn btn-ghost" onClick={() => signOut()}>Sign out</button>
            </>
          ) : (
            <button className="btn" disabled={isLoading} onClick={() => signIn()}>
              Sign in with WorkOS
            </button>
          )}
          <button className="btn btn-primary" onClick={() => start({})}>
            ▶ Run disaster scenario
          </button>
          <button className="btn btn-ghost" onClick={() => reset({})}>Reset</button>
        </div>
      </header>

      {!authed && (
        <div className="demo-banner">
          👀 <b>Demo mode</b> — anyone can watch the agents run live. Approving or
          rejecting a risky action requires signing in with WorkOS (identity &amp;
          role are verified in Convex).
        </div>
      )}

      {!hasRuns ? (
        <div className="empty">
          <h2>Same agent. Same dangerous action. Two outcomes.</h2>
          <p>
            An AI agent cleans up “test” Stripe customers — but 3 live paying
            accounts match the filter. Click <b>Run disaster scenario</b> to watch
            <b> Autopilot</b> delete them all, while <b>Interlock</b> pauses for
            approval. Everything below updates live via Convex.
          </p>
        </div>
      ) : (
        <main className="grid">
          {autopilot && (
            <RunColumn run={autopilot} authed={authed} canApprove={canApprove} onSignIn={signIn} />
          )}
          {interlock && (
            <RunColumn run={interlock} authed={authed} canApprove={canApprove} onSignIn={signIn} />
          )}
        </main>
      )}

      <section className="treg-section">
        <div className="treg-head">
          <div>
            <h2>Governed execution — live via Treg</h2>
            <p className="treg-sub">
              A <b>real</b>, spend-capped external tool call (<code>$0.05</code> cap). The
              agent requests it, Interlock holds it for approval, and on approve Convex
              executes it through the <b>Treg</b> component and logs the receipt.
            </p>
          </div>
          <div className="treg-input">
            <input
              className="reason"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="domain e.g. convex.dev"
            />
            <button className="btn btn-primary" onClick={() => requestLiveTool({ domain })}>
              Agent: request tool run
            </button>
          </div>
        </div>
        {tregRun && (
          <RunColumn run={tregRun} authed={authed} canApprove={canApprove} onSignIn={signIn} />
        )}
      </section>

      <footer className="foot">
        Built on <b>Convex</b> (realtime DB + scheduler) · <b>WorkOS</b> AuthKit
        (verified auth + role) · <b>Treg</b> (spend-capped tool execution) — Build Break
      </footer>
    </div>
  );
}
