/**
 * Geohash encoding and decoding, as the `ngeohash` package does it: longitude first,
 * alternating, and a bit is 1 only when the value is strictly above the midpoint. The
 * server encodes the legacy GraphQL strings with it; the site decodes the map's
 * compressed loos. This module imports nothing, so browser code can use it without
 * bundling Zod.
 */

const GEOHASH_BASE32 = "0123456789bcdefghjkmnpqrstuvwxyz";

/** `ngeohash.encode(lat, lng, precision)`. */
export const encodeGeohash = (lat: number, lng: number, precision: number): string => {
  let hash = "";
  let value = 0;
  let bits = 0;
  let evenBit = true;
  let [minLat, maxLat, minLng, maxLng] = [-90, 90, -180, 180];
  while (hash.length < precision) {
    if (evenBit) {
      const mid = (minLng + maxLng) / 2;
      value = value * 2 + (lng > mid ? 1 : 0);
      if (lng > mid) minLng = mid;
      else maxLng = mid;
    } else {
      const mid = (minLat + maxLat) / 2;
      value = value * 2 + (lat > mid ? 1 : 0);
      if (lat > mid) minLat = mid;
      else maxLat = mid;
    }
    evenBit = !evenBit;
    bits += 1;
    if (bits === 5) {
      hash += GEOHASH_BASE32[value];
      bits = 0;
      value = 0;
    }
  }
  return hash;
};

/**
 * The centre of the geohash's cell: `ngeohash.decode(hash)` without its `error`. Upper
 * case is read as lower case; a character outside the alphabet counts as `0`, as there.
 */
export const decodeGeohash = (hash: string): { latitude: number; longitude: number } => {
  let [minLat, maxLat, minLng, maxLng] = [-90, 90, -180, 180];
  let evenBit = true;
  for (const char of hash) {
    const value = Math.max(GEOHASH_BASE32.indexOf(char.toLowerCase()), 0);
    for (let bit = 4; bit >= 0; bit--) {
      const set = ((value >> bit) & 1) === 1;
      if (evenBit) {
        const mid = (minLng + maxLng) / 2;
        if (set) minLng = mid;
        else maxLng = mid;
      } else {
        const mid = (minLat + maxLat) / 2;
        if (set) minLat = mid;
        else maxLat = mid;
      }
      evenBit = !evenBit;
    }
  }
  return { latitude: (minLat + maxLat) / 2, longitude: (minLng + maxLng) / 2 };
};
