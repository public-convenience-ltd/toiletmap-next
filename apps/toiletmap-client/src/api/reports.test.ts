import { clear } from "idb-keyval";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  jsonResponse,
  setSignedInCookie,
  stubFetch,
  stubLocalStorage,
} from "../test/stubs.testutil";
import { onTheWire } from "../test/wire";
import { clearLooDetailCache, type LooDetail, peekLooDetail, primeLooDetail } from "./loos";
import { blankLoo } from "./loos.testutil";
import { type CompressedLoo, loadMapCache, resetMapCacheForTests, saveSnapshot } from "./mapCache";
import {
  fetchDuplicateCandidates,
  PENDING_KEY_PREFIX,
  PENDING_TTL_MS,
  readPendingChange,
  rememberPendingChange,
  removalCategoryLabel,
  reportLoo,
  restoreLoo,
  verifyLoo,
} from "./reports";

const ID = "0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba98";
const ROW: CompressedLoo = [ID, "gcpvj0", 5];
const OTHER_ROW: CompressedLoo = [OTHER, "gcpvj1", 1];
const UPDATED_AT = "2026-11-17T10:00:00.000Z";

const loo = (overrides: Partial<LooDetail> = {}): LooDetail => ({
  ...blankLoo(ID),
  name: "High Street toilets",
  location: { lat: 51.5, lng: -0.14 },
  accessible: null,
  allGender: null,
  men: null,
  women: null,
  children: null,
  babyChange: null,
  radar: null,
  automatic: null,
  noPayment: null,
  paymentDetails: null,
  openingTimes: null,
  updatedAt: UPDATED_AT,
  active: true,
  ...overrides,
});

let fetchMock: ReturnType<typeof vi.fn>;

const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, init, body: init.body ? JSON.parse(init.body as string) : undefined };
};

