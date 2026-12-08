import { generateKeyPairSync } from "node:crypto";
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

  /** The access token's claims for an /authorize POST of `form`. */
  const signInWith = async (issuer: string, form: URLSearchParams) => {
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
    return decode(access_token).payload as Record<string, unknown>;
  };

  it("renders a login page with no script, one Continue button and a contributor preset", async () => {
    const server = await startAuthServer({ audience });
    try {
      const page = await fetch(new URL(`authorize?${authorizeQuery}`, server.issuer));
      const html = await page.text();
      expect(html).not.toContain("<script");
      // Playwright clicks the button named /^Continue as /: there must be exactly one.
      expect(html.match(/<button[^>]*>\s*Continue as /g)).toHaveLength(1);

      // The preset is a form of its own: post its fields as the browser would.
      const preset = html
        .split("<form")
        .find((form) => form.includes("Sign in as Test Contributor"));
      const form = new URLSearchParams();
      for (const [, name, value] of preset?.matchAll(/name="([^"]+)" value="([^"]*)"/g) ?? []) {
        form.append(name ?? "", value ?? "");
      }
      const claims = await signInWith(server.issuer, form);
      expect(claims.sub).toBe("auth0|test-contributor");
      expect(claims.permissions).toEqual([]);
    } finally {
      await server.stop();
    }
  });

  it("sends /v2/logout back to returnTo", async () => {
    const server = await startAuthServer({ audience });
    try {
      const logout = await fetch(
        new URL("v2/logout?client_id=x&returnTo=http%3A%2F%2Flocalhost%3A4321", server.issuer),
        { redirect: "manual" },
      );
      expect(logout.status).toBe(302);
      expect(logout.headers.get("location")).toBe("http://localhost:4321");

      const nowhere = await fetch(
        new URL("v2/logout?returnTo=javascript:alert(1)", server.issuer),
        {
          redirect: "manual",
        },
      );
      expect(nowhere.status).toBe(200);
    } finally {
      await server.stop();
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
