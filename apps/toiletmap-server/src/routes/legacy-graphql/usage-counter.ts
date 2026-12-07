/**
 * Counts legacy GraphQL requests in Workers Analytics Engine, so the sunset can
 * be planned from real usage. One data point per request, holding only the
 * operation name, root fields, Origin (scheme and host), method, whether it
 * errored and a hash of the query shape. Never the IP, user agent, query text,
 * variables or tokens.
 *
 * The binding (LEGACY_GRAPHQL_USAGE) exists in production only. Without it
 * nothing is written. See README.md ("Legacy GraphQL compatibility endpoint").
 */
import { type DocumentNode, getOperationAST, Kind, print, visit } from "graphql";
import { fnv1a32 } from "../../utils/http-cache";
import { logger } from "../../utils/logger";
import { getLegacySchema } from "./executable-schema";

const MAX_NAME_LENGTH = 64;
const MAX_FIELDS_LENGTH = 256;
const MAX_ORIGIN_LENGTH = 100;
const MAX_METHOD_LENGTH = 16;

export type LegacyGraphqlUsage = {
  /** The parsed request, when it parsed. */
  document?: DocumentNode;
  /** The operation name the caller asked to run, if any. */
  operationName?: string;
  /** The request's `Origin` header. */
  origin?: string | null;
  method: string;
  errored: boolean;
};

const truncate = (value: string, length: number) => value.slice(0, length);

const PLACEHOLDER = { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: "_" } } as const;

/**
 * Hash of the document with every literal value and list replaced, so requests
 * that differ only in coordinates, ids or list lengths (the Flutter app inlines
 * them) share one hash. It tells apart callers that use the same root field
 * with different selections.
 */
export const queryShapeHash = (document: DocumentNode): string => {
  const literal = () => PLACEHOLDER;
  const shape = visit(document, {
    IntValue: literal,
    FloatValue: literal,
    StringValue: literal,
    BooleanValue: literal,
    NullValue: literal,
    ListValue: literal,
  });
  return fnv1a32(print(shape));
};

const INTROSPECTION_FIELDS = new Set(["__typename", "__schema", "__type"]);

/** A root field name as counted: `?` when the schema has no such Query field. */
const knownFieldName = (name: string): string => {
  const fields = getLegacySchema().getQueryType()?.getFields() ?? {};
  return Object.hasOwn(fields, name) || INTROSPECTION_FIELDS.has(name) ? name : "?";
};

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** Root field names of the operation that runs, in query order. */
export const rootFieldNames = (
  document: DocumentNode,
  operationName: string | undefined,
): string[] => {
  const operation = getOperationAST(document, operationName);
  if (!operation) return [];
  return operation.selectionSet.selections.flatMap((selection) =>
    selection.kind === Kind.FIELD ? [selection.name.value] : [],
  );
};

/**
 * The name the document gives the operation that runs; "" when it is
 * anonymous or none is selected. Never a caller's `operationName` the
 * document does not define: that is free text.
 */
export const definedOperationName = (
  document: DocumentNode,
  operationName: string | undefined,
): string => getOperationAST(document, operationName)?.name?.value ?? "";

/**
 * Root field names of the operation that runs, in query order, with `?` for a
 * field the schema lacks (the document failed validation: it is free text).
 */
export const knownRootFieldNames = (
  document: DocumentNode,
  operationName: string | undefined,
): string[] => rootFieldNames(document, operationName).map(knownFieldName);

/**
 * Scheme and host of an `Origin` header; "none" when absent. An IP address
 * host becomes "ip", so a page served from a home IP does not store it.
 */
export const originLabel = (origin: string | null | undefined): string => {
  if (!origin) return "none";
  if (origin === "null") return "null";
  try {
    const url = new URL(origin);
    if (url.hostname.startsWith("[") || IPV4.test(url.hostname)) return `${url.protocol}//ip`;
    return truncate(`${url.protocol}//${url.host}`, MAX_ORIGIN_LENGTH);
  } catch {
    return "invalid";
  }
};

/**
 * The data point for one request. index1 is the operation name, or the root
 * fields when the operation is anonymous, so either can be grouped on.
 * Blobs: 1 operation name, 2 sorted root fields (`?` for a field the schema
 * lacks), 3 origin, 4 method, 5 "error" or "ok", 6 query shape hash.
 */
export const legacyGraphqlDataPoint = (usage: LegacyGraphqlUsage): AnalyticsEngineDataPoint => {
  const { document, operationName } = usage;
  const name = document ? definedOperationName(document, operationName) : "";
  const fields = document ? [...new Set(knownRootFieldNames(document, operationName))].sort() : [];
  const operation = truncate(name, MAX_NAME_LENGTH);
  const rootFields = truncate(fields.join(","), MAX_FIELDS_LENGTH);
  return {
    indexes: [operation || truncate(rootFields, MAX_NAME_LENGTH) || "(none)"],
    blobs: [
      operation,
      rootFields,
      originLabel(usage.origin),
      truncate(usage.method, MAX_METHOD_LENGTH),
      usage.errored ? "error" : "ok",
      document ? queryShapeHash(document) : "",
    ],
  };
};

/** Writes one data point. Never throws: counting must not affect the response. */
export const recordLegacyGraphqlUsage = (
  dataset: AnalyticsEngineDataset | undefined,
  usage: LegacyGraphqlUsage,
): void => {
  if (!dataset) return;
  try {
    dataset.writeDataPoint(legacyGraphqlDataPoint(usage));
  } catch (error) {
    logger.warn("Legacy GraphQL usage counter failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
  }
};
