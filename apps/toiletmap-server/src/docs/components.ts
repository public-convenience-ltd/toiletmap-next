import {
  AdminAreaSchema,
  AreaListResponseSchema,
  AreaStatisticsSchema,
  CompressedLooSchema,
  ContributionsResponseSchema,
  CoordinatesSchema,
  DayOpeningHoursSchema,
  GeocodeResponseSchema,
  GeocodeResultSchema,
  LooListResponseSchema,
  LooResponseSchema,
  LooSearchResponseSchema,
  listOf,
  NearbyLooResponseSchema,
  OpeningTimesSchema,
  PendingChangeStatusResponseSchema,
  QueuedChangeResponseSchema,
  SearchLooResponseSchema,
  StatisticsResponseSchema,
  ToiletCountsSchema,
  WriteAccessResponseSchema,
} from "@toiletmap/api-contract";
import type { ParameterObject, SchemaObject } from "openapi3-ts/oas31";
import { z } from "zod";
import { MAX_DIRECT_MOVE_METRES } from "../common/constants";
import { ErrorResponseSchema, ValidationErrorResponseSchema } from "../common/responses";
import { FeedbackResponseSchema, feedbackBodySchema } from "../routes/feedback";
import {
  HealthResponseSchema,
  LivenessResponseSchema,
  ReadinessResponseSchema,
} from "../routes/health";
import {
  CompressedLooListResponseSchema,
  ConflictResponseSchema,
  DumpResponseSchema,
  ReportListResponseSchema,
  RestoredLooResponseSchema,
  SavedLooResponseSchema,
  StateConflictResponseSchema,
  UpdatesResponseSchema,
  VerifyResponseSchema,
} from "../routes/loos/responses";
import {
  baseMutationSchema,
  createMutationSchema,
  reportSchema,
  restoreSchema,
  updateMutationSchema,
} from "../routes/loos/schemas";
import {
  DiffValueSchema,
  ReportDiffEntrySchema,
  ReportDiffSchema,
  ReportResponseSchema,
  ReportSummaryResponseSchema,
} from "../services/loo/types";
import { DAILY_CAP_WINDOW_HOURS, DEFAULT_ACCOUNT_DAILY_CAP } from "../services/loo-write/daily-cap";

/*
 * The OpenAPI component schemas generated from the Zod schemas the server validates
 * requests with and describes responses with, so each shape has one definition.
 * Descriptions and examples live on those schemas (`.describe()`, `.meta()`), except
 * prose that names a server-only limit for a schema in @toiletmap/api-contract, which is
 * added here. Every component comes from here: ./openapi.ts writes none by hand
 * (test/unit/openapi-schemas.test.ts, HAND_WRITTEN_COMPONENTS).
 */

/** The OpenAPI week: seven days, without the `null` for unknown hours. */
const OpeningWeekSchema = OpeningTimesSchema.unwrap();

/**
 * NearbyLooResponseSchema as `Loo` plus its own fields, so the document refers to `Loo`
 * instead of repeating it. Built from the contract schema's own fields; parsing still
 * uses the contract schema.
 */
const NearbyLooDocsSchema = z.intersection(
  LooResponseSchema,
  NearbyLooResponseSchema.pick({ distance: true, active: true }),
);

/** `GET /api/loos/proximity`'s list, with `NearbyLoo` items. */
const NearbyLooListDocsSchema = listOf(NearbyLooDocsSchema);

/** The queued-write body with the reasons spelt out, using the server's limits. */
const QueuedChangeDocsSchema = QueuedChangeResponseSchema.extend({
  reason: QueuedChangeResponseSchema.shape.reason.describe(
    `Why a write from a caller who could otherwise write directly was queued: \`large_move\` when a non-admin moves a loo more than ${MAX_DIRECT_MOVE_METRES} m; \`daily_cap\` when the account has already made its daily allowance of removals, restores and moves (default ${DEFAULT_ACCOUNT_DAILY_CAP} in any ${DAILY_CAP_WINDOW_HOURS} hours; admins exempt); \`queue_mode\` while the write kill switch queues every non-admin write.`,
  ),
});

