/**
 * The Content-Security-Policy each response carries: the strict policy on
 * every admin page and API response, and the permissive one on the Swagger UI
 * page only. Also checks that the admin's markup can live with the strict
 * policy: no inline script, no inline styles, no inline event handlers, and
 * nothing loaded from a host the policy does not allow.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import {
  API_DOCS_CONTENT_SECURITY_POLICY,
  strictContentSecurityPolicy,
} from "../../src/middleware/security-headers";
import { FeedbackService } from "../../src/services/feedback/feedback.service";
import { getPrismaClient } from "../integration/setup";
import { cleanupManager } from "../integration/utils/cleanup";
import { buildTestEnv } from "../integration/utils/env";
import { createFixtureFactory } from "../integration/utils/fixtures";
import { sessionHeaders, TEST_ORIGIN } from "../integration/utils/session";
import { callApi } from "../integration/utils/test-client";

const fixtures = createFixtureFactory();

const session = (permissions: string[]) => {
  __adminRoleTestUtils.clearPermissionCache();
  return sessionHeaders({
    sub: permissions.length ? "auth0|csp-admin" : "auth0|csp-member",
    permissions,
    profile: { email: "csp@example.com", name: "CSP Tester" },
  });
};
const adminHeaders = () => session(["access:admin"]);

/** The strict policy as this environment sends it: forms may also follow the sign-in redirect. */
const strictPolicy = () =>
  strictContentSecurityPolicy({
    signInOrigin: new URL(buildTestEnv().AUTH0_ISSUER_BASE_URL).origin,
  });

const csp = (response: Response) => response.headers.get("Content-Security-Policy");

/** Every `<tag ...>` opening tag in the page. */
const tags = (html: string, tag: string) => html.match(new RegExp(`<${tag}\\b[^>]*>`, "g")) ?? [];

const attribute = (tag: string, name: string) =>
  new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? null;

/** The names of a tag's attributes (values are always double-quoted and escaped). */
const attributeNames = (tag: string) =>
  tag
    .replace(/="[^"]*"/g, "")
    .replace(/^<\S+|\/?>$/g, "")
    .split(/\s+/)
    .filter(Boolean)
    .map((name) => name.toLowerCase());

