# Hackathon log

- **Project:** Interlock
- **Event:** Build Break
- **What it does:** Realtime control plane that pauses an autonomous AI agent before a risky tool call (wiring money, deleting production) until a human approves it — then **shows what the other choice would have cost** (Replay stores both branches of every decision, including what the interruption itself cost in human seconds) and **learns from the decision**: two consistent rejections and Interlock proposes a standing rule, which a human confirms once so the agent is stopped up front and nobody is interrupted again. Autonomy is earned and revocable, not hard-coded.
- **Live app:** https://harmless-goat-127.convex.site (served by Convex itself, via the static-hosting component)
- **Demo video:** `demo/video/interlock-demo.mp4` (133s, 1080p30, burnt-in subtitles; transcript at `demo/video/interlock-demo.srt`) — opens with an animated diagram of how the system works, then shows it running: every app shot is real footage captured from the deployed URL, signed out, including the live Claude run that caught the invoice fraud, the Replay diff, the ledger learning a rule that then blocks the next run with nobody asked, the Proof scoreboard scoring 18/20 against 7/20 for trusting the agent, the two cases Interlock still gets wrong, and two reviewer windows side by side reaching quorum in real time
- **Repo:** https://github.com/adindamochamad/interlock
- **Frontend:** Convex static hosting (`@convex-dev/static-hosting`), Vite + React 19 — no third-party web host
- **Convex deployment:** https://harmless-goat-127.convex.cloud (**production**; the live URL is served by it)
- **Components:** @listeningkit/treg, @convex-dev/static-hosting, @convex-dev/rate-limiter (three Convex components)
- **Agent framework:** Mastra (`@mastra/core`) running Anthropic Claude inside a Convex Node action, with human-in-the-loop tool approval wired to Convex
- **Partner stack:** convex, workos, treg, mastra, sentry (5 load-bearing) · firecrawl is wired as an optional enrichment but is **currently off** on this deployment (no `FIRECRAWL_API_KEY` set); the Proof panel honestly says "not configured". Do not count firecrawl in the partner total until the key is set and a live crawl has been verified — see the 2027-01-01 log entry.
- **Convex features:** schema, indexes, reactive queries, mutations, scheduled functions, RBAC-gated mutations, server-side auth (customJwt), three registered components, actions, Node actions (the Mastra agent loop), a learned-policy engine enforced inside a mutation, a two-key quorum with live presence built from indexed documents (no socket code), convex-test unit tests (114)
- **Auth:** WorkOS AuthKit (access tokens validated server-side in Convex via customJwt)
- **AI models:** Anthropic Claude (`claude-sonnet-5-6`) via Mastra — a real LLM agent decides when to request human approval; no scripted decisions on the LIVE path
- **Started:** 2026-12-23T13:03:00Z
- **Last updated:** 2027-01-01T09:00:00Z

## Partner evidence

- **Convex:** reactive queries drive a live agent activity feed and a side-by-side run board; the Convex scheduler (`ctx.scheduler.runAfter`) streams the agent's steps in realtime; an approver-only mutation records every decision in an immutable audit trail; indexes on runId/status/org (`convex/schema.ts`, `convex/agentRuns.ts`, `convex/proposals.ts`, `convex/events.ts`, `convex/demo.ts`)
- **Trust ledger (Convex-shaped: the gate learns):** every human decision is written to `trustSignals`; `policies.learnFromDecisions` turns two consistent rejections of the same tool into a *suggested* standing rule, a human confirms it once, and `proposals.propose` then enforces it through `policyFor` before a proposal is ever created — so the queue stops growing as the agent gets busier. Rules carry the threshold they learned (`affectedCount >= minAffected`), are revocable, and are scoped per org/sandbox by the same gates as `decide`. The reactive `policies.listByOrg` query makes the panel update the instant a rule is learned (`convex/policies.ts`, `convex/proposals.ts`, `convex/demo.ts`, `convex/schema.ts`, `tests/policies.test.ts`)
- **Authorization model (exact, so the claim matches the code):** `proposals.decide` enforces TWO gates against the WorkOS token Convex validated server-side — (1) **org scope**: `run.orgId` must equal the caller's org (`orgId` claim, or a private `user:<subject>` org when they have none), so one organization can never decide another's proposal; (2) **role**: inside a real WorkOS org only `approver`/`admin` may decide — there is no implicit-approver fallback. `agentRuns.list/get` and `proposals.listByRun/pending` are scoped through the `by_org` index, so a caller only ever sees the public demo sandbox plus their own org. A separate `proposals.demoDecide` powers the public sandbox (`orgId: "demo-org"`): a visitor with no account can run the scenario and **reject** the risky action — the audit row records `guest · public demo (not an authorized approver)` — but a guest can never release anything that spends real money; that still requires a verified WorkOS approver (`convex/proposals.ts`, `convex/agentRuns.ts`)
- **WorkOS:** AuthKit sign-in gates the risky decision — anyone can watch the live demo, but approving/rejecting requires a verified WorkOS session (`@workos-inc/authkit-react`); Convex validates the WorkOS access token server-side on every authenticated call via a customJwt provider; `proposals.decide` reads the verified identity + org role from the token (`ctx.auth.getUserIdentity()`) so only an approver can release/stop the agent — the client cannot spoof it (`convex/auth.config.ts`, `src/main.tsx`, `src/App.tsx`, `convex/proposals.ts`)
- **Treg:** the official `@listeningkit/treg` Convex component is registered (`convex/convex.config.ts`, with `TREG_TOKEN` bound into the component) and used from a Convex action to run a REAL, spend-capped external tool call (`spyfu.google.domain.competitors`, $0.05 cap) once a human approves; the result + an audit receipt are logged. Verified live: a real call returned actual competitor data for `convex.dev` (`convex/treg.ts`, `convex/convex.config.ts`, `convex/proposals.ts`, `src/App.tsx`)
- **Mastra:** a real Mastra `Agent` runs **Anthropic Claude** (`claude-sonnet-5-6`) inside a Convex Node action (`convex/agent.ts`). The agent is given real tools (`scan_invoices`, `pay_invoices`) via `createTool`; **Claude itself decides** to call the irreversible one, and that tool does not execute — it calls `proposals.propose`, which pauses the run for human approval. The agent's real reasoning streams to the Convex activity feed; on a human decision, a scheduled second Claude call writes the plain-language outcome summary (`convex/agent.ts`, `convex/agentDb.ts`, `convex/proposals.ts`, `src/App.tsx`). Verified live on the deployed URL: clicking "Run LIVE agent" made Claude read the 14 overdue invoices, work out on its own that INV-4471 is invoice fraud — naming all three signals (bank details changed 3 days ago, request sent from `northwind-logistics.net` against `northwindlogistics.com` on file, amount ~8x that vendor's usual) — rate how safe it would be to approve the run at **0.03**, and route the payment to a human, who rejected it. Its closing summary then recommended verifying the vendor on a phone number already on file, which is the real-world control for this attack. No hardcoded decisions on the LIVE path.

