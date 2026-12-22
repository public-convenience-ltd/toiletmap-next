import { randomBytes } from "node:crypto";
import {
  type StatisticsResponse,
  StatisticsResponseSchema,
  type ToiletCounts,
} from "@toiletmap/api-contract";
import { afterEach, describe, expect, it } from "vitest";
import { getTestContext } from "./setup";
import { createFixtureFactory } from "./utils/fixtures";
import type { SearchBody } from "./utils/response-types";
import { callApi, readContract, readJson } from "./utils/test-client";

/**
 * The public endpoints behind the website's explorer page (/explorer): the statistics
 * overview and the toilet list (search). Both are anonymous and must carry only public
 * data: no contributors, no removal reasons.
 */
const fixtures = createFixtureFactory();

const COUNT_KEYS: Array<keyof ToiletCounts> = [
  "active",
  "removed",
  "accessible",
  "noPayment",
  "babyChange",
  "radar",
  "allGender",
  "verifiedRecently",
];

/** Areas made by these tests, removed (with their toilets) after each one. */
const createdAreas: string[] = [];

/** A square area around (lat, lng), far from every other fixture. */
async function createArea(name: string, lat: number, lng: number): Promise<string> {
  const { prisma } = getTestContext();
  const id = randomBytes(12).toString("hex");
  const polygon = `POLYGON((${lng - 0.1} ${lat - 0.1}, ${lng + 0.1} ${lat - 0.1}, ${lng + 0.1} ${lat + 0.1}, ${lng - 0.1} ${lat + 0.1}, ${lng - 0.1} ${lat - 0.1}))`;
  await prisma.$executeRaw`
    INSERT INTO areas (id, name, type, priority, dataset_id, version, geometry)
    VALUES (${id}, ${name}, 'borough', 1, 1, 1, ST_GeogFromText(${polygon}))
  `;
  createdAreas.push(id);
  return id;
}

afterEach(async () => {
  const { prisma } = getTestContext();
  const ids = createdAreas.splice(0);
  if (ids.length === 0) return;
  await prisma.toilets.deleteMany({ where: { area_id: { in: ids } } });
  await prisma.areas.deleteMany({ where: { id: { in: ids } } });
});

/** The edge-cache key of the statistics (src/middleware/cache.ts, normalisedCacheKey). */
const STATISTICS_CACHE_KEY = "https://integration.test/__cache/loos/statistics";

/** Fresh statistics: drops the cached copy first, as each test changes the data. */
const getStatistics = async () => {
  await (caches as unknown as { default: Cache }).default.delete(STATISTICS_CACHE_KEY);
  const response = await callApi("/api/loos/statistics");
  expect(response.status).toBe(200);
  return {
    response,
    body: await readContract(response, StatisticsResponseSchema),
  };
};

