import { generateKeyPairSync } from "node:crypto";
import { request } from "node:http";
import { decode, verifyWithJwks } from "hono/jwt";
import { describe, expect, it } from "vitest";
import { startAuthServer } from "./auth-server";

type Jwk = NonNullable<Parameters<typeof verifyWithJwks>[1]["keys"]>[number];

const audience = "https://example.test/api";
const clientId = "custom-client";
const redirectUri = "http://localhost/callback";

describe("local auth server customization", () => {
  it("applies custom form values to tokens and userinfo", async () => {
    const server = await startAuthServer({ audience });
    try {
      const authorizeUrl = new URL("authorize", server.issuer).toString();
      const form = new URLSearchParams();
      form.set("client_id", clientId);
      form.set("redirect_uri", redirectUri);
      form.set("state", "STATE123");
      form.set("nonce", "NONCE123");
      form.set("scope", "openid email offline_access");
      form.set("audience", audience);
      form.set("user_name", "Custom Dev");
      form.set("user_email", "dev@example.com");
      form.set("user_nickname", "cdev");
      form.set("user_sub", "auth0|custom-dev");
      form.set("contributor_name", "Custom Contributor");
      form.set("extra_permissions", "beta:feature,ops:read");
      form.append("permissions", "access:admin");
      form.set(
        "custom_claims",
        JSON.stringify({
          "https://claims.example/roles": ["editor"],
        }),
      );

      const authorizeResponse = await fetch(authorizeUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: form.toString(),
        redirect: "manual",
      });

      expect(authorizeResponse.status).toBe(302);
      const location = authorizeResponse.headers.get("location");
      expect(location).toBeTruthy();
      const code = new URL(location ?? "").searchParams.get("code");
      expect(code).toBeTruthy();

      const tokenResponse = await fetch(new URL("oauth/token", server.issuer), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          grant_type: "authorization_code",
          client_id: clientId,
          client_secret: "not-required",
          redirect_uri: redirectUri,
          code,
        }),
      });

      expect(tokenResponse.status).toBe(200);
      const tokens = (await tokenResponse.json()) as {
        access_token: string;
        id_token: string;
      };

      const decodedAccess = decode(tokens.access_token).payload as Record<string, unknown>;
      expect(decodedAccess?.name).toBe("Custom Dev");
      expect(decodedAccess?.email).toBe("dev@example.com");
      expect(decodedAccess?.permissions).toEqual(
        expect.arrayContaining(["access:admin", "beta:feature", "ops:read"]),
      );
      expect(decodedAccess?.app_metadata).toMatchObject({ contributor_name: "Custom Contributor" });

      const userInfoResponse = await fetch(new URL("userinfo", server.issuer), {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      });
      expect(userInfoResponse.status).toBe(200);
      const userInfo = (await userInfoResponse.json()) as Record<string, unknown>;
      expect(userInfo.email).toBe("dev@example.com");
      expect(userInfo.permissions).toEqual(
        expect.arrayContaining(["access:admin", "beta:feature", "ops:read"]),
      );
      expect(userInfo["https://claims.example/roles"]).toEqual(["editor"]);
    } finally {
      await server.stop();
    }
  });
});

