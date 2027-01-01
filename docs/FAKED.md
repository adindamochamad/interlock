# What is faked

Interlock is a hackathon build. This page lists every place where it stands in
for something real, so you do not have to find out by poking at it. If you spot
something that belongs on this list and is not here, that is a bug in this page
and worth telling us about.

The short version: **the gate, the authorization, the agent and the measurement
are real. The money and the vendors are not.**

---

## Real

| Thing | Why you can trust it |
|---|---|
| **The agent's reasoning** | A real Anthropic Claude model (`claude-sonnet-5-6`) running through Mastra inside a Convex Node action. It reads the invoices, finds the fraudulent one itself, and decides to route the payment to a human. Nothing about the LIVE path is scripted (`convex/agent.ts`). |
| **The authorization** | Convex validates the WorkOS access token server-side; org scope and role are read from that token, not from the client. A guest can reject; only a verified approver can release real spend (`convex/auth.config.ts`, `convex/proposals.ts`, `tests/authz.test.ts`). |
| **The realtime** | Convex reactive queries. Two browsers watching the same run see the same state with no polling and no refresh. |
| **The Treg call** | When an approver releases it, a genuine third-party API call runs through the Treg Convex component under a $0.05 ceiling, and the receipt is logged. |
| **The measurement** | The 18/20 in the Proof panel is computed at page load from `convex/lib/trapSet.ts` and `convex/lib/verdict.ts`. It is not a stored number and not written into the UI. Run `npx convex run proof:score` and you get the same thing. |
| **The error reporting** | Real Sentry, live on the deployed site (org `adindacq`, project `interlock`). Browser errors arrive as issues; each agent run arrives as a transaction whose spans Sentry labels as AI agent operations. With no DSN the SDK is never downloaded and `__interlockTestReport()` honestly returns `false`. |
| **The rule's sources** | **Currently off on this deployment.** No `FIRECRAWL_API_KEY` is set, so the Proof panel honestly says "not configured" rather than showing citations — verify on the live URL. The Firecrawl wiring is in the code (`convex/firecrawl.ts`, `convex/lib/citations.ts`, 8 tests including the control that `scope_reduction_text` stays uncited across FBI IC3 / WEX / ICAEW), and running `npx convex run firecrawl:refresh` on a deployment with the key set activates the provenance column. Until that happens, count Firecrawl as an optional enrichment, not a load-bearing partner. |

## Faked, and how

### The invoices are fixtures
`SCAN` in `convex/agent.ts` is a hand-written set of 14 overdue invoices. No
accounting system is connected and no bank exists. The *fraud signals* are the
real ones — a bank account changed days before the request, a lookalike sender
domain, an amount far above that vendor's history — but the records themselves
were written for this demo.

### No money ever moves
`bank.payments.send` does not exist. Approving a payment marks the proposal
approved and records the branch; it never contacts a payment processor. The one
path that spends anything real is the Treg tool call, which is capped at $0.05
and requires a signed-in approver.

### "Disaster averted" is computed, not scripted
The outcome line is derived from the proposal's own fields at write time, not a
hardcoded sentence. But the *stakes* it quotes ($83,900, 14 invoices) come from
the fixture data above, so the number is real arithmetic over invented inputs.

### The trap set is 20 cases, not a dataset
Twenty hand-written batches is enough to separate three deciders and expose the
rule's blind spots. It is **not** enough to claim a generalisable accuracy
figure, and the labels are one person's judgement of what a finance team would
want — a real evaluation would need several annotators and hundreds of cases
drawn from production traffic. Treat 18/20 as "this rule beats these two
baselines on these cases", not as a hit rate.

The evaluator was also written against this set. The labels were committed
first (`4425ac2`, before `convex/lib/verdict.ts` existed) and two cases are
still scored wrong on purpose, but a set this small cannot rule out that the
thresholds were tuned to it.

### The crawl is cached, and one signal is deliberately uncited
Firecrawl is not called per page load — that would be slow and would burn the
key while a judge watches. A `firecrawl:refresh` (CLI or scheduled) scrapes the
sources and stores the result; the UI reads only the cache. And the gate's
`scope_reduction_text` signal — an AI agent quietly dropping vendors to stay
under a limit — is shown **uncited**, because it is a failure mode of agent
autonomy that the human-fraud guidance does not cover. That is reported as
uncited on purpose rather than stretched to fit a quote.

### The narration in the demo video is text-to-speech
Not a human recording.

### The video is from an earlier build
`demo/video/interlock-demo.mp4` was cut on 27 December and predates Convex
static hosting, Sentry and the Proof panel. The live URL is ahead of it.

### A second "reviewer" in the demo is a second browser session, not a second person
The two-person approval demo gives each browser TAB its own `reviewerId`
(sessionStorage), and shares the sandbox through `?s=<id>`. Open the invite
link in another window and you really are a second reviewer casting a second
vote against the same proposal — the votes, the presence and the release are
all real, and the second tab sees the first one's vote without refreshing.

What it does not prove is that two different *people* voted. One person with
two windows satisfies it. That is a deliberate trade: the alternative is
putting the feature behind a signup wall, where no reviewer would ever see it.
Inside a real WorkOS organization `reviewerId` is the verified token subject,
and `convex/quorum.ts` refuses open voting anywhere except the demo sandbox —
so the weaker identity never reaches a real org.

### The demo video's narration is synthetic speech
The voiceover is TTS, not a human read. The words are ours and the footage is
real, but the voice is generated.

### Approver grants are keyed by email, not by WorkOS user id
There *is* now an in-app screen (**Access**) where an admin grants or revokes
`approver`, and those grants really do decide who can act. But they are stored
against the lower-cased email from the token, not the stable WorkOS subject id.
If someone changes their email address in WorkOS, their grant stops matching and
silently falls back to whatever WorkOS says — it fails closed, not open, but it
fails quietly. Keying on the subject id and resolving the email for display is
the correct fix and is not done.

`admin` itself is still only ever a WorkOS token claim. Nothing in the app can
create one, by design (`convex/schema.ts` has no `admin` option in the role
union), so promoting someone to admin remains a WorkOS dashboard action.

---

## What it cannot do yet

- **It cannot see history.** Interlock scores each batch on its own, so it
  misses a duplicate of an invoice that was already paid (trap case T10). A
  real deployment would diff against paid invoices.
- **It holds legitimate rebrands.** A vendor who genuinely changes domain is
  treated as a mismatch (trap case T13). The fix is a confirmed-domain-change
  record, which is exactly the kind of state a human decision should be able to
  write back.
- **One scenario.** Accounts payable only. The gate is general; the demo is not.
- **The standing rules are coarse.** A rule matches on tool plus an affected-count
  threshold, not on the fraud signals that triggered it.
