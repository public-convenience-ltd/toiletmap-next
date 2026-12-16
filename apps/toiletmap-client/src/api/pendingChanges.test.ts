import { MAX_PENDING_STATUS_IDS } from "@toiletmap/api-contract/limits";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch, stubLocalStorage } from "../test/stubs.testutil";
import {
  CONTRIBUTIONS_DOT_KEY_PREFIX,
  checkContributionsDot,
  clearContributionsDot,
  hasContributionsDot,
  NEW_TOILET_PENDING_KEY,
  PENDING_KEY_PREFIX,
  PENDING_STATUS_CHECK_INTERVAL_MS,
  PENDING_TTL_MS,
  readPendingChanges,
  reconcilePendingChanges,
  rememberPendingChange,
  takeAcceptedChanges,
} from "./pendingChanges";

const ID = "0123456789abcdef01234567";
const OTHER = "fedcba9876543210fedcba98";
const ALICE = "a1a1a1a1a1a1a1a1";
const BOB = "b2b2b2b2b2b2b2b2";
const now = new Date("2026-11-17T12:00:00.000Z");
const later = (ms: number) => new Date(now.getTime() + ms);

const P1 = "11111111-1111-4111-8111-111111111111";
const P2 = "22222222-2222-4222-8222-222222222222";
const P3 = "33333333-3333-4333-8333-333333333333";

let fetchMock: ReturnType<typeof vi.fn>;

/** The server's answer: these ids with these statuses; every other id left out. */
const answer = (statuses: Record<string, "waiting" | "accepted">) =>
  fetchMock.mockImplementation(async () =>
    jsonResponse(200, {
      data: Object.entries(statuses).map(([id, status]) => ({ id, status })),
    }),
  );

/** The ids each request asked about. */
const askedIds = () =>
  fetchMock.mock.calls.map(([url]) => {
    const query = new URL(String(url), "https://site.test").searchParams.get("ids") ?? "";
    return query.split(",");
  });

const stored = (looId: string | null = ID) =>
  JSON.parse(
    localStorage.getItem(
      looId === null ? NEW_TOILET_PENDING_KEY : `${PENDING_KEY_PREFIX}${looId}`,
    ) ?? "null",
  );

beforeEach(() => {
  stubLocalStorage();
  fetchMock = stubFetch();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the list of queued changes", () => {
  it("keeps every change to a toilet, oldest first, each with its account", () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    rememberPendingChange(ID, "remove", P2, ALICE, later(1000));
    expect(stored()).toEqual([
      { kind: "edit", pendingId: P1, at: now.toISOString(), account: ALICE },
      { kind: "remove", pendingId: P2, at: later(1000).toISOString(), account: ALICE },
    ]);
    expect(readPendingChanges(ID, ALICE, now)).toEqual([
      { kind: "edit", pendingId: P1, at: now.toISOString() },
      { kind: "remove", pendingId: P2, at: later(1000).toISOString() },
    ]);
  });

  it("reads an entry in the old single shape as a list of one", () => {
    localStorage.setItem(
      `${PENDING_KEY_PREFIX}${ID}`,
      JSON.stringify({ kind: "edit", pendingId: P1, at: now.toISOString(), account: ALICE }),
    );
    expect(readPendingChanges(ID, ALICE, now)).toEqual([
      { kind: "edit", pendingId: P1, at: now.toISOString() },
    ]);
    rememberPendingChange(ID, "restore", P2, ALICE, now);
    expect(readPendingChanges(ID, ALICE, now).map((c) => c.pendingId)).toEqual([P1, P2]);
  });

  it("shows changes only to the account that made them, and keeps them for it", () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    rememberPendingChange(ID, "edit", P2, BOB, now);
    rememberPendingChange(ID, "edit", P3, null, now);
    expect(readPendingChanges(ID, ALICE, now).map((c) => c.pendingId)).toEqual([P1]);
    expect(readPendingChanges(ID, BOB, now).map((c) => c.pendingId)).toEqual([P2]);
    expect(readPendingChanges(ID, null, now).map((c) => c.pendingId)).toEqual([P3]);
    expect(stored()).toHaveLength(3);
  });

  it("removes an entry stored without an account", () => {
    localStorage.setItem(
      `${PENDING_KEY_PREFIX}${ID}`,
      JSON.stringify({ kind: "edit", pendingId: P1, at: now.toISOString() }),
    );
    expect(readPendingChanges(ID, null, now)).toEqual([]);
    expect(stored()).toBeNull();
  });

  it("expires entries after 30 days, whoever reads them, and drops malformed ones", () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    rememberPendingChange(ID, "edit", P2, ALICE, later(1000));
    expect(readPendingChanges(ID, BOB, later(PENDING_TTL_MS - 1))).toEqual([]);
    expect(stored()).toHaveLength(2);
    expect(readPendingChanges(ID, BOB, later(PENDING_TTL_MS))).toEqual([]);
    expect(stored()).toHaveLength(1);
    expect(readPendingChanges(ID, ALICE, later(PENDING_TTL_MS + 1000))).toEqual([]);
    expect(stored()).toBeNull();

    localStorage.setItem(`${PENDING_KEY_PREFIX}${ID}`, "{not json");
    expect(readPendingChanges(ID, null, now)).toEqual([]);
    localStorage.setItem(
      `${PENDING_KEY_PREFIX}${ID}`,
      JSON.stringify([{ kind: "bogus", at: now, account: null }]),
    );
    expect(readPendingChanges(ID, null, now)).toEqual([]);
  });

  it("reads a change stored without a pending id", () => {
    rememberPendingChange(ID, "edit", null, null, now);
    expect(readPendingChanges(ID, null, now)).toEqual([
      { kind: "edit", pendingId: null, at: now.toISOString() },
    ]);
  });

  it("keeps a queued new toilet under a key of its own", () => {
    rememberPendingChange(null, "add", P1, ALICE, now);
    expect(stored(null)).toEqual([
      { kind: "add", pendingId: P1, at: now.toISOString(), account: ALICE },
    ]);
  });

  it("keeps no new toilet for a signed-out visitor: nothing would read it", () => {
    rememberPendingChange(null, "add", P1, null, now);
    expect(localStorage.getItem(NEW_TOILET_PENDING_KEY)).toBeNull();
  });
});

