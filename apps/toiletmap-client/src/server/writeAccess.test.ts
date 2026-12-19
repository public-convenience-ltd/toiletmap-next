// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonResponse } from "../test/stubs.testutil";
import { loadWriteAccess } from "./writeAccess";

const PAGE_URL = new URL("https://www.toiletmap.org.uk/");

const b64url = (value: unknown) =>
  btoa(JSON.stringify(value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const token = (claims: Record<string, unknown>) =>
  `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(claims)}.signature`;
const LIVE = token({ sub: "auth0|someone", exp: Math.floor(Date.now() / 1000) + 3600 });

const cookies = (values: Record<string, string>) => ({
  get: (name: string) => (name in values ? { value: values[name] } : undefined),
});
const signedIn = (accessToken = LIVE) => cookies({ signed_in: "1", access_token: accessToken });

/** An env whose service binding answers with `respond` and records each request. */
const envWith = (respond: (request: Request) => Response | Promise<Response>) => {
  const requests: Request[] = [];
  const env = {
    PUBLIC_API_URL: "https://api.example.test",
    API: {
      fetch: (request: Request) => {
        requests.push(request);
        return Promise.resolve().then(() => respond(request));
      },
    },
  };
  return { env, requests };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadWriteAccess", () => {
  const SIGN_IN_PROMPT = {
    direct: false,
    queueMode: false,
    largeMovesDirect: false,
    signInRequired: true,
  };
  const signedOutJars = () => [
    cookies({}),
    cookies({ access_token: LIVE }),
    cookies({ signed_in: "", access_token: LIVE }),
    cookies({ signed_in: "1" }),
    signedIn(token({ sub: "auth0|someone", exp: 1 })),
  ];

  it("shows the sign-in prompt to a visitor who isn't signed in, or whose token has expired, without asking", async () => {
    for (const jar of signedOutJars()) {
      const { env, requests } = envWith(() => jsonResponse(200, { direct: true }));
      expect(
        await loadWriteAccess({ env, url: PAGE_URL, cookies: jar, clientIp: "203.0.113.7" }),
      ).toEqual(SIGN_IN_PROMPT);
      expect(requests).toHaveLength(0);
    }
  });

  it("asks the server upstream with the access token and the visitor's IP", async () => {
    const { env, requests } = envWith(() => jsonResponse(200, { direct: true }));
    const result = await loadWriteAccess({
      env,
      url: PAGE_URL,
      cookies: signedIn(),
      clientIp: "203.0.113.7",
    });
    expect(result).toEqual({
      direct: true,
      queueMode: false,
      largeMovesDirect: false,
      signInRequired: false,
    });
    expect(requests).toHaveLength(1);
    const [request] = requests;
    expect(request.method).toBe("GET");
    expect(new URL(request.url).pathname).toBe("/api/loos/write-access");
    expect(request.headers.get("authorization")).toBe(`Bearer ${LIVE}`);
    expect(request.headers.get("cf-connecting-ip")).toBe("203.0.113.7");
    expect(request.headers.get("x-forwarded-for")).toBe("203.0.113.7");
    expect(request.headers.get("cookie")).toBeNull();
  });

  it.each([
    // An older server leaves largeMovesDirect out: false, the cautious wording.
    [{ direct: true }, { direct: true, queueMode: false, largeMovesDirect: false }],
    [
      { direct: true, largeMovesDirect: false },
      { direct: true, queueMode: false, largeMovesDirect: false },
    ],
    [
      { direct: true, largeMovesDirect: true },
      { direct: true, queueMode: false, largeMovesDirect: true },
    ],
    // Never a big move going live when nothing else does.
    [
      { direct: false, largeMovesDirect: true },
      { direct: false, queueMode: false, largeMovesDirect: false },
    ],
    [{ direct: false }, { direct: false, queueMode: false, largeMovesDirect: false }],
    [
      { direct: false, reason: "queue_mode", largeMovesDirect: false },
      { direct: false, queueMode: true, largeMovesDirect: false },
    ],
    // Paused: as when the server can't answer (a save then says editing is paused).
    [
      { direct: false, reason: "read_only", largeMovesDirect: false },
      { direct: true, queueMode: false, largeMovesDirect: false },
    ],
  ])("reads %j as %j", async (body, expected) => {
    const { env } = envWith(() => jsonResponse(200, body));
    expect(await loadWriteAccess({ env, url: PAGE_URL, cookies: signedIn() })).toEqual({
      ...expected,
      signInRequired: false,
    });
  });

  it("falls back to the token on a 401, an error, a body off the contract or no answer", async () => {
    // sign_in_unavailable: the server could not check the token, so it said nothing about it.
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answers: Array<() => Response | Promise<Response>> = [
      () => jsonResponse(401, { message: "Unauthorized" }),
      () => jsonResponse(200, { direct: false, reason: "sign_in_unavailable" }),
      () => jsonResponse(503, { message: "down" }),
      () => jsonResponse(200, { direct: "yes", largeMovesDirect: true }),
      () => jsonResponse(200, { direct: true, largeMovesDirect: "yes" }),
      () => {
        throw new Error("network");
      },
    ];
    for (const answer of answers) {
      const { env } = envWith(answer);
      // The token cannot show whether big moves go live: never promised on a fallback.
      expect(await loadWriteAccess({ env, url: PAGE_URL, cookies: signedIn() })).toEqual({
        direct: true,
        queueMode: false,
        largeMovesDirect: false,
        signInRequired: false,
      });
    }
    // Never the token in a log line.
    expect(JSON.stringify(error.mock.calls)).not.toContain(LIVE);
  });

  it("gives up after timeoutMs and falls back to the token", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const hung = envWith(() => new Promise<Response>(() => undefined));
    const started = Date.now();
    expect(
      await loadWriteAccess({ env: hung.env, url: PAGE_URL, cookies: signedIn(), timeoutMs: 30 }),
    ).toEqual({ direct: true, queueMode: false, largeMovesDirect: false, signInRequired: false });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(hung.requests[0].signal.aborted).toBe(true);
    expect(String(error.mock.calls[0]?.[0])).toContain("timed out after 30 ms");
  });
});
