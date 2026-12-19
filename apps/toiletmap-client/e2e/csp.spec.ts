import type { Page, Response } from "@playwright/test";
import {
  CMS_CSP_ENFORCED,
  CSP_HEADER,
  CSP_REPORT_ONLY_HEADER,
  cmsContentSecurityPolicy,
  crossOriginOpenerPolicy,
  SITE_CSP_ENFORCED,
} from "../src/server/csp/securityHeaders";
import { CONTRIBUTOR, issueAccessToken } from "./support/api";
import { AUTH_URL, SERVER_URL } from "./support/env";
import { expect, authedTest as test } from "./support/fixtures";
import { looForm, openEditForm } from "./support/form";
import { detailsPanelHeading, waitForMap } from "./support/map";

/**
 * Content Security Policy: the main pages render with zero violations (docs/security.md).
 * Report-only violations fire the same `securitypolicyviolation` event as enforced ones, so
 * this spec decides whether the policy can be enforced (SITE_CSP_ENFORCED).
 *
 * Runs against `astro dev`, where every page (prerendered ones too) goes through the
 * middleware, so each response must carry the policy. /cms is a static file: in production
 * its CSP comes from the generated _headers, which `astro dev` doesn't apply, so the test
 * adds that exact policy to the response itself.
 */

interface Violation {
  page: string;
  directive: string;
  blocked: string;
  source: string;
  line: number;
  sample: string;
  disposition: string;
}

declare global {
  interface Window {
    __cspViolations?: Violation[];
  }
}

const SITE_CSP = SITE_CSP_ENFORCED ? CSP_HEADER : CSP_REPORT_ONLY_HEADER;
const CMS_CSP = CMS_CSP_ENFORCED ? CSP_HEADER : CSP_REPORT_ONLY_HEADER;

/** Collects every violation in every document the page loads (and its frames). */
async function collectViolations(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__cspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      window.__cspViolations?.push({
        page: location.pathname,
        directive: event.effectiveDirective || event.violatedDirective,
        blocked: event.blockedURI,
        source: event.sourceFile,
        line: event.lineNumber,
        sample: event.sample,
        disposition: event.disposition,
      });
    });
  });
}

/**
 * Lets late loads (tiles, lazy chunks, fonts) finish, then lets the page run the tasks it has
 * queued, which include the violation events those loads raised.
 */
async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("networkidle").catch(() => {
    // Polling (the map's sync) can keep the network busy: check what has landed so far.
  });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(() => resolve(), 0))),
  );
}

async function expectNoViolations(page: Page): Promise<void> {
  await settle(page);
  const violations = await page.evaluate(() => window.__cspViolations ?? []);
  expect(violations, "CSP violations (blocked resources or inline code)").toEqual([]);
}

function expectSitePolicy(response: Response | null): void {
  expect(response, "a document response").not.toBeNull();
  const headers = response?.headers() ?? {};
  const policy = headers[SITE_CSP.toLowerCase()];
  expect(policy, `${SITE_CSP} on ${response?.url()}`).toContain("default-src 'self'");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["x-frame-options"]).toBe("DENY");
  expect(headers["permissions-policy"]).toContain("geolocation=(self)");
}

