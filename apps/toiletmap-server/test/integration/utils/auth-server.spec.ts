/**
 * The mock Auth0 (auth-server.ts): what the workers' real sign-in code and the tests rely on.
 */
import { generateKeyPairSync } from "node:crypto";
import { authenticateToken } from "@toiletmap/auth";
import { describe, expect, it } from "vitest";
import { allowOrigin } from "../../network-guard";
import { type AuthServer, startAuthServer as startMockAuth0 } from "./auth-server";

/** Starts a mock Auth0 that this file may `fetch` (test/network-guard.ts). */
const startAuthServer = async (options: Parameters<typeof startMockAuth0>[0]) => {
  const server = await startMockAuth0(options);
  allowOrigin(new URL(server.issuer).origin);
  return server;
};

const audience = "https://example.test/api";
const clientId = "custom-client";
const redirectUri = "http://localhost/callback";
const oauth = { client_id: clientId, redirect_uri: redirectUri, audience, state: "S", nonce: "N" };

/** Verifies `token` as the workers do (packages/auth), for `expected` audience. */
const verify = (server: AuthServer, token: string, expected = audience) =>
  authenticateToken(
    token,
    { AUTH0_ISSUER_BASE_URL: server.issuer, AUTH0_AUDIENCE: audience },
    expected,
  );

const post = (server: AuthServer, path: string, body: string, type: string) =>
  fetch(new URL(path, server.issuer), {
    method: "POST",
    headers: { "content-type": type },
    body,
    redirect: "manual",
  });

/** POSTs the login page's `form` fields, as its buttons do. */
const postLogin = (server: AuthServer, form: Record<string, string>) =>
  post(
    server,
    "authorize",
    new URLSearchParams({ ...oauth, ...form }).toString(),
    "application/x-www-form-urlencoded",
  );

/** The code /authorize redirects back with, after checking the redirect. */
const authorize = async (server: AuthServer, form: Record<string, string>) => {
  const response = await postLogin(server, form);
  expect(response.status).toBe(302);
  const location = new URL(response.headers.get("location") ?? "");
  expect(location.origin + location.pathname).toBe(redirectUri);
  expect(location.searchParams.get("state")).toBe("S");
  return location.searchParams.get("code") ?? "";
};

const exchange = (server: AuthServer, code: string, overrides: Record<string, string> = {}) =>
  post(
    server,
    "oauth/token",
    JSON.stringify({ grant_type: "authorization_code", code, ...oauth, ...overrides }),
    "application/json",
  );

/** Signs in with `form` and returns both tokens, verified as the workers verify them. */
const signIn = async (server: AuthServer, form: Record<string, string>) => {
  const response = await exchange(server, await authorize(server, form));
  expect(response.status).toBe(200);
  const tokens = (await response.json()) as { access_token: string; id_token: string };
  return {
    accessToken: tokens.access_token,
    access: await verify(server, tokens.access_token),
    id: await verify(server, tokens.id_token, clientId),
  };
};

const withServer = async (test: (server: AuthServer) => Promise<void>) => {
  const server = await startAuthServer({ audience });
  try {
    await test(server);
  } finally {
    await server.stop();
  }
};

