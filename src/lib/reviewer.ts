/**
 * Who this browser tab is, for the public multiplayer demo.
 *
 * Deliberately `sessionStorage`, not `localStorage`: sessionStorage is scoped
 * to the TAB, so opening the share link in a second window produces a second,
 * genuinely independent reviewer against the same sandbox. That is what lets a
 * judge watch two-person approval happen without creating an account — the one
 * thing a signup wall would make impossible to demo.
 *
 * What it is not: proof that two different *people* voted. It proves two
 * independent browser sessions voted. In a real organization `reviewerId` is
 * the WorkOS subject from a verified token, and `convex/quorum.ts` refuses open
 * voting outside the demo sandbox for exactly that reason. Stated plainly in
 * docs/FAKED.md rather than left for a reviewer to discover.
 */

const KEY = "interlock.reviewer";

const ANIMALS = [
  "Heron", "Otter", "Falcon", "Marten", "Ibis", "Lynx", "Wren", "Shrike",
  "Badger", "Kestrel", "Plover", "Vole",
];

export type Reviewer = { id: string; label: string };

function make(): Reviewer {
  const n = Math.floor(Math.random() * 1e9).toString(36);
  const animal = ANIMALS[Math.floor(Math.random() * ANIMALS.length)];
  return { id: `rev_${n}`, label: `Reviewer ${animal}` };
}

export function reviewer(): Reviewer {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Reviewer;
      if (parsed?.id && parsed?.label) return parsed;
    }
    const fresh = make();
    sessionStorage.setItem(KEY, JSON.stringify(fresh));
    return fresh;
  } catch {
    // Private mode or storage disabled: a per-load identity still works, it
    // just does not survive a refresh. Better than failing to render.
    return make();
  }
}

/**
 * The link that puts someone else in THIS sandbox.
 *
 * The sandbox id travels in the query string because it is the only way a
 * second browser can join the same demo org — localStorage does not cross
 * devices, and the whole point is that a judge can open it on their phone.
 */
export function shareLink(sandboxId: string): string {
  const u = new URL(window.location.href);
  u.searchParams.set("s", sandboxId);
  u.hash = "";
  return u.toString();
}
