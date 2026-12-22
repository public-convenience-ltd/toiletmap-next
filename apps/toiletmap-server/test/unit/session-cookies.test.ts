/**
 * The names and attributes of the admin's sign-in cookies (src/auth/session.ts, src/admin/auth.ts):
 * `__Host-` everywhere but development, where http://localhost cannot have the prefix, and the
 * other environment's name is never read.
 */
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { callback, login } from "../../src/admin/auth";
import { clearSessionCookies, getSession, setSessionCookies } from "../../src/auth/session";
import { requireSameOriginForCookieAuth } from "../../src/middleware/csrf";
import type { AppEnv, Env } from "../../src/types";
import { offlineEnv } from "../helpers/worker";

const ORIGIN = "https://server.example";

const signIn = new Hono<{ Bindings: Env }>()
  .get("/admin/login", login)
  .get("/admin/callback", callback);

const app = () => {
  const hono = new Hono<AppEnv>();
  hono.use("*", requireSameOriginForCookieAuth);
  hono.route("/", signIn);
  hono.get("/set", (c) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    setSessionCookies(c, { accessToken: "a", accessTokenExp: exp, idToken: "i", idTokenExp: exp });
    return c.text("ok");
  });
  hono.get("/clear", (c) => {
    clearSessionCookies(c);
    return c.text("ok");
  });
  hono.get("/session", (c) => c.json(getSession(c)));
  hono.post("/api/write", (c) => c.text("written"));
  return hono;
};

const request = (path: string, ENVIRONMENT: unknown, init: RequestInit = {}) =>
  app().request(`${ORIGIN}${path}`, init, offlineEnv({ ENVIRONMENT, AUTH0_SCOPE: "openid" }));

const nameOf = (setCookie: string) => setCookie.slice(0, setCookie.indexOf("="));

describe.each(["production", "preview", undefined])("ENVIRONMENT=%s", (environment) => {
  it("sets every sign-in cookie with the __Host- prefix and what it requires", async () => {
    const cookies = [
      ...(await request("/admin/login", environment)).headers.getSetCookie(),
      ...(await request("/set", environment)).headers.getSetCookie(),
    ];
    expect(cookies.map(nameOf)).toEqual([
      "__Host-auth_state",
      "__Host-auth_nonce",
      "__Host-access_token",
      "__Host-id_token",
    ]);
    for (const cookie of cookies) {
      expect(cookie).toMatch(/; Path=\/(;|$)/);
      expect(cookie).toContain("; Secure");
      expect(cookie).toContain("; HttpOnly");
      expect(cookie).not.toContain("Domain");
    }
  });

  it("reads the session from the prefixed cookies only", async () => {
    const session = async (Cookie: string) =>
      (await request("/session", environment, { headers: { Cookie } })).json();
    expect(await session("__Host-access_token=a; __Host-id_token=i")).toEqual({
      accessToken: "a",
      idToken: "i",
    });
    expect(await session("access_token=planted; id_token=planted")).toBeNull();
    expect(await session("access_token=planted; __Host-access_token=a; id_token=planted")).toEqual({
      accessToken: "a",
    });
  });

  it("takes the sign-in's state from the prefixed cookie only", async () => {
    const reason = async (Cookie: string) =>
      (await request("/admin/callback?state=s", environment, { headers: { Cookie } })).text();
    expect(await reason("__Host-auth_state=s; __Host-auth_nonce=n")).toContain(
      "Missing authorization code",
    );
    expect(await reason("auth_state=s; auth_nonce=n")).toContain("Invalid authentication state");
  });

  it("clears the plain names too, from sessions before the prefix", async () => {
    const cookies = (await request("/clear", environment)).headers.getSetCookie();
    expect(cookies.map(nameOf).sort()).toEqual([
      "__Host-access_token",
      "__Host-id_token",
      "access_token",
      "id_token",
    ]);
    for (const cookie of cookies) expect(cookie).toMatch(/Max-Age=0;.*Secure/);
  });

  it("checks the origin of a write that carries a prefixed session cookie", async () => {
    const write = (Cookie: string, Origin: string) =>
      request("/api/write", environment, { method: "POST", headers: { Cookie, Origin } });
    const evil = "https://evil.example";
    expect((await write("__Host-access_token=a", evil)).status).toBe(403);
    expect((await write("__Host-id_token=i", evil)).status).toBe(403);
    expect((await write("__Host-access_token=a", ORIGIN)).status).toBe(200);
  });
});

describe("ENVIRONMENT=development", () => {
  it("keeps the plain names, which http://localhost accepts", async () => {
    const cookies = [
      ...(await request("/admin/login", "development")).headers.getSetCookie(),
      ...(await request("/set", "development")).headers.getSetCookie(),
      ...(await request("/clear", "development")).headers.getSetCookie(),
    ];
    expect(cookies.map(nameOf)).toEqual([
      "auth_state",
      "auth_nonce",
      "access_token",
      "id_token",
      "id_token",
      "access_token",
    ]);
    const response = await request("/session", "development", {
      headers: { Cookie: "access_token=a" },
    });
    expect(await response.json()).toEqual({ accessToken: "a" });
  });
});
