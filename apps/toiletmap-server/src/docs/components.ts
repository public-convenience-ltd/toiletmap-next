import {
  AdminAreaSchema,
  CoordinatesSchema,
  DayOpeningHoursSchema,
  LooResponseSchema,
  NearbyLooResponseSchema,
  OpeningTimesSchema,
} from "@toiletmap/api-contract";
import type { SchemaObject } from "openapi3-ts/oas31";
import { z } from "zod";
import { feedbackBodySchema } from "../routes/feedback";
import {
  ConflictResponseSchema,
  RestoredLooResponseSchema,
  SavedLooResponseSchema,
  StateConflictResponseSchema,
} from "../routes/loos/responses";
import {
  baseMutationSchema,
  createMutationSchema,
  reportSchema,
  restoreSchema,
  updateMutationSchema,
} from "../routes/loos/schemas";
import {
  CompressedLooSchema,
  DiffValueSchema,
  ReportDiffEntrySchema,
  ReportDiffSchema,
  ReportResponseSchema,
  ReportSummaryResponseSchema,
  SearchLooResponseSchema,
} from "../services/loo/types";

/*
 * The OpenAPI component schemas generated from the Zod schemas the server validates
 * requests with and describes responses with, so each shape has one definition.
 * Descriptions and examples live on those schemas (`.describe()`, `.meta()`).
 * Components with no Zod schema behind them stay hand-written in ./openapi.ts.
 */

/** The OpenAPI week: seven days, without the `null` for unknown hours. */
const OpeningWeekSchema = OpeningTimesSchema.unwrap();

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
  NearbyLoo: NearbyLooResponseSchema,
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
} satisfies Record<string, z.ZodType>;

type Io = "input" | "output";

/**
 * Every adjustment made to Zod's JSON Schema output, in one place:
 * - a date-time keeps `format: date-time` and drops Zod's long regular expression for it;
 * - `.int()`'s safe-integer bounds are dropped (they are JavaScript's, not the API's);
 * - responses drop `additionalProperties: false` and `default`: readers must accept
 *   fields added later (the contract's schemas strip unknown keys for that reason), and
 *   a default there is the reader's fallback for an older server, not something sent.
 */
const tidy =
  (io: Io) =>
  ({ jsonSchema }: { jsonSchema: Record<string, unknown> }) => {
    // Removed rather than set to undefined: Zod still reads the object's keys afterwards.
    const drop = (key: string) => Reflect.deleteProperty(jsonSchema, key);
    if (jsonSchema.format === "date-time") drop("pattern");
    if (jsonSchema.minimum === Number.MIN_SAFE_INTEGER) drop("minimum");
    if (jsonSchema.maximum === Number.MAX_SAFE_INTEGER) drop("maximum");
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
  // A schema reused across components that is not one itself would land here.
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
export const parameterSchema = (schema: z.ZodType): SchemaObject =>
  asSchemaObject(
    z.toJSONSchema(schema, { io: "input", unrepresentable: "throw", override: tidy("input") }),
  );
