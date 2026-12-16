import { decodeGeohash } from "@toiletmap/api-contract/geohash";
import { describe, expect, it } from "vitest";
import type { LooDetail } from "../../api/loos";
import { BASIC_FAILED_MESSAGE, BASIC_OFFLINE_MESSAGE } from "./messages";
import {
  basicToilet,
  consumeSavedParam,
  detailsNotice,
  detailsOutcome,
  freshnessNotice,
  historyOpFor,
  idFromPath,
  isBasicToilet,
  isGoneFromMap,
  looPath,
  type Selection,
  selectionNeedsRefresh,
  selectionOf,
  unconfirmedFrom,
} from "./selection";

type Row = [string, string, number];
const A: Row = ["aaa", "gcpvj0", 1];
const B: Row = ["bbb", "gcpvj1", 2];

const loo = (overrides: Partial<LooDetail> = {}): LooDetail =>
  ({
    id: "aaa",
    name: "A",
    location: null,
    updatedAt: null,
    active: true,
    ...overrides,
  }) as LooDetail;

describe("looPath / idFromPath", () => {
  it("round-trips a toilet id", () => {
    expect(looPath("aaa")).toBe("/loos/aaa");
    expect(idFromPath(looPath("aaa"))).toBe("aaa");
    expect(looPath(null)).toBe("/");
  });

  it("encodes and decodes unusual ids", () => {
    expect(looPath("a b")).toBe("/loos/a%20b");
    expect(idFromPath("/loos/a%20b")).toBe("a b");
  });

  it("accepts a trailing slash", () => {
    expect(idFromPath("/loos/aaa/")).toBe("aaa");
  });

  it("returns null for the root and for non-detail pages", () => {
    expect(idFromPath("/")).toBeNull();
    expect(idFromPath("/loos/add")).toBeNull();
    expect(idFromPath("/loos/aaa/edit")).toBeNull();
    expect(idFromPath("/about")).toBeNull();
    expect(idFromPath("/loos/%E0%A4%A")).toBeNull(); // malformed escape
  });
});

describe("historyOpFor", () => {
  it("pushes when opening the panel from no selection", () => {
    expect(historyOpFor(null, "aaa", "/")).toEqual({ kind: "push", url: "/loos/aaa" });
  });

  it("replaces when switching between toilets", () => {
    expect(historyOpFor("aaa", "bbb", "/loos/aaa")).toEqual({
      kind: "replace",
      url: "/loos/bbb",
    });
  });

  it("replaces when closing the panel", () => {
    expect(historyOpFor("aaa", null, "/loos/aaa")).toEqual({ kind: "replace", url: "/" });
  });

  it("does nothing when the address bar already matches (initial load, Back/Forward)", () => {
    expect(historyOpFor(null, "aaa", "/loos/aaa")).toBeNull();
    expect(historyOpFor("aaa", null, "/")).toBeNull();
    expect(historyOpFor("bbb", "aaa", "/loos/aaa")).toBeNull();
  });

  it("does nothing when a refresh keeps the same selection", () => {
    expect(historyOpFor("aaa", "aaa", "/loos/aaa")).toBeNull();
  });

  it("replaces when the address bar names a toilet whose panel never opened", () => {
    // A marker tapped while the initial /loos/aaa was still loading.
    expect(historyOpFor(null, "bbb", "/loos/aaa")).toEqual({ kind: "replace", url: "/loos/bbb" });
  });
});

describe("consumeSavedParam", () => {
  it("detects saved=1 and strips it, keeping other params and the hash", () => {
    expect(consumeSavedParam("https://x.test/loos/aaa?saved=1")).toEqual({
      saved: true,
      added: false,
      cleanUrl: "/loos/aaa",
    });
    expect(consumeSavedParam("https://x.test/loos/aaa?a=1&saved=1#h")).toEqual({
      saved: true,
      added: false,
      cleanUrl: "/loos/aaa?a=1#h",
    });
  });

  it("tells a new toilet (saved=added) from an edit", () => {
    expect(consumeSavedParam("https://x.test/loos/aaa?saved=added")).toEqual({
      saved: true,
      added: true,
      cleanUrl: "/loos/aaa",
    });
  });

  it("strips a saved param with another value without showing the banner", () => {
    expect(consumeSavedParam("https://x.test/loos/aaa?saved=0")).toEqual({
      saved: false,
      added: false,
      cleanUrl: "/loos/aaa",
    });
  });

  it("leaves URLs without the param alone", () => {
    expect(consumeSavedParam("https://x.test/loos/aaa?a=1")).toEqual({
      saved: false,
      added: false,
      cleanUrl: null,
    });
  });
});

