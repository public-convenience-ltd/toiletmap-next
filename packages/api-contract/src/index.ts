/**
 * The REST API's contract between toiletmap-server and the public site: Zod schemas
 * for what the API returns (toilets, and the envelopes around them), and their types.
 *
 * This entry imports Zod. Browser code may only `import type` from it; take
 * limits and enums from `@toiletmap/api-contract/limits`, which is Zod-free.
 * (apps/toiletmap-client/src/apiContract.test.ts enforces both.)
 */

export {
  type AreaListResponse,
  AreaListResponseSchema,
  type AreaStatistics,
  AreaStatisticsSchema,
  type GeocodeResponse,
  GeocodeResponseSchema,
  type GeocodeResult,
  GeocodeResultSchema,
  type LooListResponse,
  LooListResponseSchema,
  type LooSearchResponse,
  LooSearchResponseSchema,
  listOf,
  type NearbyLooListResponse,
  NearbyLooListResponseSchema,
  type QueuedChangeResponse,
  QueuedChangeResponseSchema,
  type StatisticsResponse,
  StatisticsResponseSchema,
  type ToiletCounts,
  ToiletCountsSchema,
} from "./envelopes";
export {
  type AdminArea,
  AdminAreaSchema,
  type Coordinates,
  CoordinatesSchema,
  DayOpeningHoursSchema,
  type LooCommon,
  LooCommonSchema,
  type LooResponse,
  LooResponseSchema,
  type NearbyLooResponse,
  NearbyLooResponseSchema,
  type OpeningTimes,
  OpeningTimesSchema,
  type SearchLooResponse,
  SearchLooResponseSchema,
} from "./loo";
export {
  type DatasetManifest,
  type DatasetManifestFile,
  DatasetManifestFileSchema,
  DatasetManifestSchema,
} from "./manifest";
