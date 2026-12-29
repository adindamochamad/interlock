/**
 * Clean every report before it leaves the browser.
 *
 * Interlock's demo data is fixtures, but the app is an *approval gate*: the
 * things it handles are, by design, the sentences a company would least like
 * copied into a third-party service — who approved a payment, for which org,
 * for how much. So reports are stripped here rather than trusting a server-side
 * setting, and the rule is allow-list-ish: anything shaped like an identity is
 * replaced, even when we think this particular build cannot produce one.
 */

const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
/** A JWT: three base64url chunks. WorkOS access tokens look like this. */
const JWT = /\beyJ[\w-]*\.[\w-]*\.[\w-]*/g;

export function scrubText(input: string): string {
  return input.replace(EMAIL, "[email]").replace(JWT, "[token]");
}

/** Drop the query string and fragment: they can carry an auth code. */
function scrubUrl(url: string | undefined): string | undefined {
  if (!url) return url;
  try {
    const u = new URL(url);
    return u.origin + u.pathname;
  } catch {
    return url.split(/[?#]/)[0];
  }
}

type Loose = Record<string, unknown>;

/**
 * Sentry's `beforeSend`. Returning null would drop the event entirely; we keep
 * the event (we want to know it broke) and remove the identity instead.
 */
export function scrubEvent<T extends Loose>(event: T): T {
  const e = event as Loose;
  delete e.user;
  delete e.server_name;

  const req = e.request as Loose | undefined;
  if (req) {
    req.url = scrubUrl(req.url as string | undefined);
    delete req.cookies;
    delete req.data;
    delete req.query_string;
    const headers = req.headers as Loose | undefined;
    if (headers) {
      req.headers = { "User-Agent": headers["User-Agent"] ?? headers["user-agent"] };
    }
  }

  if (typeof e.message === "string") e.message = scrubText(e.message);

  const exception = e.exception as { values?: Array<Loose> } | undefined;
  for (const v of exception?.values ?? []) {
    if (typeof v.value === "string") v.value = scrubText(v.value);
  }

  // Never ship local variables from stack frames: in this app a frame can hold
  // a whole proposal object.
  for (const v of exception?.values ?? []) {
    const st = v.stacktrace as { frames?: Array<Loose> } | undefined;
    for (const f of st?.frames ?? []) delete f.vars;
  }

  return event;
}

/** Sentry's `beforeBreadcrumb`. */
export function scrubBreadcrumb<T extends Loose>(crumb: T): T | null {
  const c = crumb as Loose;
  // A click breadcrumb records the element's text, which here is a vendor name
  // and an amount. Keep navigation and network, drop the rest.
  if (c.category === "ui.click" || c.category === "ui.input") return null;
  if (typeof c.message === "string") c.message = scrubText(c.message);
  const data = c.data as Loose | undefined;
  if (data && typeof data.url === "string") data.url = scrubUrl(data.url);
  return crumb;
}