describe("mock Auth0", () => {
  it("issues tokens the workers' verifier accepts", () =>
    withServer(async (server) => {
      const user = await verify(server, server.issueToken({ sub: "auth0|someone" }));
      expect(user).toMatchObject({ sub: "auth0|someone", permissions: [] });
      const id = await verify(server, server.issueToken({ aud: clientId }), clientId);
      expect(id.sub).toBe("auth0|integration-test-user");
    }));

  it("renders a login page of plain buttons, with every value escaped", () =>
    withServer(async (server) => {
      const query = new URLSearchParams({ ...oauth, state: `"><script>alert(1)</script>` });
      const html = await (await fetch(new URL(`authorize?${query}`, server.issuer))).text();
      expect(html).not.toContain("<script");
      expect(html).toContain('value="&#34;&#62;&#60;script&#62;alert(1)&#60;/script&#62;"');
      expect(html.match(/<h1>/g)).toHaveLength(1);
      // Playwright clicks the button named /^Continue as /: there must be exactly one.
      expect(html.match(/<button[^>]*>Continue as /g)).toHaveLength(1);
      expect(html).toContain('<button type="submit" name="user" value="test-user">');
      expect(html).toContain('<button type="submit" name="user" value="test-contributor">');
    }));

  it("signs the presets and someone else in, with nonce and audiences the workers check", () =>
    withServer(async (server) => {
      const admin = await signIn(server, { user: "test-user" });
      expect(admin.access).toMatchObject({ sub: "auth0|test-user", permissions: ["access:admin"] });
      expect(admin.id).toMatchObject({ sub: "auth0|test-user", name: "Test User", nonce: "N" });

      const contributor = await signIn(server, { user: "test-contributor" });
      expect(contributor.access).toMatchObject({ sub: "auth0|test-contributor", permissions: [] });

      const someone = await signIn(server, { name: "Ada", email: "Ada@Example.org", admin: "1" });
      expect(someone.access).toMatchObject({
        sub: "auth0|mock-ada-example-org",
        name: "Ada",
        nickname: "Ada",
        email: "Ada@Example.org",
        permissions: ["access:admin"],
      });

      // /userinfo answers with the profile in the access token.
      const userInfo = await fetch(new URL("userinfo", server.issuer), {
        headers: { authorization: `Bearer ${someone.accessToken}` },
      });
      expect(await userInfo.json()).toMatchObject({ sub: "auth0|mock-ada-example-org" });

      const refused: Record<string, string>[] = [{ user: "nobody" }, { name: "No email" }];
      for (const form of refused) {
        expect((await postLogin(server, form)).status, JSON.stringify(form)).toBe(400);
      }
    }));

  it("exchanges a code once, and only for the client and redirect_uri it was issued to", () =>
    withServer(async (server) => {
      const code = await authorize(server, { user: "test-user" });
      expect((await exchange(server, code)).status).toBe(200);
      expect((await exchange(server, code)).status).toBe(400);

      const wrongs: Record<string, string>[] = [
        { client_id: "other" },
        { redirect_uri: "http://localhost/other" },
      ];
      for (const wrong of wrongs) {
        const fresh = await authorize(server, { user: "test-user" });
        const response = await exchange(server, fresh, wrong);
        expect(response.status, JSON.stringify(wrong)).toBe(400);
        expect(await response.json()).toEqual({ error: "invalid_grant" });
      }
    }));

  it("sends /v2/logout back to returnTo only on this machine", () =>
    withServer(async (server) => {
      const logout = (returnTo: string) =>
        fetch(
          new URL(`v2/logout?client_id=x&returnTo=${encodeURIComponent(returnTo)}`, server.issuer),
          { redirect: "manual" },
        );
      for (const [local, location] of [
        ["http://localhost:4321", "http://localhost:4321/"],
        ["http://127.0.0.1:8787/admin", "http://127.0.0.1:8787/admin"],
        ["http://[::1]:4321/", "http://[::1]:4321/"],
      ]) {
        const response = await logout(local ?? "");
        expect(response.status, local).toBe(302);
        expect(response.headers.get("location"), local).toBe(location);
      }
      for (const refused of [
        "//localhost:4321",
        "https://evil.example/x",
        "http://\\evil.example",
        "http://user:pass@localhost:4321/",
        "http://localhost:4321\r\nX-Injected: 1",
        "javascript:alert(1)",
      ]) {
        const response = await logout(refused);
        expect(response.status, refused).toBe(400);
        expect(response.headers.get("location"), refused).toBeNull();
        expect(response.headers.get("x-injected"), refused).toBeNull();
      }
    }));

  it("keeps tokens and /userinfo working across a restart with the same key", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const first = await startAuthServer({ audience, privateKey });
    const token = first.issueToken({ sub: "auth0|restart" });
    await first.stop();

    // Same port too, as `pnpm auth:server` uses: the issuer is part of the token.
    const port = Number(new URL(first.issuer).port);
    const second = await startAuthServer({ audience, privateKey, port });
    const other = await startAuthServer({ audience });
    const userInfo = (server: AuthServer, bearer: string) =>
      fetch(new URL("userinfo", server.issuer), { headers: { authorization: `Bearer ${bearer}` } });
    try {
      expect((await verify(second, token)).sub).toBe("auth0|restart");
      const response = await userInfo(second, token);
      expect(response.status).toBe(200);
      const profile = (await response.json()) as Record<string, unknown>;
      expect(profile).toMatchObject({ sub: "auth0|restart", name: "Integration Tester" });
      expect(profile).not.toHaveProperty("iss");

      expect((await userInfo(other, token)).status).toBe(401);
      expect((await userInfo(second, "not.a.token")).status).toBe(401);
    } finally {
      await second.stop();
      await other.stop();
    }
  });
});
