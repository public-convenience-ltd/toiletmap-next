import { describe, expect, it } from "vitest";
import { BIG_MOVE_METERS, describeMove } from "./move";

const ORIGIN = { lat: 51.5, lng: -0.12 };
const M_PER_DEG_LAT = 111_195;
const offset = (north: number, east: number) => ({
  lat: ORIGIN.lat + north / M_PER_DEG_LAT,
  lng: ORIGIN.lng + east / (M_PER_DEG_LAT * Math.cos((ORIGIN.lat * Math.PI) / 180)),
});

describe("describeMove", () => {
  it("reads 'Moved 23 m north-east'", () => {
    const move = describeMove(ORIGIN, offset(16.3, 16.3));
    expect(move.label).toBe("Moved 23 m north-east");
    expect(move.direction).toBe("north-east");
    expect(move.unmoved).toBe(false);
    expect(move.big).toBe(false);
  });

  it("treats jitter (≤ 0.5 m) as not moved", () => {
    const move = describeMove(ORIGIN, offset(0.3, 0.2));
    expect(move).toMatchObject({ unmoved: true, direction: null, big: false });
    expect(move.label).toBe("At the original location");
  });

  it(`flags moves over ${BIG_MOVE_METERS} m as big`, () => {
    expect(describeMove(ORIGIN, offset(49, 0)).big).toBe(false);
    expect(describeMove(ORIGIN, offset(51, 0)).big).toBe(true);
    expect(describeMove(ORIGIN, offset(0, -2000)).label).toBe("Moved 2 km west");
  });
});
