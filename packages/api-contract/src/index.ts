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
  CONTRIBUTION_KINDS,
  type ContributionKind,
  type ContributionsResponse,
  ContributionsResponseSchema,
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
  PENDING_CHANGE_STATUSES,
  PENDING_CHANGE_TYPES,
  type PendingChangeStatus,
  type PendingChangeStatusResponse,
  PendingChangeStatusResponseSchema,
  type PendingChangeType,
  type QueuedChangeResponse,
  QueuedChangeResponseSchema,
  type StatisticsResponse,
  StatisticsResponseSchema,
  type ToiletCounts,
  ToiletCountsSchema,
  type WriteAccessResponse,
  WriteAccessResponseSchema,
} from "./envelopes";
export {
  type AdminArea,
  AdminAreaSchema,
  type CompressedLoo,
  CompressedLooSchema,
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
  DATASET_ARCHIVE_PREFIX,
  DATASET_FILES,
  DATASET_LATEST_MANIFEST_KEY,
  DATASET_LATEST_PREFIX,
  DATASET_MANIFEST_CONTENT_TYPE,
  DATASET_MANIFEST_NAME,
  type DatasetManifest,
  type DatasetManifestFile,
  DatasetManifestFileSchema,
  DatasetManifestSchema,
} from "./manifest";