beforeEach(async () => {
  resetMapCacheForTests();
  await clear();
  clearLooDetailCache();
  stubLocalStorage();
  fetchMock = stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("reportLoo", () => {
  it("posts the report to the same-origin proxy with only the relevant fields", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "p1" }));
    await reportLoo(ID, {
      reason: "permanently_closed",
      details: "   ",
      duplicateOf: OTHER,
      baseUpdatedAt: UPDATED_AT,
      signedInAtLoad: false,
    });
    const { url, init, body } = lastCall();
    expect(url).toBe(`/api/loos/${ID}/report`);
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect((init.headers as Record<string, string>)["content-type"]).toBe("application/json");
    // Blank details and a duplicateOf for a non-duplicate reason are dropped.
    expect(body).toEqual({ reason: "permanently_closed", baseUpdatedAt: UPDATED_AT });
  });

  it("sends duplicateOf and trimmed details for a duplicate", async () => {
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "p1" }));
    await reportLoo(ID, {
      reason: "duplicate",
      duplicateOf: OTHER,
      details: "  same one ",
      signedInAtLoad: false,
    });
    expect(lastCall().body).toEqual({
      reason: "duplicate",
      duplicateOf: OTHER,
      details: "same one",
    });
  });

  it("on 200 removes the toilet from the cached map and evicts its detail", async () => {
    await saveSnapshot([ROW, OTHER_ROW], "2026-11-17T09:00:00.000Z");
    primeLooDetail(loo());
    const removed = loo({ active: false, removalCategory: "permanently_closed" });
    fetchMock.mockResolvedValue(jsonResponse(200, { ...removed, compressed: null }));

    const outcome = await reportLoo(ID, { reason: "permanently_closed", signedInAtLoad: false });

    expect(outcome).toEqual({ kind: "applied", loo: { ...removed, compressed: null } });
    const cache = await loadMapCache();
    expect(cache?.data).toEqual([OTHER_ROW]);
    expect(cache?.patched?.[ID]).toBe(UPDATED_AT);
    expect(peekLooDetail(ID)).toBeNull();
  });

  it("removes the cached row even when the 200 body lacks `compressed`", async () => {
    await saveSnapshot([ROW], "2026-11-17T09:00:00.000Z");
    fetchMock.mockResolvedValue(jsonResponse(200, loo({ active: false })));
    await reportLoo(ID, { reason: "does_not_exist", signedInAtLoad: false });
    expect((await loadMapCache())?.data).toEqual([]);
  });

  it("returns queued with the pending id on 202 and leaves the cache alone", async () => {
    await saveSnapshot([ROW], "2026-11-17T09:00:00.000Z");
    primeLooDetail(loo());
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-1" }));
    const outcome = await reportLoo(ID, { reason: "not_public", signedInAtLoad: false });
    expect(outcome).toEqual({ kind: "queued", pendingId: "pending-1", reason: null });
    expect((await loadMapCache())?.data).toEqual([ROW]);
    expect(peekLooDetail(ID)).not.toBeNull();
  });

  it.each([
    [409, { error: "already_removed" }, { kind: "alreadyRemoved" }],
    [
      409,
      { error: "conflict", current: loo({ name: "New" }) },
      { kind: "conflict", current: loo({ name: "New" }) },
    ],
    [409, { error: "conflict" }, { kind: "conflict", current: null }],
    [404, { message: "Not found" }, { kind: "notFound" }],
    [401, { message: "Unauthorized" }, { kind: "auth", signInRequired: false }],
    // Contributing needs an account (contributor_access): the visitor is not signed in.
    [401, { error: "sign_in_required" }, { kind: "auth", signInRequired: true }],
    [401, { error: "session_expired" }, { kind: "auth", signInRequired: false }],
    [429, { message: "Too many" }, { kind: "rateLimited" }],
    [503, { error: "read_only", message: "Paused" }, { kind: "paused" }],
  ])("maps HTTP %i %j", async (status, body, expected) => {
    fetchMock.mockResolvedValue(jsonResponse(status, body));
    expect(await reportLoo(ID, { reason: "other", details: "x", signedInAtLoad: false })).toEqual(
      expected,
    );
  });

  it("maps a 400 with issues to readable details", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        message: "Invalid report",
        issues: [{ path: ["details"], message: "Required for other" }],
      }),
    );
    expect(await reportLoo(ID, { reason: "other", signedInAtLoad: false })).toEqual({
      kind: "error",
      message: "Invalid report",
      details: ["details: Required for other"],
    });
  });

  it("maps server errors, unexpected bodies and network failures to errors", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    fetchMock.mockResolvedValueOnce(jsonResponse(500, {}));
    expect(
      await reportLoo(ID, { reason: "other", details: "x", signedInAtLoad: false }),
    ).toMatchObject({
      kind: "error",
      message: expect.stringContaining("error 500"),
    });
    fetchMock.mockResolvedValueOnce(jsonResponse(200, { id: "someone-else" }));
    expect(
      (await reportLoo(ID, { reason: "other", details: "x", signedInAtLoad: false })).kind,
    ).toBe("error");
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    expect(
      await reportLoo(ID, { reason: "other", details: "x", signedInAtLoad: false }),
    ).toMatchObject({
      kind: "error",
      message: expect.stringContaining("connection"),
    });
  });
});

describe("restoreLoo", () => {
  it("on 200 puts the toilet back on the cached map and evicts its detail", async () => {
    await saveSnapshot([OTHER_ROW], "2026-11-17T09:00:00.000Z");
    primeLooDetail(loo({ active: false }));
    fetchMock.mockResolvedValue(jsonResponse(200, { ...loo(), compressed: ROW }));

    const outcome = await restoreLoo(ID, {
      details: "Still here",
      baseUpdatedAt: UPDATED_AT,
      signedInAtLoad: false,
    });

    expect(lastCall().url).toBe(`/api/loos/${ID}/restore`);
    expect(lastCall().body).toEqual({ details: "Still here", baseUpdatedAt: UPDATED_AT });
    expect(outcome.kind).toBe("applied");
    expect((await loadMapCache())?.data).toEqual([OTHER_ROW, ROW]);
    expect(peekLooDetail(ID)).toBeNull();
  });

  it("does not touch the map when the 200 has no usable row", async () => {
    await saveSnapshot([OTHER_ROW], "2026-11-17T09:00:00.000Z");
    fetchMock.mockResolvedValue(jsonResponse(200, { ...loo(), compressed: ["other", "x", 1] }));
    await restoreLoo(ID, { signedInAtLoad: false });
    expect(lastCall().body).toEqual({});
    expect((await loadMapCache())?.data).toEqual([OTHER_ROW]);
  });

  it("maps 202 and 409 not_removed", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse(202, { queued: true, id: "p2", reason: "daily_cap" }),
    );
    expect(await restoreLoo(ID, { signedInAtLoad: false })).toEqual({
      kind: "queued",
      pendingId: "p2",
      reason: "daily_cap",
    });
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: "not_removed" }));
    expect(await restoreLoo(ID, { signedInAtLoad: false })).toEqual({ kind: "notRemoved" });
  });
});

