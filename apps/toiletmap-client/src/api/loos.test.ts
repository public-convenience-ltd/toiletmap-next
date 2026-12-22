import { clear, get, set } from "idb-keyval";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { SAVED_LOO_DETAILS_KEY } from "./constants";
import {
  clearLooDetailCache,
  evictLooDetail,
  getLooDetail,
  LOO_DETAIL_CACHE_SIZE,
  LOO_DETAIL_TIMEOUT_MS,
  type LooDetail,
  peekLooDetail,
  primeLooDetail,
} from "./loos";
import { clearMapCache } from "./mapCache";
import {
  readSavedLooDetail,
  SAVED_LOO_DETAILS_LIMIT,
  savedLooDetailsWritten,
} from "./savedLooDetails";

/** Makes every idb-keyval call throw, as it does in a browser without IndexedDB. */
const idb = vi.hoisted(() => ({ missing: false }));
vi.mock("idb-keyval", async (importOriginal) => {
  const actual = await importOriginal<typeof import("idb-keyval")>();
  const guard =
    <A extends unknown[], R>(fn: (...args: A) => R) =>
    (...args: A): R => {
      if (idb.missing) throw new ReferenceError("indexedDB is not defined");
      return fn(...args);
    };
  return {
    ...actual,
    get: guard(actual.get),
    update: guard(actual.update),
    del: guard(actual.del),
  };
});

describe("getLooDetail (in-memory SWR cache)", () => {
  const loo = (id: string, name = `Loo ${id}`) => ({ id, name }) as unknown as LooDetail;
  const ok = (body: unknown, etag: string | null = null) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: etag ? { "Content-Type": "application/json", ETag: etag } : {},
    });
  let fetchMock: Mock;

  const ifNoneMatch = (call: number) =>
    new Headers((fetchMock.mock.calls[call][1] as RequestInit | undefined)?.headers).get(
      "If-None-Match",
    );

  beforeEach(async () => {
    clearLooDetailCache();
    await savedLooDetailsWritten();
    await clear();
    fetchMock = vi.fn();
    global.fetch = fetchMock;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches, stores the ETag and revalidates with If-None-Match; 304 keeps the cached object", async () => {
    fetchMock.mockResolvedValueOnce(ok(loo("a"), 'W/"loo-a-1"'));
    const first = (await getLooDetail("a")).loo;
    expect(first).toEqual(loo("a"));
    expect(fetchMock.mock.calls[0][0]).toBe("/api/loos/a");
    expect(ifNoneMatch(0)).toBeNull();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const second = (await getLooDetail("a")).loo;
    expect(ifNoneMatch(1)).toBe('W/"loo-a-1"');
    expect(second).toBe(first);
  });

  it("replaces the cached entry when the server returns a new version", async () => {
    fetchMock.mockResolvedValueOnce(ok(loo("a", "Old"), 'W/"loo-a-1"'));
    await getLooDetail("a");
    fetchMock.mockResolvedValueOnce(ok(loo("a", "New"), 'W/"loo-a-2"'));
    expect((await getLooDetail("a")).loo?.name).toBe("New");
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await getLooDetail("a");
    expect(ifNoneMatch(2)).toBe('W/"loo-a-2"');
  });

  it("falls back to the cached copy on server or network errors", async () => {
    primeLooDetail(loo("a"), 'W/"loo-a-1"');
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect((await getLooDetail("a")).loo).toEqual(loo("a"));
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect((await getLooDetail("a")).loo).toEqual(loo("a"));
  });

  it("returns null and evicts on 404", async () => {
    primeLooDetail(loo("a"));
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect((await getLooDetail("a")).loo).toBeNull();
    expect(peekLooDetail("a")).toBeNull();
  });

  it("returns null when nothing is cached and the request fails", async () => {
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 500 }));
    expect((await getLooDetail("zzz")).loo).toBeNull();
  });

  it("getLooDetail flags a stale fallback (request failed) as not fresh", async () => {
    primeLooDetail(loo("a"), 'W/"loo-a-1"');
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getLooDetail("a")).toEqual({ loo: loo("a"), fresh: false });
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 503 }));
    expect(await getLooDetail("a")).toEqual({ loo: loo("a"), fresh: false });
  });

  it("getLooDetail flags server answers (200, 304, 404) as fresh", async () => {
    fetchMock.mockResolvedValueOnce(ok(loo("a"), 'W/"loo-a-1"'));
    const first = await getLooDetail("a");
    expect(first).toEqual({ loo: loo("a"), fresh: true });
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    const second = await getLooDetail("a");
    expect(second.fresh).toBe(true);
    expect(second.loo).toBe(first.loo);
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: true });
  });

  it("primeLooDetail seeds and evictLooDetail drops an entry", () => {
    primeLooDetail(loo("a"));
    expect(peekLooDetail("a")).toEqual(loo("a"));
    evictLooDetail("a");
    expect(peekLooDetail("a")).toBeNull();
  });

  it("evicts the least recently used entry beyond the size limit", async () => {
    for (let i = 0; i < LOO_DETAIL_CACHE_SIZE; i++) primeLooDetail(loo(`id${i}`));
    // Touch id0 (a 304 keeps the cached copy) so id1 becomes the least recently used.
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await getLooDetail("id0");
    primeLooDetail(loo("extra"));
    expect(peekLooDetail("id0")).not.toBeNull();
    expect(peekLooDetail("id1")).toBeNull();
    expect(peekLooDetail("extra")).not.toBeNull();
  });
});

