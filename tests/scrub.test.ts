import { describe, expect, test } from "vitest";
import { scrubBreadcrumb, scrubEvent, scrubText } from "../src/lib/scrub";

/**
 * The README claims every error report is cleaned before it leaves the browser.
 * That claim is only worth making if it is enforced here rather than in prose,
 * so each test below is one sentence of that claim.
 */

describe("scrubText", () => {
  test("replaces an email address", () => {
    expect(scrubText("approver ap@northwindlogistics.com rejected it")).toBe(
      "approver [email] rejected it",
    );
  });

  test("replaces a WorkOS-shaped access token", () => {
    const jwt = "eyJhbGciOiJSUzI1NiIsImtpZCI6Ingifq.eyJzdWIiOiJ1c2VyXzEyMyJ9.c2lnbmF0dXJl";
    expect(scrubText(`Bearer ${jwt}`)).toBe("Bearer [token]");
  });

  test("leaves ordinary text alone", () => {
    const s = "Pay 14 overdue invoices - $83,900";
    expect(scrubText(s)).toBe(s);
  });
});

describe("scrubEvent", () => {
  test("drops the visitor identity and the request body", () => {
    const out = scrubEvent({
      user: { id: "user_123", email: "panca@example.com", ip_address: "1.2.3.4" },
      server_name: "a-laptop",
      request: {
        url: "https://interlock.example/approve?code=secret_auth_code#tok",
        cookies: { session: "abc" },
        data: { proposal: "Pay $61,400 to Northwind" },
        query_string: "code=secret_auth_code",
        headers: { "User-Agent": "Mozilla/5.0", Authorization: "Bearer x" },
      },
    } as Record<string, unknown>) as Record<string, any>;

    expect(out.user).toBeUndefined();
    expect(out.server_name).toBeUndefined();
    // The auth code lives in the query string, so the URL keeps only its path.
    expect(out.request.url).toBe("https://interlock.example/approve");
    expect(out.request.cookies).toBeUndefined();
    expect(out.request.data).toBeUndefined();
    expect(out.request.query_string).toBeUndefined();
    expect(out.request.headers).toEqual({ "User-Agent": "Mozilla/5.0" });
  });

  test("keeps the error but redacts identities inside its message", () => {
    const out = scrubEvent({
      exception: {
        values: [{ type: "Error", value: "decide() failed for amanda@workos.com", stacktrace: { frames: [{ function: "decide", vars: { token: "eyJa.b.c" } }] } }],
      },
    } as Record<string, unknown>) as Record<string, any>;

    // The event itself must survive — we want to know it broke.
    expect(out.exception.values[0].type).toBe("Error");
    expect(out.exception.values[0].value).toBe("decide() failed for [email]");
    // A stack frame in this app can hold a whole proposal object.
    expect(out.exception.values[0].stacktrace.frames[0].vars).toBeUndefined();
  });
});

describe("scrubBreadcrumb", () => {
  test("drops click and input crumbs, which carry vendor names and amounts", () => {
    expect(scrubBreadcrumb({ category: "ui.click", message: "Approve $61,400" })).toBeNull();
    expect(scrubBreadcrumb({ category: "ui.input", message: "northwind" })).toBeNull();
  });

  test("keeps a navigation crumb but strips its query string", () => {
    const out = scrubBreadcrumb({
      category: "navigation",
      data: { url: "https://interlock.example/?code=secret" },
    } as Record<string, unknown>) as Record<string, any>;
    expect(out).not.toBeNull();
    expect(out.data.url).toBe("https://interlock.example/");
  });
});
