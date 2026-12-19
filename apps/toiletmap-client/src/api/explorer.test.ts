import { describe, expect, it } from "vitest";
import { jsonResponse } from "../test/stubs.testutil";
import {
  DEFAULT_EXPLORER_QUERY,
  EXPLORER_MAX_PAGE,
  EXPLORER_SORTS,
  type ExplorerQuery,
  explorerHref,
  formatExplorerDate,
  formatShare,
  isFiltered,
  parseExplorerQuery,
  parseSearchResponse,
  parseStatistics,
  readExplorerResponse,
  searchApiPath,
  spokenShare,
  summariseAnswers,
  toExplorerLoo,
} from "./explorer";

const params = (search: string) => new URLSearchParams(search);
const query = (change: Partial<ExplorerQuery>): ExplorerQuery => ({
  ...DEFAULT_EXPLORER_QUERY,
  ...change,
});

/** A search result as the API returns it, private fields and all. */
const apiLoo = {
  id: "0123456789abcdef01234567",
  name: "Market Street",
  area: [{ name: "Leeds", type: "Metropolitan District" }],
  active: false,
  accessible: true,
  noPayment: true,
  babyChange: false,
  radar: null,
  allGender: true,
  updatedAt: "2026-11-30T10:00:00.000Z",
  verifiedAt: null,
  createdAt: "2020-01-01T00:00:00.000Z",
  notes: "Behind the market",
  removalReason: "Knocked down, said Jo from number 4",
  removalCategory: "permanently_closed",
  contributors: ["Jo Bloggs"],
  contributorsCount: 3,
  openingTimes: null,
  location: { lat: 53.8, lng: -1.5 },
  reports: [],
};

describe("parseExplorerQuery", () => {
  it("is the default for an empty URL", () => {
    expect(parseExplorerQuery(params(""))).toEqual(DEFAULT_EXPLORER_QUERY);
  });

  it("reads every filter", () => {
    expect(
      parseExplorerQuery(
        params(
          "q=%20market%20%20street%20&area=Leeds&status=removed&feature=radar&feature=accessible&sort=name&page=3",
        ),
      ),
    ).toEqual({
      q: "market street",
      area: "Leeds",
      status: "removed",
      // Always in the explorer's own order.
      features: ["accessible", "radar"],
      sort: "name",
      page: 3,
    });
  });

  it("drops anything unknown or out of range", () => {
    expect(
      parseExplorerQuery(params("status=gone&feature=jacuzzi&sort=random&page=0&q=&area=%20%20")),
    ).toEqual(DEFAULT_EXPLORER_QUERY);
    expect(parseExplorerQuery(params("page=2.5")).page).toBe(1);
    expect(parseExplorerQuery(params(`page=${EXPLORER_MAX_PAGE + 1}`)).page).toBe(1);
    expect(parseExplorerQuery(params(`page=${EXPLORER_MAX_PAGE}`)).page).toBe(EXPLORER_MAX_PAGE);
  });

  it("keeps searches within the API's 200 characters", () => {
    expect(parseExplorerQuery(params(`q=${"a".repeat(500)}`)).q).toHaveLength(200);
  });

  it("counts the 200 in UTF-16 units, as the API does, and never splits an emoji", () => {
    const emoji = "\u{1F6BD}"; // two UTF-16 units
    const q = parseExplorerQuery(params(`q=${encodeURIComponent(emoji.repeat(150))}`)).q;
    expect(q).toBe(emoji.repeat(100));
    const odd = parseExplorerQuery(params(`q=${encodeURIComponent(`a${emoji.repeat(150)}`)}`)).q;
    // 199 units: "a" and 99 whole emoji.
    expect(odd).toBe(`a${emoji.repeat(99)}`);
  });
});

