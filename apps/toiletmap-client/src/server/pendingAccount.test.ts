import { describe, expect, it } from "vitest";
import { pendingAccountKey } from "./pendingAccount";

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const token = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(claims)}.signature`;
const cookies = (accessToken?: string) => ({
  get: (name: string) =>
    name === "access_token" && accessToken !== undefined ? { value: accessToken } : undefined,
});

describe("pendingAccountKey", () => {
  it("is 16 hex characters, the same for the same sub whatever else the token holds", async () => {
    const key = await pendingAccountKey(cookies(token({ sub: "auth0|alice", exp: 1 })));
    expect(key).toMatch(/^[0-9a-f]{16}$/);
    expect(await pendingAccountKey(cookies(token({ sub: "auth0|alice", exp: 2 })))).toBe(key);
  });

  it("differs for a different sub, and is not a plain hash of the sub", async () => {
    const alice = await pendingAccountKey(cookies(token({ sub: "auth0|alice" })));
    const bob = await pendingAccountKey(cookies(token({ sub: "auth0|bob" })));
    expect(bob).not.toBe(alice);
    const plain = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("auth0|alice"));
    const plainHex = Array.from(new Uint8Array(plain), (b) => b.toString(16).padStart(2, "0"));
    expect(alice).not.toBe(plainHex.join("").slice(0, 16));
  });

  it("is null without a token, a readable token or a sub", async () => {
    expect(await pendingAccountKey(cookies())).toBeNull();
    expect(await pendingAccountKey(cookies("not-a-jwt"))).toBeNull();
    expect(await pendingAccountKey(cookies(token({ exp: 1 })))).toBeNull();
    expect(await pendingAccountKey(cookies(token({ sub: "" })))).toBeNull();
  });
});