/** Request bodies, documented as what a caller may send (each schema's input side). */
export const requestComponents = {
  LooMutation: baseMutationSchema,
  CreateLooRequest: createMutationSchema,
  UpdateLooRequest: updateMutationSchema,
  ReportLooRequest: reportSchema,
  RestoreLooRequest: restoreSchema,
  FeedbackRequest: feedbackBodySchema,
  OpeningTimes: OpeningWeekSchema,
  DayOpeningHours: DayOpeningHoursSchema,
} satisfies Record<string, z.ZodType>;

/** Response bodies, documented as what the server sends (each schema's output side). */
export const responseComponents = {
  Coordinates: CoordinatesSchema,
  AdminArea: AdminAreaSchema,
  DayOpeningHours: DayOpeningHoursSchema,
  OpeningTimes: OpeningWeekSchema,
  Loo: LooResponseSchema,
  NearbyLoo: NearbyLooDocsSchema,
  SearchLoo: SearchLooResponseSchema,
  CompressedLoo: CompressedLooSchema,
  SavedLooResponse: SavedLooResponseSchema,
  RestoredLooResponse: RestoredLooResponseSchema,
  ConflictResponse: ConflictResponseSchema,
  StateConflictResponse: StateConflictResponseSchema,
  JsonValue: DiffValueSchema,
  ReportDiffEntry: ReportDiffEntrySchema,
  ReportDiff: ReportDiffSchema,
  ReportSummary: ReportSummaryResponseSchema,
  Report: ReportResponseSchema,
  ErrorResponse: ErrorResponseSchema,
  ValidationErrorResponse: ValidationErrorResponseSchema,
  LivenessResponse: LivenessResponseSchema,
  HealthResponse: HealthResponseSchema,
  ReadinessResponse: ReadinessResponseSchema,
  VerifyResponse: VerifyResponseSchema,
  QueuedChangeResponse: QueuedChangeDocsSchema,
  WriteAccessResponse: WriteAccessResponseSchema,
  ContributionsResponse: ContributionsResponseSchema,
  PendingChangeStatusResponse: PendingChangeStatusResponseSchema,
  AreaListResponse: AreaListResponseSchema,
  LooListResponse: LooListResponseSchema,
  LooSearchResponse: LooSearchResponseSchema,
  ToiletCounts: ToiletCountsSchema,
  AreaStatistics: AreaStatisticsSchema,
  StatisticsResponse: StatisticsResponseSchema,
  NearbyLooListResponse: NearbyLooListDocsSchema,
  ReportListResponse: ReportListResponseSchema,
  CompressedLooListResponse: CompressedLooListResponseSchema,
  DumpResponse: DumpResponseSchema,
  UpdatesResponse: UpdatesResponseSchema,
  FeedbackResponse: FeedbackResponseSchema,
  GeocodeResult: GeocodeResultSchema,
  GeocodeResponse: GeocodeResponseSchema,
} satisfies Record<string, z.ZodType>;

type Io = "input" | "output";

/**
 * Every adjustment made to Zod's JSON Schema output, in one place:
 * - a date-time keeps `format: date-time` and drops Zod's long regular expression for it;
 * - `.int()`'s safe-integer bounds are dropped (they are JavaScript's, not the API's);
 * - responses drop `additionalProperties: false` and `default`: readers must accept
 *   fields added later (the contract's schemas strip unknown keys for that reason), and
 *   a default there is the reader's fallback for an older server, not something sent;
 * - arrays whose length is already fixed drop the `items` that only repeat it: a
 *   tuple's `items: false` (`maxItems` equals its `prefixItems`), and an empty array's
 *   `items: { not: {} }` and `minItems: 0` (`maxItems: 0`).
 */