describe("explorerHref", () => {
  it("leaves defaults out", () => {
    expect(explorerHref(DEFAULT_EXPLORER_QUERY)).toBe("/explorer");
    expect(explorerHref(DEFAULT_EXPLORER_QUERY, "#toilets")).toBe("/explorer#toilets");
  });

  it("round-trips through parseExplorerQuery", () => {
    const original = query({
      q: "café & bar",
      area: "City of London",
      status: "all",
      features: ["free", "baby-change"],
      sort: "checked",
      page: 4,
    });
    const href = explorerHref(original);
    expect(href).toBe(
      "/explorer?q=caf%C3%A9+%26+bar&area=City+of+London&status=all&feature=free&feature=baby-change&sort=checked&page=4",
    );
    expect(parseExplorerQuery(new URL(href, "https://x.test").searchParams)).toEqual(original);
  });
});

describe("isFiltered", () => {
  it("ignores the order and the page", () => {
    expect(isFiltered(query({ sort: "name", page: 3 }))).toBe(false);
    expect(isFiltered(query({ q: "x" }))).toBe(true);
    expect(isFiltered(query({ status: "removed" }))).toBe(true);
    expect(isFiltered(query({ features: ["radar"] }))).toBe(true);
  });
});

describe("searchApiPath", () => {
  it("asks for active toilets, newest updates first, 25 a page, by default", () => {
    expect(searchApiPath(DEFAULT_EXPLORER_QUERY)).toBe(
      "/api/loos/search?active=true&sort=updated-desc&limit=25&page=1",
    );
  });

  it("maps every filter onto the API's parameters", () => {
    const path = searchApiPath(
      query({
        q: "station",
        area: "Leeds",
        status: "removed",
        features: ["accessible", "free", "baby-change", "radar", "all-gender"],
        sort: "added",
        page: 2,
      }),
    );
    expect(Object.fromEntries(new URL(path, "https://x.test").searchParams)).toEqual({
      search: "station",
      area: "Leeds",
      active: "false",
      accessible: "true",
      noPayment: "true",
      babyChange: "true",
      radar: "true",
      allGender: "true",
      sort: "created-desc",
      limit: "25",
      page: "2",
    });
  });

  it("leaves `active` out for all statuses", () => {
    expect(searchApiPath(query({ status: "all" }))).not.toContain("active=");
  });
});

describe("toExplorerLoo", () => {
  it("keeps only the public fields the list shows", () => {
    const loo = toExplorerLoo(apiLoo);
    expect(loo).toEqual({
      id: apiLoo.id,
      name: "Market Street",
      areaName: "Leeds",
      active: false,
      accessible: true,
      noPayment: true,
      babyChange: false,
      radar: false,
      allGender: true,
      updatedAt: "2026-11-30T10:00:00.000Z",
      verifiedAt: null,
    });
    const text = JSON.stringify(loo);
    expect(text).not.toContain("Jo");
    expect(text).not.toContain("removal");
    expect(text).not.toContain("contributor");
    expect(text).not.toContain("Behind the market");
  });

  it("refuses anything without an id", () => {
    expect(toExplorerLoo(null)).toBeNull();
    expect(toExplorerLoo({ name: "x" })).toBeNull();
    expect(toExplorerLoo("x")).toBeNull();
  });

  it("treats a blank name or no area as missing", () => {
    expect(toExplorerLoo({ id: "a", name: "  ", area: [] })).toMatchObject({
      name: null,
      areaName: null,
    });
  });
});

describe("parseSearchResponse", () => {
  it("reads the list, the total and the page", () => {
    expect(parseSearchResponse({ data: [apiLoo, null], total: 51, page: 2, pageSize: 25 })).toEqual(
      { loos: [toExplorerLoo(apiLoo)], total: 51, page: 2 },
    );
  });

  it("is null for anything else", () => {
    expect(parseSearchResponse({ message: "nope" })).toBeNull();
    expect(parseSearchResponse(null)).toBeNull();
  });
});

