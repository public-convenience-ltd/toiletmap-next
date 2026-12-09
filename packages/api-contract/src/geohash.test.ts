import { describe, expect, it } from "vitest";
import { decodeGeohash, encodeGeohash } from "./geohash";

/**
 * `ngeohash.decode(hash)` (ngeohash 0.6.4) for real toilets' stored geohashes, their
 * 9-character prefixes (what the map's compressed loos carry), and edge cells. Computed
 * with the package before the site stopped depending on it.
 */
const NGEOHASH_DECODED: [hash: string, latitude: number, longitude: number][] = [
  ["gcutjdgqw1k1b180b121", 55.73888525699867, -4.675449728965599],
  ["u10mdp9svqshqkjj0rw2", 51.63384659999999, 0.4417439999999395],
  ["gcuw67kqm9qm7qty0wgc", 55.96131609999996, -4.816917000000149],
  ["gbvnfmrjwsu4bjb1050j", 50.435082658694085, -4.1099756956098865],
  ["gcnhtpvbxsvgzyzbxvxv", 51.45869962227326, -2.5845471024514843],
  ["gcrjx3kdwpvdxk6jkuj3", 53.005384500000005, -1.0812014999998532],
  ["gcqdgskhyyw1t0ttmzbw", 52.538844899999944, -1.9497752999999385],
  ["gcqxd6g8b7rgxvpfzvzc", 53.364862369969714, -2.0056700706483532],
  ["gcutjdgqw", 55.73889970779419, -4.67543363571167],
  ["u10mdp9sv", 51.6338324546814, 0.44174909591674805],
  ["gcuw67kqm", 55.9613299369812, -4.816925525665283],
  ["gbvnfmrjw", 50.435078144073486, -4.109981060028076],
  ["gcnhtpvbx", 51.45869493484497, -2.584555149078369],
  ["gcrjx3kdw", 53.00536394119263, -1.0811877250671387],
  ["gcqdgskhy", 52.53883123397827, -1.9497942924499512],
  ["gcqxd6g8b", 53.36486577987671, -2.0056700706481934],
  ["u10hb0", 51.46270751953125, 0.0054931640625],
  ["gcpvj1", 51.51214599609375, -0.1263427734375],
  ["gcpu44kpn", 51.341707706451416, -0.25789976119995117],
  ["gcpu44kpp", 51.341707706451416, -0.2578568458557129],
  ["7zzzzzzzz", -0.000021457672119140625, -0.000021457672119140625],
  ["u4pruydqqvj", 57.64911063015461, 10.407439693808556],
  ["s0000", 0.02197265625, 0.02197265625],
  ["zzzzzzzzzzzz", 89.99999991618097, 179.99999983236194],
  ["GCPVJ1", 51.51214599609375, -0.1263427734375],
];

describe("decodeGeohash", () => {
  it.each(NGEOHASH_DECODED)("decodes %s exactly as ngeohash does", (hash, latitude, longitude) => {
    expect(decodeGeohash(hash)).toEqual({ latitude, longitude });
  });

  it("decodes the empty hash to the centre of the world", () => {
    expect(decodeGeohash("")).toEqual({ latitude: 0, longitude: 0 });
  });
});

describe("encodeGeohash and decodeGeohash", () => {
  it.each(NGEOHASH_DECODED.filter(([hash]) => hash === hash.toLowerCase()))(
    "re-encode a cell's centre to the same hash: %s",
    (hash) => {
      const { latitude, longitude } = decodeGeohash(hash);
      expect(encodeGeohash(latitude, longitude, hash.length)).toBe(hash);
    },
  );

  it.each([
    [51.341701488, -0.257878304],
    [57.64911, 10.40744],
    [-33.8688, 151.2093],
    [0, 0],
    [-90, -180],
    [90, 180],
  ])("decode an encoded point to within half a cell: %d, %d", (lat, lng) => {
    for (const precision of [1, 6, 9, 12]) {
      const { latitude, longitude } = decodeGeohash(encodeGeohash(lat, lng, precision));
      const lngBits = Math.ceil((precision * 5) / 2);
      const latBits = Math.floor((precision * 5) / 2);
      expect(Math.abs(latitude - lat)).toBeLessThanOrEqual(180 / 2 ** latBits / 2);
      expect(Math.abs(longitude - lng)).toBeLessThanOrEqual(360 / 2 ** lngBits / 2);
    }
  });
});