describe("GET /api/loos/statistics", () => {
  it("counts the whole dataset and each area, active features only", async () => {
    const { prisma } = getTestContext();
    const before = (await getStatistics()).body;

    const name = `Explorer area ${randomBytes(4).toString("hex")}`;
    await createArea(name, 1.5, -31.5);
    const at = (offset: number) => ({ lat: 1.5 + offset * 0.001, lng: -31.5 });
    const checked = await fixtures.loos.create({
      location: at(1),
      accessible: true,
      noPayment: true,
      babyChange: true,
      radar: true,
      allGender: true,
    });
    await prisma.toilets.update({ where: { id: checked.id }, data: { verified_at: new Date() } });
    const old = await fixtures.loos.create({ location: at(2), accessible: false });
    await prisma.toilets.update({
      where: { id: old.id },
      data: { verified_at: new Date("2000-01-01T00:00:00Z") },
    });
    // Removed toilets count as removed, and in no feature.
    await fixtures.loos.create({
      location: at(3),
      active: false,
      accessible: true,
      noPayment: true,
      radar: true,
    });

    const { response, body } = await getStatistics();
    expect(response.headers.get("cache-control")).toBe("public, max-age=600");
    expect(body.verifiedWindowDays).toBe(365);
    expect(Number.isNaN(Date.parse(body.generatedAt))).toBe(false);

    const area = body.areas.find((entry) => entry.name === name);
    expect(area).toEqual({
      name,
      type: "borough",
      active: 2,
      removed: 1,
      accessible: 1,
      noPayment: 1,
      babyChange: 1,
      radar: 1,
      allGender: 1,
      verifiedRecently: 1,
      // `checked` says yes to everything, `old` no to accessible and nothing else; the
      // removed toilet is in none of them.
      featureAnswers: {
        accessible: { yes: 1, no: 1, unknown: 0 },
        noPayment: { yes: 1, no: 0, unknown: 1 },
        babyChange: { yes: 1, no: 0, unknown: 1 },
        radar: { yes: 1, no: 0, unknown: 1 },
        allGender: { yes: 1, no: 0, unknown: 1 },
      },
    });

    const grew = Object.fromEntries(
      COUNT_KEYS.map((key) => [key, body.totals[key] - before.totals[key]]),
    );
    expect(grew).toEqual({
      active: 2,
      removed: 1,
      accessible: 1,
      noPayment: 1,
      babyChange: 1,
      radar: 1,
      allGender: 1,
      verifiedRecently: 1,
    });

    // Answers: `checked` says yes to everything, `old` no to accessible and nothing else;
    // the removed toilet is in none of them.
    const answersGrew = Object.fromEntries(
      Object.entries(body.featureAnswers).map(([key, value]) => {
        const was = before.featureAnswers[key as keyof typeof before.featureAnswers];
        return [
          key,
          { yes: value.yes - was.yes, no: value.no - was.no, unknown: value.unknown - was.unknown },
        ];
      }),
    );
    expect(answersGrew).toEqual({
      accessible: { yes: 1, no: 1, unknown: 0 },
      noPayment: { yes: 1, no: 0, unknown: 1 },
      babyChange: { yes: 1, no: 0, unknown: 1 },
      radar: { yes: 1, no: 0, unknown: 1 },
      allGender: { yes: 1, no: 0, unknown: 1 },
    });
    for (const [key, value] of Object.entries(body.featureAnswers)) {
      // Yes is the feature's existing count, and the three answers cover every active toilet.
      expect(value.yes, key).toBe(body.totals[key as keyof ToiletCounts]);
      expect(value.yes + value.no + value.unknown, key).toBe(body.totals.active);
    }

    // Every toilet is in exactly one area or unassigned.
    for (const key of COUNT_KEYS) {
      const inAreas = body.areas.reduce((sum, entry) => sum + entry[key], 0);
      expect(inAreas + body.unassigned[key], key).toBe(body.totals[key]);
    }

    // Each area's and unassigned's answers: yes is its feature count, the three its active
    // toilets; and with the areas, unassigned makes up the totals' answers.
    for (const group of [...body.areas, body.unassigned]) {
      for (const [key, value] of Object.entries(group.featureAnswers)) {
        expect(value.yes, key).toBe(group[key as keyof ToiletCounts]);
        expect(value.yes + value.no + value.unknown, key).toBe(group.active);
      }
    }
    for (const [key, value] of Object.entries(body.featureAnswers)) {
      const feature = key as keyof typeof body.featureAnswers;
      for (const answer of ["yes", "no", "unknown"] as const) {
        const inAreas = body.areas.reduce(
          (sum, entry) => sum + entry.featureAnswers[feature][answer],
          0,
        );
        expect(inAreas + body.unassigned.featureAnswers[feature][answer], `${key} ${answer}`).toBe(
          value[answer],
        );
      }
    }
  });

  it("lists areas without toilets, with zero counts", async () => {
    const name = `Empty explorer area ${randomBytes(4).toString("hex")}`;
    await createArea(name, 2.5, -32.5);
    const { body } = await getStatistics();
    const area = body.areas.find((entry) => entry.name === name);
    expect(area).toMatchObject({ active: 0, removed: 0, accessible: 0, verifiedRecently: 0 });
    for (const value of Object.values(area?.featureAnswers ?? {})) {
      expect(value).toEqual({ yes: 0, no: 0, unknown: 0 });
    }
    expect(Object.keys(area?.featureAnswers ?? {})).toHaveLength(5);
  });

  it("carries only aggregate counts", async () => {
    const contributor = `explorer-contributor-${randomBytes(4).toString("hex")}`;
    const reason = `explorer-removal-reason-${randomBytes(4).toString("hex")}`;
    await createArea(`Private explorer area ${randomBytes(4).toString("hex")}`, 3.5, -33.5);
    await fixtures.loos.create({
      location: { lat: 3.5, lng: -33.5 },
      active: false,
      removalReason: reason,
      contributor,
    });

    const response = await callApi("/api/loos/statistics");
    const text = await response.text();
    expect(text).not.toContain(contributor);
    expect(text).not.toContain(reason);
    const body = JSON.parse(text) as StatisticsResponse;
    expect(Object.keys(body).sort()).toEqual(
      [
        "areas",
        "featureAnswers",
        "generatedAt",
        "totals",
        "unassigned",
        "verifiedWindowDays",
      ].sort(),
    );
    for (const value of Object.values(body.featureAnswers)) {
      expect(Object.keys(value).sort()).toEqual(["no", "unknown", "yes"]);
    }
    expect(Object.keys(body.totals).sort()).toEqual([...COUNT_KEYS].sort());
    for (const area of body.areas) {
      expect(Object.keys(area).sort()).toEqual(
        [...COUNT_KEYS, "featureAnswers", "name", "type"].sort(),
      );
    }
    expect(Object.keys(body.unassigned).sort()).toEqual([...COUNT_KEYS, "featureAnswers"].sort());
  });

  it("refuses query parameters", async () => {
    const response = await callApi("/api/loos/statistics?bust=1");
    expect(response.status).toBe(400);
  });
});