describe("a session that ended since the page loaded", () => {
  afterEach(() => setSignedInCookie(false));

  it("report and restore send nothing and answer auth", async () => {
    setSignedInCookie(false);
    expect(await reportLoo(ID, { reason: "other", details: "x", signedInAtLoad: true })).toEqual({
      kind: "auth",
      signInRequired: false,
    });
    expect(await restoreLoo(ID, { signedInAtLoad: true })).toEqual({
      kind: "auth",
      signInRequired: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a session that is still there is sent", async () => {
    setSignedInCookie(true);
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "p1" }));
    expect((await restoreLoo(ID, { signedInAtLoad: true })).kind).toBe("queued");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("verifyLoo", () => {
  it("posts without a body and evicts the detail, leaving the map cache alone", async () => {
    await saveSnapshot([ROW], "2026-11-17T09:00:00.000Z");
    primeLooDetail(loo());
    fetchMock.mockResolvedValue(jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T12:00:00Z" }));

    expect(await verifyLoo(ID)).toEqual({
      kind: "verified",
      verifiedAt: "2026-11-17T12:00:00Z",
    });
    const { url, init } = lastCall();
    expect(url).toBe(`/api/loos/${ID}/verify`);
    expect(init.method).toBe("POST");
    expect(init.body).toBeUndefined();
    expect(init.credentials).toBe("same-origin");
    expect((await loadMapCache())?.data).toEqual([ROW]);
    expect(peekLooDetail(ID)).toBeNull();
  });

  it.each([
    [409, { error: "removed" }, "removed"],
    [404, {}, "notFound"],
    [429, {}, "rateLimited"],
    [503, { error: "read_only" }, "paused"],
    [503, { message: "Upstream down" }, "error"],
    [500, {}, "error"],
  ])("maps HTTP %i %j", async (status, body, kind) => {
    fetchMock.mockResolvedValue(jsonResponse(status, body));
    expect((await verifyLoo(ID)).kind).toBe(kind);
  });
});

describe("the requests on the wire", () => {
  it("report, restore and verify each send exactly this", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(202, { queued: true, id: "p1" }));
    await reportLoo(ID, {
      reason: "duplicate",
      duplicateOf: OTHER,
      details: " x ",
      baseUpdatedAt: UPDATED_AT,
      signedInAtLoad: false,
    });
    await restoreLoo(ID, { details: "back", baseUpdatedAt: UPDATED_AT, signedInAtLoad: false });
    await verifyLoo(ID);
    const json = { accept: "application/json", "content-type": "application/json" };
    expect(fetchMock.mock.calls.map(onTheWire)).toEqual([
      {
        url: `/api/loos/${ID}/report`,
        method: "POST",
        credentials: "same-origin",
        headers: json,
        body: `{"reason":"duplicate","details":"x","duplicateOf":"${OTHER}","baseUpdatedAt":"${UPDATED_AT}"}`,
        signal: false,
        otherOptions: [],
      },
      {
        url: `/api/loos/${ID}/restore`,
        method: "POST",
        credentials: "same-origin",
        headers: json,
        body: `{"details":"back","baseUpdatedAt":"${UPDATED_AT}"}`,
        signal: false,
        otherOptions: [],
      },
      {
        url: `/api/loos/${ID}/verify`,
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json" },
        body: null,
        signal: false,
        otherOptions: [],
      },
    ]);
  });

  it("the duplicate list's lookup sends the centre as given, unrounded", async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, { data: [] }));
    await fetchDuplicateCandidates(
      { lat: 51.5000001234, lng: -0.1400000009 },
      { radius: 100, excludeId: ID },
    );
    expect(onTheWire(fetchMock.mock.calls[0])).toEqual({
      url: `/api/loos/proximity?lat=51.5000001234&lng=-0.1400000009&radius=100&exclude=${ID}`,
      method: "GET",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      body: null,
      signal: false,
      otherOptions: [],
    });
  });

  it("encodes the toilet's id in the path", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(202, { queued: true, id: "p1" }));
    await verifyLoo("a/b c");
    expect(onTheWire(fetchMock.mock.calls[0]).url).toBe("/api/loos/a%2Fb%20c/verify");
  });
});