test.describe("Content Security Policy", () => {
  test.beforeEach(async ({ page }) => {
    await collectViolations(page);
  });

  test("the map", async ({ page }) => {
    const response = await page.goto("/");
    expectSitePolicy(response);
    await waitForMap(page);
    await page.locator(".leaflet-tile-loaded").first().waitFor();
    await expectNoViolations(page);
  });

  test("a toilet's page", async ({ page, loos }) => {
    const loo = await loos.create({}, "csp");
    const response = await page.goto(`/loos/${loo.id}`);
    expectSitePolicy(response);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectNoViolations(page);
  });

  test("the add form", async ({ page }) => {
    const response = await page.goto("/loos/add?lat=51.5072&lng=-0.1276&zoom=17");
    expectSitePolicy(response);
    await expect(looForm(page).heading).toHaveText("Add a toilet");
    await page.locator(".leaflet-tile-loaded").first().waitFor();
    await expectNoViolations(page);
  });

  test("the edit form", async ({ page, loos }) => {
    const loo = await loos.create({}, "csp-edit");
    await openEditForm(page, loo.id);
    await expectNoViolations(page);
  });

  test("the report page", async ({ page, loos }) => {
    const loo = await loos.create({}, "csp-report");
    const response = await page.goto(`/loos/${loo.id}/remove`);
    expectSitePolicy(response);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expectNoViolations(page);
  });

  test("a content page", async ({ page }) => {
    const response = await page.goto("/about");
    expectSitePolicy(response);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("About the Toilet Map");
    await expectNoViolations(page);
  });

  test("the developers page", async ({ page }) => {
    const response = await page.goto("/developers");
    expectSitePolicy(response);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Toilet Map API");
    await expectNoViolations(page);
  });

  test("the blog and every post (images, avatars and the inline share script)", async ({
    page,
  }) => {
    // Remote post images are answered locally (support/network.ts). The browser checks the
    // CSP before a request is made, so a host img-src doesn't allow is still reported.
    expectSitePolicy(await page.goto("/posts"));
    await expectNoViolations(page);
    const links = page.locator(".post-list__title a");
    const paths = await links.evaluateAll((anchors) =>
      anchors.map((anchor) => new URL((anchor as HTMLAnchorElement).href).pathname),
    );
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths) {
      expectSitePolicy(await page.goto(path));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      // Every image (post photos, author avatars) loaded: lazy ones are scrolled to first.
      for (const image of await page.locator("main img").all()) {
        await image.scrollIntoViewIfNeeded();
        await expect
          .poll(() => image.evaluate((img) => (img as HTMLImageElement).complete))
          .toBe(true);
      }
      await expectNoViolations(page);
    }
  });

  test("/feedback", async ({ page }) => {
    const response = await page.goto("/feedback");
    expectSitePolicy(response);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Send us feedback");
    await expectNoViolations(page);
  });

  test("the dataset reference, with its header row open", async ({ page }) => {
    const response = await page.goto("/dataset/reference");
    expectSitePolicy(response);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Dataset Reference");
    await page.getByText(/^Show the header row/).click();
    await expect(page.locator("details pre")).toBeVisible();
    await expectNoViolations(page);
  });

  test("the design system kitchen sink", async ({ page }) => {
    const response = await page.goto("/dev/components");
    expectSitePolicy(response);
    await expect(page.locator("main")).toBeVisible();
    await expectNoViolations(page);
  });

  test("a sign-in error page", async ({ page }) => {
    const response = await page.goto("/auth/error?reason=expired");
    expect(response?.status()).toBe(400);
    expectSitePolicy(response);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your sign-in expired");
    await expect(page.getByRole("link", { name: "Try signing in again" })).toHaveAttribute(
      "href",
      "/auth/login",
    );
    await expectNoViolations(page);
  });

  test("/cms, with its production policy", async ({ page }) => {
    await page.route("**/cms/index.html", async (route) => {
      const response = await route.fetch();
      const headers = { ...response.headers() };
      delete headers[CSP_HEADER.toLowerCase()];
      delete headers[CSP_REPORT_ONLY_HEADER.toLowerCase()];
      headers[CMS_CSP.toLowerCase()] = cmsContentSecurityPolicy();
      headers["cross-origin-opener-policy"] = crossOriginOpenerPolicy("/cms/") ?? "";
      await route.fulfill({ response, headers });
    });
    await page.goto("/cms/index.html");
    await expect(
      page.getByRole("heading", { level: 1, name: "CMS sign-in isn't configured yet" }),
    ).toBeVisible();
    await expectNoViolations(page);
  });
});

/**
 * The server worker's own policy (apps/toiletmap-server/src/middleware/security-headers.ts),
 * which is enforced: strict on the admin, looser on the Swagger UI page only. The admin runs
 * on the server's origin, signed in with the access token as its session cookie.
 */
