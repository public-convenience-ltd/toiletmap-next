import type { BrowserContext } from "@playwright/test";
import { AUTH_URL, CLIENT_URL, SERVER_URL } from "./env";

/** 1×1 transparent PNG served for every remote image (map tiles, blog photos and avatars). */
const BLANK_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64",
);

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Hosts of the local stack (support/env.ts). Any other http(s) URL is remote. */
const LOCAL_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  ...[CLIENT_URL, SERVER_URL, AUTH_URL].map((url) => new URL(url).hostname),
]);
const REMOTE_URL = new RegExp(
  `^https?://(?!(?:${[...LOCAL_HOSTS].map(escapeRegExp).join("|")})(?::\\d+)?/)`,
);

/**
 * Tests make no network calls: a browser request to any host outside the local stack is
 * answered here. Images (OpenStreetMap tiles, the blog's REMOTE_IMAGE_ORIGINS) get a blank PNG,
 * so Leaflet and lazy images behave as usual; a page (the admin's map embed, a link opened in a
 * new tab) gets an empty document; anything else (Swagger UI from its CDN) is refused. The
 * browser checks the CSP before a request reaches a route, so csp.spec.ts still sees a host the
 * policy doesn't allow. Every context gets this: the `context` fixture (support/fixtures.ts)
 * and any context a spec or the global setup opens itself.
 */
export async function blockRemoteHosts(context: BrowserContext): Promise<void> {
  await context.route(REMOTE_URL, (route) => {
    const type = route.request().resourceType();
    if (type === "image") {
      return route.fulfill({ status: 200, contentType: "image/png", body: BLANK_PNG });
    }
    if (type === "document") {
      return route.fulfill({
        contentType: "text/html",
        body: "<!doctype html><title>Remote</title>",
      });
    }
    return route.abort("blockedbyclient");
  });
}