describe("selectionNeedsRefresh", () => {
  it("is false with no selection or no data change", () => {
    const data = [A, B];
    expect(selectionNeedsRefresh(null, [A], [A, B])).toBe(false);
    expect(selectionNeedsRefresh("aaa", data, data)).toBe(false);
  });

  it("is false for the first load of map data", () => {
    expect(selectionNeedsRefresh("aaa", [], [A, B])).toBe(false);
  });

  it("revalidates on any data change when no change set is known", () => {
    // B changed, A identical: a name-only edit to A wouldn't change its row, so still revalidate.
    expect(selectionNeedsRefresh("aaa", [A, B], [A, ["bbb", "gcpvj1", 3]])).toBe(true);
    expect(selectionNeedsRefresh("aaa", [A, B], [B])).toBe(true);
  });

  it("uses the change set when one is given", () => {
    const data = [A, B];
    // Same rows (a name-only edit re-delivered by /updates): the change set still counts.
    expect(selectionNeedsRefresh("aaa", data, data, { upserted: ["aaa"], deleted: [] })).toBe(true);
    expect(selectionNeedsRefresh("aaa", data, data, { upserted: ["bbb"], deleted: [] })).toBe(
      false,
    );
    const next = [A, ["bbb", "gcpvj1", 3] as Row];
    expect(selectionNeedsRefresh("aaa", [A, B], next, { upserted: ["bbb"], deleted: [] })).toBe(
      false,
    );
    expect(selectionNeedsRefresh("aaa", [A, B], [B], { upserted: [], deleted: ["aaa"] })).toBe(
      true,
    );
  });
});

describe("isGoneFromMap", () => {
  it("is true when deleted or missing from the latest data", () => {
    expect(isGoneFromMap("aaa", [A, B], { upserted: [], deleted: ["aaa"] })).toBe(true);
    expect(isGoneFromMap("aaa", [B])).toBe(true);
  });

  it("is false when still on the map, or when there is no data to judge by", () => {
    expect(isGoneFromMap("aaa", [A, B])).toBe(false);
    expect(isGoneFromMap("aaa", [])).toBe(false);
  });
});

