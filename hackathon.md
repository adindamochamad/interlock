# Hackathon log

- **Project:** Interlock
- **Event:** Build Break
- **What it does:** Realtime team approval control plane that pauses an autonomous AI agent before a risky tool call (deleting production, spending real money) until a human approver allows it.
- **Live app:** https://adindamochamad.github.io/interlock/
- **Repo:** https://github.com/adindamochamad/interlock
- **Frontend:** GitHub Pages (gh-pages branch), Vite + React 19
- **Convex deployment:** https://mild-horse-666.convex.cloud
- **Components:** @listeningkit/treg
- **Partner stack:** convex, workos, treg
- **Convex features:** schema, indexes, reactive queries, mutations, scheduled functions, RBAC-gated mutations, server-side auth (customJwt), a registered component, actions
- **Auth:** WorkOS AuthKit (access tokens validated server-side in Convex via customJwt)
- **AI models:** none
- **Started:** 2026-12-23T13:03:00Z
- **Last updated:** 2026-12-23T17:30:00Z

## Partner evidence

- **Convex:** reactive queries drive a live agent activity feed and a side-by-side run board; the Convex scheduler (`ctx.scheduler.runAfter`) streams the agent's steps in realtime; an approver-only mutation records every decision in an immutable audit trail; indexes on runId/status/org (`convex/schema.ts`, `convex/agentRuns.ts`, `convex/proposals.ts`, `convex/events.ts`, `convex/demo.ts`)
- **WorkOS:** AuthKit sign-in gates the risky decision — anyone can watch the live demo, but approving/rejecting requires a verified WorkOS session (`@workos-inc/authkit-react`); Convex validates the WorkOS access token server-side on every authenticated call via a customJwt provider; `proposals.decide` reads the verified identity + org role from the token (`ctx.auth.getUserIdentity()`) so only an approver can release/stop the agent — the client cannot spoof it (`convex/auth.config.ts`, `src/main.tsx`, `src/App.tsx`, `convex/proposals.ts`)
- **Treg:** the official `@listeningkit/treg` Convex component is registered (`convex/convex.config.ts`, with `TREG_TOKEN` bound into the component) and used from a Convex action to run a REAL, spend-capped external tool call (`spyfu.google.domain.competitors`, $0.05 cap) once a human approves; the result + an audit receipt are logged. Verified live: a real call returned actual competitor data for `convex.dev` (`convex/treg.ts`, `convex/convex.config.ts`, `convex/proposals.ts`, `src/App.tsx`)

## Log

### 2026-12-23 - working tree
Scaffolded the app and built the realtime core. Convex schema for agent runs, risky action proposals, an immutable approval decision trail, and an `events` activity stream, with indexes on runId/status/org. Provisioned a cloud dev deployment and pushed the schema + functions (indexes agentRuns.by_org, proposals.by_run, proposals.by_status, decisions.by_proposal, events.by_run are live).

Reactive queries (`events.listByRun`, `proposals.listByRun`, `agentRuns.list`) power a live feed and run board. `convex/demo.ts` runs a deterministic side-by-side scenario ("cleanup-test-customers"): the SAME risky action under two modes — Autopilot executes a bulk Stripe delete with no gate, Interlock pauses for human approval — streamed step-by-step via the Convex scheduler (`ctx.scheduler.runAfter`). The `proposals.decide` mutation resolves the run (approve→executed/completed, reject→blocked/aborted).

Wired WorkOS AuthKit for real auth. `src/main.tsx` mounts `<AuthKitProvider>` + `<ConvexProviderWithAuth>` (a bridge hook passes WorkOS's access token to Convex); `src/App.tsx` gates the whole app behind a WorkOS sign-in and reads the live user + org role from `useAuth()`. `convex/auth.config.ts` registers WorkOS as a customJwt provider so Convex fetches WorkOS' JWKS and validates the token on every authenticated call. `proposals.decide` now derives identity and role from `ctx.auth.getUserIdentity()` (the verified token) — unauthenticated or non-approver callers are rejected server-side; the client cannot spoof who it is.

### 2026-12-23 - deploy
Published a public repo (`github.com/adindamochamad/interlock`) and deployed the frontend to GitHub Pages at https://adindamochamad.github.io/interlock/ (built with base `/interlock/`; the app computes its WorkOS redirect URI from its own origin + base path). Verified the live URL returns 200 and serves the built app (title, hashed `/interlock/assets/*`, `#root`). The deployed SPA talks to the Convex cloud deployment and the WorkOS AuthKit staging instance. Remaining to complete login end-to-end: register `https://adindamochamad.github.io/interlock/` under WorkOS → Redirects (and allow the origin for CORS), plus enable a WorkOS sign-in method.

### 2026-12-23 - public demo mode
Removed the full login wall. The live URL now renders the Control Room for anyone and the deterministic scenario runs without auth — critical so a judge opening the URL always sees the app working, never an empty/error page. Approving or rejecting a proposal still requires a verified WorkOS session (enforced in `proposals.decide` via `ctx.auth.getUserIdentity()`); unauthenticated visitors see a "Sign in with WorkOS to decide" prompt. Verified live: loads without login, Run scenario streams Autopilot→completed and Interlock→paused, and the approval card is WorkOS-gated.

### 2026-12-23 - Treg (third partner)
Wired real, spend-capped tool execution with the official `@listeningkit/treg` Convex component. Registered it in `convex/convex.config.ts` and bound the deployment's `TREG_TOKEN` into the component (components are isolated from app env). `convex/treg.ts` adds `requestLiveTool` (the agent asks to run a real external tool, which pauses for approval) and an `execute` internal action that, once a human approves, calls `treg.call(ctx, { owner, endpoint, params, maxCostUsd: 0.05 })` against `spyfu.google.domain.competitors` and logs the result + receipt; `proposals.decide` schedules it for non-simulated proposals. The hero Stripe-delete scenario stays simulated (never touches real Stripe). Verified end-to-end: a real Treg call returned live competitor data for `convex.dev`, and the "Governed execution — live via Treg" panel is live on the deployed site, WorkOS-gated.

Mastra (agent loop) remains the optional next partner; the current app genuinely uses Convex + WorkOS + Treg.
