import { useEffect, useState } from "react";
import { useQuery, useMutation } from "convex/react";
import { useAuth } from "@workos-inc/authkit-react";
import { api } from "../convex/_generated/api";
import type { Doc } from "../convex/_generated/dataModel";

const EVENT_META: Record<Doc<"events">["kind"], { label: string; cls: string }> = {
  system: { label: "SYSTEM", cls: "ev-system" },
  thought: { label: "REASONING", cls: "ev-thought" },
  tool_call: { label: "TOOL CALL", cls: "ev-tool" },
  tool_result: { label: "RESULT", cls: "ev-result" },
  proposal: { label: "HELD · REVIEW", cls: "ev-proposal" },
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

const pad2 = (n: number) => String(n).padStart(2, "0");

function useSessionClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return now.toISOString().slice(11, 19);
}

function Mark() {
  return (
    <svg className="mark" width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
      <rect x="2.5" y="2.5" width="15" height="15" fill="none" stroke="var(--steel)" strokeWidth="2" />
      <rect x="10.5" y="10.5" width="15" height="15" fill="none" stroke="var(--amber)" strokeWidth="2" />
    </svg>
  );
}

function laneOf(run: Doc<"agentRuns">): string {
  if (run.mode === "autopilot") return "UNGUARDED";
  if (run.scenario === "competitor-intel") return "GOVERNED";
  return "GUARDED";
}

function ReleaseControl({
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
  const metered = proposal.simulated === false;
  const spendPct = Math.min(100, Math.round((proposal.estimatedSpendUsd / 0.05) * 100));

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
    <div className="release">
      <div className="release-bar">
        <span className="micro">RELEASE CONTROL</span>
        <span className={`risk risk-${proposal.riskLevel}`}>{proposal.riskLevel} risk</span>
      </div>
      <code className="tool">{proposal.tool}</code>
      <p className="release-summary">{proposal.summary}</p>

      <div className="readouts">
        {metered ? (
          <>
            <div className="readout">
              <span className="micro">spend ceiling</span>
              <span className="readout-val">
                ${proposal.estimatedSpendUsd.toFixed(2)} <i>/ $0.05</i>
              </span>
            </div>
            <div className="meter"><div className="meter-fill" style={{ width: `${spendPct}%` }} /></div>
          </>
        ) : (
          <>
            <div className="readout">
              <span className="micro">records affected</span>
              <span className="readout-val danger">{proposal.affectedCount.toLocaleString()}</span>
            </div>
            <div className="readout">
              <span className="micro">reversible</span>
              <span className="readout-val danger">NO</span>
            </div>
          </>
        )}
      </div>

      {!authed ? (
        <>
          <p className="gate-note">
            Locked. Convex verifies a WorkOS identity + role server-side before any
            release — the browser can’t spoof it.
          </p>
          <button className="switch switch-auth" onClick={onSignIn}>
            <span className="micro">authenticate</span>
            <span className="switch-main">Sign in with WorkOS</span>
          </button>
        </>
      ) : (
        <>
          <input
            className="field"
            placeholder="decision note (optional)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            disabled={!canApprove || busy}
          />
          <div className="switches">
            <button className="switch switch-abort" disabled={!canApprove || busy} onClick={() => act("reject")}>
              <span className="micro">reject</span>
              <span className="switch-main">ABORT</span>
            </button>
            <button className="switch switch-release" disabled={!canApprove || busy} onClick={() => act("approve")}>
              <span className="micro">approve</span>
              <span className="switch-main">RELEASE</span>
            </button>
          </div>
          {!canApprove && (
            <p className="gate-note">Your WorkOS role can’t release. An approver (org admin) must decide.</p>
          )}
        </>
      )}
      {error && <p className="gate-note err">⚠ {error}</p>}
    </div>
  );
}

