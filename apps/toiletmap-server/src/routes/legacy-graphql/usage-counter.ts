/**
 * Counts legacy GraphQL requests in Workers Analytics Engine, so the sunset can
 * be planned from real usage. One data point per request, holding only the
 * operation name, root fields, Origin (scheme and host), method and whether it
 * errored. Never the IP, user agent, query text, variables or tokens.
 *
 * The binding (LEGACY_GRAPHQL_USAGE) exists in production only. Without it
 * nothing is written. See README.md ("Legacy GraphQL compatibility endpoint").
 */
import { type DocumentNode, getOperationAST, Kind } from "graphql";
import { logger } from "../../utils/logger";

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

/** Scheme and host of an `Origin` header; "none" when absent. */
export const originLabel = (origin: string | null | undefined): string => {
  if (!origin) return "none";
  if (origin === "null") return "null";
  try {
    const url = new URL(origin);
    return truncate(`${url.protocol}//${url.host}`, MAX_ORIGIN_LENGTH);
  } catch {
    return "invalid";
  }
};

/**
 * The data point for one request. index1 is the operation name, or the root
 * fields when the operation is anonymous, so either can be grouped on.
 * Blobs: 1 operation name, 2 sorted root fields, 3 origin, 4 method,
 * 5 "error" or "ok".
 */
export const legacyGraphqlDataPoint = (usage: LegacyGraphqlUsage): AnalyticsEngineDataPoint => {
  const { document, operationName } = usage;
  // Only a name the document defines: a caller's unknown operationName is free text.
  const name = document ? (getOperationAST(document, operationName)?.name?.value ?? "") : "";
  const fields = document ? [...new Set(rootFieldNames(document, operationName))].sort() : [];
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