test.describe("Content Security Policy on the server worker", () => {
  test.beforeEach(async ({ page, context, apiToken }) => {
    await collectViolations(page);
    // Only the admin's own session: not the site's cookies, which share the host.
    await context.clearCookies();
    await context.addCookies([
      { name: "access_token", value: apiToken, url: SERVER_URL, httpOnly: true },
    ]);
    // The toilet page's map embed (www.openstreetmap.org) gets an empty page from
    // support/network.ts. The browser checks frame-src before the request is made.
  });

  function expectStrictPolicy(response: Response | null): void {
    expect(response?.status(), `status of ${response?.url()}`).toBe(200);
    const policy = response?.headers()[CSP_HEADER.toLowerCase()] ?? "";
    expect(policy).toContain("script-src 'self';");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain("unsafe");
  }

  test("the admin's pages, under the strict policy", async ({ page, loos }) => {
    const loo = await loos.create({}, "csp-admin");

    expectStrictPolicy(await page.goto(`${SERVER_URL}/admin`));
    await expect(page.getByRole("heading", { level: 2, name: "Map health" })).toBeVisible();
    // The bars are drawn (an SVG attribute, not an inline style).
    const bar = page.locator(".admin-meter__track").first();
    await expect(bar).toBeVisible();
    expect((await bar.boundingBox())?.width).toBeGreaterThan(100);
    await expectNoViolations(page);

    // The explorer's island reads its JSON config and renders the table.
    expectStrictPolicy(
      await page.goto(`${SERVER_URL}/admin/loos?search=${encodeURIComponent(loo.name ?? "")}`),
    );
    await expect(
      page.locator("#loos-app-root").getByRole("link", { name: loo.name ?? "" }),
    ).toBeVisible();
    await expectNoViolations(page);

    expectStrictPolicy(await page.goto(`${SERVER_URL}/admin/loos/${loo.id}`));
    await expect(page.locator("iframe.admin-map")).toBeVisible();
    await expectNoViolations(page);

    for (const path of ["/admin/pending", "/admin/feedback"]) {
      expectStrictPolicy(await page.goto(`${SERVER_URL}${path}`));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expectNoViolations(page);
    }
  });

  test("an admin form sent after the session ran out still reaches sign-in", async ({
    page,
    context,
    loos,
  }) => {
    // Browsers apply form-action to the redirects after a form post:
    // /admin/pending/:id/reject -> /admin/login -> the sign-in origin.
    // A change for the queue: a move of more than 50 m by a contributor with no permissions
    // is queued for a moderator (202, `large_move`); an anonymous one would be refused.
    const loo = await loos.create({}, "csp-admin-form");
    const origin = loo.location ?? { lat: 51.5, lng: -0.12 };
    const queued = await fetch(`${SERVER_URL}/api/loos/${loo.id}`, {
      method: "PUT",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${await issueAccessToken(CONTRIBUTOR)}`,
      },
      body: JSON.stringify({
        location: { lat: Number((origin.lat + 0.002).toFixed(6)), lng: origin.lng },
        baseUpdatedAt: loo.updatedAt,
      }),
    });
    expect(queued.status, await queued.clone().text()).toBe(202);
    const { id } = (await queued.json()) as { id: string };
    loos.trackPendingChange(id);

    await page.goto(`${SERVER_URL}/admin/pending?order=newest`);
    const card = page.locator(`#change-${id}`);
    await expect(card).toBeVisible();
    await context.clearCookies();
    await card.getByRole("button", { name: /^Reject/ }).click();
    await page.waitForURL((url) => url.origin === new URL(AUTH_URL).origin);
    await expectNoViolations(page);
  });

  test("the API docs (Swagger UI), under their own policy", async ({ page }) => {
    const response = await page.goto(`${SERVER_URL}/api/docs`);
    expect(response?.status()).toBe(200);
    const policy = response?.headers()[CSP_HEADER.toLowerCase()] ?? "";
    expect(policy).toContain("'unsafe-inline'");
    expect(policy).toContain("https://cdn.jsdelivr.net");
    // Swagger UI itself comes from the CDN, which tests never reach (support/network.ts): the
    // page asks for it with Subresource Integrity, and the policy lets it, inline start-up
    // script included (the browser checks the CSP before the request is refused).
    const cdn = /^https:\/\/cdn\.jsdelivr\.net\//;
    const script = page.locator("script[src]");
    const stylesheet = page.locator("link[rel=stylesheet]");
    await expect(script).toHaveAttribute("src", cdn);
    await expect(stylesheet).toHaveAttribute("href", cdn);
    for (const asset of [script, stylesheet]) {
      await expect(asset).toHaveAttribute("integrity", /^sha384-/);
    }
    await expectNoViolations(page);
  });
});