function RunPanel({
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
    <section className={`run run-${run.mode} run-${laneOf(run).toLowerCase()}`}>
      <header className="run-head">
        <div className="run-id">
          <span className="lane">{laneOf(run)}</span>
          <h2>{run.title}</h2>
          <span className="trace">RUN·{run._id.slice(-6).toUpperCase()}</span>
        </div>
        <span className={`status ${STATUS_CLS[run.status]}`}>
          <i className="led" />
          {run.status}
        </span>
      </header>

      <div className="feed">
        {events.length === 0 && <div className="feed-empty">awaiting telemetry…</div>}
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
        <ReleaseControl proposal={pending} authed={authed} canApprove={canApprove} onSignIn={onSignIn} />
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
  const clock = useSessionClock();

  const authed = !!user;
  const canApprove = authed && roleCanApprove(role);
  const autopilot = runs?.find((r) => r.mode === "autopilot" && r.scenario === "cleanup-test-customers");
  const interlock = runs?.find((r) => r.mode === "interlock" && r.scenario === "cleanup-test-customers");
  const tregRun = runs?.find((r) => r.scenario === "competitor-intel");
  const hasRuns = Boolean(autopilot || interlock);
  const held = runs?.filter((r) => r.status === "paused").length ?? 0;

  return (
    <div className="app">
      <header className="console">
        <div className="console-top">
          <div className="brand">
            <Mark />
            <div className="brand-txt">
              <h1>INTERLOCK</h1>
              <span className="brand-sub">AGENT CONTROL PLANE</span>
            </div>
          </div>
          <div className="controls">
            {authed ? (
              <div className="identity" title="Signed in with WorkOS AuthKit">
                <span className="who">{user?.email}</span>
                <span className={`rolebadge ${canApprove ? "is-approver" : "is-viewer"}`}>
                  {role ?? "approver"}
                </span>
                <button className="btn btn-ghost" onClick={() => signOut()}>Sign out</button>
              </div>
            ) : (
              <button className="btn" disabled={isLoading} onClick={() => signIn()}>
                Sign in · WorkOS
              </button>
            )}
            <button className="btn btn-primary" onClick={() => start({})}>Run scenario</button>
            <button className="btn btn-ghost" onClick={() => reset({})}>Reset</button>
          </div>
        </div>
        <div className="console-strip">
          <span className="tele"><i className="led led-live" /> SYSTEM LIVE</span>
          <span className="tele">RUNS <b>{pad2(runs?.length ?? 0)}</b></span>
          <span className="tele">HELD FOR REVIEW <b className={held ? "hot" : ""}>{pad2(held)}</b></span>
          <span className="tele">AUTH <b>{authed ? "WORKOS" : "GUEST"}</b></span>
          <span className="tele grow">SESSION {clock} UTC</span>
        </div>
      </header>

      {!authed && (
        <div className="notice">
          <i className="led led-amber" />
          <span>
            <b>Demo mode.</b> Anyone can watch the agents run. Releasing or aborting a
            risky action requires a verified WorkOS session — enforced in Convex.
          </span>
        </div>
      )}

      {!hasRuns ? (
        <div className="briefing">
          <span className="micro">scenario · cleanup-test-customers</span>
          <h2>Same agent. Same dangerous action. Two outcomes.</h2>
          <p>
            An AI agent clears “test” Stripe customers — but three live paying accounts
            match the filter. Press <b>Run scenario</b> to watch <b>Autopilot</b> delete
            them with no gate, while <b>Interlock</b> halts and waits for a human. Every
            line below streams live from Convex.
          </p>
          <button className="btn btn-primary" onClick={() => start({})}>▶ Run scenario</button>
        </div>
      ) : (
        <main className="grid">
          {autopilot && (
            <RunPanel run={autopilot} authed={authed} canApprove={canApprove} onSignIn={signIn} />
          )}
          {interlock && (
            <RunPanel run={interlock} authed={authed} canApprove={canApprove} onSignIn={signIn} />
          )}
        </main>
      )}

      <section className="treg-section">
        <div className="treg-head">
          <div className="treg-copy">
            <span className="micro">governed execution · live</span>
            <h2>Real tools, spend-capped, human-released</h2>
            <p className="treg-sub">
              The agent requests a <b>real</b> external call through the Treg Convex
              component. Interlock holds it; on release, Convex runs it under a{" "}
              <span className="chip">$0.05</span> ceiling and logs the receipt.
            </p>
          </div>
          <div className="treg-input">
            <input
              className="field"
              value={domain}
              onChange={(e) => setDomain(e.target.value)}
              placeholder="domain · e.g. convex.dev"
            />
            <button className="btn btn-primary" onClick={() => requestLiveTool({ domain })}>
              Request tool run
            </button>
          </div>
        </div>
        {tregRun && (
          <RunPanel run={tregRun} authed={authed} canApprove={canApprove} onSignIn={signIn} />
        )}
      </section>

      <footer className="foot">
        <span>INTERLOCK</span>
        <span className="foot-stack">
          <b>Convex</b> realtime + scheduler · <b>WorkOS</b> verified auth · <b>Treg</b> spend-capped execution
        </span>
        <span className="foot-bb">BUILD BREAK</span>
      </footer>
    </div>
  );
}
