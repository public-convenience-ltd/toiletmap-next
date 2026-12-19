import { createSign, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, vi } from "vitest";

/** `offlineEnv()`'s issuer (worker.ts). */
const ISSUER = "https://tenant.example/";

/** The audience the tokens are for: pass it as `AUTH0_AUDIENCE` to `offlineEnv`. */
export const OFFLINE_AUDIENCE = "https://api.unit.test";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, string>), kid: "offline" };

const sign = () => {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const data = `${encode({ alg: "RS256", typ: "JWT", kid: "offline" })}.${encode({
    sub: "auth0|offline-writer",
    iss: ISSUER,
    aud: OFFLINE_AUDIENCE,
    iat: now,
    exp: now + 3600,
  })}`;
  return `${data}.${createSign("RSA-SHA256").update(data).sign(privateKey, "base64url")}`;
};

/**
 * For unit tests that send an add, edit, report or restore through `createApp` with no
 * database: those need an account, so this signs a bearer token for `offlineEnv()`'s issuer
 * and, around each test in the file, stubs `fetch` to serve its key as Auth0's signing keys
 * (and nothing else: `/userinfo` gets a 404). Returns a function giving the headers to send.
 */
export const useOfflineSignIn = (): (() => { Authorization: string }) => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input instanceof Request ? input.url : input).endsWith("/.well-known/jwks.json")
          ? new Response(JSON.stringify({ keys: [jwk] }))
          : new Response("", { status: 404 }),
      ),
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  return () => ({ Authorization: `Bearer ${sign()}` });
};
