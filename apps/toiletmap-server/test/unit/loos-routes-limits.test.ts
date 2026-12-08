/**
 * Input limits, normalised cache keys and the heavy-read limiter on the
 * public loo routes, against a fake LooService (no database):
 *
 * - geohash prefixes are base32 only, 4-12 characters;
 * - every query schema is strict (an unknown parameter is a 400);
 * - `ids` is de-duplicated and capped, the search offset is capped;
 * - write bodies over LOO_WRITE_BODY_MAX_BYTES are refused before parsing;
 * - edge-cache keys come from the validated parameters, not the raw URL;
 * - heavy reads take the stricter `heavy:<ip>` limit, confirmed admins excepted.
 */
import { MAX_SEARCH_OFFSET } from "@toiletmap/api-contract/limits";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import {
  DEFAULT_PROXIMITY_RADIUS,
  MAX_IDS_PER_REQUEST,
  MAX_SEARCH_PAGE,
} from "../../src/common/constants";
import { normalisedCacheKey } from "../../src/middleware/cache";
import { LOO_WRITE_BODY_MAX_BYTES, loosRouter } from "../../src/routes/loos";
import { Auth0ManagementClient } from "../../src/services/auth0/management";
import {
  SYNC_CURSOR_FUTURE_ALLOWANCE_SECONDS,
  SYNC_CURSOR_MAX_AGE_DAYS,
} from "../../src/services/loo";
import type { LooService } from "../../src/services/loo/loo.service";
import type { AppVariables, Env, RequestUser } from "../../src/types";

const LOO_ID = "0123456789abcdef01234567";

/** How far an issued cursor trails the database clock (SYNC_CURSOR_OVERLAP_SECONDS). */
const SYNC_CURSOR_OVERLAP_MS = 120_000;

/** A `since` cursor `offsetMs` from now (negative: in the past). */
const cursorAt = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();

const createFakeService = () => {
  const calls: Array<{ name: string; args: unknown[] }> = [];
  const record =
    <R>(name: string, result: R) =>
    (...args: unknown[]) => {
      calls.push({ name, args });
      return Promise.resolve(result);
    };
  const service = {
    getWithinGeohash: record("getWithinGeohash", []),
    getWithinGeohashCompressed: record("getWithinGeohashCompressed", []),
    getByProximity: record("getByProximity", []),
    search: record("search", { data: [], total: 0 }),
    getByIds: record("getByIds", []),
    getDatasetVersion: record("getDatasetVersion", {
      maxUpdatedAt: 1,
      count: 0,
      updatedAtSum: "0",
      cursor: "2026-01-01T00:00:00.000Z",
    }),
    getAll: record("getAll", []),
    getAllCompressed: record("getAllCompressed", []),
    getSyncCursor: record("getSyncCursor", "2026-01-01T00:00:00.000Z"),
    getUpdates: record("getUpdates", { upserted: [], deleted: [] }),
    getById: record("getById", null),
    getStatistics: record("getStatistics", { totals: {}, areas: [] }),
    getReports: record("getReports", []),
  };
  return { service: service as unknown as LooService, calls };
};

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

const buildApp = (service: LooService, user?: RequestUser) => {
  const app = new Hono<{ Variables: AppVariables; Bindings: Env }>();
  app.use("*", async (c, next) => {
    c.set("looService", service);
    if (user) c.set("user", user);
    await next();
  });
  app.route("/api/loos", loosRouter);
  return app;
};

const request = (
  service: LooService,
  path: string,
  {
    env = {},
    init = {},
    user,
  }: { env?: Partial<Env>; init?: RequestInit; user?: RequestUser } = {},
) =>
  buildApp(service, user).fetch(
    new Request(`https://unit.test${path}`, {
      ...init,
      headers: { "cf-connecting-ip": "198.51.100.9", ...init.headers },
    }),
    env as Env,
    ctx,
  );

