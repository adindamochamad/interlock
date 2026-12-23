# Interlock

**A realtime human-approval control plane for autonomous AI agents.**

Interlock pauses an autonomous agent the instant it reaches a risky tool call —
deleting production data, spending real money — and holds it until a human
approver allows or blocks it. Built for [Build Break](https://buildbreak.sh).

## Why

Give an agent real tools and one bad inference wipes a Stripe account or burns a
budget. The fix isn't "no tools" — it's a **gate**: autonomy for safe actions, a
human in the loop for dangerous ones. Interlock is that gate, and because it runs
on Convex every reviewer sees the agent's state update **live**.

## The demo

One click runs the same scenario two ways, side by side:

- **Autopilot** — the agent bulk-deletes "test" Stripe customers with no gate and
  destroys 3 live paying accounts ($48,200 MRR). Irreversible.
- **Interlock** — the agent reaches the same delete, **pauses**, and waits. The
  approver rejects it. Disaster averted; 0 deletions.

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
- **Treg** / **Mastra** — real gated tool execution and the agent loop
  (in progress).

## Run locally

```bash
npm install
npx convex dev        # provisions a deployment, writes .env.local
npm run dev           # http://localhost:5173
```

Set `VITE_WORKOS_CLIENT_ID` in `.env.local` and `WORKOS_API_KEY` /
`WORKOS_CLIENT_ID` as Convex deployment environment variables (WorkOS dashboard
values). Register your app's URL in **WorkOS → Redirects**.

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
