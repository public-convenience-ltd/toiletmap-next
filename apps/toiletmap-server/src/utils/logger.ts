/**
 * The server's one logger.
 *
 * Every line has one format per environment: a JSON object
 * (`{level, message, timestamp, service, context}`) in production and
 * preview, `[timestamp] LEVEL: message {context}` in development. The entry
 * points set the environment ({@link configureLogger}); until then lines are
 * JSON.
 *
 * Logs never say who a caller is, so they hold no personal data: no IP
 * address, user agent, search term, email, Auth0 sub or contributor name.
 * Call sites log non-identifying fields instead (request id, route, status,
 * `signedIn`). As a backstop, the logger drops the top-level context fields
 * in {@link PERSONAL_DATA_KEYS} on every line.
 *
 * A caught value of unknown type is logged one way: as `error`, reduced by
 * {@link errorForLog}.
 */

import { z } from "zod";
import type { Env } from "../types";
import { getEnvironmentName } from "./environment";

type LogLevel = "info" | "warn" | "error";

/** A caught value as a log line holds it (see {@link errorForLog}). */
interface LoggedError {
  name: string;
  /** Prisma's error code (P2002, say). */
  code?: string;
  /** Postgres's five-character error code (57014, say), when the driver adapter passes it on. */
  sqlState?: string;
  message?: string;
  stack?: string;
  /**
   * A Zod error's issues: where and how the parse failed. A path is schema keys and array
   * indexes, except under a record, map or catchall, where it holds the input's key (see
   * {@link errorForLog}).
   */
  issues?: { path: string; code: string }[];
}

interface LogContext {
  /** Request ID for correlation */
  requestId?: string;
  /** Whether the caller was signed in (never who they are) */
  signedIn?: boolean;
  /** HTTP method */
  method?: string;
  /** Request path */
  path?: string;
  /** Response status code */
  status?: number;
  /** Response time in milliseconds */
  duration?: number;
  /** A caught value, reduced by {@link errorForLog} */
  error?: LoggedError;
  /** Additional custom fields */
  [key: string]: unknown;
}

/** The `service` field of every line. */
const SERVICE = "toiletmap-api";

/**
 * Context fields that would identify a person. The logger drops them, so a
 * call site that adds one by mistake logs nothing personal.
 */
const PERSONAL_DATA_KEYS: ReadonlySet<string> = new Set([
  "ip",
  "clientIp",
  "userAgent",
  "email",
  "searchTerm",
  "query",
  "contributor",
  "handle",
  "userId",
  "sub",
]);

/**
 * Whether `error` came from Prisma or its Postgres driver adapter. Their
 * messages can quote the query's arguments (an IP address, a contributor
 * name, a sub), so only the name and code are logged.
 */
const isDatabaseError = (error: Error): boolean =>
  error.name.startsWith("PrismaClient") || error.name === "DriverAdapterError";

/**
 * Postgres's error code for a database error, where the driver adapter passes it on
 * (`cause.originalCode`, on the error itself or under Prisma's `meta.driverAdapterError`).
 * Prisma gives every database error it has no code of its own for the same P2039, so without
 * this a statement timeout and a refused connection log alike. Only a well-formed code is
 * kept: five digits or capitals, never free text.
 */
const sqlStateOf = (error: Error): string | undefined => {
  const { cause, meta } = error as {
    cause?: { originalCode?: unknown };
    meta?: { driverAdapterError?: { cause?: { originalCode?: unknown } } };
  };
  const code = meta?.driverAdapterError?.cause?.originalCode ?? cause?.originalCode;
  return typeof code === "string" && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
};

/**
 * A caught value as a log line holds it, under `error`:
 *
 * - a database error: its name, Prisma `code` and Postgres code (`sqlState`) only;
 * - a Zod error: its name and each issue's path and code only (its message
 *   quotes input key names and its issues can quote input values). A path is
 *   schema keys and array indexes, except under a record, map or catchall,
 *   where it holds the input's key. The throwing `.parse` calls that reach a
 *   record today (`ToiletsRecordSchema` and `RawLooRowSchema`, through
 *   `jsonValueSchema`) read JSON from the database, which that schema always
 *   accepts;
 * - any other error: name, message and stack;
 * - a thrown non-error: `UnknownError` and the value as text.
 *
 * `{ message: false }` drops the message and stack (and a non-error's text),
 * for errors whose message may quote a token, a response body or a secret.
 */
export const errorForLog = (
  error: unknown,
  { message = true }: { message?: boolean } = {},
): LoggedError => {
  if (error instanceof z.core.$ZodError) {
    return {
      name: error.name,
      issues: error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        code: issue.code,
      })),
    };
  }
  if (!(error instanceof Error)) {
    return message ? { name: "UnknownError", message: String(error) } : { name: "UnknownError" };
  }
  if (isDatabaseError(error)) {
    // `code` on request errors (P2002, say), `errorCode` on initialization errors.
    const { code, errorCode } = error as { code?: unknown; errorCode?: unknown };
    const prismaCode = [code, errorCode].find((value) => typeof value === "string") as
      | string
      | undefined;
    const sqlState = sqlStateOf(error);
    return {
      name: error.name,
      ...(prismaCode ? { code: prismaCode } : {}),
      ...(sqlState ? { sqlState } : {}),
    };
  }
  return message
    ? { name: error.name, message: error.message, stack: error.stack }
    : { name: error.name };
};

/**
 * `context` as logged: without the fields in {@link PERSONAL_DATA_KEYS}, and
 * with an `error` passed as is reduced by {@link errorForLog}.
 */
const contextForLog = (context?: LogContext): LogContext | undefined => {
  if (!context) return context;
  const kept: LogContext = {};
  for (const [key, value] of Object.entries(context)) {
    if (PERSONAL_DATA_KEYS.has(key)) continue;
    kept[key] = key === "error" && value instanceof Error ? errorForLog(value) : value;
  }
  return kept;
};

let format: "json" | "text" = "json";

/**
 * Sets the format for this isolate from `ENVIRONMENT`: text in development
 * (and when unset, as {@link getEnvironmentName} reads it), JSON otherwise.
 * Called by the entry points (`createApp`, the `scheduled` handler).
 */
export const configureLogger = (env: Pick<Env, "ENVIRONMENT">): void => {
  format = getEnvironmentName(env) === "development" ? "text" : "json";
};

const write = (level: LogLevel, message: string, context?: LogContext): void => {
  const timestamp = new Date().toISOString();
  const kept = contextForLog(context);
  const line =
    format === "json"
      ? JSON.stringify({ level, message, timestamp, service: SERVICE, context: kept })
      : `[${timestamp}] ${level.toUpperCase()}: ${message}${kept ? ` ${JSON.stringify(kept)}` : ""}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
};

/** The server's logger. */
export const logger = {
  info: (message: string, context?: LogContext): void => write("info", message, context),
  warn: (message: string, context?: LogContext): void => write("warn", message, context),
  error: (message: string, context?: LogContext): void => write("error", message, context),
};
