// @vitest-environment node
// The /admin redirect (src/pages/admin.ts). The leading underscore keeps Astro from treating
// this file as a route.
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vitest";
import { GET } from "./admin";

beforeEach(() => {
  Object.assign(env, { PUBLIC_API_URL: "https://toiletmap-server.example.dev" });
});

// biome-ignore lint/suspicious/noExplicitAny: a minimal stand-in for Astro's APIContext
const call = (url: string) => GET({ url: new URL(url) } as any) as Response;

describe("GET /admin", () => {
  it("redirects to the admin tool at PUBLIC_API_URL, never cached, with no query", () => {
    const res = call("https://www.toiletmap.org.uk/admin?next=/admin/loos");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe("https://toiletmap-server.example.dev/admin");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("copes with a PUBLIC_API_URL that ends in a slash", () => {
    Object.assign(env, { PUBLIC_API_URL: "http://localhost:8787/" });
    expect(call("http://localhost:4321/admin").headers.get("Location")).toBe(
      "http://localhost:8787/admin",
    );
  });

  it("goes to the matching preview server from a preview host", () => {
    const res = call("https://my-branch-toiletmap-client.gbtoiletmap.workers.dev/admin/");
    expect(res.status).toBe(302);
    expect(res.headers.get("Location")).toBe(
      "https://my-branch-toiletmap-server.gbtoiletmap.workers.dev/admin",
    );
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });
});
