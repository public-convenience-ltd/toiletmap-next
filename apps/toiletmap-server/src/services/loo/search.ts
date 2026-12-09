import { MAX_SEARCH_LIMIT, MIN_SEARCH_LIMIT } from "../../common/constants";
import type { Prisma } from "../../prisma";
import type { SearchQuery } from "../../routes/loos/schemas";
import { areaSelection, buildAreaFromJoin, mapLoo, rawLooToToilets } from "./mappers";
import { buildSearchQueries } from "./sql";
import type { LooResponse } from "./types";
import { RawLooRowSchema } from "./types";

/** Parameters for {@link LooService.searchLegacy} (legacy GraphQL `loos`). */
export type LegacyLooSearchParams = {
  active?: boolean | null;
  noPayment?: boolean | null;
  nameContains?: string;
  areaName?: string;
  updatedFrom?: Date;
  updatedTo?: Date;
  order: "asc" | "desc";
  limit: number;
  offset: number;
};

export class MovedSearch {
  /**
   * Searches for loos based on various criteria (text search, filters, etc.).
   * Supports pagination.
   */
  async search(params: SearchQuery): Promise<{ data: LooResponse[]; total: number }> {
    const limit = Math.max(MIN_SEARCH_LIMIT, Math.min(params.limit, MAX_SEARCH_LIMIT));
    const page = Math.max(1, params.page);
    const offset = (page - 1) * limit;

    const { dataQuery, countQuery } = buildSearchQueries({
      params,
      limit,
      offset,
    });

    const rows = (await this.prisma.$queryRaw<unknown[]>(dataQuery)) ?? [];

    const countRows =
      (await this.prisma.$queryRaw<Array<{ count: bigint | number | string }>>(countQuery)) ?? [];

    const total =
      countRows.length > 0 && countRows[0]?.count !== undefined ? Number(countRows[0].count) : 0;

    const data = rows.map((loo) => {
      const validated = RawLooRowSchema.parse(loo);
      return mapLoo({
        ...rawLooToToilets(validated),
        areas: buildAreaFromJoin(validated.area_name, validated.area_type),
        contributors_count: validated.contributors_count,
      });
    });

    return { data, total };
  }

  /**
   * Search with the legacy GraphQL `loos` semantics, which differ from
   * {@link search}: `nameContains` matches the name only (case-insensitive),
   * `areaName` is an exact match, the date bounds apply to `updated_at`, and
   * `null` for `active`/`noPayment` means "IS NULL" (undefined means no
   * filter). Ordered by `updated_at`, then id so pages are stable.
   */
  async searchLegacy(
    params: LegacyLooSearchParams,
  ): Promise<{ data: LooResponse[]; total: number }> {
    const where: Prisma.toiletsWhereInput = {};
    if (params.active !== undefined) where.active = params.active;
    if (params.noPayment !== undefined) where.no_payment = params.noPayment;
    if (params.nameContains) {
      where.name = { contains: params.nameContains, mode: "insensitive" };
    }
    if (params.updatedFrom || params.updatedTo) {
      where.updated_at = {
        ...(params.updatedFrom ? { gte: params.updatedFrom } : {}),
        ...(params.updatedTo ? { lte: params.updatedTo } : {}),
      };
    }
    if (params.areaName) where.areas = { is: { name: { equals: params.areaName } } };

    const [total, rows] = await this.prisma.$transaction([
      this.prisma.toilets.count({ where }),
      this.prisma.toilets.findMany({
        where,
        include: { areas: areaSelection },
        orderBy: [{ updated_at: params.order }, { id: "asc" }],
        skip: params.offset,
        take: params.limit,
      }),
    ]);

    return { data: rows.map(mapLoo), total };
  }
}