describe("pending changes", () => {
  const now = new Date("2026-11-17T12:00:00.000Z");
  const ALICE = "a1a1a1a1a1a1a1a1";
  const BOB = "b2b2b2b2b2b2b2b2";
  const stored = () => localStorage.getItem(`${PENDING_KEY_PREFIX}${ID}`);

  it("stores a suggestion with its account and reads it back", () => {
    rememberPendingChange(ID, "remove", "p1", ALICE, now);
    expect(JSON.parse(stored() ?? "null")).toEqual({
      kind: "remove",
      pendingId: "p1",
      at: now.toISOString(),
      account: ALICE,
    });
    expect(readPendingChange(ID, ALICE, { now })).toEqual({
      kind: "remove",
      pendingId: "p1",
      at: now.toISOString(),
    });
  });

  it("shows a suggestion only to the account that made it, and keeps it for them", () => {
    rememberPendingChange(ID, "edit", "p1", ALICE, now);
    expect(readPendingChange(ID, BOB, { now })).toBeNull();
    expect(readPendingChange(ID, null, { now })).toBeNull();
    // Left in place for its owner, not removed.
    expect(stored()).not.toBeNull();
    expect(readPendingChange(ID, ALICE, { now })).toMatchObject({ kind: "edit", pendingId: "p1" });
  });

  it("shows a signed-out visitor's suggestion only to a signed-out visitor", () => {
    rememberPendingChange(ID, "edit", "p1", null, now);
    expect(readPendingChange(ID, ALICE, { now })).toBeNull();
    expect(readPendingChange(ID, null, { now })).toMatchObject({ kind: "edit" });
  });

  it("removes a suggestion stored without an account", () => {
    localStorage.setItem(
      `${PENDING_KEY_PREFIX}${ID}`,
      JSON.stringify({ kind: "edit", pendingId: "p1", at: now.toISOString() }),
    );
    expect(readPendingChange(ID, null, { now })).toBeNull();
    expect(stored()).toBeNull();
  });

  it("expires entries after 30 days, whoever reads them, and drops malformed ones", () => {
    rememberPendingChange(ID, "edit", "p1", ALICE, now);
    expect(
      readPendingChange(ID, ALICE, { now: new Date(now.getTime() + PENDING_TTL_MS - 1) }),
    ).not.toBeNull();
    expect(
      readPendingChange(ID, BOB, { now: new Date(now.getTime() + PENDING_TTL_MS) }),
    ).toBeNull();
    expect(stored()).toBeNull();

    localStorage.setItem(`${PENDING_KEY_PREFIX}${ID}`, "{not json");
    expect(readPendingChange(ID, null, { now })).toBeNull();
    localStorage.setItem(
      `${PENDING_KEY_PREFIX}${ID}`,
      JSON.stringify({ kind: "bogus", at: now, account: null }),
    );
    expect(readPendingChange(ID, null, { now })).toBeNull();
  });

  it("reads a suggestion stored without a pending id", () => {
    rememberPendingChange(ID, "edit", null, null, now);
    expect(readPendingChange(ID, null, { now })).toMatchObject({ kind: "edit", pendingId: null });
  });

  describe("once the toilet has changed", () => {
    const sentAt = new Date("2026-11-17T10:00:00.000Z");
    const later = "2026-11-17T10:00:00.001Z";

    it("removes a suggestion sent before the toilet's updatedAt", () => {
      rememberPendingChange(ID, "edit", "p1", ALICE, sentAt);
      expect(readPendingChange(ID, ALICE, { updatedAt: later, now })).toBeNull();
      expect(stored()).toBeNull();
    });

    it("keeps it while the toilet's updatedAt is not later", () => {
      rememberPendingChange(ID, "edit", "p1", ALICE, sentAt);
      for (const updatedAt of [sentAt.toISOString(), "2026-11-17T09:59:59.999Z"]) {
        expect(readPendingChange(ID, ALICE, { updatedAt, now })).toMatchObject({ kind: "edit" });
      }
      expect(stored()).not.toBeNull();
    });

    it("keeps it when the updatedAt is missing or not a date", () => {
      rememberPendingChange(ID, "edit", "p1", ALICE, sentAt);
      for (const updatedAt of [undefined, null, "", "not a date"]) {
        expect(readPendingChange(ID, ALICE, { updatedAt, now })).toMatchObject({ kind: "edit" });
      }
      expect(stored()).not.toBeNull();
    });

    it("removes another account's suggestion too", () => {
      rememberPendingChange(ID, "edit", "p1", ALICE, sentAt);
      expect(readPendingChange(ID, BOB, { updatedAt: later, now })).toBeNull();
      expect(stored()).toBeNull();
      expect(readPendingChange(ID, ALICE, { now })).toBeNull();
    });

    it("still applies the 30-day and account rules when the toilet is unchanged", () => {
      rememberPendingChange(ID, "edit", "p1", ALICE, sentAt);
      const updatedAt = "2026-11-01T00:00:00.000Z";
      expect(readPendingChange(ID, BOB, { updatedAt, now })).toBeNull();
      expect(stored()).not.toBeNull();
      expect(
        readPendingChange(ID, ALICE, {
          updatedAt,
          now: new Date(sentAt.getTime() + PENDING_TTL_MS),
        }),
      ).toBeNull();
      expect(stored()).toBeNull();
    });
  });
});

