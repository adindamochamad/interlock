# Pre-submit audit — the lesson this project learned twice

Two weeks in a row a partner looked fine in the repo and broke in front of a
judge. Week 2: Firecrawl returned nothing on prod because the API key was
never set on that deployment. Week 3: AssemblyAI returned everything on prod
but the control that invoked it lived on a branch of the UI the staged hero
proposal never rendered. Both times the gap was invisible to `grep`, `env
list --names-only`, `tsc` and unit tests, and visible the instant someone
opened the page and looked for the feature.

This checklist is the pre-flight before every submission. If an item isn't
green, either wire the feature to the judge's path or delete the claim.

---

## 1. Partner surface audit — **browse the live URL, not the repo**

For every partner named in `README.md` / `SUBMISSION.md`:

- [ ] Open the live URL in a **fresh private window** (no auth, no cache).
- [ ] Follow the **60-second script verbatim** from step 1.
- [ ] At each step, point to the UI element that **visibly demonstrates**
      the partner. A word in a footer does not count.
- [ ] If the element requires scrolling, a second reviewer, or a different
      proposal from the staged one, either the script routes there in those
      60 seconds or the claim is re-scoped.

**Red flag:** the only way to see the partner is the DevTools Network tab
or a `grep` of the minified bundle.

---

## 2. Citation / provenance audit

- [ ] Each cited signal in the Proof panel shows a sentence that actually
      states the signal. Open every one and read it aloud — does the
      sentence say the thing the label says?
- [ ] Weak matches render with the **"Closest related guidance on this
      topic:"** lead. They do NOT render as a quote that supports the
      signal.
- [ ] Uncited signals render `UNCITED` with an honest tooltip. None of them
      render a fabricated quote.
- [ ] Re-run `npx convex run firecrawl:refresh --prod` and confirm the
      citation count in the Proof panel matches the number logged.

---

## 3. Key + deployment audit

- [ ] `npx convex env list --names-only --prod` lists every partner key the
      docs claim is set.
- [ ] `npx convex env list --names-only` (dev) lists the same — mismatched
      dev/prod envs have burned us before.
- [ ] The served bundle in DevTools Network is the **prod** deployment's
      Convex URL, not a dev one. (`scripts/verify-bundle-target.mjs` is in
      the `npm run deploy` chain but verify it with your eyes too.)
- [ ] `npx convex deploy -y` has run **after** the most recent backend
      change. `npm run deploy` only redeploys the frontend.

---

## 4. Artefact freshness audit

- [ ] The demo video was shot against the **current** UI (no staged-first
      screen regressions, no missing partners, no old branding).
- [ ] `hackathon.md` header metadata states the current partner count and
      matches the README. Individual log entries are preserved as history.
- [ ] `SUBMISSION.md`'s step-by-step points at the controls that exist on
      the cards a judge actually sees, in the order the card renders them.

---

## 5. Dead-button audit

For every partner-facing button on the first-screen card:

- [ ] Click it with the **expected permission refused** (e.g. block the
      mic prompt for AssemblyAI). The UI must *say what went wrong and
      what to do* — "permission denied" is not enough.
- [ ] Click it as a **guest**. If it costs money (a partner API call), a
      rate limit must refuse gracefully before the partner is touched.
- [ ] Click it with the **key removed** from prod env. The UI must say
      "not configured" — never silently fail-open.

---

## 6. Submission form audit

- [ ] Links in the form are **live** (copy each into a private window).
- [ ] The video URL plays without a Google Drive / Dropbox preview gate.
- [ ] The repo is public and the default branch matches what's described.
- [ ] Every claim in the "partners used" list is demonstrable by step 1.

---

Submit only after every checkbox is green. The rule that catches the
Firecrawl/AssemblyAI class of bug is the first one: *open the page and
find the button the docs say is there.*