describe("GET /api/loos/search for the explorer", () => {
  it("never returns removal reasons or contributor names", async () => {
    const marker = `explorer-search-${randomBytes(4).toString("hex")}`;
    const contributor = `explorer-contributor-${randomBytes(4).toString("hex")}`;
    const reason = `Demolished, says ${randomBytes(4).toString("hex")}`;
    const removed = await fixtures.loos.create({
      name: `${marker} removed`,
      active: false,
      removalReason: reason,
      contributor,
    });
    // The record itself keeps the reason; search leaves it out.
    expect((await fixtures.loos.getRawById(removed.id))?.removal_reason).toBe(reason);

    const { issueToken } = getTestContext();
    const admin = { Authorization: `Bearer ${issueToken({ permissions: ["access:admin"] })}` };
    for (const headers of [{}, admin]) {
      const response = await callApi(`/api/loos/search?search=${marker}&active=false`, {
        headers,
      });
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(reason);
      expect(text).not.toContain(contributor);
      const body = JSON.parse(text) as SearchBody;
      expect(body.total).toBe(1);
      const [loo] = body.data;
      expect(loo?.id).toBe(removed.id);
      expect(loo).not.toHaveProperty("removalReason");
      expect(loo).not.toHaveProperty("contributors");
      expect(loo).toHaveProperty("removalCategory");
    }
  });

  it("filters by one area's exact name with `area`, and by part of a name with `areaName`", async () => {
    const suffix = randomBytes(4).toString("hex");
    const name = `Explorer Town ${suffix}`;
    const longer = `${name} North`;
    await createArea(name, 4.5, -34.5);
    await createArea(longer, 5.5, -35.5);
    const inTown = await fixtures.loos.create({ location: { lat: 4.5, lng: -34.5 } });
    const inNorth = await fixtures.loos.create({ location: { lat: 5.5, lng: -35.5 } });

    const ids = async (query: string) => {
      const response = await callApi(`/api/loos/search?${query}&limit=10`);
      expect(response.status).toBe(200);
      return (await readJson<SearchBody>(response)).data.map((loo) => loo.id).sort();
    };

    expect(await ids(`area=${encodeURIComponent(name.toUpperCase())}`)).toEqual([inTown.id]);
    expect(await ids(`areaName=${encodeURIComponent(name)}`)).toEqual(
      [inTown.id, inNorth.id].sort(),
    );
  });
});