describe("parseStatistics", () => {
  const counts = {
    active: 10,
    removed: 2,
    accessible: 5,
    noPayment: 7,
    babyChange: 3,
    radar: 1,
    allGender: 2,
    verifiedRecently: 4,
  };

  it("keeps counts and named areas, A to Z", () => {
    const parsed = parseStatistics({
      generatedAt: "2026-12-01T00:00:00.000Z",
      verifiedWindowDays: 365,
      totals: { ...counts, secret: "x" },
      areas: [
        { name: "York", type: "Unitary", ...counts },
        { name: null, ...counts },
        { name: "Bath", ...counts, contributors: ["Jo"] },
      ],
      unassigned: counts,
    });
    expect(parsed?.areas.map((area) => area.name)).toEqual(["Bath", "York"]);
    expect(parsed?.areas[0]).toEqual({ name: "Bath", ...counts, answered: null });
    expect(parsed?.totals).toEqual(counts);
    expect(JSON.stringify(parsed)).not.toContain("Jo");
    expect(JSON.stringify(parsed)).not.toContain("secret");
  });

  it("turns broken counts into zero", () => {
    const parsed = parseStatistics({ totals: { active: "12", removed: -1 }, areas: [] });
    expect(parsed?.totals.active).toBe(0);
    expect(parsed?.totals.removed).toBe(0);
    expect(parsed?.verifiedWindowDays).toBe(365);
  });

  it("is null for anything else", () => {
    expect(parseStatistics({ totals: counts })).toBeNull();
  });

  const featureAnswers = {
    accessible: { yes: 5, no: 3, unknown: 2 },
    noPayment: { yes: 7, no: 0, unknown: 3 },
    babyChange: { yes: 3, no: 3, unknown: 4 },
    radar: { yes: 1, no: 1, unknown: 8 },
    allGender: { yes: 2, no: 6, unknown: 2 },
  };

  it("keeps only each area's answered count for the table's features", () => {
    const parsed = parseStatistics({
      totals: counts,
      areas: [
        { name: "Bath", ...counts, featureAnswers },
        { name: "York", ...counts, featureAnswers: { ...featureAnswers, radar: null } },
      ],
    });
    expect(parsed?.areas[0].answered).toEqual({ accessible: 8, noPayment: 7, babyChange: 6 });
    // Broken answers: as for an older response.
    expect(parsed?.areas[1].answered).toBeNull();
  });

  it("keeps each feature's yes, no and unknown counts", () => {
    const parsed = parseStatistics({
      totals: counts,
      featureAnswers: { ...featureAnswers, secret: { yes: 1, no: 1, unknown: 1 } },
      areas: [],
    });
    expect(parsed?.featureAnswers).toEqual(featureAnswers);
  });

  it("has no answers for an older response, or a broken one", () => {
    expect(parseStatistics({ totals: counts, areas: [] })?.featureAnswers).toBeNull();
    for (const broken of [
      { ...featureAnswers, radar: undefined },
      { ...featureAnswers, radar: { yes: 1, no: "1", unknown: 8 } },
      { ...featureAnswers, radar: { yes: -1, no: 1, unknown: 8 } },
      "answers",
    ]) {
      expect(
        parseStatistics({ totals: counts, featureAnswers: broken, areas: [] })?.featureAnswers,
      ).toBeNull();
    }
  });
});