describe("local auth server for development", () => {
  const authorizeQuery = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "openid profile email",
    audience,
    state: "STATE123",
    nonce: "NONCE123",
  });

  /** The access token for an /authorize POST of `form`. */
  const signInWith = async (issuer: string, form: URLSearchParams): Promise<string> => {
    const authorized = await fetch(new URL("authorize", issuer), {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
      redirect: "manual",
    });
    expect(authorized.status).toBe(302);
    const code = new URL(authorized.headers.get("location") ?? "").searchParams.get("code");
    const tokenResponse = await fetch(new URL("oauth/token", issuer), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ grant_type: "authorization_code", client_id: clientId, code }),
    });
    const { access_token } = (await tokenResponse.json()) as { access_token: string };
    return access_token;
  };

  /** The login page's "Test Contributor" preset form, as the browser would post it. */
  const contributorPresetForm = (html: string) => {
    const preset = html.split("<form").find((form) => form.includes("Sign in as Test Contributor"));
    const form = new URLSearchParams();
    for (const [, name, value] of preset?.matchAll(/name="([^"]+)" value="([^"]*)"/g) ?? []) {
      form.append(name ?? "", value ?? "");
    }
    return form;
  };

  const loginPage = async (issuer: string) =>
    (await fetch(new URL(`authorize?${authorizeQuery}`, issuer))).text();

  const userInfo = (issuer: string, token: string) =>
    fetch(new URL("userinfo", issuer), { headers: { authorization: `Bearer ${token}` } });

  it("renders a login page with no script, one Continue button and a contributor preset", async () => {
    const server = await startAuthServer({ audience });
    try {
      const html = await loginPage(server.issuer);
      expect(html).not.toContain("<script");
      // Playwright clicks the button named /^Continue as /: there must be exactly one.
      expect(html.match(/<button[^>]*>\s*Continue as /g)).toHaveLength(1);

      const token = await signInWith(server.issuer, contributorPresetForm(html));
      const claims = decode(token).payload as Record<string, unknown>;
      expect(claims.sub).toBe("auth0|test-contributor");
      expect(claims.permissions).toEqual([]);
    } finally {
      await server.stop();
    }
  });

  it("sends /v2/logout back to returnTo only on this machine", async () => {
    const server = await startAuthServer({ audience });
    const logout = (returnTo: string) =>
      fetch(
        new URL(`v2/logout?client_id=x&returnTo=${encodeURIComponent(returnTo)}`, server.issuer),
        { redirect: "manual" },
      );
    try {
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

      // Still up after all of that.
      expect((await fetch(new URL(".well-known/jwks.json", server.issuer))).status).toBe(200);
    } finally {
      await server.stop();
    }
  });

  it("answers a request it cannot parse with a 500 and keeps running", async () => {
    const server = await startAuthServer({ audience });
    try {
      const { port } = new URL(server.issuer);
      const status = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(
          { host: "127.0.0.1", port, path: "/userinfo", headers: { host: "not a host" } },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on("error", reject);
        req.end();
      });
      expect(status).toBe(500);
      expect((await fetch(new URL(".well-known/jwks.json", server.issuer))).status).toBe(200);
    } finally {
      await server.stop();
    }
  });

  it("answers /userinfo from the token's own claims after a restart, and 401 for a token it did not sign", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const first = await startAuthServer({ audience, privateKey });
    const token = await signInWith(
      first.issuer,
      contributorPresetForm(await loginPage(first.issuer)),
    );
    await first.stop();

    const second = await startAuthServer({ audience, privateKey });
    const other = await startAuthServer({ audience });
    try {
      const response = await userInfo(second.issuer, token);
      expect(response.status).toBe(200);
      const profile = (await response.json()) as Record<string, unknown>;
      expect(profile).toMatchObject({ sub: "auth0|test-contributor", name: "Test Contributor" });
      expect(profile).not.toHaveProperty("iss");

      expect((await userInfo(other.issuer, token)).status).toBe(401);
      expect((await userInfo(second.issuer, "not.a.token")).status).toBe(401);
    } finally {
      await second.stop();
      await other.stop();
    }
  });

  it("keeps tokens valid across a restart when given the same key", async () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const first = await startAuthServer({ audience, privateKey });
    const token = first.issueToken({ sub: "auth0|restart" });
    await first.stop();

    const second = await startAuthServer({ audience, privateKey });
    try {
      const jwks = await fetch(new URL(".well-known/jwks.json", second.issuer));
      const { keys } = (await jwks.json()) as { keys: Jwk[] };
      const payload = await verifyWithJwks(token, { keys, allowedAlgorithms: ["RS256"] });
      expect(payload.sub).toBe("auth0|restart");
    } finally {
      await second.stop();
    }
  });
});