describe("detailsOutcome", () => {
  const found = (detail: LooDetail) => ({ loo: detail, fresh: true });
  const notFound = { loo: null, fresh: true };
  const failed = { loo: null, fresh: false };
  /** The panel showing toilet aaa's details (as the server confirmed them, unless given). */
  const showing = (overrides: Partial<Selection> = {}): Selection => ({
    toilet: loo(),
    unconfirmed: null,
    removed: false,
    ...overrides,
  });

  describe("with nothing on screen (a /loos/{id} link, Back/Forward)", () => {
    it("shows the loaded toilet", () => {
      const detail = loo();
      expect(detailsOutcome(found(detail), null)).toEqual({
        kind: "show",
        selection: { toilet: detail, unconfirmed: null, removed: false },
      });
    });

    it("shows a copy saved on the device when the request failed, saying when it was saved", () => {
      const detail = loo();
      expect(detailsOutcome({ loo: detail, fresh: false, savedAt: 5 }, null)).toEqual({
        kind: "show",
        selection: { toilet: detail, unconfirmed: { savedAt: 5 }, removed: false },
      });
    });

    it("shows an inactive toilet as removed", () => {
      const detail = loo({ active: false });
      expect(detailsOutcome(found(detail), null)).toEqual({
        kind: "show",
        selection: { toilet: detail, unconfirmed: null, removed: true },
      });
    });

    it("is not found when the server says there is no such toilet", () => {
      expect(detailsOutcome(notFound, null)).toEqual({ kind: "notFound" });
    });

    it("has failed when the request failed with no copy: the toilet may well be there", () => {
      expect(detailsOutcome(failed, null)).toEqual({ kind: "failed" });
    });
  });

  describe("with the toilet's basic panel on screen", () => {
    const basic = selectionOf(basicToilet(A));

    it("shows the details in its place, or a saved copy", () => {
      const detail = loo();
      expect(detailsOutcome(found(detail), basic)).toEqual({
        kind: "show",
        selection: { toilet: detail, unconfirmed: null, removed: false },
      });
      expect(detailsOutcome({ loo: detail, fresh: false, savedAt: 5 }, basic)).toEqual({
        kind: "show",
        selection: { toilet: detail, unconfirmed: { savedAt: 5 }, removed: false },
      });
    });

    it("is not found on a 404", () => {
      expect(detailsOutcome(notFound, basic)).toEqual({ kind: "notFound" });
    });

    it("keeps the basic panel when the request failed again", () => {
      expect(detailsOutcome(failed, basic)).toEqual({ kind: "keep", selection: basic });
    });
  });

  describe("with the toilet's details on screen", () => {
    it("updates the panel with a fresh active record", () => {
      const fresh = loo({ name: "Renamed" });
      expect(detailsOutcome(found(fresh), showing(), false)).toEqual({
        kind: "show",
        selection: { toilet: fresh, unconfirmed: null, removed: false },
      });
      // Confirmed now: no longer a copy the server hadn't confirmed.
      expect(detailsOutcome(found(fresh), showing({ unconfirmed: { savedAt: 5 } }))).toEqual({
        kind: "show",
        selection: { toilet: fresh, unconfirmed: null, removed: false },
      });
    });

    it("shows the removed state for a fresh inactive record, with that record", () => {
      const removed = loo({ active: false, removalReason: "Demolished" });
      expect(detailsOutcome(found(removed), showing(), false)).toEqual({
        kind: "removed",
        selection: { toilet: removed, unconfirmed: null, removed: true },
      });
    });

    it("shows the removed state for a 404", () => {
      const shown = showing();
      const removed = { kind: "removed", selection: { ...shown, removed: true } };
      expect(detailsOutcome(notFound, shown, true)).toEqual(removed);
      expect(detailsOutcome(notFound, shown, false)).toEqual(removed);
    });

    it("a failed fetch's stale cached copy doesn't hide that the toilet left the map", () => {
      const shown = showing();
      const removed = {
        kind: "removed",
        selection: { ...shown, unconfirmed: { savedAt: null }, removed: true },
      };
      expect(detailsOutcome({ loo: loo(), fresh: false }, shown, true)).toEqual(removed);
      expect(detailsOutcome(failed, shown, true)).toEqual(removed);
      // A removed record the failed fetch fell back to is shown, for its removal reason.
      const removedCopy = loo({ active: false });
      expect(detailsOutcome({ loo: removedCopy, fresh: false }, shown, true)).toEqual({
        kind: "removed",
        selection: { toilet: removedCopy, unconfirmed: { savedAt: null }, removed: true },
      });
    });

    it("keeps the panel when the fetch failed but the toilet is still on the map", () => {
      const shown = showing();
      const unchecked = { kind: "keep", selection: { ...shown, unconfirmed: { savedAt: null } } };
      expect(detailsOutcome({ loo: loo({ name: "Stale" }), fresh: false }, shown, false)).toEqual(
        unchecked,
      );
      expect(detailsOutcome(failed, shown, false)).toEqual(unchecked);
      // Already saying where its copy came from: it still does.
      const saved = showing({ unconfirmed: { savedAt: 5 } });
      expect(detailsOutcome(failed, saved)).toEqual({ kind: "keep", selection: saved });
    });
  });
});

