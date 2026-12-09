import { GEOHASH_CHARACTER_CLASS } from "../../common/constants";
import type { Prisma, PrismaClientInstance } from "../../prisma";
import type { LooDiffBase } from "./diff";
import {
  areaSelection,
  buildAreaFromJoin,
  compressedLooSelect,
  compressLooRow,
  mapLoo,
  mapNearbyLoo,
  rawLooToToilets,
} from "./mappers";
import { buildProximityQuery, buildSelectByIdsQuery, type ProximityOptions } from "./sql";
import type { CompressedLoo, LooResponse, NearbyLooResponse } from "./types";
import { RawLooRowSchema, RawNearbyLooRowSchema } from "./types";

export type DbClient = PrismaClientInstance | Prisma.TransactionClient;

/** A loo as read for mutation purposes: the public response plus its raw `areaId`. */
export type LooMutationBase = LooDiffBase & { areaId: string | null };

const GEOHASH_PREFIX_ANY_LENGTH = new RegExp(`^${GEOHASH_CHARACTER_CLASS}*$`);

/**
 * Whether `value` uses only the geohash alphabet (lowercase base32 without a,
 * i, l and o). Stored geohashes never contain anything else, so any other
 * prefix (including the LIKE wildcards `%` and `_`, or `\`) matches nothing:
 * the geohash lookups return [] for it instead of passing it to the
 * `startsWith` (LIKE) match. The REST route validates this too; the legacy
 * GraphQL resolvers rely on this check.
 */
export const isGeohashPrefix = (value: string): boolean => GEOHASH_PREFIX_ANY_LENGTH.test(value);

/** A mutation base without its `areaId`: the loo as API responses carry it. */
export const stripAreaId = ({ areaId: _areaId, ...loo }: LooMutationBase): LooResponse => loo;

/**
 * Retrieves a single loo by its ID.
 * Returns null if the loo does not exist.
 */
export async function getById(
  prisma: PrismaClientInstance,
  id: string,
): Promise<LooResponse | null> {
  const row = await prisma.toilets.findUnique({
    where: { id },
    include: { areas: areaSelection },
  });

  return row ? mapLoo(row) : null;
}

/**
 * Area ids for the review queue, which the public response omits: the area each toilet is in
 * now (by toilet id), and the names of the given areas (by area id). Two small reads, and
 * none for empty lists.
 */
export async function getAreaContext(
  prisma: PrismaClientInstance,
  looIds: string[],
  areaIds: string[],
): Promise<{ looAreas: Map<string, string | null>; areaNames: Map<string, string | null> }> {
  const [loos, areas] = await Promise.all([
    looIds.length
      ? prisma.toilets.findMany({
          where: { id: { in: looIds } },
          select: { id: true, area_id: true },
        })
      : [],
    areaIds.length
      ? prisma.areas.findMany({
          where: { id: { in: areaIds } },
          select: { id: true, name: true },
        })
      : [],
  ]);
  return {
    looAreas: new Map(loos.map((loo) => [loo.id, loo.area_id ?? null])),
    areaNames: new Map(areas.map((area) => [area.id, area.name ?? null])),
  };
}

/**
 * Reads a loo for use as the comparison base of a mutation. Includes the raw
 * `areaId`, which the public response omits. Pass a transaction client to
 * read within it.
 */
export async function getMutationBase(db: DbClient, id: string): Promise<LooMutationBase | null> {
  const row = await db.toilets.findUnique({
    where: { id },
    include: { areas: areaSelection },
  });
  if (!row) return null;
  return { ...mapLoo(row), areaId: row.area_id ?? null };
}

/**
 * Retrieves multiple loos by their IDs.
 * The order of the returned loos matches the order of the input IDs.
 */
export async function getByIds(
  prisma: PrismaClientInstance,
  ids: string[],
): Promise<LooResponse[]> {
  if (!ids.length) return [];

  const query = buildSelectByIdsQuery(ids);
  // Rows are unknown until RawLooRowSchema has parsed them.
  const rows = (await prisma.$queryRaw<unknown[]>(query)) ?? [];

  return rows.map((loo) => {
    const validated = RawLooRowSchema.parse(loo);
    return mapLoo({
      ...rawLooToToilets(validated),
      areas: buildAreaFromJoin(validated.area_name, validated.area_type),
      contributors_count: validated.contributors_count,
    });
  });
}

/**
 * Finds loos whose geohash starts with the given string.
 * Useful for map-based tiling or broad area searches.
 */
export async function getWithinGeohash(
  prisma: PrismaClientInstance,
  geohash: string,
  active?: boolean | null,
): Promise<LooResponse[]> {
  if (!isGeohashPrefix(geohash)) return [];
  const where = {
    geohash: { startsWith: geohash },
    ...(typeof active === "boolean" ? { active: { equals: active } } : {}),
  } as const;

  const rows = await prisma.toilets.findMany({
    where,
    include: { areas: areaSelection },
  });
  return rows.map(mapLoo);
}

/**
 * Finds loos whose geohash starts with the given string and returns a compressed format.
 * Optimized for map rendering.
 */
export async function getWithinGeohashCompressed(
  prisma: PrismaClientInstance,
  geohash: string,
  active?: boolean | null,
): Promise<CompressedLoo[]> {
  if (!isGeohashPrefix(geohash)) return [];
  const where = {
    geohash: { startsWith: geohash },
    ...(typeof active === "boolean" ? { active: { equals: active } } : {}),
  } as const;

  const rows = await prisma.toilets.findMany({
    where,
    select: compressedLooSelect,
  });

  return rows.map(compressLooRow);
}

/**
 * Retrieves all active loos with full details.
 * WARNING: This is a heavy operation.
 */
export async function getAll(prisma: PrismaClientInstance): Promise<LooResponse[]> {
  const rows = await prisma.toilets.findMany({
    where: {
      active: true,
      geohash: { not: null },
    },
    include: { areas: areaSelection },
  });

  return rows.map(mapLoo);
}

/**
 * Finds loos within a specified radius (in meters) of a coordinate, nearest
 * first. Active loos only unless `options.includeInactive`; `options.excludeId`
 * leaves one loo out. Uses PostGIS spherical distance calculation.
 */
export async function getByProximity(
  prisma: PrismaClientInstance,
  lat: number,
  lng: number,
  radius: number,
  options: ProximityOptions = {},
): Promise<NearbyLooResponse[]> {
  const query = buildProximityQuery(lat, lng, radius, options);
  const loos = (await prisma.$queryRaw<unknown[]>(query)) ?? [];

  return loos.map((loo) => {
    const validated = RawNearbyLooRowSchema.parse(loo);
    return mapNearbyLoo({
      ...rawLooToToilets(validated),
      areas: buildAreaFromJoin(validated.area_name, validated.area_type),
      contributors_count: validated.contributors_count,
      distance: validated.distance,
    });
  });
}