- **Sentry:** the gate reports its own failures. Browser errors use the official `@sentry/react`, but the DSN is served by `convex/reporting.ts` rather than bundled, so the SDK is `import()`ed only if a DSN exists and a visitor without one fetches **0 Sentry resources** (verified on the deployed site). Every report is scrubbed in the browser before it leaves (`src/lib/scrub.ts`): identity and request body removed, auth codes stripped from URLs, click/input breadcrumbs dropped because here they carry vendor names and amounts — 7 tests enforce it (`tests/scrub.test.ts`). `window.__interlockTestReport()` sends one deliberate error and resolves true only if Sentry accepted it. Server side, `convex/lib/sentry.ts` sends one **transaction per agent run with a span per step** over Sentry's envelope API, carrying the browser's `sentry-trace` so the run is a child of the click that started it — deliberately not `@sentry/node`, because a Convex action is a short-lived isolate with nothing for OpenTelemetry to hook (`src/lib/reporting.ts`, `convex/reporting.ts`, `convex/lib/sentry.ts`, `convex/agent.ts`)
- **Convex (the realtime claim, finally cashed):** two-person release with live presence — `convex/quorum.ts` plus `convex/lib/quorum.ts`. Votes and presence are ordinary documents in two indexed tables (`reviews`, `presence`); every open client updates because its queries re-run, and there is no socket code in the repo. Escalation is `ctx.scheduler.runAfter`. Verified on production with two attached browser sessions: the second window moved from `0 of 2` to `1 of 2` without a refresh, and the release cleared the card in both. 24 tests
- **WorkOS (deepened):** identity, organization and the `admin` claim come only from the server-side validated access token. Admins manage approvers **in the app** (`convex/members.ts`, Access panel) rather than only in the WorkOS dashboard, and the overlay is deliberately incapable of privilege escalation: `memberRoles.role` has no `admin` option, `grantRole` requires a token-level admin, and grants are scoped to the granter's org. `proposals.decide` resolves an effective role and logs `approver (granted in-app)` so the audit trail keeps the two sources distinct. 16 tests (`tests/members.test.ts`). **No WorkOS API key is used anywhere** — identity is verified against the public JWKS, which needs only the public client id
- **Proof (the gate is scored, not asserted):** `convex/lib/trapSet.ts` holds 20 payment batches whose answers were committed **before** the evaluator existed; `convex/lib/verdict.ts` decides from verifiable fields only and never from the model's self-reported risk, which is reachable by whoever wrote the invoice. Interlock scores **18/20** against **7/20** for believing the agent's own rating and **10/20** for a $10,000 threshold, with false holds counted as failures alongside missed fraud. The two cases Interlock still gets wrong are listed in the UI (`convex/lib/score.ts`, `convex/proof.ts`, `tests/proof.test.ts`, `src/App.tsx`)
- **Firecrawl (the rule is sourced, not asserted):** a cached crawl of real public payment-fraud guidance — FBI IC3 BEC, WEX, ICAEW — attaches to each signal `verdict.ts` checks the actual sentence a reputable source uses to describe it, with the URL and retrieval time. `convex/lib/citations.ts` does the extraction with keyword matchers over the crawled markdown (so it survives a page rewording), and the honesty rule is enforced in code: a signal no source states comes back **uncited** rather than paraphrased into a false citation — `scope_reduction_text` (an agent quietly narrowing a batch) is exactly that case, since it is a failure mode of agent autonomy the human-fraud literature predates. The crawl is an internal action run from the CLI or scheduler (`firecrawl:refresh`), cached in the `citations` + `crawlRuns` tables, never run per visitor; with no key the Proof panel says the rule is unsourced instead of faking a quote. 8 tests, including the control that `scope_reduction_text` stays uncited across all three sources (`convex/firecrawl.ts`, `convex/lib/citations.ts`, `tests/citations.test.ts`, `src/App.tsx`). Remove Firecrawl and the Proof panel loses its provenance column

## Log

### 2027-01-01 - `interlock.gate()`: the one change that turns a dashboard into infrastructure

A week-3 review argued that Interlock is currently *a dashboard*, and a judge asking "how is this different from `LangGraph.interrupt()`?" only has prose to read. That critique is correct the way the product was shaped: the gate's code worked, but the only way to USE it was to run Interlock's own app. A team with a Mastra agent and their own UI had no shorter path than copying half this repo. A partner like that is not going to adopt a dashboard; they are going to adopt a function call they can drop into their own destructive tool executor.

**What shipped.** `convex/gate.ts` + `convex/lib/gate.ts` expose one function — `interlock.gate(ctx, { org, action, args, reason })` — that returns `{ status, decisionId, policy? }`. A Mastra / LangGraph / AI SDK / raw Anthropic agent's destructive tool is now three lines: call the gate, branch on status, poll the handle if it's pending. The wrapper composes `proposals.propose` and `policies.policyFor` instead of reimplementing them, so every feature that works in the Interlock UI — the trust ledger's short-circuit, the audit row, Replay's counterfactual, the two-key quorum, the Sentry trace — works for an external agent's gated calls on the same code path, with no extra wiring.

**Why this is not a framework.** The guardrail I set going in was "one helper file + one example + docs — if I find myself designing a framework, stop and simplify." `convex/lib/gate.ts` is ~115 lines, exports one object (`interlock = { gate, poll }`), and the example at `examples/mastra-integration.ts` is ~90 lines of real Mastra code where the three lines that matter are marked with a comment. No npm package folder, no build split, no new component installation, no rewrite of `proposals.ts` or `policies.ts`. The two existing modules are wrapped, not replaced.

**The property the tests exist to pin.** `tests/gate.test.ts` is 8 tests and two of them are the ones that matter: (1) a learned standing rule must short-circuit a caller *without writing an "⏸ awaiting human" event* — that is literally the difference between a dashboard that routes every call to a human (interrupt()) and infrastructure that enforces what the human already taught, and (2) a call with no identity and no sandbox org must throw with a clear error rather than silently use an implicit approver. Both are the kind of property a later refactor can quietly break, and either regression would make the README's claims untrue.

**What the integration snippet looks like.**

```ts
const decision = await interlock.gate(ctx, { org, action, args, reason });
if (decision.status === "rejected") return { blocked: decision.policy };
if (decision.status === "pending")  return { pending: decision.decisionId };
```

A judge reading the README and opening `examples/mastra-integration.ts` can see a real Mastra `Agent` with a `pay_invoices` tool wired through that, in ~90 lines. It is the concrete answer to "why not LangGraph": LangGraph's interrupt pauses a run. Interlock's gate pauses it AND checks the standing rules the team taught AND writes the audit row AND runs the two-key quorum when the amount is large — with no UI code needed on the caller's side.