describe("GET /api/loos/geohash/:geohash input", () => {
  it.each([
    "gcp", // too short
    "gcpvj0e4kq0j1", // longer than 12
    "gcpa", // 'a' is not in the geohash alphabet
    "gcp%25", // a LIKE wildcard
    "gcp_",
    "gc%5C%5C",
  ])("refuses %s", async (geohash) => {
    const { service, calls } = createFakeService();
    const response = await request(service, `/api/loos/geohash/${geohash}`);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("accepts 4-12 base32 characters and lower-cases them", async () => {
    const { service, calls } = createFakeService();
    expect((await request(service, "/api/loos/geohash/GCPV?compressed=true")).status).toBe(200);
    expect((await request(service, "/api/loos/geohash/gcpvj0e4kq0j")).status).toBe(200);
    expect(calls.map((call) => call.args[0])).toEqual(["gcpv", "gcpvj0e4kq0j"]);
  });
});

describe("strict query schemas", () => {
  it.each([
    "/api/loos/dump?cachebust=1",
    "/api/loos/geohash/gcpvj?compressed=true&x=1",
    "/api/loos/proximity?lat=51.5&lng=-0.12&_=123",
    "/api/loos/search?search=abc&foo=bar",
    "/api/loos/statistics?x=1",
    `/api/loos/updates?since=${encodeURIComponent(cursorAt(-SYNC_CURSOR_OVERLAP_MS))}&x=1`,
    `/api/loos?ids=${LOO_ID}&x=1`,
    `/api/loos/${LOO_ID}/reports?x=1`,
  ])("refuses an unknown parameter: %s", async (path) => {
    const { service, calls } = createFakeService();
    const response = await request(service, path);
    expect(response.status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("still accepts what the website and the admin explorer send", async () => {
    const { service } = createFakeService();
    for (const path of [
      "/api/loos/dump",
      `/api/loos/proximity?lat=51.5&lng=-0.12&radius=150&includeInactive=true&exclude=${LOO_ID}`,
      "/api/loos/proximity?lat=51.5&lng=-0.12&radius=100",
      "/api/loos/search?search=x&page=2&limit=50&sort=name-asc&active=true&accessible=false&noPayment=true&verified=true",
      "/api/loos/search?area=Leeds&active=true&babyChange=true&radar=true&sort=verified-desc&limit=25",
      "/api/loos/statistics",
      `/api/loos?ids=${LOO_ID}&ids=${LOO_ID.replace("0", "f")}`,
    ]) {
      expect((await request(service, path)).status, path).toBe(200);
    }
  });
});

describe("GET /api/loos/updates cursor bounds", () => {
  const DAY_MS = 24 * 60 * 60 * 1000;
  const updates = (service: LooService, since: string) =>
    request(service, `/api/loos/updates?since=${encodeURIComponent(since)}`);

  it.each([
    ["the cursor a dump just issued", -SYNC_CURSOR_OVERLAP_MS],
    ["a tab reopened after four weeks", -(SYNC_CURSOR_MAX_AGE_DAYS - 2) * DAY_MS],
    ["a clock slightly ahead of this one", (SYNC_CURSOR_FUTURE_ALLOWANCE_SECONDS - 60) * 1000],
  ])("accepts %s", async (_label, offsetMs) => {
    const { service, calls } = createFakeService();
    const since = cursorAt(offsetMs);
    const response = await updates(service, since);
    expect(response.status).toBe(200);
    expect(calls.map((call) => call.name)).toEqual(["getSyncCursor", "getUpdates"]);
    expect(calls[1]?.args[0]).toEqual(new Date(since));
  });

  it.each([
    ["one day past the limit", cursorAt(-(SYNC_CURSOR_MAX_AGE_DAYS + 1) * DAY_MS), "days old"],
    ["the epoch", "1970-01-01T00:00:00Z", "days old"],
    [
      "well ahead of the clock",
      cursorAt((SYNC_CURSOR_FUTURE_ALLOWANCE_SECONDS + 60) * 1000),
      "in the future",
    ],
  ])(
    "refuses a cursor %s, pointing at the dump, without a query",
    async (_label, since, reason) => {
      const { service, calls } = createFakeService();
      const response = await updates(service, since);
      // The site's map treats a 400 here as "start over from the dump".
      expect(response.status).toBe(400);
      const body = (await response.json()) as {
        message: string;
        issues: { since?: { _errors: string[] } };
      };
      expect(body.message).toBe("Invalid updates query");
      expect(body.issues.since?._errors).toHaveLength(1);
      expect(body.issues.since?._errors[0]).toContain(reason);
      expect(body.issues.since?._errors[0]).toContain("Fetch /api/loos/dump again");
      expect(calls).toHaveLength(0);
    },
  );

  it("reports a value that is not a date once, as before", async () => {
    const { service, calls } = createFakeService();
    const response = await updates(service, "yesterday");
    expect(response.status).toBe(400);
    const body = (await response.json()) as { issues: { since?: { _errors: string[] } } };
    expect(body.issues.since?._errors).toEqual(["Invalid ISO date string for 'since' parameter"]);
    expect(calls).toHaveLength(0);
  });

  it.each([
    ["missing", "/api/loos/updates", "undefined"],
    ["repeated", "/api/loos/updates?since=a&since=b", "array"],
  ])("reports a %s since as not a string", async (_, path, received) => {
    const { service, calls } = createFakeService();
    const response = await request(service, path);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { issues: { since?: { _errors: string[] } } };
    expect(body.issues.since?._errors).toEqual([
      `Invalid input: expected string, received ${received}`,
    ]);
    expect(calls).toHaveLength(0);
  });
});

describe("ids and page caps", () => {
  const id = (n: number) => n.toString(16).padStart(24, "0");

  it("de-duplicates ids, keeping the first order", async () => {
    const { service, calls } = createFakeService();
    const response = await request(service, `/api/loos?ids=${id(2)},${id(1)}&ids=${id(2)}`);
    expect(response.status).toBe(200);
    expect(calls[0]?.args[0]).toEqual([id(2), id(1)]);
  });

  it(`refuses more than ${MAX_IDS_PER_REQUEST} distinct ids, and ids of the wrong length`, async () => {
    const { service, calls } = createFakeService();
    const many = Array.from({ length: MAX_IDS_PER_REQUEST + 1 }, (_, n) => id(n)).join(",");
    expect((await request(service, `/api/loos?ids=${many}`)).status).toBe(400);
    expect((await request(service, "/api/loos?ids=abc")).status).toBe(400);
    const exactly = Array.from({ length: MAX_IDS_PER_REQUEST }, (_, n) => id(n)).join(",");
    expect((await request(service, `/api/loos?ids=${exactly}`)).status).toBe(200);
    expect(calls).toHaveLength(1);
  });

  it(`refuses a search offset beyond ${MAX_SEARCH_OFFSET} rows`, async () => {
    const { service, calls } = createFakeService();
    expect((await request(service, `/api/loos/search?page=${MAX_SEARCH_PAGE + 1}`)).status).toBe(
      400,
    );
    expect(
      (await request(service, `/api/loos/search?page=${MAX_SEARCH_PAGE}&limit=1`)).status,
    ).toBe(200);
    // The last reachable page at 100 per page, then one past it.
    const lastAt100 = MAX_SEARCH_OFFSET / 100 + 1;
    expect((await request(service, `/api/loos/search?page=${lastAt100}&limit=100`)).status).toBe(
      200,
    );
    expect(
      (await request(service, `/api/loos/search?page=${lastAt100 + 1}&limit=100`)).status,
    ).toBe(400);
    expect(calls).toHaveLength(2);
  });

  it("serves deep pages at the admin explorer's smallest page size", async () => {
    // About 15k rows at 10 per page is page 1500; the old page cap (1000) refused it.
    const { service, calls } = createFakeService();
    expect((await request(service, "/api/loos/search?page=1500&limit=10")).status).toBe(200);
    expect(calls[0]?.args[0]).toMatchObject({ page: 1500, limit: 10 });
  });
});

/**
 * One rule for blank values and one grammar for numbers (`queryNumber` in
 * src/common/schemas.ts): an empty value, or only whitespace, counts as absent, and a
 * number is written in decimal with an optional sign, fraction and exponent.
 */
describe("blank values and numbers", () => {
  const proximity = (query: string) => `/api/loos/proximity?${query}`;
  const named = (calls: Array<{ name: string; args: unknown[] }>, name: string) =>
    calls.filter((call) => call.name === name);

  it.each([
    "lat=&lng=-0.12",
    "lat=51.5&lng=",
    "lat=%20&lng=-0.12",
    "lat=51.5&lng=%09",
    "lat&lng",
    "lat=51.5&lng",
  ])("refuses a blank lat or lng, or the bare key, instead of reading 0: %s", async (query) => {
    const { service, calls } = createFakeService();
    expect((await request(service, proximity(query))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it.each(["", "%20", "+"])("reads a blank radius (%j) as the default", async (radius) => {
    const { service, calls } = createFakeService();
    const response = await request(service, proximity(`lat=51.5&lng=-0.12&radius=${radius}`));
    expect(response.status).toBe(200);
    expect(calls[0]?.args.slice(0, 3)).toEqual([51.5, -0.12, DEFAULT_PROXIMITY_RADIUS]);
  });

  it("reads a blank flag as false on every route that takes one", async () => {
    const { service, calls } = createFakeService();
    for (const path of [
      proximity("lat=51.5&lng=-0.12&includeInactive="),
      "/api/loos/geohash/gcpvj?compressed=&summary=%20",
      "/api/loos/dump?rich=",
      `/api/loos/${LOO_ID}/reports?hydrate=`,
    ]) {
      expect((await request(service, path)).status, path).toBe(200);
    }
    expect(named(calls, "getByProximity")[0]?.args[3]).toEqual({
      includeInactive: false,
      excludeId: undefined,
    });
    expect(named(calls, "getWithinGeohash")).toHaveLength(1);
    expect(named(calls, "getWithinGeohashCompressed")).toHaveLength(0);
    expect(named(calls, "getAllCompressed")).toHaveLength(1);
    expect(named(calls, "getAll")).toHaveLength(0);
    expect(named(calls, "getReports")[0]?.args[1]).toEqual({
      hydrate: false,
      includeContributors: false,
    });
  });

  it.each(["0x10", "0X10", "0b1", "0B1", "0o7", "0O7", "%200x10%20"])(
    "refuses the hexadecimal, binary or octal number %s for every number parameter",
    async (value) => {
      const { service, calls } = createFakeService();
      for (const path of [
        proximity(`lat=${value}&lng=-0.12`),
        proximity(`lat=51.5&lng=${value}`),
        proximity(`lat=51.5&lng=-0.12&radius=${value}`),
        `/api/loos/search?limit=${value}`,
        `/api/loos/search?page=${value}`,
      ]) {
        expect((await request(service, path)).status, path).toBe(400);
      }
      expect(calls).toHaveLength(0);
    },
  );

  it.each([
    ["51.5", 51.5],
    ["-51.5", -51.5],
    ["%2B51.5", 51.5],
    ["51", 51],
    [".5", 0.5],
    ["-.5", -0.5],
    ["5.", 5],
    ["1.5e1", 15],
    ["5E1", 50],
    ["1e%2B1", 10],
    ["1e-7", 0],
    ["-0", 0],
    ["%2051.5%20", 51.5],
    ["%0951.5%0A", 51.5],
  ])("accepts lat=%s as %d", async (value, expected) => {
    const { service, calls } = createFakeService();
    expect((await request(service, proximity(`lat=${value}&lng=-0.12`))).status).toBe(200);
    expect(calls[0]?.args[0]).toBe(expected);
  });

  it.each([
    "-0x10",
    "Infinity",
    "-Infinity",
    "NaN",
    "1e999",
    "1_0",
    "1,5",
    "5abc",
    "abc",
    "--1",
    "e5",
    ".",
  ])("refuses lat=%s", async (value) => {
    const { service, calls } = createFakeService();
    expect((await request(service, proximity(`lat=${value}&lng=-0.12`))).status).toBe(400);
    expect(calls).toHaveLength(0);
  });

  it("reads search numbers in the same grammar", async () => {
    const { service, calls } = createFakeService();
    for (const [query, limit, page] of [
      ["limit=25&page=2", 25, 2],
      ["limit=2.5e1&page=%2B2", 25, 2],
      ["limit=&page=%20", 50, 1],
    ] as const) {
      expect((await request(service, `/api/loos/search?${query}`)).status, query).toBe(200);
      expect(calls.at(-1)?.args[0], query).toMatchObject({ limit, page });
    }
  });

  it("leaves blank `active` as it was: no filter on search, active loos on geohash", async () => {
    const { service, calls } = createFakeService();
    expect((await request(service, "/api/loos/search?active=")).status).toBe(200);
    const searched = calls[0]?.args[0] as { active?: unknown } | undefined;
    expect(searched).toBeDefined();
    expect(searched?.active).toBeUndefined();
    expect((await request(service, "/api/loos/geohash/gcpvj?active=")).status).toBe(200);
    expect(calls[1]?.args[1]).toBe(true);
  });
});

describe("write body limit", () => {
  const big = JSON.stringify({ notes: "x".repeat(LOO_WRITE_BODY_MAX_BYTES) });

  it.each([
    ["POST", "/api/loos"],
    ["PUT", `/api/loos/${LOO_ID}`],
    ["POST", `/api/loos/${LOO_ID}/report`],
    ["POST", `/api/loos/${LOO_ID}/restore`],
    ["POST", `/api/loos/${LOO_ID}/verify`],
  ])("%s %s refuses a body over the limit with 413", async (method, path) => {
    const { service, calls } = createFakeService();
    const response = await request(service, path, {
      init: { method, body: big, headers: { "content-type": "application/json" } },
    });
    expect(response.status).toBe(413);
    expect(calls).toHaveLength(0);
  });

  it("refuses a chunked body (no Content-Length) once it passes the limit", async () => {
    const { service, calls } = createFakeService();
    const bytes = new TextEncoder().encode(big);
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < bytes.length; offset += 8192) {
          controller.enqueue(bytes.slice(offset, offset + 8192));
        }
        controller.close();
      },
    });
    const response = await request(service, "/api/loos", {
      init: {
        method: "POST",
        body,
        headers: { "content-type": "application/json" },
        // @ts-expect-error Node's fetch needs duplex for a stream body.
        duplex: "half",
      },
    });
    expect(response.status).toBe(413);
    expect(calls).toHaveLength(0);
  });
});

describe("edge-cache keys", () => {
  const store = new Map<string, Response>();
  let pending: Promise<unknown>[] = [];
  let original: PropertyDescriptor | undefined;
  const cachingCtx = {
    waitUntil: (p: Promise<unknown>) => {
      pending.push(p);
    },
    passThroughOnException: () => undefined,
  } as unknown as ExecutionContext;

  beforeEach(() => {
    store.clear();
    pending = [];
    original = Object.getOwnPropertyDescriptor(globalThis, "caches");
    const keyOf = (req: RequestInfo | URL) =>
      typeof req === "string" ? req : req instanceof URL ? req.href : req.url;
    Object.defineProperty(globalThis, "caches", {
      configurable: true,
      writable: true,
      value: {
        default: {
          match: (req: RequestInfo | URL) => Promise.resolve(store.get(keyOf(req))?.clone()),
          put: (req: RequestInfo | URL, res: Response) => {
            store.set(keyOf(req), res.clone());
            return Promise.resolve();
          },
        },
      },
    });
  });

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, "caches", original);
    else Reflect.deleteProperty(globalThis, "caches");
  });

  const fetchCached = (service: LooService, path: string) =>
    buildApp(service).fetch(new Request(`https://unit.test${path}`), {} as Env, cachingCtx);

  it("proximity: reordered, padded or defaulted parameters share one entry", async () => {
    const { service, calls } = createFakeService();
    const first = await fetchCached(service, "/api/loos/proximity?lat=51.5&lng=-0.12");
    expect(first.status).toBe(200);
    await Promise.all(pending);
    for (const path of [
      "/api/loos/proximity?lng=-0.12&lat=51.5",
      "/api/loos/proximity?lat=51.50&lng=-0.120&radius=1000",
      "/api/loos/proximity?lat=51.5&lng=-0.12&includeInactive=false",
      // Blank values count as absent, so they take the defaults' entry too.
      "/api/loos/proximity?lat=51.5&lng=-0.12&radius=&includeInactive=",
    ]) {
      expect((await fetchCached(service, path)).status, path).toBe(200);
    }
    expect(calls.filter((call) => call.name === "getByProximity")).toHaveLength(1);
    expect([...store.keys()]).toEqual([
      "https://unit.test/__cache/loos/proximity?includeInactive=false&lat=51.5&lng=-0.12&radius=1000",
    ]);
  });

  it("proximity: coordinates are rounded to about 1 m, so near-identical ones share one entry", async () => {
    const { service, calls } = createFakeService();
    await fetchCached(service, "/api/loos/proximity?lat=51.500001&lng=-0.120001");
    await Promise.all(pending);
    for (const path of [
      "/api/loos/proximity?lat=51.50000001&lng=-0.12",
      "/api/loos/proximity?lat=51.499996&lng=-0.1200049",
    ]) {
      expect((await fetchCached(service, path)).status, path).toBe(200);
    }
    const proximityCalls = calls.filter((call) => call.name === "getByProximity");
    expect(proximityCalls).toHaveLength(1);
    // The query uses the rounded value too, so the cached answer is the one it would give.
    expect(proximityCalls[0]?.args.slice(0, 2)).toEqual([51.5, -0.12]);
    expect([...store.keys()]).toEqual([
      "https://unit.test/__cache/loos/proximity?includeInactive=false&lat=51.5&lng=-0.12&radius=1000",
    ]);
  });

  it("geohash: case and the default `active` do not mint new entries", async () => {
    const { service, calls } = createFakeService();
    // Empty results get max-age=0 and are never stored, so give the fake some rows.
    const rows = Array.from({ length: 101 }, (_, n) => [String(n), "gcpvj", 0]);
    (service as unknown as Record<string, unknown>).getWithinGeohashCompressed = (
      ...args: unknown[]
    ) => {
      calls.push({ name: "getWithinGeohashCompressed", args });
      return Promise.resolve(rows);
    };
    await fetchCached(service, "/api/loos/geohash/gcpvj?compressed=true");
    await Promise.all(pending);
    await fetchCached(service, "/api/loos/geohash/GCPVJ?compressed=TRUE&active=true");
    expect(calls).toHaveLength(1);
  });

  it("search: anonymous answers share one entry per normalised query; signed-in callers skip it", async () => {
    const { service, calls } = createFakeService();
    const first = await fetchCached(service, "/api/loos/search?area=Leeds&limit=25&page=1");
    expect(first.status).toBe(200);
    expect(first.headers.get("Cache-Control")).toBe("public, max-age=60");
    await Promise.all(pending);
    for (const path of [
      "/api/loos/search?page=1&limit=25&area=Leeds",
      "/api/loos/search?area=%20Leeds%20&limit=25&sort=updated-desc",
    ]) {
      expect((await fetchCached(service, path)).status, path).toBe(200);
    }
    expect(calls.filter((call) => call.name === "search")).toHaveLength(1);
    expect([...store.keys()]).toEqual([
      "https://unit.test/__cache/loos/search?area=Leeds&limit=25&page=1&sort=updated-desc",
    ]);

    const signedIn = { sub: "auth0|someone", permissions: [] } as unknown as RequestUser;
    const fresh = await buildApp(service, signedIn).fetch(
      new Request("https://unit.test/api/loos/search?area=Leeds&limit=25"),
      {} as Env,
      cachingCtx,
    );
    expect(fresh.status).toBe(200);
    expect(fresh.headers.get("Cache-Control")).toBeNull();
    expect(calls.filter((call) => call.name === "search")).toHaveLength(2);
  });

  it("normalisedCacheKey sorts parameters and drops undefined ones", () => {
    const c = { req: { url: "https://api.example/api/loos/x?z=1" } } as never;
    expect(normalisedCacheKey(c, "r", { b: 2, a: "x y", skip: undefined, n: null })).toBe(
      "https://api.example/__cache/r?a=x+y&b=2&n=null",
    );
    expect(normalisedCacheKey(c, "r", {})).toBe("https://api.example/__cache/r");
  });
});

describe("heavy-read limiter", () => {
  const denying = () => {
    const limit = vi.fn(async (_options: { key: string }) => ({ success: false }));
    return { limit, env: { RATE_LIMIT_WRITE: { limit } } as Partial<Env> };
  };

  it.each([
    "/api/loos/dump?rich=true",
    "/api/loos/search?limit=51",
    "/api/loos/search?limit=25&page=42",
    "/api/loos/proximity?lat=51.5&lng=-0.12&radius=5001",
    "/api/loos/geohash/gcpv",
  ])("limits %s per IP under heavy:", async (path) => {
    const { service, calls } = createFakeService();
    const { limit, env } = denying();
    const response = await request(service, path, { env });
    expect(response.status).toBe(429);
    expect(limit).toHaveBeenCalledWith({ key: "heavy:198.51.100.9" });
    expect(calls).toHaveLength(0);
  });

  it.each([
    "/api/loos/dump",
    "/api/loos/dump?rich=",
    "/api/loos/proximity?lat=51.5&lng=-0.12&radius=5000",
    "/api/loos/proximity?lat=51.5&lng=-0.12&radius=",
    "/api/loos/geohash/gcpvj",
    `/api/loos?ids=${LOO_ID}`,
    "/api/loos/statistics",
    // The explorer's pages: 25 rows, at most 1000 in.
    "/api/loos/search",
    "/api/loos/search?limit=25&page=41&area=Leeds&sort=verified-asc",
    "/api/loos/search?limit=50&page=21",
  ])("leaves the light read %s alone", async (path) => {
    const { service } = createFakeService();
    const { limit, env } = denying();
    expect((await request(service, path, { env })).status).toBe(200);
    expect(limit).not.toHaveBeenCalled();
  });

  const admin = { sub: "auth0|admin", permissions: ["access:admin"] } as RequestUser;
  // A page of 200, as the admin dataset explorer can ask for.
  const HEAVY_SEARCH = "/api/loos/search?limit=200";

  it("exempts admins (the dataset explorer pages through /search)", async () => {
    const { service } = createFakeService();
    const { limit, env: limiterEnv } = denying();
    // Local development without Management credentials trusts the token's claim.
    const env: Partial<Env> = { ...limiterEnv, ENVIRONMENT: "development" };
    expect((await request(service, HEAVY_SEARCH, { env, user: admin })).status).toBe(200);
    expect(limit).not.toHaveBeenCalled();

    const signedIn = { sub: "auth0|someone", permissions: [] } as unknown as RequestUser;
    expect((await request(service, HEAVY_SEARCH, { env, user: signedIn })).status).toBe(429);
  });

  describe("with the Auth0 Management API", () => {
    const managementEnv = (limiterEnv: Partial<Env>): Partial<Env> => ({
      ...limiterEnv,
      ENVIRONMENT: "production",
      AUTH0_ISSUER_BASE_URL: "https://auth.example",
      AUTH0_MANAGEMENT_CLIENT_ID: "management-client",
      AUTH0_MANAGEMENT_CLIENT_SECRET: "secret",
    });

    const stubManagement = (permissions: string[]) =>
      vi.spyOn(Auth0ManagementClient, "fromEnv").mockReturnValue({
        getUserPermissions: vi.fn(async () =>
          permissions.map((permission_name) => ({ permission_name })),
        ),
        isUserBlocked: vi.fn(async () => false),
      } as unknown as Auth0ManagementClient);

    const resetCaches = () => {
      __adminRoleTestUtils.clearPermissionCache();
      __adminRoleTestUtils.clearBlockedCache();
      __adminRoleTestUtils.clearManagementClientCache();
    };

    beforeEach(resetCaches);
    afterEach(() => {
      vi.restoreAllMocks();
      resetCaches();
    });

    it("exempts an admin Auth0 confirms", async () => {
      stubManagement(["access:admin"]);
      const { service } = createFakeService();
      const { limit, env } = denying();
      const response = await request(service, HEAVY_SEARCH, {
        env: managementEnv(env),
        user: admin,
      });
      expect(response.status).toBe(200);
      expect(limit).not.toHaveBeenCalled();
    });

    it("limits an admin whose access:admin Auth0 has revoked, though the token claims it", async () => {
      stubManagement([]);
      const { service } = createFakeService();
      const { limit, env } = denying();
      const response = await request(service, HEAVY_SEARCH, {
        env: managementEnv(env),
        user: admin,
      });
      expect(response.status).toBe(429);
      expect(limit).toHaveBeenCalledWith({ key: "heavy:198.51.100.9" });
    });
  });
});
