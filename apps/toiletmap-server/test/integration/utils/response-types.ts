/**
 * JSON response shapes returned by the API, for use with `readJson<T>()`. Each is the
 * type the route checks its body against with `satisfies` (from the route's module or
 * @toiletmap/api-contract), so the tests track the real contract.
 */
import type {
  AreaListResponse,
  LooSearchResponse,
  listOf,
  QueuedChangeResponse,
} from "@toiletmap/api-contract";
import type { z } from "zod";
import type { ValidationErrorResponse } from "../../../src/common/responses";
import type {
  HealthResponse,
  LivenessResponse,
  ReadinessResponse,
} from "../../../src/routes/health";
import type {
  ConflictResponse,
  DumpResponse,
  SavedLooResponse,
  StateConflictResponse,
  UpdatesResponse,
  VerifyResponse,
} from "../../../src/routes/loos/responses";
import type {
  CompressedLoo,
  LooResponse,
  NearbyLooResponse,
  ReportResponse,
  ReportSummaryResponse,
} from "../../../src/services/loo/types";

export type {
  CompressedLoo,
  LooResponse,
  NearbyLooResponse,
  ReportResponse,
  ReportSummaryResponse,
};

/** Body of 4xx/5xx responses. `issues` is the Zod `format()` tree on 400s, typed by the test. */
export type ErrorBody<Issues = unknown> = Omit<ValidationErrorResponse, "issues"> & {
  issues?: Issues;
};

/** One node of a Zod `format()` tree. */
export type FormattedFieldError = { _errors: string[] };

/** `{ data, count }` (`listOf`), with the items a test expects. */
export type ListBody<T> = z.infer<ReturnType<typeof listOf<z.ZodType<T>>>>;

/** GET /api/loos/search: items are loos without `removalReason`. */
export type SearchBody = LooSearchResponse;

export type AreasBody = AreaListResponse;

/** GET /api/loos/updates */
export type UpdatesBody = UpdatesResponse;

/** GET /api/loos/dump (compressed) */
export type DumpBody = DumpResponse;

/** 200/201 from a direct create or update. */
export type SavedLooBody = SavedLooResponse;

/** 409 from a report on a loo already off the map, or a restore of one on it. */
export type StateConflictBody = StateConflictResponse;

/** 200 from POST /api/loos/:id/verify */
export type VerifyBody = VerifyResponse;

/** 202: a write queued for moderation, which always carries the pending change's id. */
export type QueuedBody = Omit<QueuedChangeResponse, "unchanged"> & { queued: true; id: string };

/** 409 from a write whose `baseUpdatedAt` no longer matches the record. */
export type ConflictBody = ConflictResponse;

export type HealthCheck = ReadinessResponse["checks"][number];

/** GET /health/live */
export type LivenessBody = LivenessResponse;

/** GET /health/ready */
export type ReadinessBody = ReadinessResponse;

/** GET / */
export type ServiceInfoBody = HealthResponse;