describe("getLooDetail (details saved on the device)", () => {
  const loo = (id: string, name = `Loo ${id}`) => ({ id, name }) as unknown as LooDetail;
  const ok = (body: unknown, etag: string | null = null) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: etag ? { "Content-Type": "application/json", ETag: etag } : {},
    });
  let fetchMock: Mock;

  /** A new page: nothing in memory, the device's store as it was. */
  const reload = async () => {
    await savedLooDetailsWritten();
    clearLooDetailCache();
  };

  beforeEach(async () => {
    idb.missing = false;
    clearLooDetailCache();
    await savedLooDetailsWritten();
    await clear();
    fetchMock = vi.fn();
    global.fetch = fetchMock;
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    idb.missing = false;
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("saves a 200 with its ETag and the time, and falls back to it on a later visit", async () => {
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    fetchMock.mockResolvedValueOnce(ok(loo("a"), 'W/"loo-a-1"'));
    expect(await getLooDetail("a")).toEqual({ loo: loo("a"), fresh: true });
    await reload();
    expect(await readSavedLooDetail("a")).toEqual({
      loo: loo("a"),
      etag: 'W/"loo-a-1"',
      savedAt: 1_700_000_000_000,
    });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    // Not a server answer: flagged as a copy saved on an earlier visit, with when.
    expect(await getLooDetail("a")).toEqual({
      loo: loo("a"),
      fresh: false,
      savedAt: 1_700_000_000_000,
    });
    // The saved copy doesn't go into memory: the next request is a full one.
    expect(peekLooDetail("a")).toBeNull();
    fetchMock.mockResolvedValueOnce(new Response("boom", { status: 503 }));
    expect((await getLooDetail("a")).savedAt).toBe(1_700_000_000_000);
  });

  it("prefers the copy in memory, which carries no saved date", async () => {
    primeLooDetail(loo("a", "In memory"));
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getLooDetail("a")).toEqual({ loo: loo("a", "In memory"), fresh: false });
  });

  it("reads a save that is still being written", async () => {
    primeLooDetail(loo("a"));
    expect((await readSavedLooDetail("a"))?.loo).toEqual(loo("a"));
  });

  it("saves what primeLooDetail is given, and moves the date on when a 304 confirms it", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    primeLooDetail(loo("a"), 'W/"loo-a-1"');
    await savedLooDetailsWritten();
    expect((await readSavedLooDetail("a"))?.savedAt).toBe(1_000);

    now.mockReturnValue(2_000);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await getLooDetail("a");
    await savedLooDetailsWritten();
    expect(await readSavedLooDetail("a")).toEqual({
      loo: loo("a"),
      etag: 'W/"loo-a-1"',
      savedAt: 2_000,
    });
  });

  it("deletes the saved copy on a 404", async () => {
    fetchMock.mockResolvedValueOnce(ok(loo("a")));
    await getLooDetail("a");
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: true });
    await reload();
    expect(await readSavedLooDetail("a")).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: false });
  });

  it(`keeps at most ${SAVED_LOO_DETAILS_LIMIT}, dropping the least recently saved`, async () => {
    const now = vi.spyOn(Date, "now");
    for (let i = 0; i <= SAVED_LOO_DETAILS_LIMIT; i++) {
      now.mockReturnValue(10_000 + i);
      primeLooDetail(loo(`id${i}`));
    }
    await savedLooDetailsWritten();
    const record = await get<{ entries: Record<string, unknown> }>(SAVED_LOO_DETAILS_KEY);
    expect(Object.keys(record?.entries ?? {})).toHaveLength(SAVED_LOO_DETAILS_LIMIT);
    expect(await readSavedLooDetail("id0")).toBeNull();
    expect(await readSavedLooDetail("id1")).not.toBeNull();
    expect(await readSavedLooDetail(`id${SAVED_LOO_DETAILS_LIMIT}`)).not.toBeNull();

    // Saving one again makes it the most recent: the next one in pushes out id2 instead.
    now.mockReturnValue(20_000);
    primeLooDetail(loo("id1"));
    now.mockReturnValue(20_001);
    primeLooDetail(loo("extra"));
    await savedLooDetailsWritten();
    expect(await readSavedLooDetail("id1")).not.toBeNull();
    expect(await readSavedLooDetail("id2")).toBeNull();
  });

  it("ignores a saved record it doesn't recognise", async () => {
    const entry = { loo: loo("a"), etag: null, savedAt: 1000 };
    await set(SAVED_LOO_DETAILS_KEY, { schemaVersion: 99, entries: { a: entry } });
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: false });
  });

  it("ignores a saved entry that is incomplete or filed under another toilet", async () => {
    await set(SAVED_LOO_DETAILS_KEY, {
      schemaVersion: 1,
      entries: { a: { loo: loo("a") }, b: { loo: loo("c"), etag: null, savedAt: 1000 } },
    });
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: false });
    expect(await getLooDetail("b")).toEqual({ loo: null, fresh: false });
  });

  it("gives up on a stalled request after LOO_DETAIL_TIMEOUT_MS, as if offline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    primeLooDetail(loo("a"), 'W/"loo-a-1"');
    let signal: AbortSignal | undefined;
    fetchMock.mockImplementationOnce((_url: string, init?: RequestInit) => {
      signal = init?.signal ?? undefined;
      return new Promise(() => undefined);
    });
    let settled = false;
    const pending = getLooDetail("a").finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(LOO_DETAIL_TIMEOUT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual({ loo: loo("a"), fresh: false });
    expect(signal?.aborted).toBe(true);
  });

  it("works as before without IndexedDB: nothing saved, nothing to fall back to", async () => {
    idb.missing = true;
    fetchMock.mockResolvedValueOnce(ok(loo("a"), 'W/"loo-a-1"'));
    expect(await getLooDetail("a")).toEqual({ loo: loo("a"), fresh: true });
    primeLooDetail(loo("b"));
    await reload();
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: false });
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 404 }));
    expect(await getLooDetail("a")).toEqual({ loo: null, fresh: true });
    await savedLooDetailsWritten();
  });

  it("clearMapCache clears the saved details too", async () => {
    primeLooDetail(loo("a"));
    await savedLooDetailsWritten();
    expect(await readSavedLooDetail("a")).not.toBeNull();
    await clearMapCache();
    expect(await readSavedLooDetail("a")).toBeNull();
    expect(await get(SAVED_LOO_DETAILS_KEY)).toBeUndefined();
  });
});