describe("fetchDuplicateCandidates", () => {
  it("queries proximity and returns other active toilets, nearest first", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(200, {
        data: [
          { id: "far", name: "Far", distance: 80, active: true },
          { id: ID, name: "Self", distance: 0, active: true },
          { id: "gone", name: "Gone", distance: 5, active: false },
          {
            id: "near",
            name: "  ",
            distance: 8,
            active: true,
            location: { lat: 51.50007, lng: -0.14 },
          },
        ],
      }),
    );
    const items = await fetchDuplicateCandidates(
      { lat: 51.5, lng: -0.14 },
      { radius: 100, excludeId: ID },
    );
    const url = new URL(fetchMock.mock.calls[0][0] as string, "http://localhost");
    expect(url.pathname).toBe("/api/loos/proximity");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      lat: "51.5",
      lng: "-0.14",
      radius: "100",
      exclude: ID,
    });
    expect(items).toEqual([
      {
        id: "near",
        name: null,
        distance: 8,
        active: true,
        location: { lat: 51.50007, lng: -0.14 },
      },
      { id: "far", name: "Far", distance: 80, active: true, location: null },
    ]);
  });

  it("throws on an error response", async () => {
    fetchMock.mockResolvedValue(jsonResponse(500, {}));
    await expect(fetchDuplicateCandidates({ lat: 0, lng: 0 })).rejects.toThrow();
  });
});

describe("formatting", () => {
  it("labels removal categories", () => {
    expect(removalCategoryLabel("duplicate")).toBe("Duplicate of another toilet");
    expect(removalCategoryLabel("nonsense")).toBeNull();
    expect(removalCategoryLabel(null)).toBeNull();
  });
});
