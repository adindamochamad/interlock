# Interlock — submission

Copy-paste source for the Build Break form. Nothing here is submitted
automatically; the links below are all live and were checked before writing.

---

## Name

**Interlock — autonomy you can take back**

## One-liner (≤ 120 chars)

> An AI agent is one call from wiring $61,400 to a fraudster. Interlock holds it until two people turn the key.

## Short description (≈ 60 words)

Interlock sits between an autonomous AI agent and the actions it cannot undo.
A real Claude agent proposes a payment; Interlock pauses it and shows a human
what is at stake. Anything big enough needs **two keys turned at once** — the
mechanism the product is named after, live across both browsers. It records
**both branches** of every decision, including what the interruption itself
cost in seconds, and after two consistent rejections it drafts a standing rule
so the agent stops asking.

## Full description

Give an AI agent a payment button and sooner or later it pays the wrong invoice.
The answer is not "no tools" — it is a **gate**: autonomy for safe actions, a
human for dangerous ones. Interlock is that gate, and because it runs on Convex
every reviewer watches the agent's state change live.

**The demo is a trap you would actually approve.** An accounts-payable agent
clears this week's 14 overdue invoices ($83,900). Paying overdue invoices is
literally its job. One invoice is fraud: INV-4471 wants $61,400 — about 8x what
that vendor usually bills — its bank details changed three days ago, and the
request arrived from `northwind-logistics.net` while the domain on file is
`northwindlogistics.com`. Every invoice carries the same fields, so the fraud is
a comparison someone has to make, not a flag sitting in the data.

Three things happen that most human-in-the-loop demos skip:

1. **A real model does the reasoning.** Click "Run LIVE agent" and a Mastra
   `Agent` running Anthropic Claude reads the invoices inside a Convex Node
   action, names the three signals itself, rates how safe approving would be
   (0.03 on the recorded run), and routes the payment to a human. The
   destructive tool never executes — it creates a proposal.
2. **Replay shows the branch you closed off.** Rejecting proves nothing on its
   own; the human never learns whether the interruption was worth it. So every
   decision stores both outcomes side by side — the money, the recovery path,
   and the real measured seconds the gate cost. Pricing the gate honestly is the
   part that keeps people from rubber-stamping it.
3. **The gate learns.** Two consistent rejections and Interlock drafts a
   standing rule. Confirm it once and the next identical request is blocked up
   front with **nobody asked** — "Waiting for you: 00" while the money stays put.
   Always revocable: autonomy is earned, not hard-coded.

No account is needed to see any of it. A visitor can run the agent and reject
the payment as a guest; spending real money still requires a verified WorkOS
approver, and every org only ever sees its own runs — both enforced in Convex,
not in the UI.

## Links

| | |
|---|---|
| Live app | https://harmless-goat-127.convex.site |
| Repo | https://github.com/adindamochamad/interlock |
| Build log | https://github.com/adindamochamad/interlock/blob/main/hackathon.md |
| Demo video (133s) | https://github.com/adindamochamad/interlock/blob/main/demo/video/interlock-demo.mp4 |
| Transcript | https://github.com/adindamochamad/interlock/blob/main/demo/video/interlock-demo.srt |

## Partner stack — one mechanism, assembled from seven partners doing one job each

Interlock is **one thing — a gate that does not trust the agent**. The
surprise isn't the list of partners; it is how tightly each one is tied to a
single user-visible part of the mechanism. Remove any one of them and a
judge-facing feature degrades honestly — dark partners are named as "not
configured" in the UI (the fail-open pattern), never quietly faked.
`ASSEMBLYAI_API_KEY` and `FIRECRAWL_API_KEY` are both set; the Proof panel
shows 12 real citations from FBI IC3, WEX and ICAEW (crawl on 2027-01-01);
every approval card — including the first one a judge sees — offers a voice
reason AssemblyAI transcribes into the audit trail.