describe("reconcilePendingChanges", () => {
  it("keeps waiting changes, marks accepted ones and drops the ones left out", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    rememberPendingChange(ID, "edit", P2, ALICE, now);
    rememberPendingChange(ID, "remove", P3, ALICE, now);
    answer({ [P1]: "waiting", [P2]: "accepted" });

    expect(await reconcilePendingChanges(ALICE, { looIds: [ID], now })).toBe(1);
    expect(askedIds()).toEqual([[P1, P2, P3]]);
    expect(fetchMock.mock.calls[0]?.[0]).toMatch(/^\/api\/pending-changes\/status\?ids=/);
    // Only the waiting one is still waiting; the accepted one is shown once, then gone.
    expect(readPendingChanges(ID, ALICE, now).map((c) => c.pendingId)).toEqual([P1]);
    expect(takeAcceptedChanges(ID, ALICE, now)).toBe(1);
    expect(takeAcceptedChanges(ID, ALICE, now)).toBe(0);
    expect(stored()).toEqual([
      { kind: "edit", pendingId: P1, at: now.toISOString(), account: ALICE },
    ]);
  });

  it("leaves everything as it was when the request fails or the answer is not understood", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    const before = stored();
    for (const respond of [
      () => Promise.reject(new TypeError("offline")),
      () => Promise.resolve(jsonResponse(500, { message: "Internal Server Error" })),
      () => Promise.resolve(jsonResponse(200, { unexpected: true })),
    ]) {
      fetchMock.mockImplementation(respond);
      expect(await reconcilePendingChanges(ALICE, { looIds: [ID], now })).toBe(0);
      expect(stored()).toEqual(before);
    }
    expect(hasContributionsDot(ALICE)).toBe(false);
  });

  it("asks nothing for changes without an id, and keeps them", async () => {
    rememberPendingChange(ID, "edit", null, ALICE, now);
    expect(await reconcilePendingChanges(ALICE, { looIds: [ID], now })).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readPendingChanges(ID, ALICE, now)).toHaveLength(1);
  });

  it("asks only about this account's changes, and leaves another's alone", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    rememberPendingChange(ID, "edit", P2, BOB, now);
    answer({});
    await reconcilePendingChanges(ALICE, { looIds: [ID], now });
    expect(askedIds()).toEqual([[P1]]);
    expect(readPendingChanges(ID, ALICE, now)).toEqual([]);
    expect(readPendingChanges(ID, BOB, now).map((c) => c.pendingId)).toEqual([P2]);
  });

  it("asks about the oldest changes, at most the server's limit at a time", async () => {
    const ids = Array.from(
      { length: MAX_PENDING_STATUS_IDS + 2 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    // Stored newest first, across two toilets.
    ids.forEach((id, i) => {
      rememberPendingChange(i % 2 ? ID : OTHER, "edit", id, ALICE, later(-i * 1000));
    });
    answer({});
    await reconcilePendingChanges(ALICE, { now });
    expect(askedIds()[0]).toHaveLength(MAX_PENDING_STATUS_IDS);
    expect(new Set(askedIds()[0])).toEqual(new Set(ids.slice(2)));
    // The two newest were not asked about, so they stay.
    expect([
      ...readPendingChanges(ID, ALICE, now),
      ...readPendingChanges(OTHER, ALICE, now),
    ]).toEqual([
      expect.objectContaining({ pendingId: ids[1] }),
      expect.objectContaining({ pendingId: ids[0] }),
    ]);
  });

  it("drops an accepted new toilet, which has no page to say so on", async () => {
    rememberPendingChange(null, "add", P1, ALICE, now);
    answer({ [P1]: "accepted" });
    expect(await reconcilePendingChanges(ALICE, { now })).toBe(1);
    expect(stored(null)).toBeNull();
    expect(hasContributionsDot(ALICE)).toBe(true);
  });
});

