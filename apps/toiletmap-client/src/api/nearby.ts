/**
 * The nearby-toilets lookup (`GET /api/loos/proximity`), for the location picker's markers and
 * "same toilet?" check, and the duplicate list in "Report a problem". Each caller passes its own
 * radius and options; what it does with the rows (filtering, order) stays with it.
 */
import type { Coordinates, NearbyLooResponse } from "@toiletmap/api-contract";
import { isRecord } from "../lib/guards";

/**
 * A toilet from the lookup, read defensively: a blank name is null, a missing `active` counts as
 * active (older servers only returned active toilets), a missing distance is NaN, and a location
 * without two finite numbers is null.
 */
export type NearbyLoo = Pick<NearbyLooResponse, "id" | "name" | "distance"> & {
  active: boolean;
  location: Coordinates | null;
};

export interface NearbyQuery {
  /** Metres around the centre. */
  radius: number;
  /** The toilet to leave out (`exclude`), e.g. the one being edited. */
  excludeId?: string | null;
  /** Ask for removed toilets too (`includeInactive=true`). */
  includeInactive?: boolean;
  /** Round the centre to this many decimal places. Sent as given when absent. */
  decimals?: number;
}

/** The same-origin URL of the lookup around `centre`. */
export function proximityUrl(
  centre: Coordinates,
  { radius, excludeId, includeInactive = false, decimals }: NearbyQuery,
): string {
  const coordinate = (value: number) =>
    String(decimals === undefined ? value : Number(value.toFixed(decimals)));
  const params = new URLSearchParams({
    lat: coordinate(centre.lat),
    lng: coordinate(centre.lng),
    radius: String(radius),
  });
  if (includeInactive) params.set("includeInactive", "true");
  if (excludeId) params.set("exclude", excludeId);
  return `/api/loos/proximity?${params.toString()}`;
}

const readLocation = (value: unknown): Coordinates | null => {
  if (!isRecord(value)) return null;
  const { lat, lng } = value;
  return typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
    ? { lat, lng }
    : null;
};

/** The rows of a lookup's body (`{ data: [...] }`), in the server's order. Rows without a string id are dropped. */
export function readNearbyLoos(body: unknown): NearbyLoo[] {
  const rows = isRecord(body) && Array.isArray(body.data) ? body.data : [];
  return rows
    .filter(isRecord)
    .filter((row) => typeof row.id === "string")
    .map((row) => ({
      id: row.id as string,
      name: typeof row.name === "string" && row.name.trim() ? row.name.trim() : null,
      distance: typeof row.distance === "number" ? row.distance : Number.NaN,
      active: row.active !== false,
      location: readLocation(row.location),
    }));
}

/** The toilets around `centre`. Throws on a network or server error. */
export async function fetchNearbyLoos(
  centre: Coordinates,
  query: NearbyQuery,
  signal?: AbortSignal,
): Promise<NearbyLoo[]> {
  const response = await fetch(proximityUrl(centre, query), {
    signal,
    credentials: "same-origin",
    headers: { accept: "application/json" },
  });
  if (!response.ok) throw new Error(`Nearby toilets request failed: ${response.status}`);
  return readNearbyLoos(await response.json());
}