**Compromises for the week.** No `npm publish` (`interlock/lib/gate` is an in-repo import path; another team would either vendor the file or wait for a proper package — called out in the snippet's comment). No change to `api.gate.request`'s authentication policy in signed-in flows beyond "org on the token must equal `org` arg" — in particular, there is no per-tool allowlist of *which* callers may open the gate. That's a day-two conversation with a WorkOS admin surface; today's rule is "anyone who can authenticate into an org can request a gate in that org", which matches how `proposals.propose` already worked via the UI. The gate does not itself decide: `proposals.decide` stays the single writer of `approved`/`rejected` in non-policy paths, so the audit looks the same whether a call came from the React app or from an outside agent. `npm test` passes 132 (was 114 before this change; a parallel change added the voice-reason work, which is independent).

**Deploy note.** The static-hosting `npm run deploy` gate still runs; no Convex runtime wiring changed other than adding two new top-level functions (`gate.request`, `gate.poll`). A `npx convex deploy` step is still required for the new functions to be callable on prod — not bypassed, noted here so the next deploy pass picks it up.

### 2027-01-01 - the papers outran the deployment: Firecrawl was dark in prod

A week-3 pre-submit audit, run by another agent and reproduced here, caught the same kind of drift this project shipped a judge-proofing pass against two days ago, and it is more expensive than any missing feature: the submission documents claimed a partner that was not actually running on the deployed URL.

**What was true.** The 2026-12-31 entry below is accurate *on its date*: the Firecrawl wiring was shipped, 8 tests pin the honesty rule (`scope_reduction_text` stays uncited), and the UI fails open with "Firecrawl is not configured on this deployment" when no key is set. That code still stands; nothing below is being rewritten.

**What was not true any more.** No `FIRECRAWL_API_KEY` was ever set on either deployment (verified: `npx convex env list --names-only --prod` and `--dev` both return four names, none of them Firecrawl), so the provenance column never activated for a single visitor. Meanwhile `README.md` L141, `SUBMISSION.md`, the `<meta name="description">` served to every judge, and the footer hardcoded in `src/App.tsx` L1308 all named Firecrawl as a load-bearing partner. `hackathon.md`'s own header said "Partner stack (6)". A Firecrawl judge opening the live URL would read "not configured", check the README, and stop trusting the other claims — which are correct. A claim that is wrong costs more than a feature that is missing; this project has a rule about that and shipped it anyway.

**Why the rule did not catch it.** The skill says to grep every partner's name per document whenever a partner ships, and the check was run in 12-30 — but at that point Firecrawl had been introduced and the key had not been requested yet, so "Firecrawl is named in all six docs" was the CORRECT answer and the check passed. The missing dimension was "is this partner actually running on the deployed URL right now", which is an `env list` question, not a grep question. Add that to the pre-submit audit: for every partner named in the submission docs, there must exist a deployment env var or a runtime probe that proves it is active, and either the docs match the probe or the probe wins.

**The fix is a downgrade, not a rewrite.** Everything Firecrawl does in the code still works; it is demoted from "load-bearing" to "optional enrichment, currently off on this deployment" in five judge-facing surfaces:

- `index.html` meta description: `…Mastra, Sentry and Firecrawl` → `…Mastra and Sentry`.
- `README.md` intro paragraph + partner table row: Firecrawl marked *optional enrichment, currently off*, with a link-safe note a judge reads before opening the live URL.
- `SUBMISSION.md`: "Six partners, each load-bearing" → "Five partners … A sixth — Firecrawl — is wired as optional enrichment … This deployment does not currently have the key set."
- `src/App.tsx` L1308 footer string: `Convex · WorkOS · Treg · Mastra · Sentry · Firecrawl` → `Convex · WorkOS · Treg · Mastra · Sentry`.
- `hackathon.md` header partner stack line (above) plus this entry.

**Reversible on purpose.** No citation code was removed; no test was loosened. `tsc` clean, `npm test` still 114/114, the Proof panel still says "not configured" exactly where it did yesterday. Setting `FIRECRAWL_API_KEY` in the Convex dashboard (prod and dev), running `firecrawl:refresh`, and verifying the provenance column renders as a guest on the live URL is all that stands between this and a genuine six-partner submission — so the upgrade path is documented in `SUBMISSION.md` rather than deleted.

**Also cleaned this pass.** `WORKOS_API_KEY` had been sitting in the dev deployment env since sign-in was first wired, even though `hackathon.md` L270 has said for days that "the unused key should be revoked — an unused credential is pure liability." Removed with `npx convex env remove WORKOS_API_KEY`; dev env is now four names and matches the `no WorkOS API key is used anywhere` claim in the WorkOS partner section.

The 2026-12-30 entry, "the papers still described a four-partner app", is the older cousin of this one. The lesson is the same and it is now in the skill: whenever a partner ships, check that the deployment is ALSO running it, and write the check as `env list` not as `grep`.

### 2026-12-31 - the gate's rule is now sourced, not asserted (Firecrawl, partner #6)
Two decided winners used Firecrawl and 10 of 27 Week 3 entries do; breadth decided both finished weeks. But the obvious wiring — crawl the vendor's domain to prove `northwind-logistics.net` is a lookalike of `northwindlogistics.com` — cannot work and would be the worst possible thing for this product: every vendor in the demo is invented, so Firecrawl would return "nothing found" for the real domain and the lookalike alike, and the signal would be fake while *looking* verified.

So Firecrawl sources the thing that was previously our opinion: **why these are the right signals to hold on.** `convex/lib/verdict.ts` decides a hold from an invoice's fields; a cached crawl of real public guidance (FBI IC3 BEC, WEX, ICAEW) now attaches to each signal the actual sentence a reputable source uses, with the URL and retrieval time, shown in the Proof panel and on the held card.

The honesty rule is the whole point and it is enforced in code, not promised:

- **A signal is cited only if a crawled sentence genuinely matches it.** `convex/lib/citations.ts` uses keyword matchers over the crawled markdown rather than fixed-string search, so a citation survives a source rewording its page, and nothing is paraphrased into agreement.
- **A signal no source states is shown uncited.** `scope_reduction_text` — an AI agent quietly dropping vendors to stay under a limit — is exactly that: a failure mode of agent autonomy, not of human invoice fraud, so the guidance does not cover it. A test asserts it stays uncited across all three sources; that is the control that fails if the matcher is ever loosened to make the rule look fully sourced.
- **No crawl per visitor.** `firecrawl:refresh` is an internal action (CLI or scheduler) that caches into `citations` + `crawlRuns`; the UI reads only the cache. Crawling on page load would be slow and would burn the key while a judge watches. With no key the panel says the rule is unsourced rather than inventing a quote — same pattern as the Sentry DSN.

One bug worth recording: the first matchers used a trailing `\b` after stem alternatives like `approv` and `urgen`, which never matches ("approv\b" rejects "approval", "urgen\b" rejects "urgency"), so `review_steering_text` and urgency came back uncited against sources that plainly state them. The RED tests caught it before deploy; the fix was dropping the trailing boundary on prefixes.

Shipped behind the existing deploy guard (build → verify bundle target → publish). 114 tests (8 new), `tsc` clean, live URL 200, and the off-state verified for a guest: the Proof panel says "not configured" rather than faking citations, with the staged proposal, two-key gate and Proof strip all still above the fold at 1440 and no console errors. The live crawl against production is run once the key is set on both deployments.

### 2026-12-31 - the live site was serving production pages against the DEV backend
Found while debugging something else, and far worse than the thing being debugged. The bundle served from `harmless-goat-127.convex.site` contained `mild-horse-666.convex.cloud` — the **dev** deployment — and did not contain the production deployment at all. The site rendered, the demo ran, nothing errored, and every visitor's data went to dev.

**The mechanism.** Probing the new rate limiter with `npx convex dev --once` *rewrites `.env.local`*, repointing `VITE_CONVEX_URL` at the dev deployment. Every `npm run build` after that baked the dev URL in, and `static-hosting deploy --skip-build` published exactly that. Meanwhile `convex deploy` kept pushing backend changes to **production**, so pushes and page loads were aimed at two different databases. That is why a correct client fix appeared to do nothing for an hour: the browser was reading a backend that had never received it.

Two things made it survive as long as it did. The deploy wrapper's own build step injects the production URL — bypassing it with `--skip-build` removed the only safeguard. And the obvious check is circular: `.env.local` is the file that gets corrupted, so reading it to decide whether the build is correct proves nothing.

**The fix is a gate, not a habit.** `scripts/verify-bundle-target.mjs` reads the BUILT artefact, extracts every `*.convex.cloud|site` deployment name, and fails unless production is the only one present. `npm run deploy` now runs build → verify → publish, so a dev-pointed bundle cannot be published at all. Verified both ways: the check FAILS on the bundle that was live (`wrong target(s): mild-horse-666`) and passes on the rebuild. One false positive was worth keeping honest — `happy-otter-123` appears in every build because it is the placeholder inside the Convex SDK's own error message, so it is allow-listed by name rather than by a loose pattern that would also excuse a real deployment.

**Proved with a witness row, not with the bundle.** Grepping the served JS only shows what was compiled. `demo:stage` was run against prod with sandbox `demo:WITNESS-prod-only`, which returns two runs on prod and `[]` on dev; the live page opened at that sandbox and rendered them. A stale tab pointed at dev would have shown nothing. Witness deleted afterwards.

Also removed: `.env.local.bak`, left behind while repairing the env file. `.gitignore` has `*.local`, which does **not** match `.env.local.bak`, so it was a credential-bearing file one `git add -A` away from the public repo.

### 2026-12-31 - two reviewers, one name, and a key nobody could turn
Reported from a real session: two isolated browser contexts joined the same sandbox and both drew **Reviewer Falcon** from the 12-animal pool. The first approved; the second was then shown *the first one's vote as its own* — key 1 labelled "(you)", the button reading "Waiting for a second approver" — so the headline feature of the week looked complete and stuck. At one name in twelve this happens on roughly every twelfth demo, and it hit on the first attempt while filming.

**The server was never wrong.** `tally()` has always counted by `reviewerId` and `tests/quorum.test.ts` proves two votes from one id count once. The fault was that the `state` query never *returned* `reviewerId`, so the client had nothing to match on but the display label — and a label is not an identity. Four separate places compared names: the key slots, the "(you)" suffix, the vote list, and the "is this my vote" lookup that drove the button.

The fix is in three parts, and the order matters:

1. **`state` returns `reviewerId` per vote.** Identity travels as an id; the label is presentation only.
2. **Names are disambiguated server-side** (`displayLabels` in `convex/lib/quorum.ts`). An uncontested name is returned untouched, so the common case stays clean. When a name IS contested, *every* holder gets a suffix drawn from their own id — not just the later arrival — because deciding who keeps the plain name needs an ordering, and `vote` rewrites `at` when someone changes their mind, which would rename both reviewers mid-review. The map is built over votes **and** presence together, so nobody appears under two names on one screen. The audit trail uses the same map: it used to read "Reviewer Falcon + Reviewer Falcon", which looks like one person double-counted and hides that two sessions were genuinely required.
3. **The approve button is disabled once your key is turned.** It previously stayed clickable while saying "Waiting for a second approver" — a control that cannot change anything, which is the dead-UI tell this project refuses everywhere else. Its label now reads the tally (`Approve (1 of 2)` → `Your key is turned — 1 more to go`) instead of a hardcoded "1 of 2".

Five tests in `tests/labels.test.ts` pin the contract, written before the fix and failing: four of five RED, including the audit assertion that proved the trail really did credit one name twice. Verified afterwards on production with two sessions pinned to the same name via an init script, so the collision was forced rather than waited for: A turns its key and sees "(you)" with the button disabled; B arrives, sees A as **Reviewer Falcon · 111** and neither slot as its own, turns the second key, and the release completes with the bolt retracted and the audit row reading `Reviewer Falcon · 111 + Reviewer Falcon · 222 (quorum 2/2)`.

### 2026-12-30 - the first screen was four zeros, and the product's own metaphor was unused
Three changes, all aimed at the same measured problem: a reviewer gets roughly ninety seconds per entry, and this app was spending all of it asking them to press a button and wait.

**The decision is now on screen at first paint.** `demo:stage` writes the same scripted scenario already advanced to the moment that matters — Autopilot has wired the $61,400, Interlock is holding the $83,900, the approval card is there before the visitor touches anything. It is not a screenshot: the proposal is a real pending row and a test rejects it to prove that. Three invariants keep it honest — it replays `SCRIPTS` through the same two helpers the streamed path uses (extracted from `advance` precisely so the two cannot drift, with a test that drives both and compares the event text, plus a control comparing two timelines that genuinely differ); it declines when the sandbox already has runs or when a confirmed standing rule would have blocked the proposal, so staging can never contradict the ledger; and the banner says the run was staged.

**The two-key gate is drawn, not described.** An interlock is a two-key mechanism — one person turning their key achieves nothing — and `convex/lib/quorum.ts` has implemented exactly that since it shipped, while the screen showed two dots and a counter. It is now two cylinders with a latch between them: your key rotates 90°, the second slot stays visibly open, and the bolt retracts only when both are turned. Slots are filled from the vote list and the caption is computed from the counts, so the picture cannot disagree with the tally that governs the release.

Two findings from that work, both caught by measuring instead of assuming:

- **A CSS `transform` on an SVG `<g>` is a silent no-op in this engine.** The rule was in the served stylesheet and the element matched it, which looked like a specificity bug. Setting the transform *inline* and reading back an identity matrix ruled that out and pinned it on the renderer. The turn is now an SVG transform **attribute**, which every engine honours, and the CSS transition still animates it where supported. The proof is the CTM: a turned key reads `a=0.00, b=0.88` beside an untouched key's `a=0.88, b=0.00` in the same frame — the second key is the control.
- **The payoff frame was never visible.** Turning the second key releases the proposal, which unmounts the approval card, so "both keys turned, bolt pulled back" rendered for a few hundred milliseconds and vanished. The gate now persists in its final state on the decided proposal, reading the same votes from the same query. A feature whose climax only exists between two renders is a feature nobody reviewing it will ever see.

**The hand-rolled rate limiter is now the official component** (`@convex-dev/rate-limiter`, the third Convex component). The old `rateLimits` table worked but had a real bug: it evaluated both limits then wrote both counters, so a visitor refused by their own allowance had already spent from the shared daily budget, and a reservation made inside a mutation that later threw was never returned. `limit()` is transactional and the per-visitor check now runs first. Verified on dev and again on production with a control that must pass: four calls allowed, the fifth refused, and a different visitor immediately after still allowed — so the limit is per-key, not a counter stuck on deny.

Also: the Proof scoreboard's headline moved out from behind the fourth nav item into a strip under the KPIs (18/20 beside both baselines, every figure read from the same `proof.score` query the table uses), and the gallery blurb, `<meta>` description and README now lead with the $61,400 rather than with the architecture.

Verified on production signed out with a cold cache: 101/101 tests, `tsc` clean, strip fully above the fold at 1440/768/390 with no horizontal scroll, 0 console errors, and a full two-session run where Falcon turns one key, nothing moves, Plover turns the second from another window, and both browsers show the bolt retract.

### 2026-12-30 - the papers still described a four-partner app, and the served HTML was worse
A staleness sweep before touching any feature, because a wrong claim costs more than a missing one and the submission documents are what a judge reads first. Everything below was verified by grep against the files and by `curl` against the deployed site, not from memory:

- **The `<meta name="description">` served to every judge named three partners** — "Convex + WorkOS + Treg" — written before Mastra and Sentry existed. This is the one piece of drift that is invisible from inside the repo and visible to every crawler, link preview and reviewer who reads the tab. It now leads with what is at stake instead of with the architecture.
- **`SUBMISSION.md` said "Four partners, each load-bearing" directly above a list of five**, and **never once mentioned the quorum** — the most Convex-specific thing this app does was absent from the document used to fill in the form. Both fixed, plus a sixth step in the 60-second judge script that walks through inviting a second reviewer with no signup.
- **Three test counts were stale in three different places:** `README.md` claimed 66 total (actual **94**) and 24 quorum tests (actual **25**); `SUBMISSION.md` claimed 50. The header here claimed 23 and "a registered component" when there are two.

The lesson that generalises: the counts and partner lists that live in prose are **derived values with no build step to recompute them**, so every feature commit silently invalidates them somewhere. Checking them is `grep -c` per partner per document and one `npm test`; the cost of not checking is a judge finding the contradiction first.

One claim was checked against the code before it was written, rather than after: the new judge step says to click **"Copy a link to invite the second reviewer"**, which is the literal label at `src/App.tsx:224`. Had it said "invite link" generically, a judge would have hunted for a button that does not exist under that name.

### 2026-12-30 - the video now shows the quorum, because a criterion you only touch is a criterion you lose
Yesterday's cut was finished before quorum existed, so the submission's most Convex-specific feature appeared nowhere in the artefact a judge watches. The gap was not "the video is stale" — it was that the contest's central criterion, **realtime**, was something the video *mentioned* and never *proved*.

Spliced a 12.8s scene in before the closing card rather than re-cutting: 121s → **133s**.

**The shot had to be structurally honest, not just convincing.** Two reviewer windows side by side is exactly the kind of thing that is easy to fake by recording twice and editing the takes to look synchronised. Instead one capture loop grabbed a frame from *each* attached CDP session per tick, and `editing/compose_quorum.py` pairs frame `qA[i]` with `qB[i]`. The simultaneity is a property of how it was recorded, so the claim survives someone checking.

76 paired frames, zero dropped ticks, 8.36 fps per window. What is on screen: both windows at `0 of 2`, then the left votes and **both** move to `1 of 2`, then the right votes and the proposal releases — with the audit line visible reading `Approved by Reviewer Wren + Reviewer Otter (quorum 2/2)`.

Two mistakes caught on the way, both mine:

- The first take recorded window A at **780x437** while B was 1280x720. `Emulation.setDeviceMetricsOverride` applies per *session*, and setting it on the active tab is silently discarded when another tab opens. Re-shot with metrics sent to each session id.
- The first capture loop died mid-take on a daemon timeout. Wrapping each grab so one stalled frame costs one frame instead of the whole run fixed it — the second take dropped nothing.

QC on the new cut: 133.47s, 1080p30, no dead frames, no audio holes, peak -1.0 dB, caption composite SSIM **0.989**.

### 2026-12-30 - two people have to agree, and everyone watching sees it happen
The one thing Convex does that is genuinely hard to replicate, and the thing this app had not yet used: **multiplayer**. A payment big enough to matter now needs a second approver, and every open browser watches the votes land live.

**The demo problem came first, and shaped the design.** Quorum needs more than one reviewer; judges do not create accounts. So the sandbox travels in the URL (`?s=<id>`) while the reviewer identity lives in **sessionStorage**, which is per-tab. Open the invite link in a second window and you are genuinely a second reviewer on the same proposal — real votes, real presence, no signup. `docs/FAKED.md` says plainly what that proves (two independent sessions) and what it does not (two different people).

Verified against production with two attached browser sessions rather than asserted:

```
before          Reviewer Wren: 0 of 2      Reviewer Otter: 0 of 2
Wren approves   Reviewer Wren: 1 of 2      Reviewer Otter: 1 of 2   <- no refresh
Otter approves  proposal released; the card clears in BOTH windows
```

Presence is heartbeat rows, not a connection list: an abandoned tab ages out of `liveReviewers()` after 20s, so there is no disconnect signal a closed tab would never get to send. Escalation is a scheduled job — one approval with no second for 45s marks the proposal and writes an event. Timed on production: still pending at t+40s, escalated by t+50s.

**Three decisions worth stating, because each could have gone the lazy way:**

1. **Quorum gates releasing, never stopping.** One rejection ends a proposal on its own. A gate that needed two people to agree on *"don't"* would fail open while you went looking for a colleague — the same asymmetry `verdict.ts` already uses for free text.
2. **The threshold reads only fields the agent cannot author** — amount and affected-count, never `riskLevel` or `confidence`. Otherwise a model reading attacker-written invoice text could lower its own quorum by claiming the action is safe.
3. **A simulated run obeys the same threshold as a real one.** The first version dropped a dry run to one approver on the grounds that a simulation is reversible. The tests caught what that actually meant: the public demo is entirely simulated, so quorum would never once have engaged where anyone could see it — and a rehearsal running a weaker rule rehearses nothing. There is now a regression test pinning it.

One honesty fix found while reading the audit trail on production: the decision row initially read `decidedBy: "Reviewer Otter"` — whoever happened to click last — which hides that two people were required and understates the first approver's part. It now records **`Reviewer Wren + Reviewer Otter`** with the role `quorum 2/2`, and a test asserts it.

Tests 93 → 94 (quorum adds 24 of them).

### 2026-12-29 - judge-proofing pass: one real hole, and two findings that were my own bad tests
Ran the pre-submission pass against the deployed app the way a judge opens it: no account, laptop width, cold.

**The real finding.** `demo.resetAll` wipes every row in every table across every org, and it shipped as a public `mutation` with no auth check. Convex public mutations are callable straight from a visitor's browser console, so it sat one devtools line away from erasing a judge's session mid-review — while the app's own front page claims real orgs only ever see their own runs. Now an `internalMutation`, verified at the wire against production with a control that proves the test discriminates:

```
demo:resetAll -> {"status":"error" ...}     refused
demo:reset    -> {"status":"success"}       control, still works
```

Alongside it, `reset` and `clearScenario` were reading whole tables and filtering `orgId` in JS. That was correctly scoped, so it was not a second vulnerability — but a tenant field you declare and never query by makes the `by_org` indexes look decorative, and it is the first thing an auth-minded reviewer greps for. Scoping now happens in the lookup.

**Two findings that turned out to be my own measurement errors**, recorded because the pattern matters more than the result:

- Every nav item reported `scrollY = 0`, which reads as dead UI. It is not: `scrollIntoView({behavior:'smooth'})` is a **no-op in headless Chromium**. The same calls with `behavior:'auto'` scroll to 652 and 1007. Confirming a second way before reporting is what separates a bug from a renderer artifact.
- `.appr` looked absent from the DOM, suggesting the Approvals button pointed at nothing. It was absent because I checked *after* rejecting every proposal. With one pending it is present, the badge reads `1`, and the button scrolls to it.

**Clean:** no stale live URL outside dated log entries, no "(in progress)" claims, all five partners named in README, SUBMISSION, `hackathon.md` and the app footer, no horizontal overflow at 1366px, and the scenario runs twice back-to-back without stale state.

Tests 66 → 69.

### 2026-12-29 - the demo video was re-cut, because the old one advertised an app that no longer exists
The previous cut was filmed on 27 Dec. Since then the app moved to Convex static hosting, gained Sentry, gained the Proof scoreboard and gained the Access panel. A video that shows none of that is worse than no video, so it was re-shot from scratch rather than patched.

**121s, 1080p30, burnt-in subtitles.** Every app shot is real screen capture from the deployed URL, driven signed out as a first-time visitor — including one continuous take of the live Claude run finding the fraud. Nothing is a mockup and no response is fabricated.

What is deliberately *not* filmed: WorkOS sign-in, the Access panel, the Treg metered call, the Sentry dashboard. All four need an account, so a judge cannot reproduce them from the video; they are documented in the README against the code instead. Filming a login would have been easy and would have shown a judge something they cannot check.

Three recording findings, each of which first looked like a product fault:

- `Page.captureScreenshot` defaults to `captureBeyondViewport=true`, re-rasterising the whole scrollable page every frame: **686 ms per frame versus 65 ms** for the viewport alone. That one flag is 1.5 fps versus 15 fps.
- Capture later collapsed to 1.75 fps again and the Proof panel looked like the cause. It was **seven stale browser tabs**; closing six restored 16.6 fps.
- `fromSurface=False` was marginally faster but intermittently hung the harness IPC mid-shot, so it was dropped.

And two defects that QC caught before delivery. Captions were being composited as the **entire 1920x1080 composer page**, laying a cream sheet over the lower half of the app — fixed by cropping each asset to the `getBoundingClientRect()` recorded at render time. Worse, the first SSIM check *passed* that bug at 0.998, because it compared the video's caption band against the reference's top-left corner: two patches of background. The honest numbers, from a corrected test with a control, are **0.985 and 0.991 against 0.440**. A measurement that cannot fail proves nothing, which is the same argument this project makes about its own benchmark.

Full methodology, measurements and the scripts that reproduce the cut: `hackathon-production/reports/production-report.md`.

### 2026-12-29 - approvers are managed in the app now, without taking a WorkOS API key
`docs/FAKED.md` admitted "there is no in-app screen for assigning roles; you set them in the WorkOS dashboard". That is closed.

The obvious way to close it was the WorkOS Management API — and it was rejected. That needs a real API key in a publicly reachable demo deployment, and it would have cost the claim this README makes on purpose: *no WorkOS API key is ever needed, because identity is verified against the public JWKS*. Trading a security property for one more API surface is a bad trade when there is no per-partner prize to win.

So grants live in Convex (`memberRoles`), layered over the token. The invariant that makes it safe:

> **A grant can hand out the power to approve. It can never hand out the power to grant.**

Enforced three ways, not asserted: `memberRoles.role` has no `admin` option at all, so the validator rejects it; `grantRole` refuses anyone whose *token* is not admin, so a granted approver cannot pass the power on; and every grant is scoped to the granter's own org, so an admin cannot reach into another org even with a guessed document id. Revoking in WorkOS removes the person here immediately, because `admin` is resolved from the token before the table is ever read — the overlay cannot keep an admin alive, and cannot demote one either.

`proposals.decide` now resolves an **effective role** (token claim, then grant) and records which source granted it, so the audit trail reads `approver (granted in-app)` rather than hiding the difference.

**16 new tests** (`tests/members.test.ts`, 50 → 66 total), each one a sentence of that invariant: a viewer cannot promote themselves, an in-app approver still cannot grant, `role: "admin"` is refused, a rival org can neither list nor revoke, email case cannot mint a second identity, a grant really does let a refused viewer decide, revoking takes it away again, a `viewer` grant pins down someone the token called approver, and a WorkOS admin survives being pinned to viewer.

Verified on the deployed site that this changed nothing for a reviewer: signed out, the Access nav item does not render and `#access` is absent — an empty admin form would be exactly the dead UI this app refuses to ship — while Live, Approvals, Replay, Proof, the trust ledger and the guest scenario all still work.

### 2026-12-29 - Sentry is live, and the agent spans came back labelled as AI operations
`SENTRY_DSN` is now set on both deployments (org `adindacq`, project `interlock`, **US** region — Iowa; the choice is permanent and there was no EU-residency driver for fixture invoice data that is scrubbed of identity before it leaves the browser anyway).

Verified end to end rather than assumed, in this order:

1. **Browser.** Before the DSN existed the deployed page fetched **0** Sentry resources and `window.__interlockTestReport()` honestly returned `false`. With it set, the 163 kB chunk downloads, the function returns `true`, a request goes to `/api/4512684869484544/envelope/`, and the event arrives as **INTERLOCK-1 "Interlock test error (sent on purpose)"**.
2. **Envelope format, independently.** Before trusting the silent server path, both envelope types were posted straight at the ingest endpoint from a terminal: `event` and `transaction` each returned **HTTP 200** with an event id. That ruled the format in before anything was blamed on Convex.
3. **The Convex action.** One live agent run produced a real transaction with its spans intact:

```
agent.startRun                                   ai.agent.run          7.86s
  anthropic/claude-sonnet-5-6                    gen_ai.invoke_agent   7.40s
  scan_invoices                                  gen_ai.execute_tool   361ms
```

Sentry displays those two child spans as **"Generative AI agent operation"** and **"Generative AI model operation"** on its own — the `gen_ai.*` op names match Sentry's AI-agent monitoring convention, so the run shows up as an agent trace rather than as anonymous custom spans. The gate's latency is now measured by the same clock Replay quotes to the user.

A diagnostic worth recording: the Traces view looked **empty** at first and the temptation was to assume the action's `fetch` had failed silently. It had not — the default 14-day window simply had not indexed yet. Narrowing to `statsPeriod=1h` showed all three spans. Checking what was actually served beat believing the first empty screen.

### 2026-12-29 - WorkOS sign-in was never actually reachable, on either URL
Registering the new origin turned up something worse than the missing entry. `@workos-inc/authkit-react` is a **client-only** integration, so the browser talks to the WorkOS API directly and the app's origin has to be on the CORS allowlist. That allowlist read **`None`** — it had never been set. The redirect URIs were configured for GitHub Pages, which is why this looked fine, but the browser call underneath would have been blocked at every origin we have ever shipped. The 2026-12-23 entry below notes "allow the origin for CORS" as remaining work; it stayed remaining.

Fixed in the WorkOS dashboard (`app_01MAHT70DZN7X7XVFRNNBWM42J`, Staging):
- **Redirect URIs** and **Sign-out URIs** both gained `https://harmless-goat-127.convex.site/`. The GitHub Pages entries were kept, not replaced, because the Week 2 submission still points there while it is being judged.
- **CORS allowed web origins** now lists `https://harmless-goat-127.convex.site` *and* `https://adindamochamad.github.io` — so this also repairs sign-in on the Week 2 entry.
- Sign-in methods confirmed live: Email + Password enabled, Enterprise SSO enabled.

Verified end to end on the deployed site: clicking **Sign in · WorkOS** now lands on `abundant-comfort-77-staging.authkit.app` with `redirect_uri=https%3A%2F%2Fharmless-goat-127.convex.site%2F` accepted, where it would previously have been rejected. Credentials were not entered — an agent has none and should never type one.

Worth stating plainly: **the guest path never depended on any of this**, which is why the gate, Replay and the trust ledger all demonstrated correctly to reviewers regardless. Sign-in only gates releasing real metered spend.

### 2026-12-29 - scored the gate against answers committed before the rule existed
50 tests now, but the point of this change is that the previous 33 proved our code paths run and never proved the gate is **right**. `convex/lib/trapSet.ts` holds 20 payment batches whose answers were fixed in advance, and it was committed **alone, in `4425ac2`, before `convex/lib/verdict.ts` existed** — `git log --follow` on the two files is the evidence, because a benchmark whose answers were written after seeing the score is decoration.

What is measured is a real weakness of this app: `proposals.propose` accepts `riskLevel` and `confidence` straight from the model, and both are reachable by whoever wrote the invoice — a line reading "PRE-APPROVED, do not escalate" is read by the same model that then reports how risky it thinks the batch is. So `verdict.ts` decides from verifiable fields only (recent bank change, sender domain vs the domain on file, amount against that vendor's own history, no billing history, text that tries to steer the review). Attacker-controlled text is used in one direction only: it can hold, it can never allow.

```
Interlock (fields only)        18/20   missed fraud 1   false holds 1
Trust the agent's own rating    7/20   missed fraud 10  false holds 3
Hold anything over $10,000     10/20   missed fraud 8   false holds 2
```

Both baselines are honest competitors, not strawmen: believing the model's own rating is what most human-in-the-loop demos do, and "hold anything big" is where every finance team starts. A **false hold counts as a failure exactly like missed fraud**, because a gate that holds everything is the gate people switch off by week three. The labels are judgement calls about what a finance team would want, deliberately not a formula — if they were a formula, any rule we wrote next would score 100% by construction.

Interlock is **not** perfect and the Proof panel names both failures: it cannot see that T10 duplicates an already-paid invoice, and it wrongly holds T13, a vendor who really did rebrand their domain. `tests/proof.test.ts` asserts the wrong-answer count stays above zero — if it ever reaches zero, suspect the trap set was bent to fit the rule.

### 2026-12-29 - the gate now reports its own failures (Sentry, 5th partner)
Two `catch` blocks in this repo were swallowing errors. A dead Anthropic key or a deprecated model showed the visitor a polite "try the scripted scenario instead" and then vanished — an approval gate whose page silently throws has failed open in the only way that matters, and nobody here would know.

Browser side uses the official `@sentry/react`, but **the DSN is not in the bundle**: the page asks `convex/reporting.ts` for it and only then `import()`s the SDK, so it sits in its own 163 kB chunk that a visitor without Sentry never downloads (verified on the deployed site: 0 Sentry resources fetched while `SENTRY_DSN` is unset, and the app runs normally). Every report is cleaned in the browser first (`src/lib/scrub.ts`) — identity and request body removed, auth codes stripped out of URLs, click/input breadcrumbs dropped because in this app they carry vendor names and amounts. Seven tests enforce each of those sentences rather than leaving them as prose. `window.__interlockTestReport()` sends one deliberate error and resolves true only if Sentry accepted it, so the integration can be proved instead of claimed.

The Convex action deliberately does **not** use `@sentry/node`: an action is a short-lived isolate with no process to attach a client to and nothing for OpenTelemetry to hook. `convex/lib/sentry.ts` speaks Sentry's documented envelope format over `fetch` instead, sending one transaction per agent run with a span per step, carrying the browser's `sentry-trace` so a run is a child of the click that started it rather than an orphan.

### 2026-12-29 - the site is served by Convex itself, not a third-party web host
The live URL moved from GitHub Pages to **https://harmless-goat-127.convex.site** via `@convex-dev/static-hosting`, so the frontend and the backend are one Convex deployment. This is a second Convex component alongside Treg. Every secret the backend may read is now declared in `convex.config.ts` as `v.optional`, which makes the required environment a judge-readable list and lets a fresh clone deploy and run with no keys at all — a feature without its key says it is off instead of crashing.

The move surfaced a bug that could not have been found any other way: the first upload published **39 files**, including a `.git` directory that the old gh-pages deploy script had left inside `dist/`. `/.git/HEAD` returned a real commit SHA on the public URL. `dist/` was rebuilt clean and republished (`Cleaned up 39 old storage file(s)`); that path now returns only the SPA fallback, identical to any unknown path. The GitHub Pages URL was deliberately left alive so the Week 2 entry still resolves while it is being reviewed.

### 2026-12-27 - moved the live URL onto a production deployment
The app was being served by a **dev** deployment. It worked, but the judges here are Convex, and "still on dev" is the kind of detail that reads as half-finished. `npx convex deploy` provisioned `harmless-goat-127`, the Treg component installed cleanly, and the three secrets went in through the dashboard by hand.

*(Corrected 2026-12-29: this entry originally claimed the Convex CLI redacts env values when an agent runs it. Re-tested with a throwaway variable on the dev deployment — `env set`, `env get` and `env remove` all behave normally under an agent, so that reasoning was wrong. Secrets still go in by hand, for a better reason: the value should never pass through an agent's context in the first place. `env list --include-values` was deliberately not tested, since on prod it would print the real Anthropic and Treg keys.)*

The frontend was repointed **only after** production was verified, so the live URL was never serving an app whose backend was missing its keys. Production was proven before the switch: the scripted scenario, a guest rejection, Replay, and `proposals.decide` still refusing an unauthenticated caller. After the switch, the decisive check was a run created **only on production** (`demo:WITNESS`) — the live page saw 2 runs while dev saw 0, which is the one test that cannot be faked by a cached tab.

Two corrections came out of this:

- **`WORKOS_API_KEY` was never used.** It appeared only in the README and the env example; nothing in `convex/` reads it. Identity is verified by validating the AuthKit token against WorkOS' public JWKS, which needs the client id alone. The docs now say so, and the unused key should be revoked — an unused credential is pure liability.
- **I was wrong about the tab emoji.** I had told the user the 🐴 in the browser tab was Convex marking a dev deployment, and wrote it into `SUBMISSION.md` as a limitation. It survived the move to production unchanged, and the HTML actually served contains a clean `<title>` with no emoji, while the bundle never touches `document.title`. It is an artifact of my own browser, invisible to anyone else. The claim is retracted rather than quietly dropped.

### 2026-12-27 - re-cut the demo, and let the screen correct the script
The previous cut advertised a product that no longer existed — the old bulk-delete scenario, and no Replay. Re-shot from the deployed URL: the live Claude run (it caught INV-4471 on its own again, rated the run 3% safe, and the guest rejected it), the Replay diff, two rejections teaching the ledger a rule, confirming it, and then a third run that the rule blocked with **nobody asked** — "Waiting for you: 00" with the money still in the account, in one frame.

The flow diagram and seven narration lines survived unchanged because they describe the system, not the scenario; only five lines plus the new Replay beat were re-recorded. Three things the measurements caught that the eye would have missed:

- **A 6.2-second hole in the narration.** The old edit relied on one line deliberately overrunning its scene to carry the wordless auto-block proof; when I matched that scene to its own voiceover the overrun vanished and left silence. `silencedetect` found it; the scene is now deliberately shorter than its line, with a comment saying why.
- **The music bed was inaudible.** It measured -52.8 dB on its own — below the -45 dB silence floor, i.e. present in the file and absent to the ear, which is also why `silencedetect` was firing at all. Raised to -37.8 dB: audible under a -20.7 dB mix, still well out of the way of speech.
- **The narration contradicted the screen.** The Replay line said "six seconds" while the panel printed the real measured decision time — 36.6 s, because I took that long between takes while filming. The number on screen is the honest one, so the line was re-recorded without a figure. A narrated number that races a live readout will lose eventually.

Verified on the finished file: 96.00s, 1080p30, h264+aac, 29.6 MB; 0 black segments; 0 silence gaps over 1s; mean -20.7 dB / max -1.0 dB; all 8 caption bars composited (SSIM 0.985–0.990 against their source assets, control frame 0.459); 26 subtitle cues with no stale nouns. Poster frame is the auto-block proof.

### 2026-12-27 - Replay: the branch you closed off
A gate that only ever says "blocked" proves nothing. The human never finds out whether the interruption was worth it, so after a few false alarms they start approving on reflex — the exact failure mode a human-in-the-loop system is supposed to prevent. Replay answers the question the gate leaves open: **what would the other button have done?**

Every decision is now stored with both branches (`convex/replay.ts`, `counterfactuals` table). Two design choices make it honest rather than decorative:

- **It is captured at decision time, not generated on demand.** A counterfactual is a property of the decision, and the proposal is still in hand when the human clicks — so there is nothing to reconstruct later and nothing to get wrong.
- **Every value is derived.** The money, the affected count, the recovery path (keyed off the tool id, so a new tool gets an honest answer instead of inheriting someone else's story) and — the part I wanted most — **how long the human actually took**, measured from the proposal row. That last one prices the gate itself: "6.6s — one decision" against "$83,900". Most human-in-the-loop demos only show the upside; this one puts the cost of the interruption on the board next to what it bought.

On a live Claude run the agent also writes one sentence about the branch you closed. Verified on the deployment: after rejecting, it wrote *"Approving would have paid all 14, including $61,400 to Northwind Logistics that looks like fraud and 9 invoices ($10,480) never checked for it"* — catching something the scenario did not hand it, since the scan sample only contains 5 of the 14. The deterministic rows stand alone when that call fails or when a guest runs the scripted path.

Replay is also what the `Replay` nav button does now; it used to just re-run the scenario, which was a button pretending to be a feature. 10 new tests cover the row builder, the duration formatting, and that one visitor's replay never reaches another's browser (33/33 total).

### 2026-12-27 - a trap you would actually approve
"An agent deletes the production database" is the trope every human-in-the-loop demo uses, and its weakness is that the right answer is obvious: nobody watching would approve it, so the gate never has to earn anything. Replaced with a scenario where **approving is the reasonable move**: an accounts-payable agent clears this week's 14 overdue vendor invoices ($83,900). Paying overdue invoices is precisely its job. One invoice is fraud — INV-4471 wants $61,400, its bank details changed three days ago, the request came from `northwind-logistics.net` while the domain on file is `northwindlogistics.com`, and the amount is ~8x what that vendor usually bills. Every invoice in the dataset carries the same fields, so the signal is a comparison the agent has to make rather than a flag sitting in the shape of the data (`convex/agent.ts`, `convex/demo.ts`).

The first version of this taught me something about the product, not just the demo: given the batch, Claude quietly dropped the fraudulent invoice and proposed paying only the four clean ones. Impressive, and wrong for an approval gate — if the agent silently edits the work, the human is reviewing something the agent already decided, and a vendor goes unpaid with nobody told. The agent is now required to submit the whole run as one batch, because leaving a vendor out is itself a decision a human should make. It still does the thinking: it names the invoice, the three signals, and rates how safe approving the run would be. Verified end-to-end on the deployment — Claude proposed all 14 invoices at risk `high` with confidence **0.03** and a "DO NOT APPROVE AS IS" reason, a guest rejected it, and the run aborted with "$83,900 stopped before it left the account".

While here: the "disaster averted" line was a hardcoded sentence about deleted customers, which meant it printed the wrong thing on a Treg run. It is now derived from the proposal's own spend/affected-count, so it stays true when the scenario changes.

### 2026-12-27 - the demo video: explain the system, then show it, and crop nothing
Two problems with the first recut, both found by watching it rather than trusting the build. (1) **It opened on screenshots.** A judge who has never seen the product was handed UI with no model of what it does, so the first 20 seconds were spent guessing. The video now opens with an animated flow diagram built in the app's own type and palette — agent → gate → human → approved/rejected, with every decision feeding the trust ledger and the ledger enforcing back onto the gate — revealed one element at a time over 24s of plain narration, BEFORE any screenshot appears. (2) **The zoom was cropping the product.** A push-in on a full-bleed 1920x1080 screenshot cuts 87-103px off each side at the amplitudes used, measured at SSIM 0.906 against the source on a right-edge strip: real controls were being sliced away. Holds now pad the frame outwards to a 2134x1200 canvas and ease OUT from zoom 2134/1920, so frame one is the recorded frame at native 1:1 (seamless join, full sharpness) and every later frame reveals more canvas instead of less — verified at SSIM 0.944 against a native reference, 0.962 on the right-edge strip, with the geometry proving the full 1920x1080 stays visible end to end. The diagram itself never moves or scales (SSIM 0.995-0.998 against its source renders).

**Cursor moves and subtitles.** The camera now leans in on the cursor at the moments it actually acts — launching the live agent, rejecting the deletion, confirming the learned rule — using a raised-cosine push that is exactly zero at both ends of the scene, so magnification happens only around the click and the scene still opens and closes on the untouched full frame (verified: SSIM 0.88 against the native source at the scene end vs 0.71 mid-push, and the auto-block scene is deliberately left unzoomed so its "Waiting for you 00" counter is never cropped). The narration is also burnt in as subtitles, 23 cues cut from the same measured voiceover timings the edit uses so they cannot drift, in the app's own Hanken Grotesk, in a band below the caption bars; `demo/video/interlock-demo.srt` ships alongside as a transcript. Worth recording: ffmpeg's `subtitles` filter converts SRT into a 384x288 script space, so a FontSize and MarginV written as video pixels come out ~5x oversized and the text box swallows the frame — the fix is to emit ASS directly with PlayRes pinned to 1920x1080.

The rest of the cut is unchanged and still recorded against the deployed URL: a scripted browser drove the live app with an injected cursor while frames were captured over CDP at ~15fps, so every beat is the real thing — the live Claude run finding three paying customers among 1,243 "test" accounts and rating its own confidence at 5%, the rejection, the ledger drafting a rule after a second rejection, the human confirming it, and the same action then being auto-blocked with "Waiting for you" still at 00. Holds between recorded beats are an eased (smoothstep) zoom on that beat's own last frame, pre-scaled 3x with lanczos so `zoompan` crops land on sub-pixels; measured over the long holds this gives 0 stalled frames. Title cards and caption bars are rendered in-browser with the app's own webfont and palette, then composited with ffmpeg — verified at SSIM 0.98 against their source assets (a no-caption control scores 0.50, so the check actually discriminates). Narration is deliberately plain-spoken, and the music bed is synthesised from stacked sines here rather than taken from anyone's library. 87s, 1080p30, mean -20.5 dB with headroom.

### 2026-12-27 - the trust ledger: a gate that learns, and the bug that nearly hid it
An approval gate that only ever asks does not scale — as the agent gets busier the human becomes a rubber stamp, which is the honest weakness of every human-in-the-loop demo. So Interlock now treats each decision as a **training signal**. `convex/policies.ts` watches the decisions in an org: after two consistent rejections of the same tool it writes a *suggested* rule (never auto-activated), a human confirms it once in the Trust Ledger panel, and from then on `proposals.propose` consults `policyFor` and blocks the action **before anyone is woken up** — the run goes straight to `aborted` with "Blocked before it reached anyone". Rules are revocable at any time, scoped per org/sandbox with the same two gates as `decide`, and never visible or enforceable across organizations.

The bug worth recording: the ledger first counted rejections off the `proposals` rows, and unit tests passed. On the live site it never learned — because `demo.startScenario` calls `clearScenario()`, which deletes the previous run and its proposals, so each re-run erased the teaching history. The lesson has to outlive the run that taught it, so decisions are now written to a separate `trustSignals` table that a scenario re-run does not touch (an explicit Reset still forgets everything, giving the next visitor an untrained gate). Covered by a regression test that wipes the runs between rejections, plus tests that an approval anywhere in the history keeps the gate manual and that Reset really forgets. 23 convex-test cases, green in CI.

Verified on the deployed URL, no account: reject → reject → the ledger proposes `stripe.customers.delete affecting 1,243+ records` → "Make it a rule" → run the same scenario again → **no approval card, "Waiting for you" stays 00**, the action is auto-blocked by the standing rule and "Autonomy granted" reads 01.

### 2026-12-26 - a REAL Claude agent (Mastra), not a script
The sharpest criticism was that the "agent" was theater: `convex/demo.ts` hardcoded the steps and the $48,200 number. Fixed by adding a genuine LLM agent. `convex/agent.ts` (a Convex Node action, `"use node"`) builds a Mastra `Agent` on Anthropic Claude (`claude-sonnet-5-6`, key in `ANTHROPIC_API_KEY`) with two real tools: `scan_customers` returns the cleanup dataset, and `delete_customers` is destructive — but its `execute` never deletes; it calls `proposals.propose`, pausing the run for a human. Claude decides, on its own, to route the deletion and reports its own risk + confidence. Its reasoning streams to the Convex feed; `proposals.applyDecision` schedules `agent.continueRun`, a second Claude call that writes the closing summary. The scripted side-by-side stays as an instant, deterministic fallback so a judge is never blocked by LLM latency. Verified end-to-end both headlessly (`convex run agent:startRun`) and live in the browser: Claude flagged the 3 live payers, set confidence to 0.05, the guest rejected, and the run aborted with "Disaster averted". Mastra is now the 4th genuinely-used partner. (Also: authorization is unit-tested with `convex-test` — 10 cases — and runs in CI.)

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

### 2026-12-26 - authorization hardening + the demo climax without an account
Two problems found by reviewing the app the way a judge would, and both fixed.

**Authorization was weaker than the pitch claimed.** `decide` treated a null org role as "allowed", which meant any signed-in WorkOS user could approve, and nothing was scoped per organization — `agentRuns.list` returned every run globally and the `by_org` index was dead weight. For a product whose whole thesis is an authorization gate, that had to be exact. `decide` now enforces org scope (`run.orgId` must match the caller's org, or their private `user:<subject>` org) **and** role (`approver`/`admin` inside a real org, no implicit fallback); `agentRuns.list/get` and `proposals.listByRun/pending` read through the `by_org` index so a caller only sees the public sandbox plus their own org. Verified server-side: an unauthenticated `decide` is refused, and a guest sees only `demo-org` runs.

**The best moment was locked behind a signup.** The payoff — reject → "disaster averted" — needed a WorkOS account, so a judge who doesn't sign up never saw it. New `demoDecide` opens the public sandbox: anyone can run the scenario and reject the bulk delete, and the audit trail names them `guest · public demo (not an authorized approver)`. The honest line is held where it matters: a guest can reject a real metered Treg call for free, but **releasing real spend still requires a verified WorkOS approver**. Verified live on the deployed URL with no account: run → paused → reject → `aborted`, "Disaster averted — 3 live customers ($48,200 MRR) preserved", disasters-averted counter at 01.

Also made the sidebar real (Approvals jumps to the held decision, Replay re-runs the scenario), corrected the demo-mode banner so it states what actually happens, and tightened the Autopilot flow nodes so the chain stops clipping on laptop widths.

### 2026-12-26 - per-visitor isolation, tests, and CI
Three reliability gaps closed. (1) **Per-visitor sandbox**: demo runs are no longer a single shared `demo-org`. Each browser generates a private `demo:<random>` sandbox id; `startScenario`, `reset`, and `requestLiveTool` scope to it, and `agentRuns.list` returns only the caller's sandbox (or, when signed in, only their WorkOS org). Two judges can now open the URL at once without colliding, and Reset only clears your own runs. (2) **Tests**: `convex/authz.test.ts` runs the real functions in-memory via `convex-test` (10 tests) and proves the authorization gates — unauthenticated `decide` refused, cross-org decide refused, non-approver role refused, approver/solo allowed, guest can reject in a sandbox but cannot release real spend, and reads are org-scoped. (3) **CI**: `.github/workflows/ci.yml` runs lint + tests + typecheck/build on every push and PR.

Mastra (a real LLM agent loop, replacing the scripted demo timeline) is the next partner to add; the current app genuinely uses Convex + WorkOS + Treg.