/** Fails if the page has something the strict policy would block. */
const expectMarkupFitsStrictPolicy = (html: string) => {
  // Scripts: only files from /admin, or JSON data blocks (which are not script).
  for (const script of tags(html, "script")) {
    const src = attribute(script, "src");
    if (src === null) expect(attribute(script, "type"), script).toBe("application/json");
    else expect(src, script).toMatch(/^\/admin\//);
  }
  // Styles: only linked stylesheets, from /admin. Other links (preconnect, say) stay on this
  // origin too.
  expect(tags(html, "style")).toEqual([]);
  for (const link of tags(html, "link")) {
    const href = attribute(link, "href");
    if (attribute(link, "rel") === "stylesheet") expect(href, link).toMatch(/^\/admin\//);
    else expect(href, link).toMatch(/^\/(?!\/)/);
  }
  const allTags = tags(html, "[a-zA-Z][a-zA-Z0-9-]*");
  expect(allTags.length).toBeGreaterThan(10);
  for (const tag of allTags) {
    const names = attributeNames(tag);
    expect(names, tag).not.toContain("style");
    expect(
      names.filter((name) => name.startsWith("on")),
      tag,
    ).toEqual([]);
    expect(tag).not.toMatch(/="\s*javascript:/i);
  }
  for (const image of tags(html, "img")) {
    expect(attribute(image, "src"), image).toMatch(/^\/admin\//);
  }
  for (const frame of tags(html, "iframe")) {
    expect(attribute(frame, "src"), frame).toMatch(/^https:\/\/www\.openstreetmap\.org\//);
  }
  // Forms post back to the admin (form-action 'self').
  for (const form of tags(html, "form")) {
    expect(attribute(form, "action"), form).toMatch(/^\/admin\//);
  }
  expect(tags(html, "base")).toEqual([]);
  expect(tags(html, "object")).toEqual([]);
  expect(tags(html, "embed")).toEqual([]);
};

describe("Content-Security-Policy", () => {
  it("is strict: no inline or eval script, no inline styles, no other script host", () => {
    const policy = strictPolicy();
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("object-src 'none'");
    expect(policy).toContain("base-uri 'self'");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toMatch(/form-action 'self' https?:\/\/[^; ]+(;|$)/);
    expect(policy).not.toContain("unsafe");
    expect(policy).not.toContain("cdn.jsdelivr.net");
  });

  describe("on the admin", () => {
    const expectStrictPage = async (response: Response, status = 200) => {
      expect(response.status).toBe(status);
      expect(response.headers.get("content-type")).toContain("text/html");
      expect(csp(response)).toBe(strictPolicy());
      const html = await response.text();
      expectMarkupFitsStrictPolicy(html);
      return html;
    };

    it.each(["/admin", "/admin/insights", "/admin/loos", "/admin/pending", "/admin/feedback"])(
      "%s has the strict policy and markup that fits it",
      async (path) => {
        await expectStrictPage(await callApi(path, { headers: adminHeaders() }));
      },
    );

    it("the explorer's config is a JSON data block and its island a script file", async () => {
      const html = await expectStrictPage(
        await callApi("/admin/loos?search=%3C/script%3E%3Cscript%3Ealert(1)%3C/script%3E", {
          headers: adminHeaders(),
        }),
      );
      expect(tags(html, "script")).toEqual([
        '<script type="application/json" id="loos-page-config">',
        '<script type="module" src="/admin/loos-list.js">',
      ]);
      expect(html).not.toContain("<script>alert(1)");
    });

    it("the toilet page (with its OpenStreetMap embed) has the strict policy", async () => {
      const loo = await fixtures.loos.create();
      const html = await expectStrictPage(
        await callApi(`/admin/loos/${loo.id}`, { headers: adminHeaders() }),
      );
      expect(tags(html, "iframe")).toHaveLength(1);
    });

    it("pages showing text the public sent have the strict policy", async () => {
      const marker = `csp-${randomBytes(6).toString("hex")}`;
      const hostile = `${marker} <script>alert(1)</script> <img src=x onerror=alert(1)> <b style="color:red">`;
      const prisma = getPrismaClient();
      const change = await prisma.pending_change.create({
        data: {
          type: "create",
          loo_id: null,
          payload: { name: hostile, notes: hostile, location: { lat: 51.5, lng: -0.1 } },
          ip: "127.0.0.1",
        },
      });
      cleanupManager.trackPendingChange(change.id);
      const feedback = await prisma.feedback.create({
        data: {
          feedback_text: hostile,
          route: `/${hostile}`,
          created_at: new Date("2100-01-01T00:00:00.000Z"),
        },
      });
      cleanupManager.trackFeedback(feedback.id);

      for (const path of ["/admin/pending?order=newest", "/admin/feedback"]) {
        const html = await expectStrictPage(await callApi(path, { headers: adminHeaders() }));
        expect(html, path).toContain(marker);
        expect(html, path).not.toContain("<script>alert(1)");
      }
    });

    it("the access-denied page has the strict policy", async () => {
      const html = await expectStrictPage(await callApi("/admin", { headers: session([]) }), 403);
      expect(html).toContain("Admin access required");
    });

    it("the not-found page has the strict policy", async () => {
      const html = await expectStrictPage(
        await callApi("/admin/no-such-page", { headers: adminHeaders() }),
        404,
      );
      expect(html).toContain("Page not found");
    });

    it("the error page has the strict policy", async () => {
      const list = vi
        .spyOn(FeedbackService.prototype, "list")
        .mockRejectedValue(new Error("test failure"));
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      try {
        const html = await expectStrictPage(
          await callApi("/admin/feedback", { headers: adminHeaders() }),
          500,
        );
        expect(html).toContain("Something went wrong");
      } finally {
        list.mockRestore();
        error.mockRestore();
      }
    });

    it("the signed-out page has the strict policy, signed out", async () => {
      const html = await expectStrictPage(await callApi("/admin/signed-out"));
      expect(html).toContain("You have signed out of the admin");
    });

    it("the blocked cross-site request page has the strict policy", async () => {
      const response = await callApi("/admin/dataset/regenerate", {
        method: "POST",
        headers: { ...adminHeaders(), Origin: "https://evil.example" },
      });
      const html = await expectStrictPage(response, 403);
      expect(html).toContain("Request blocked");
    });

    it("redirects carry it too", async () => {
      const response = await callApi("/admin");
      expect(response.status).toBe(302);
      expect(csp(response)).toBe(strictPolicy());
    });

    it("a form sent after the session ran out may follow the redirect to sign in", async () => {
      // Browsers apply form-action to the redirects after a form post:
      // /admin/pending/x/approve -> /admin/login -> the sign-in origin.
      const expired = await callApi("/admin/pending/some-change/approve", {
        method: "POST",
        headers: { Origin: TEST_ORIGIN },
      });
      expect(expired.status).toBe(302);
      expect(expired.headers.get("location")).toBe("/admin/login");
      const login = await callApi("/admin/login");
      const signIn = new URL(login.headers.get("location") ?? "");
      expect(strictPolicy()).toContain(`form-action 'self' ${signIn.origin}`);
    });
  });

  describe("on the API", () => {
    it("the Swagger UI page, and only it, gets the permissive policy", async () => {
      const docs = await callApi("/api/docs");
      expect(docs.status).toBe(200);
      expect(csp(docs)).toBe(API_DOCS_CONTENT_SECURITY_POLICY);
      expect(csp(docs)).toContain("'unsafe-inline'");
      expect(csp(docs)).toContain("https://cdn.jsdelivr.net");
      // What the page loads is what the policy allows.
      const html = await docs.text();
      for (const script of tags(html, "script")) {
        const src = attribute(script, "src");
        if (src !== null) expect(src).toMatch(/^https:\/\/cdn\.jsdelivr\.net\//);
      }
    });

    it.each([
      "/api/docs/openapi.json",
      "/api/docs/",
      "/api/docs/anything",
      "/api/areas",
      "/api/loos/search?limit=1",
      "/api/not-a-route",
      "/",
      "/health/live",
    ])("%s gets the strict policy", async (path) => {
      const response = await callApi(path);
      expect(csp(response)).toBe(strictPolicy());
    });

    it("the legacy GraphQL endpoint gets the strict policy", async () => {
      const response = await callApi("/api/graphql", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "{ __typename }" }),
      });
      expect(csp(response)).toBe(strictPolicy());
    });
  });

  it("HSTS has no preload", async () => {
    const response = await callApi(
      "/api/areas",
      { headers: { "x-forwarded-proto": "https" } },
      { env: { ENVIRONMENT: "production" } },
    );
    expect(response.headers.get("Strict-Transport-Security")).toBe(
      "max-age=63072000; includeSubDomains",
    );
  });
});
