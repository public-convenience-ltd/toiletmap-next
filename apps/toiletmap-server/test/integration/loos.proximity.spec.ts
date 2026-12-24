/**
 * The proximity query (buildProximityQuery) narrows the rows with ST_DWithin, which can use
 * idx_toilets_geography but measures on the spheroid, then decides with ST_DistanceSphere.
 */
import { describe, expect, it } from "vitest";
import { MAX_PROXIMITY_RADIUS } from "../../src/common/constants";
import { LooService } from "../../src/services/loo";
import { buildProximityQuery } from "../../src/services/loo/sql";
import { getPrismaClient } from "./setup";
import { createFixtureFactory, uniqueLocation } from "./utils/fixtures";
import { indexesUsed } from "./utils/query-plan";

const fixtures = createFixtureFactory();

const METRES_PER_DEGREE = (6_371_008.8 * Math.PI) / 180;

describe("proximity query", () => {
  it("uses the geography index", async () => {
    expect(await indexesUsed(buildProximityQuery(57, -4, 1000))).toContain("idx_toilets_geography");
  });

  // On the spheroid both pairs are further apart than the radius.
  it.each([
    ["east-west", 0, 1],
    ["north-south", 1, 0],
  ])("finds a toilet just inside a large radius, %s", async (_name, north, east) => {
    const centre = uniqueLocation();
    const degrees = (MAX_PROXIMITY_RADIUS - 10) / METRES_PER_DEGREE;
    const loo = await fixtures.loos.create({
      location: {
        lat: centre.lat + north * degrees,
        lng: centre.lng + (east * degrees) / Math.cos((centre.lat * Math.PI) / 180),
      },
    });

    const service = new LooService(getPrismaClient());
    const found = await service.getByProximity(centre.lat, centre.lng, MAX_PROXIMITY_RADIUS);
    const distance = found.find(({ id }) => id === loo.id)?.distance;
    expect(distance).toBeGreaterThan(MAX_PROXIMITY_RADIUS - 20);
    expect(distance).toBeLessThanOrEqual(MAX_PROXIMITY_RADIUS);
  });
});