describe("the Contributions dot", () => {
  it("shows once a change of this account's is accepted, and only for this account", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    answer({ [P1]: "accepted" });
    expect(await checkContributionsDot(ALICE, now)).toBe(true);
    expect(hasContributionsDot(ALICE)).toBe(true);
    expect(hasContributionsDot(BOB)).toBe(false);
    expect(await checkContributionsDot(BOB, now)).toBe(false);
    // The toilet still says so once.
    expect(takeAcceptedChanges(ID, ALICE, now)).toBe(1);
  });

  it("never shows for a change still waiting or left out of the answer", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    rememberPendingChange(ID, "edit", P2, ALICE, now);
    answer({ [P1]: "waiting" });
    expect(await checkContributionsDot(ALICE, now)).toBe(false);
    expect(readPendingChanges(ID, ALICE, now).map((c) => c.pendingId)).toEqual([P1]);
  });

  it("asks only when this account has changes waiting, and at most once an interval", async () => {
    expect(await checkContributionsDot(ALICE, now)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    rememberPendingChange(ID, "edit", P1, BOB, now);
    expect(await checkContributionsDot(ALICE, now)).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    rememberPendingChange(ID, "edit", P1, ALICE, now);
    answer({ [P1]: "waiting" });
    await checkContributionsDot(ALICE, now);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await checkContributionsDot(ALICE, later(PENDING_STATUS_CHECK_INTERVAL_MS - 1));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await checkContributionsDot(ALICE, later(PENDING_STATUS_CHECK_INTERVAL_MS));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("waits the interval after a failed request too", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    fetchMock.mockImplementation(async () => jsonResponse(503, {}));
    expect(await checkContributionsDot(ALICE, now)).toBe(false);
    await checkContributionsDot(ALICE, later(1000));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(readPendingChanges(ID, ALICE, now)).toHaveLength(1);
  });

  it("is cleared by opening the contributions page, and what it lists does not bring it back", async () => {
    rememberPendingChange(ID, "edit", P1, ALICE, now);
    answer({ [P1]: "accepted" });
    expect(await checkContributionsDot(ALICE, now)).toBe(true);

    rememberPendingChange(OTHER, "edit", P2, ALICE, now);
    answer({ [P2]: "accepted" });
    await clearContributionsDot(ALICE, later(1000));
    expect(hasContributionsDot(ALICE)).toBe(false);
    expect(await checkContributionsDot(ALICE, later(PENDING_STATUS_CHECK_INTERVAL_MS * 2))).toBe(
      false,
    );
    // Each toilet still says so once.
    expect(takeAcceptedChanges(OTHER, ALICE, now)).toBe(1);
    expect(localStorage.getItem(`${CONTRIBUTIONS_DOT_KEY_PREFIX}${BOB}`)).toBeNull();
  });

  it("is not set for a signed-out visitor's accepted change", async () => {
    rememberPendingChange(ID, "edit", P1, null, now);
    answer({ [P1]: "accepted" });
    expect(await reconcilePendingChanges(null, { looIds: [ID], now })).toBe(1);
    expect(localStorage.length).toBe(1);
  });
});