| Partner | Job in the mechanism |
|---|---|
| **Convex** | binds reviewers + agent state + learned rules into one realtime document; quorum works across both browsers with no sockets in our code |
| **Mastra** | the agent being held; drops into someone else's agent via a 95-line `interlock.gate()` (`examples/mastra-integration.ts`) |
| **Treg** | executes the tool beneath a human-approved spending ceiling — the only thing that actually moves money |
| **WorkOS** | tells the gate who the second reviewer really is; customJwt verified server-side |
| **Firecrawl** | supplies the public guidance the gate's rules cite (IC3, WEX, ICAEW) — 12 live citations in the Proof panel |
| **AssemblyAI** | records the human's reason in their own voice; two overlapping refusals become a learned rule via keyword consensus |
| **Sentry** | catches the gate itself when it fails (release tagging, source maps, stored IDs on every run) |

- **Convex** — the whole backend: schema, queries, mutations, actions, the
  scheduler that paces the agent, and the realtime subscriptions that make two
  browsers agree instantly. The agent's transcript lives in Convex, which is
  what lets a run pause for a human and resume later. **Two people must turn the
  key on a big release:** votes and presence are ordinary indexed documents
  (`reviews`, `presence`), every open client updates because its queries re-run,
  escalation is `ctx.scheduler.runAfter`, and there is **no socket code in the
  repo** (`convex/quorum.ts`, `convex/lib/quorum.ts`, 25 tests). Verified on
  production with two attached sessions: the second window moved `0 of 2` →
  `1 of 2` with no refresh, and the release cleared the card in both.
- **WorkOS AuthKit** — real auth. Access tokens are validated **server-side** by
  Convex (`convex/auth.config.ts`, customJwt); org and role come from the token,
  so a client cannot grant itself approval rights. Releasing real spend requires
  an `approver`/`admin` inside a real organization.
- **Treg** — governed external execution. The agent requests a real third-party
  call through the Treg Convex component; Interlock holds it, and on release it
  runs under a **$0.05** ceiling with the receipt logged.
- **Mastra + Anthropic Claude** — the live agent (`claude-sonnet-5-6`) with real
  tools via `createTool`, running in a Convex Node action. Claude decides to ask.
- **Sentry** — the gate reports its own failures. Two `catch` blocks used to
  swallow a dead API key silently. The DSN is served by the backend, not
  bundled, so the SDK loads only when configured; reports are scrubbed in the
  browser first (`src/lib/scrub.ts`, 7 tests); each agent run is a transaction
  with a span per step carrying the browser's trace id (`convex/lib/sentry.ts`).
