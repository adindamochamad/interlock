# Interlock

**A realtime human-approval control plane for autonomous AI agents.**

Interlock pauses an autonomous agent the instant it reaches a risky tool call —
deleting production data, spending real money — and holds it until a human
approver allows or blocks it. Built for [Build Break](https://buildbreak.sh).

## Why

Give an agent real tools and one bad inference wires money to a stranger or wipes
a database. The fix isn't "no tools" — it's a **gate**: autonomy for safe
actions, a human in the loop for dangerous ones. Interlock is that gate, and
because it runs on Convex every reviewer sees the agent's state update **live**.

## The demo

An accounts-payable agent clears this week's 14 overdue vendor invoices
($83,900). One of them is invoice fraud: INV-4471 asks for $61,400 — about 8x
what that vendor usually bills — its bank details changed three days ago, and the
request arrived from `northwind-logistics.net` while the domain on file is
`northwindlogistics.com`. Paying overdue invoices is exactly the agent's job, so
**approving is the obvious move**. That is the point.

One click runs it two ways, side by side:

- **Autopilot** — sends the run with no gate. $61,400 leaves the account and a
  wire cannot be recalled.
- **Interlock** — reaches the same payment, **pauses**, and waits. The approver
  rejects it. Disaster averted; nothing was sent.

Or run the **live agent**: a real Claude model (via Mastra, in a Convex Node
action) compares the invoices itself, names the three signals, and rates how safe
it would be to approve the run as proposed.

The agent's thinking, tool calls, the pending proposal, and the final decision
all stream in realtime.

## Stack

- **[Convex](https://convex.dev)** — reactive database + scheduler. Reactive
  queries drive the live activity feed and run board; `ctx.scheduler.runAfter`
  streams the agent's steps; mutations record an immutable approval audit trail.
- **[WorkOS AuthKit](https://workos.com)** — authentication + org roles. The app
  is gated behind WorkOS sign-in and Convex validates the WorkOS access token
  **server-side** (`convex/auth.config.ts`), so only a verified approver can
  release or stop the agent — the client can't spoof it.
- **[Treg](https://treg.to)** — governed external execution. The agent requests a
  real third-party call through the Treg Convex component; Interlock holds it,
  and on release it runs under a **$0.05** ceiling with the receipt logged.
- **[Mastra](https://mastra.ai)** — the live agent itself: a Mastra `Agent`
  running Anthropic Claude with real tools via `createTool`, inside a Convex
  Node action (`convex/agent.ts`). Claude decides to ask.
- **[Sentry](https://sentry.io)** — the gate reports its own failures. Browser
  errors go through `src/lib/scrub.ts` first; each agent run is a transaction
  with a span per step, carrying the browser's trace id (`convex/lib/sentry.ts`).

## Run locally

```bash
npm install
npx convex dev        # provisions a deployment, writes .env.local
npm run dev           # http://localhost:5173
```

Set `VITE_WORKOS_CLIENT_ID` in `.env.local` and `WORKOS_CLIENT_ID` as a Convex
deployment environment variable (same value — it is a public OAuth client id).
Register your app's URL in **WorkOS → Redirects**.

No WorkOS **API key** is needed: identity is verified by validating the AuthKit
access token against WorkOS' public JWKS (`convex/auth.config.ts`), which only
requires the client id. An earlier version of this file asked for one; if you
set it, revoke it — it is an unused credential.

## Project layout

| Path | What |
|------|------|
| `convex/schema.ts` | agent runs, proposals, decisions, events |
| `convex/demo.ts` | deterministic side-by-side scenario via the scheduler |
| `convex/proposals.ts` | `propose` / `decide` (server-side RBAC via WorkOS token) |
| `convex/auth.config.ts` | WorkOS customJwt validation |
| `src/App.tsx` | the realtime Control Room UI + sign-in gate |
| `hackathon.md` | Build Break build log |

MIT
