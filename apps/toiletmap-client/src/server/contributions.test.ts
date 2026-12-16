// @vitest-environment node
import type { ContributionsResponse } from "@toiletmap/api-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonResponse } from "../test/stubs.testutil";
import { loadContributions } from "./contributions";

const PAGE_URL = new URL("https://www.toiletmap.org.uk/contributions");

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const token = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(claims)}.signature`;
const LIVE = token({ sub: "auth0|someone", exp: Math.floor(Date.now() / 1000) + 3600 });

const cookies = (values: Record<string, string>) => ({
  get: (name: string) => (name in values ? { value: values[name] } : undefined),
});
const signedIn = (accessToken = LIVE) => cookies({ signed_in: "1", access_token: accessToken });

const BODY: ContributionsResponse = {
  summary: { added: 0, edited: 1, removed: 0, restored: 0, confirmed: 0 },
  awaiting: [],
  changes: [
    {
      looId: "0123456789abcdef01234567",
      name: "Station",
      kind: "edited",
      at: "2026-12-01T10:00:00.000Z",
    },
  ],
  nextBefore: null,
};

/** An env whose service binding answers with `respond` and records each request. */
const envWith = (respond: (request: Request) => Response | Promise<Response>) => {
  const requests: Request[] = [];
  const env = {
    PUBLIC_API_URL: "https://api.example.test",
    API: {
      fetch: async (request: Request) => {
        requests.push(request);
        return await respond(request);
      },
    },
  };
  return { env, requests };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadContributions", () => {
  it("asks nobody and asks for sign-in when signed out or the token has expired", async () => {
    const { env, requests } = envWith(() => jsonResponse(200, BODY));
    for (const jar of [
      cookies({}),
      cookies({ access_token: LIVE }),
      cookies({ signed_in: "1" }),
      signedIn(token({ sub: "auth0|someone", exp: 1 })),
      signedIn("not-a-jwt"),
    ]) {
      expect(await loadContributions({ env, url: PAGE_URL, cookies: jar })).toEqual({
        kind: "sign-in",
      });
    }
    expect(requests).toHaveLength(0);
  });

  it("asks the server upstream with the access token and the visitor's IP, never the cookie", async () => {
    const { env, requests } = envWith(() => jsonResponse(200, BODY));
    const result = await loadContributions({
      env,
      url: PAGE_URL,
      cookies: signedIn(),
      clientIp: "203.0.113.7",
    });
    expect(result).toEqual({ kind: "found", contributions: BODY, paged: false });
    const [request] = requests;
    expect(request?.method).toBe("GET");
    expect(request?.url).toBe("https://api.example.test/api/contributions");
    expect(request?.headers.get("authorization")).toBe(`Bearer ${LIVE}`);
    expect(request?.headers.get("cf-connecting-ip")).toBe("203.0.113.7");
    expect(request?.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(request?.headers.get("cookie")).toBeNull();
  });

  it("passes on a page's ?before= cursor, and ignores one the server could not have sent", async () => {
    const { env, requests } = envWith(() => jsonResponse(200, BODY));
    const paged = await loadContributions({
      env,
      url: new URL("/contributions?before=1234", PAGE_URL),
      cookies: signedIn(),
    });
    expect(paged).toMatchObject({ kind: "found", paged: true });
    expect(new URL(requests[0]?.url ?? "").search).toBe("?before=1234");

    for (const before of ["abc", "0", "1&sub=x", "1".repeat(19)]) {
      const url = new URL(PAGE_URL);
      url.searchParams.set("before", before);
      expect(await loadContributions({ env, url, cookies: signedIn() })).toMatchObject({
        kind: "found",
        paged: false,
      });
    }
    expect(requests.slice(1).map((request) => new URL(request.url).search)).toEqual([
      "",
      "",
      "",
      "",
    ]);
  });

  it("asks for sign-in again when the server no longer accepts the session (401)", async () => {
    const { env } = envWith(() => jsonResponse(401, { message: "Unauthorized" }));
    expect(await loadContributions({ env, url: PAGE_URL, cookies: signedIn() })).toEqual({
      kind: "sign-in",
    });
  });

  it("is unavailable on an error, a body off the contract or no answer, and never logs the token", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answers: Array<() => Response | Promise<Response>> = [
      () => jsonResponse(503, { message: "down" }),
      () => jsonResponse(200, { summary: "lots" }),
      () => {
        throw new Error("network");
      },
    ];
    for (const answer of answers) {
      const { env } = envWith(answer);
      expect(await loadContributions({ env, url: PAGE_URL, cookies: signedIn() })).toEqual({
        kind: "unavailable",
      });
    }
    expect(error).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(error.mock.calls)).not.toContain(LIVE);
  });

  it("gives up after timeoutMs and is unavailable", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const hung = envWith(() => new Promise<Response>(() => undefined));
    const started = Date.now();
    expect(
      await loadContributions({ env: hung.env, url: PAGE_URL, cookies: signedIn(), timeoutMs: 30 }),
    ).toEqual({ kind: "unavailable" });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(hung.requests[0]?.signal.aborted).toBe(true);
    expect(String(error.mock.calls[0]?.[0])).toContain("timed out after 30 ms");
  });
});