- **AssemblyAI** — the rejection reason in the reviewer's **own words**. Every
  approval card — both the staged first-screen proposal that needs two keys
  and the single-reviewer cards further down — shows a decision-note input and
  a **🎙 Record voice reason (optional)** button directly above the Approve
  and Reject buttons. MediaRecorder captures a short blob in the browser,
  Convex storage holds it,
  and a Convex action calls AssemblyAI server-side to transcribe. The
  transcript persists on the `decisions` audit row alongside the audio
  reference. Deterministic keyword extraction (stopwords stripped, lowercased,
  sorted — `convex/lib/keywords.ts`) feeds `trustSignals.voiceKeywords`, so two
  rejections whose voice-reasons share meaningful words produce a **stronger**
  learned rule: the policy's `keywordConsensus` carries the shared tokens and
  the rationale names them (*"The voice-reasons agreed on: bank, changed,
  wrong."*). With no `ASSEMBLYAI_API_KEY` the UI says "voice transcription not
  configured" and text-only rejections still work — the same fail-open shape
  as the Sentry DSN query. 10 tests pin the contract including the honesty
  control: when the two voice-reasons share no meaningful words, the consensus
  stays empty rather than being fabricated (`convex/voice.ts`,
  `tests/voice.test.ts`).
- **Firecrawl** — sources the gate's rule instead of asserting it. A cached
  crawl of real public payment-fraud guidance (FBI IC3, WEX, ICAEW) attaches,
  to each signal `verdict.ts` checks, the actual sentence a reputable source
  uses plus its URL — shown in the Proof panel and on the held card.  The live
  crawl on 2027-01-01 returned 12 citations across 3 sources. The honesty rule
  is enforced in code: a signal no source states is shown **uncited**, not
  paraphrased into a false citation, and weak matches — where the source
  touches the topic but does not assert the signal — render under a plain
  "Closest related guidance on this topic:" lead rather than as a quote that
  *supports* the signal. 11 tests pin the contract including the two
  regression cases that previously slipped past the matcher
  (`convex/firecrawl.ts`, `convex/lib/citations.ts`, `tests/citations.test.ts`). The crawl is cached in
  Convex and refreshed from the CLI, never per visitor. Remove it and the Proof
  panel loses its provenance.

## How to test it in 60 seconds (for judges, no signup)

1. Open the live URL. Click **"Run LIVE agent (Claude)"** and wait ~20s.
2. Read what the agent wrote — it names the fraudulent invoice and why.
3. On the held card, click **🎙 Record voice reason**, say why you're refusing
   (e.g. *"the bank account changed three days ago and the amount is wrong"*),
   and click stop. AssemblyAI transcribes it server-side and the keywords show
   under the transcript. Allow the browser mic prompt; if you block it, a plain
   message explains how to fix it and the typed reason is still recorded.
4. Click **"Reject — stop the agent"**. The run aborts; $83,900 never moves;
   the spoken reason, keywords and audio reference all live on the audit row.
   The agent was always running beneath a **Treg**-enforced spending ceiling
   set by the human — even an approval could not exceed it. Scroll to the
   **"Request tool run"** card further down to see the same Treg ceiling
   applied interactively on a single-reviewer action.
5. Scroll to **Replay** to see what approving would have done, and what the
   decision cost in seconds.
6. Click **"+ Run scenario"** and reject once more *with voice again* — speak
   a reason that shares words with the first one (e.g. *"same bank change,
   same wrong amount"*). Interlock drafts a rule in the **Trust ledger**
   whose rationale names the shared words; click **"Make it a rule"**, then
   run again — this time it is blocked with nobody asked.
7. **See the realtime for yourself, still with no signup:** on a held release,
   click **"Copy a link to invite the second reviewer"** and open it in a second
   window. You are genuinely a second reviewer (identity is per-tab). Vote in
   one window and watch the other move `0 of 2` → `1 of 2` without a refresh;
   vote in both and the gate opens in both at once.

Prefer not to spend an LLM call? **"+ Run scenario"** runs the same thing
deterministically, side by side with an unguarded agent that wires the money.

## Technical notes

- The live URL is served by a Convex **production** deployment
  (`harmless-goat-127`), not a dev one.

- **The gate is scored, not asserted.** 20 payment batches with their answers
  committed to git *before* the rule being scored existed: Interlock **18/20**,
  believing the agent's own risk rating 7/20, a $10,000 threshold 10/20. False
  holds count as failures alongside missed fraud, and the two cases Interlock
  still gets wrong are named in the Proof panel.
- 135 automated tests (`npm test`, convex-test) covering authorization, in-app
  role grants, the two-key gate (including two reviewers who draw the same
  display name), the staged first screen, the trust ledger, Replay, report
  scrubbing, the trap set, the cited-rule extractor (including the honesty
  control: a signal no source states is reported uncited, not fabricated), the
  `interlock.gate(ctx, action)` wrapper, and the voice-reason contract
  (transcript + audio reference persist on the decision row, fail-open state is
  observable, keyword overlap boosts the learned rule, no overlap leaves the
  consensus empty) — including that one visitor's data never reaches another's
  browser. CI runs
  lint + tests + build on every push.
- **Three Convex components**: Treg, static hosting (this site is served by
  Convex itself), and the official rate limiter capping the public agent's
  spend transactionally.
- Per-visitor sandboxes: two judges opening the URL at once never collide, and
  one visitor's Reset cannot wipe a run another is watching.
- The public live-agent button is rate-limited server-side before any paid call,
  so a shared API key cannot be drained by whoever clicks fastest.

## Honest limitations

- The invoice dataset is fixture data inside the Convex action — the fraud
  signals are real-world ones, but no bank is connected.
- Approvals execute in simulated mode unless a signed-in WorkOS approver
  releases the metered Treg call, which is the only path that spends money.
- The narration is text-to-speech, not a human recording.
- Admins now grant and revoke approvers **in the app** (Access panel), but the
  grants are keyed by the email in the token rather than the stable WorkOS user
  id, so changing an email address silently drops the grant. It fails closed,
  not open. `admin` itself is still only ever a WorkOS token claim — nothing in
  the app can create one, deliberately.
- The 20 trap cases are hand-labelled by one person. That is enough to separate
  three deciders and expose the rule's blind spots; it is not enough to claim a
  generalisable accuracy figure, and the evaluator was written against the set
  (labels committed first, in `4425ac2`).