const tidy =
  (io: Io) =>
  ({ jsonSchema }: { jsonSchema: Record<string, unknown> }) => {
    // Removed rather than set to undefined: Zod still reads the object's keys afterwards.
    const drop = (key: string) => Reflect.deleteProperty(jsonSchema, key);
    if (jsonSchema.format === "date-time") drop("pattern");
    if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) drop("minimum");
    if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) drop("maximum");
    const { prefixItems, items, maxItems } = jsonSchema;
    if (Array.isArray(prefixItems) && items === false && maxItems === prefixItems.length) {
      drop("items");
    }
    if (maxItems === 0 && JSON.stringify(items) === '{"not":{}}') {
      drop("items");
      if (jsonSchema.minItems === 0) drop("minItems");
    }
    if (io === "output") {
      if (jsonSchema.additionalProperties === false) drop("additionalProperties");
      drop("default");
    }
  };

const componentRef = (name: string) => `#/components/schemas/${name}`;

/** One JSON Schema without the keywords that only make sense for a standalone document. */
const asSchemaObject = (json: Record<string, unknown>): SchemaObject => {
  const { $schema: _schema, $id: _id, ...rest } = json;
  return rest as SchemaObject;
};

/**
 * Components for `schemas`, referring to one another (and to nothing else) by
 * `#/components/schemas/<name>`.
 */
const generate = (schemas: Record<string, z.ZodType>, io: Io) => {
  const registry = z.registry<{ id: string }>();
  for (const [id, schema] of Object.entries(schemas)) registry.add(schema, { id });
  const generated = z.toJSONSchema(registry, {
    io,
    uri: componentRef,
    unrepresentable: "throw",
    override: tidy(io),
  }).schemas;
  // Reused schemas are inlined (zod's default `reused: "inline"`); only a recursive
  // schema, or one with a global `.meta({ id })`, would land in `__shared`.
  if ("__shared" in generated) {
    throw new Error("OpenAPI generation produced shared definitions: register them as components");
  }
  return Object.fromEntries(
    Object.entries(generated).map(([id, json]) => [
      id,
      asSchemaObject(json as Record<string, unknown>),
    ]),
  );
};

/**
 * Request and response components together. A component on both sides (the opening
 * times) must come out the same on each, or the document would need two names for it.
 */
export const generateComponentSchemas = (): Record<string, SchemaObject> => {
  const requests = generate(requestComponents, "input");
  const responses = generate(responseComponents, "output");
  for (const name of Object.keys(requests)) {
    if (name in responses && JSON.stringify(requests[name]) !== JSON.stringify(responses[name])) {
      throw new Error(`OpenAPI component ${name} differs between requests and responses`);
    }
  }
  return { ...responses, ...requests };
};

/** A single parameter's schema: what a caller may send. */
const parameterSchema = (schema: z.ZodType): SchemaObject =>
  asSchemaObject(
    z.toJSONSchema(schema, { io: "input", unrepresentable: "throw", override: tidy("input") }),
  );

/**
 * The parameters a route validates with `schema` (a `z.object` of query or path values), in
 * its key order. A field's description becomes its parameter's (and leaves the schema, so it
 * is not shown twice), and a parameter is required when its field refuses to be absent.
 * `handWritten` stands in for the fields whose JSON Schema would not say what is accepted.
 */
export const parametersFrom = (
  schema: z.ZodObject,
  location: "query" | "path",
  handWritten: Record<string, ParameterObject> = {},
): ParameterObject[] =>
  Object.entries(schema.shape).map(([name, field]) => {
    if (handWritten[name]) return handWritten[name];
    const { description, ...json } = parameterSchema(field as z.ZodType);
    return {
      name,
      in: location,
      required: !(field as z.ZodType).safeParse(undefined).success,
      ...(description === undefined ? {} : { description }),
      schema: json,
    };
  });