describe("summariseAnswers", () => {
  it("gives yes of the answered toilets, with a bar as wide as that share", () => {
    const summary = summariseAnswers({ yes: 1896, no: 2268, unknown: 12012 });
    expect(summary).toMatchObject({
      answered: 4164,
      total: 16176,
      share: "46%",
      coverage: "26%",
      lowCoverage: true,
    });
    expect(summary.yesWidth).toBeCloseTo((1896 / 4164) * 100);
    expect(Math.round(summary.yesWidth)).toBe(46);
  });

  it("calls coverage low only under half", () => {
    expect(summariseAnswers({ yes: 30, no: 20, unknown: 50 }).lowCoverage).toBe(false);
    expect(summariseAnswers({ yes: 30, no: 19, unknown: 51 }).lowCoverage).toBe(true);
  });

  it("gives a share and a bar however few the answers", () => {
    expect(summariseAnswers({ yes: 1, no: 0, unknown: 50 })).toEqual({
      answered: 1,
      total: 51,
      share: "100%",
      yesWidth: 100,
      coverage: "2%",
      lowCoverage: true,
    });
    expect(summariseAnswers({ yes: 0, no: 1, unknown: 0 })).toMatchObject({
      share: "0%",
      yesWidth: 0,
    });
    const small = summariseAnswers({ yes: 9, no: 20, unknown: 340 });
    expect(small).toMatchObject({ answered: 29, share: "31%", coverage: "8%" });
    expect(small.yesWidth).toBeCloseTo((9 / 29) * 100);
  });

  it("writes extreme shares as figures", () => {
    expect(summariseAnswers({ yes: 1, no: 999, unknown: 0 }).share).toBe("<1%");
    expect(summariseAnswers({ yes: 999, no: 1, unknown: 0 }).share).toBe(">99%");
    expect(summariseAnswers({ yes: 9, no: 2, unknown: 11989 }).coverage).toBe("<1%");
  });

  it("never divides by zero", () => {
    expect(summariseAnswers({ yes: 0, no: 0, unknown: 9 })).toEqual({
      answered: 0,
      total: 9,
      share: null,
      yesWidth: 0,
      coverage: "0%",
      lowCoverage: true,
    });
    expect(summariseAnswers({ yes: 0, no: 0, unknown: 0 })).toMatchObject({
      share: null,
      coverage: "–",
      lowCoverage: false,
    });
  });
});

describe("list orders", () => {
  it("say Verified, under the URL values old links use", () => {
    expect(EXPLORER_SORTS.checked.label).toBe("Recently verified");
    expect(EXPLORER_SORTS["checked-oldest"].label).toBe("Verified longest ago");
    expect(parseExplorerQuery(params("sort=checked-oldest")).sort).toBe("checked-oldest");
  });
});

describe("readExplorerResponse", () => {
  it("tells a rate limit from other failures", async () => {
    expect(await readExplorerResponse(jsonResponse(429, {}), parseSearchResponse)).toEqual({
      kind: "rateLimited",
    });
    expect(await readExplorerResponse(jsonResponse(502, {}), parseSearchResponse)).toEqual({
      kind: "error",
    });
    expect(await readExplorerResponse(jsonResponse(200, { nope: 1 }), parseSearchResponse)).toEqual(
      {
        kind: "error",
      },
    );
    expect(
      await readExplorerResponse(new Response("<html>", { status: 200 }), parseSearchResponse),
    ).toEqual({ kind: "error" });
  });
});

describe("formatting", () => {
  it("formats shares without misleading 0% or 100%", () => {
    expect(formatShare(5, 10)).toBe("50%");
    expect(formatShare(1, 1000)).toBe("<1%");
    expect(formatShare(999, 1000)).toBe(">99%");
    expect(formatShare(0, 10)).toBe("0%");
    expect(formatShare(10, 10)).toBe("100%");
    expect(formatShare(0, 0)).toBe("–");
  });

  it("says <1% and >99% in words for screen readers", () => {
    expect(spokenShare("<1%")).toBe("less than 1%");
    expect(spokenShare(">99%")).toBe("more than 99%");
    expect(spokenShare("42%")).toBe("42%");
  });

  it("formats dates in UK time", () => {
    expect(formatExplorerDate("2026-06-30T23:30:00.000Z")).toBe("1 Jul 2026");
    expect(formatExplorerDate(null)).toBeNull();
    expect(formatExplorerDate("not a date")).toBeNull();
  });
});
