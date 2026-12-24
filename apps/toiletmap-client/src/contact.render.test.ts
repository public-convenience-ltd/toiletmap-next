// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import { PROXY_MAX_BODY_BYTES } from "./server/proxy";
import { builtWorker, hasBuild } from "./test/builtWorker.testutil";
import { env as workerEnv } from "./test/cloudflare-workers.stub";

/**
 * /contact against the built worker: the message form with the text of
 * src/content/pages/contact.md (the email address) under it, and /feedback, where the form
 * used to be, redirecting to it. Needs dist/ from `astro build`, like render.test.ts: skipped
 * without it locally, failing in CI (src/test/builtWorker.testutil.ts).
 */
const built = hasBuild({ routes: ["/contact", "/feedback"] });

const ctx = { waitUntil: () => undefined };

async function get(path: string, init?: RequestInit, api?: unknown): Promise<Response> {
  const bindings = {
    API: api,
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    PUBLIC_API_URL: "https://toiletmap-server.example.dev",
    ENVIRONMENT: "production",
  };
  Object.assign(workerEnv, bindings);
  return (await builtWorker()).fetch(
    new Request(`https://www.toiletmap.org.uk${path}`, init),
    bindings,
    ctx,
  );
}

describe("/contact in the built worker (needs dist/)", () => {
  it.skipIf(!built)("is the form, then the email address", async () => {
    const response = await get("/contact");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("<title>Contact us – Toilet Map</title>");
    expect(html).toMatch(/<h1[^>]*>Contact us<\/h1>/);
    expect(html).toContain('<link rel="canonical" href="https://www.toiletmap.org.uk/contact">');
    expect(html).not.toContain("noindex");

    const form = html.indexOf('action="/contact"');
    const email = html.indexOf('href="mailto:gbtoiletmap@gmail.com"');
    expect(form).toBeGreaterThan(-1);
    expect(email).toBeGreaterThan(form);
  });

  /** The form as a browser without JavaScript posts it, answered by a fake API. */
  const post = async (text: string) => {
    const api = { fetch: vi.fn(async () => Response.json({ success: true }, { status: 201 })) };
    const response = await get(
      "/contact",
      {
        method: "POST",
        headers: { origin: "https://www.toiletmap.org.uk" },
        body: new URLSearchParams({ text, email: "" }),
      },
      api,
    );
    return { response, api };
  };

  it.skipIf(!built)("sends a form posted without JavaScript", async () => {
    const { response, api } = await post("€".repeat(5000));
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/contact?sent=1");
    expect(api.fetch).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!built)("refuses an oversized form post without reading it all", async () => {
    const { response, api } = await post("x".repeat(PROXY_MAX_BODY_BYTES));
    expect(response.status).toBe(413);
    expect(await response.text()).toContain("Keep your message to 5,000 characters or fewer.");
    expect(api.fetch).not.toHaveBeenCalled();
  });

  it.skipIf(!built)("/feedback redirects to it for good, keeping the query", async () => {
    const response = await get("/feedback?loo=abc&topic=location");
    expect(response.status).toBe(301);
    expect(response.headers.get("location")).toBe("/contact?loo=abc&topic=location");

    const plain = await get("/feedback");
    expect(plain.headers.get("location")).toBe("/contact");
  });
});
