/**
 * The loo write routes that read a JSON body (`validate("json", …)` in
 * src/common/validator.ts) refuse a body sent with another content type (415)
 * instead of validating it as `{}`. Through the real app, no database: every
 * request below is answered before the route's handler.
 */
import { describe, expect, it } from "vitest";
import { createApp } from "../../src/app";
import { OFFLINE_AUDIENCE, useOfflineSignIn } from "../helpers/offline-sign-in";
import { offlineEnv } from "../helpers/worker";

const allow = { limit: () => Promise.resolve({ success: true }) };
const env = offlineEnv({
  RATE_LIMIT_READ: allow,
  RATE_LIMIT_WRITE: allow,
  AUTH0_AUDIENCE: OFFLINE_AUDIENCE,
});

// Signed in: an add, edit, report or restore from anyone else is refused before the body.
const signedIn = useOfflineSignIn();

const LOO_ID = "0123456789abcdef01234567";
const BODY = '{"name":"A loo","location":{"lat":51.5,"lng":-0.1}}';

const send = (method: string, path: string, init: RequestInit) =>
  createApp(env).request(
    path,
    { method, ...init, headers: { ...signedIn(), ...(init.headers as Record<string, string>) } },
    env,
  );

const routes = [
  ["POST", "/api/loos"],
  ["PUT", `/api/loos/${LOO_ID}`],
  ["POST", `/api/loos/${LOO_ID}/report`],
  ["POST", `/api/loos/${LOO_ID}/restore`],
] as const;

describe("JSON write bodies", () => {
  for (const [method, path] of routes) {
    it.each([
      ["text/plain", { "content-type": "text/plain;charset=UTF-8" }],
      ["a URL-encoded form", { "content-type": "application/x-www-form-urlencoded" }],
      ["no content type", {}],
    ] as const)(`${method} ${path}: a body sent as %s is a 415`, async (_label, headers) => {
      const response = await send(method, path, { headers, body: BODY });
      expect(response.status).toBe(415);
      expect(await response.json()).toEqual({
        message: "Send the request body as JSON (Content-Type: application/json)",
      });
      expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    });
  }

  it.each([
    "application/json",
    "application/json; charset=utf-8",
    "APPLICATION/JSON",
    "application/merge-patch+json",
  ])("reads a body sent as %s", async (contentType) => {
    // Missing `reason`: the schema's 400 shows the body was read.
    const response = await send("POST", `/api/loos/${LOO_ID}/report`, {
      headers: { "content-type": contentType },
      body: '{"details":"x"}',
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: "Invalid report request body" });
  });

  it("still validates no body at all as {}", async () => {
    const response = await send("POST", `/api/loos/${LOO_ID}/report`, {});
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ message: "Invalid report request body" });
  });

  it("checks the size limit first", async () => {
    const response = await send("POST", "/api/loos", {
      headers: { "content-type": "text/plain" },
      body: "x".repeat(200 * 1024),
    });
    expect(response.status).toBe(413);
  });
});