describe("freshnessNotice", () => {
  it("shows nothing while fresh or loading", () => {
    expect(freshnessNotice("ok", Date.now())).toBeNull();
    expect(freshnessNotice("ok", null)).toBeNull();
  });

  it("shows the offline notice", () => {
    expect(freshnessNotice("offline", Date.now())).toBe("Offline — showing saved data");
  });

  it("shows the time of the last good sync when stale", () => {
    const at = new Date(2026, 10, 17, 9, 5).getTime();
    expect(freshnessNotice("stale", at)).toBe("Couldn't refresh — showing data from 09:05");
  });

  it("falls back when the last sync time is unknown or invalid", () => {
    expect(freshnessNotice("stale", null)).toBe("Couldn't refresh — showing saved data");
    expect(freshnessNotice("stale", Number.NaN)).toBe("Couldn't refresh — showing saved data");
  });

  it("says the toilets couldn't be loaded when there is nothing on the map to fall back on", () => {
    expect(freshnessNotice("stale", null, false)).toBe("Couldn't load toilets");
    expect(freshnessNotice("offline", null, false)).toBe(
      "You're offline — toilets couldn't be loaded",
    );
    // Still loading, or loaded and empty: nothing went wrong.
    expect(freshnessNotice("ok", null, false)).toBeNull();
  });
});

describe("basicToilet", () => {
  it("takes the id, the marker's position and the filter mask from a map row", () => {
    const basic = basicToilet(["aaa", "gcpvj0", 0b101001]);
    expect(basic).toMatchObject({ kind: "basic", id: "aaa", filterMask: 0b101001 });
    const { latitude, longitude } = decodeGeohash("gcpvj0");
    expect(basic.location).toEqual({ lat: latitude, lng: longitude });
    expect(isBasicToilet(basic)).toBe(true);
    expect(isBasicToilet(loo())).toBe(false);
  });
});

describe("unconfirmedFrom", () => {
  it("is null for a server answer, else says whether the copy was saved and when", () => {
    expect(unconfirmedFrom({ loo: loo(), fresh: true })).toBeNull();
    expect(unconfirmedFrom({ loo: loo(), fresh: false })).toEqual({ savedAt: null });
    expect(unconfirmedFrom({ loo: loo(), fresh: false, savedAt: 7 })).toEqual({ savedAt: 7 });
  });
});

describe("detailsNotice", () => {
  // 3 December 2026, 23:30 UTC: still the 3rd in London (GMT).
  const SAVED_AT = Date.UTC(2026, 11, 3, 23, 30);

  it("says nothing for details the server confirmed", () => {
    expect(detailsNotice(loo(), null, false)).toBeNull();
    expect(detailsNotice(loo(), null, true)).toBeNull();
  });

  it("dates a saved copy by the day in the UK, wherever the device's clock is set", () => {
    // 00:30 on 4 June in London (BST) is still 3 June in UTC.
    expect(detailsNotice(loo(), { savedAt: Date.UTC(2026, 5, 3, 23, 30) }, true)).toBe(
      "Offline — showing details saved on 4 June 2026",
    );
  });

  it("dates a copy saved on an earlier visit", () => {
    expect(detailsNotice(loo(), { savedAt: SAVED_AT }, true)).toBe(
      "Offline — showing details saved on 3 December 2026",
    );
    expect(detailsNotice(loo(), { savedAt: SAVED_AT }, false)).toBe(
      "Couldn't refresh — showing details saved on 3 December 2026",
    );
    expect(detailsNotice(loo(), { savedAt: Number.NaN }, true)).toBe(
      "Offline — showing saved details",
    );
  });

  it("says when the copy from earlier in this visit couldn't be checked", () => {
    expect(detailsNotice(loo(), { savedAt: null }, true)).toBe(
      "Offline — showing details loaded earlier",
    );
    expect(detailsNotice(loo(), { savedAt: null }, false)).toBe(
      "Couldn't refresh — showing details loaded earlier",
    );
  });

  it("says why a basic panel has no details", () => {
    const basic = basicToilet(["aaa", "gcpvj0", 0]);
    expect(detailsNotice(basic, null, true)).toBe(BASIC_OFFLINE_MESSAGE);
    expect(detailsNotice(basic, null, false)).toBe(BASIC_FAILED_MESSAGE);
  });
});
