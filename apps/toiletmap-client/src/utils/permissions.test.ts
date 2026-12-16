import { describe, expect, it } from "vitest";
import { canWriteDirectlyFromToken, hasAdminPermission } from "./permissions";

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const token = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(claims)}.signature`;

const NOW_MS = Date.parse("2026-11-17T09:00:00.000Z");
const NOW_S = NOW_MS / 1000;

describe("canWriteDirectlyFromToken", () => {
  it("is true for any unexpired token, whatever its permissions", () => {
    expect(canWriteDirectlyFromToken(token({ exp: NOW_S + 60 }), NOW_MS)).toBe(true);
    expect(canWriteDirectlyFromToken(token({ exp: NOW_S + 60, permissions: [] }), NOW_MS)).toBe(
      true,
    );
    expect(
      canWriteDirectlyFromToken(token({ exp: NOW_S + 60, permissions: ["access:admin"] }), NOW_MS),
    ).toBe(true);
  });

  it("is false for an expired token", () => {
    expect(canWriteDirectlyFromToken(token({ exp: NOW_S }), NOW_MS)).toBe(false);
    expect(canWriteDirectlyFromToken(token({ exp: NOW_S - 1 }), NOW_MS)).toBe(false);
  });

  it("is false without a readable exp, or for an unreadable token", () => {
    expect(canWriteDirectlyFromToken(token({ sub: "auth0|1" }), NOW_MS)).toBe(false);
    expect(canWriteDirectlyFromToken(token({ exp: "tomorrow" }), NOW_MS)).toBe(false);
    expect(canWriteDirectlyFromToken("not-a-jwt", NOW_MS)).toBe(false);
    expect(canWriteDirectlyFromToken("a.b!!.c", NOW_MS)).toBe(false);
    expect(canWriteDirectlyFromToken(undefined, NOW_MS)).toBe(false);
  });

  it("uses the current time by default", () => {
    const inAnHour = Math.floor(Date.now() / 1000) + 3600;
    expect(canWriteDirectlyFromToken(token({ exp: inAnHour }))).toBe(true);
    expect(canWriteDirectlyFromToken(token({ exp: 1 }))).toBe(false);
  });
});

describe("hasAdminPermission", () => {
  it("is true when the permissions claim lists access:admin", () => {
    expect(hasAdminPermission(token({ permissions: ["access:admin"] }))).toBe(true);
    expect(hasAdminPermission(token({ permissions: ["read:loos", "access:admin"] }))).toBe(true);
  });

  it("is false without it, or for a claim that isn't a list", () => {
    expect(hasAdminPermission(token({ permissions: [] }))).toBe(false);
    expect(hasAdminPermission(token({ permissions: ["access:admin:x"] }))).toBe(false);
    expect(hasAdminPermission(token({ sub: "auth0|1" }))).toBe(false);
    expect(hasAdminPermission(token({ permissions: "access:admin" }))).toBe(false);
    expect(hasAdminPermission(token({ permissions: { 0: "access:admin" } }))).toBe(false);
  });

  it("is false for a token that isn't a readable JWT", () => {
    expect(hasAdminPermission("not-a-jwt")).toBe(false);
    expect(hasAdminPermission("a.b!!.c")).toBe(false);
    expect(hasAdminPermission("")).toBe(false);
    expect(hasAdminPermission(undefined)).toBe(false);
  });
});
