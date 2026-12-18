// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonResponse } from "../test/stubs.testutil";
import { __writeAccessTestUtils, loadWriteAccess, SIGNED_OUT_ANSWER_CACHE_MS } from "./writeAccess";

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
  __writeAccessTestUtils.reset();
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

  it("asks the server without a token for a visitor who isn't signed in, or whose token has expired", async () => {
    for (const jar of signedOutJars()) {
      __writeAccessTestUtils.reset();
      const { env, requests } = envWith(() =>
        jsonResponse(200, { direct: false, reason: "sign_in_required", largeMovesDirect: false }),
      );
      expect(
        await loadWriteAccess({ env, url: PAGE_URL, cookies: jar, clientIp: "203.0.113.7" }),
      ).toEqual(SIGN_IN_PROMPT);
      expect(requests).toHaveLength(1);
      expect(new URL(requests[0].url).pathname).toBe("/api/loos/write-access");
      expect(requests[0].headers.get("authorization")).toBeNull();
      expect(requests[0].headers.get("cookie")).toBeNull();
      expect(requests[0].headers.get("cf-connecting-ip")).toBe("203.0.113.7");
    }
  });

  it.each([
    // Anonymous changes allowed (contributor_access is anonymous): queued for a moderator.
    [{ direct: false }, { direct: false, queueMode: false, largeMovesDirect: false }],
    [
      { direct: false, reason: "queue_mode", largeMovesDirect: false },
      { direct: false, queueMode: true, largeMovesDirect: false },
    ],
  ])(
    "opens the forms to a signed-out visitor when the server answers %j",
    async (body, expected) => {
      __writeAccessTestUtils.reset();
      const { env } = envWith(() => jsonResponse(200, body));
      expect(await loadWriteAccess({ env, url: PAGE_URL, cookies: cookies({}) })).toEqual({
        ...expected,
        signInRequired: false,
      });
    },
  );

  it("shows a signed-out visitor the sign-in prompt whenever the server can't say", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const answers: Array<() => Response | Promise<Response>> = [
      () => jsonResponse(200, { direct: false, reason: "sign_in_required" }),
      () => jsonResponse(200, { direct: false, reason: "sign_in_unavailable" }),
      // Paused: the server answers read_only before it looks at the caller.
      () => jsonResponse(200, { direct: false, reason: "read_only" }),
      // Never true for a signed-out caller; not trusted if it were.
      () => jsonResponse(200, { direct: true }),
      () => jsonResponse(200, { direct: false, reason: "something_new" }),
      () => jsonResponse(401, { message: "Unauthorized" }),
      () => jsonResponse(503, { message: "down" }),
      () => {
        throw new Error("network");
      },
    ];
    for (const answer of answers) {
      __writeAccessTestUtils.reset();
      const { env } = envWith(answer);
      expect(await loadWriteAccess({ env, url: PAGE_URL, cookies: cookies({}) })).toEqual(
        SIGN_IN_PROMPT,
      );
    }
    expect(error).toHaveBeenCalled();
  });

  it("reuses the signed-out answer for a few seconds, but never a failure", async () => {
    __writeAccessTestUtils.reset();
    let clock = 1_000_000;
    const now = () => clock;
    let body: unknown = { direct: false };
    let fail = false;
    const { env, requests } = envWith(() =>
      fail ? jsonResponse(503, { message: "down" }) : jsonResponse(200, body),
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const load = () => loadWriteAccess({ env, url: PAGE_URL, cookies: cookies({}), now });

    expect((await load()).signInRequired).toBe(false);
    body = { direct: false, reason: "sign_in_required" };
    clock += SIGNED_OUT_ANSWER_CACHE_MS - 1;
    expect((await load()).signInRequired).toBe(false);
    expect(requests).toHaveLength(1);

    clock += 1;
    expect((await load()).signInRequired).toBe(true);
    expect(requests).toHaveLength(2);
    // sign_in_required is cached too.
    expect((await load()).signInRequired).toBe(true);
    expect(requests).toHaveLength(2);

    // A failure is not: the next view asks again.
    clock += SIGNED_OUT_ANSWER_CACHE_MS;
    fail = true;
    expect((await load()).signInRequired).toBe(true);
    fail = false;
    body = { direct: false };
    expect((await load()).signInRequired).toBe(false);
    expect(requests).toHaveLength(4);
  });

  it("never sends a signed-in visitor's answer to signed-out visitors, or the reverse", async () => {
    __writeAccessTestUtils.reset();
    const { env, requests } = envWith((request) =>
      request.headers.get("authorization")
        ? jsonResponse(200, { direct: true, largeMovesDirect: true })
        : jsonResponse(200, { direct: false, reason: "sign_in_required" }),
    );
    expect((await loadWriteAccess({ env, url: PAGE_URL, cookies: signedIn() })).direct).toBe(true);
    expect(await loadWriteAccess({ env, url: PAGE_URL, cookies: cookies({}) })).toEqual(
      SIGN_IN_PROMPT,
    );
    expect((await loadWriteAccess({ env, url: PAGE_URL, cookies: signedIn() })).direct).toBe(true);
    // The signed-in answer is never cached.
    expect(requests).toHaveLength(3);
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
