/**
 * `fetchUserInfo`: Auth0's /userinfo body is read for its `sub` and profile claims only, a
 * body without a `sub` is no profile, and no failure logs the body.
 */
import { AUTH0_TIMEOUT_MS } from "@toiletmap/auth/fetch-timeout";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchUserInfo } from "../../src/auth/userinfo";
import { captureLogs } from "../helpers/logs";

const ISSUER = "https://tenant.example/";

/** Each call uses a new token, so the module's cache never answers. */
const fetchWith = async (response: Response) => {
  const lines = captureLogs();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => response),
  );
  const result = await fetchUserInfo(`token-${crypto.randomUUID()}`, ISSUER);
  return { result, logs: lines.join("\n") };
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("fetchUserInfo", () => {
  it("keeps the sub and the profile claims, and drops every other claim", async () => {
    const { result } = await fetchWith(
      Response.json({
        sub: "auth0|someone",
        name: "Some One",
        nickname: "someone",
        email: "someone@example.com",
        email_verified: true,
        permissions: ["access:admin"],
        gty: "client-credentials",
      }),
    );
    expect(result).toStrictEqual({
      sub: "auth0|someone",
      name: "Some One",
      nickname: "someone",
      email: "someone@example.com",
    });
  });

  it("keeps the profile when one claim is not a string, without that claim", async () => {
    const { result } = await fetchWith(
      Response.json({ sub: "auth0|someone", name: { first: "Some" }, email: "a@example.com" }),
    );
    expect(result).toMatchObject({ sub: "auth0|someone", email: "a@example.com" });
    expect(result?.name).toBeUndefined();
  });

  it.each([
    ["no sub", { name: "Some One", email: "someone@example.com" }],
    ["an empty sub", { sub: "", email: "someone@example.com" }],
    ["a sub that is not a string", { sub: 7, email: "someone@example.com" }],
    ["null", null],
    ["a list", [{ sub: "auth0|someone" }]],
  ])("is null for a body with %s, logging no claim", async (_label, body) => {
    const { result, logs } = await fetchWith(Response.json(body));
    expect(result).toBeNull();
    // The line is JSON, so the message's quotes are escaped.
    expect(logs).toContain(JSON.stringify('Auth0 userinfo response missing "sub" claim'));
    expect(logs).not.toContain("someone");
  });

  it("is null for a body that is not JSON, logging the error's name only", async () => {
    const { result, logs } = await fetchWith(new Response("someone@example.com"));
    expect(result).toBeNull();
    expect(logs).toContain("Failed to fetch Auth0 userinfo");
    expect(logs).toContain("SyntaxError");
    expect(logs).not.toContain("someone");
  });

  it("is null after AUTH0_TIMEOUT_MS when Auth0 never answers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const lines = captureLogs();
      const fetchMock = vi.fn(
        (_input: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError")),
            );
          }),
      );
      vi.stubGlobal("fetch", fetchMock);
      const result = fetchUserInfo(`token-${crypto.randomUUID()}`, ISSUER);
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await vi.advanceTimersByTimeAsync(AUTH0_TIMEOUT_MS);
      expect(await result).toBeNull();
      expect(lines.join("\n")).toContain("Auth0TimeoutError");
    } finally {
      vi.useRealTimers();
    }
  });

  it("is null when Auth0 answers an error", async () => {
    const { result } = await fetchWith(Response.json({ sub: "auth0|someone" }, { status: 401 }));
    expect(result).toBeNull();
  });
});
