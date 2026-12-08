import { SEARCH_TEXT_MAX_LENGTH } from "@toiletmap/api-contract/limits";
import { z } from "zod";
import { pageNumber } from "../../utils/params";
import { PAGE_SIZE_OPTIONS, SORT_COLUMNS } from "./constants";

/** The explorer's URL parameters. A missing or unknown value takes the default. */
const loosListParams = z.object({
  search: z.string().trim().catch(""),
  // One area by its exact name: the Overview's "Areas needing attention" links here.
  area: z
    .string()
    .trim()
    .transform((area) => area.slice(0, SEARCH_TEXT_MAX_LENGTH))
    .catch(""),
  page: pageNumber,
  pageSize: z
    .string()
    .transform((value) => Number.parseInt(value, 10))
    .pipe(z.literal(PAGE_SIZE_OPTIONS))
    .catch(25),
  /** null: no column was asked for, so the explorer's default order applies. */
  sortBy: z.enum(SORT_COLUMNS).nullable().catch(null),
  sortOrder: z.enum(["asc", "desc"]).catch("desc"),
  status: z.enum(["all", "active", "inactive"]).catch("all"),
  access: z.enum(["all", "accessible", "not_accessible"]).catch("all"),
  payment: z.enum(["all", "free", "paid"]).catch("all"),
  verification: z.enum(["all", "verified", "unverified"]).catch("all"),
});

/**
 * The explorer's query state from its URL. Never throws. Each parameter is read with
 * `URLSearchParams.get`, so a repeated one counts once, by its first value.
 */
export const parseLoosListQuery = (params: URLSearchParams) => {
  const query = loosListParams.parse(
    Object.fromEntries(Object.keys(loosListParams.shape).map((key) => [key, params.get(key)])),
  );
  return {
    search: query.search,
    page: query.page,
    pageSize: query.pageSize,
    sortBy: query.sortBy ?? "updated_at",
    sortOrder: query.sortOrder,
    hasCustomSort: query.sortBy !== null,
    filters: {
      status: query.status,
      access: query.access,
      payment: query.payment,
      verification: query.verification,
    },
    area: query.area,
  };
};

export const serializeConfig = (payload: unknown) => {
  return JSON.stringify(payload)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
};
