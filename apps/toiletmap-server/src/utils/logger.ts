/**
 * Structured logging utility for production-grade observability
 *
 * Provides JSON-formatted logs compatible with Cloudflare Workers logging
 * and log aggregation services.
 *
 * Logs never say who a caller is, so they hold no personal data: no IP
 * address, user agent, search term, email, Auth0 sub or contributor name.
 * Call sites log non-identifying fields instead (request id, route, status,
 * `signedIn`). As a backstop, the logger drops the top-level context fields
 * in {@link PERSONAL_DATA_KEYS}.
 */

import { z } from "zod";

type LogLevel = "debug" | "info" | "warn" | "error";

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
  /** Error details (see {@link errorForLog}) */
  error?: {
    name: string;
    message?: string;
    stack?: string;
    code?: string;
    /** A Zod error's issues: where and how the parse failed, never the input. */
    issues?: { path: string; code: string }[];
  };
  /** Additional custom fields */
  [key: string]: unknown;
}

interface LogEntry {
  /** Log level */
  level: LogLevel;
  /** Log message */
  message: string;
  /** ISO timestamp */
  timestamp: string;
  /** Service name */
  service: string;
  /** Additional context */
  context?: LogContext;
}

/**
 * Logger configuration
 */
interface LoggerConfig {
  /** Minimum log level to output */
  minLevel: LogLevel;
  /** Service name */
  service: string;
  /** Whether to use JSON format (true for production) */
  jsonFormat: boolean;
}

/**
 * Context fields that would identify a person. The logger drops them, so a
 * call site that adds one by mistake logs nothing personal.
 */
export const PERSONAL_DATA_KEYS: ReadonlySet<string> = new Set([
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

/** `context` without the fields in {@link PERSONAL_DATA_KEYS}. */
export const withoutPersonalData = (context?: LogContext): LogContext | undefined => {
  if (!context) return context;
  const kept: LogContext = {};
  for (const [key, value] of Object.entries(context)) {
    if (!PERSONAL_DATA_KEYS.has(key)) kept[key] = value;
  }
  return kept;
};

/**
 * Whether `error` came from Prisma or its Postgres driver adapter. Their
 * messages can quote the query's arguments (an IP address, a contributor
 * name, a sub), so only the name and code are logged.
 */
const isDatabaseError = (error: Error): boolean =>
  error.name.startsWith("PrismaClient") || error.name === "DriverAdapterError";

/**
 * An error as an unhandled-error log entry holds it: name, message and stack,
 * except for database errors (name and Prisma `code` only) and Zod errors
 * (name and each issue's path and code only: the message quotes input key
 * names, and issues can quote input values).
 */
export const errorForLog = (error: unknown): NonNullable<LogContext["error"]> => {
  if (error instanceof z.core.$ZodError) {
    return {
      name: error.name,
      issues: error.issues.map((issue) => ({
        path: issue.path.map(String).join("."),
        code: issue.code,
      })),
    };
  }
  if (!(error instanceof Error)) return { name: "UnknownError", message: String(error) };
  if (isDatabaseError(error)) {
    // `code` on request errors (P2002, say), `errorCode` on initialization errors.
    const { code, errorCode } = error as { code?: unknown; errorCode?: unknown };
    const prismaCode = [code, errorCode].find((value) => typeof value === "string") as
      | string
      | undefined;
    return prismaCode ? { name: error.name, code: prismaCode } : { name: error.name };
  }
  return { name: error.name, message: error.message, stack: error.stack };
};

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

class Logger {
  private config: LoggerConfig;

  constructor(config: Partial<LoggerConfig> = {}) {
    this.config = {
      minLevel: config.minLevel || "info",
      service: config.service || "toiletmap-api",
      jsonFormat: config.jsonFormat ?? true,
    };
  }

  /**
   * Check if a log level should be output
   */
  private shouldLog(level: LogLevel): boolean {
    return LOG_LEVELS[level] >= LOG_LEVELS[this.config.minLevel];
  }

  /**
   * Format and output a log entry
   */
  private log(level: LogLevel, message: string, context?: LogContext): void {
    if (!this.shouldLog(level)) {
      return;
    }

    const entry: LogEntry = {
      level,
      message,
      timestamp: new Date().toISOString(),
      service: this.config.service,
      context: withoutPersonalData(context),
    };

    if (this.config.jsonFormat) {
      // JSON format for production (easier to parse and query)
      const output = JSON.stringify(entry);

      // Use appropriate console method for visibility
      if (level === "error") {
        console.error(output);
      } else if (level === "warn") {
        console.warn(output);
      } else {
        console.log(output);
      }
    } else {
      // Human-readable format for development
      const contextStr = entry.context ? ` ${JSON.stringify(entry.context)}` : "";
      const output = `[${entry.timestamp}] ${level.toUpperCase()}: ${message}${contextStr}`;

      if (level === "error") {
        console.error(output);
      } else if (level === "warn") {
        console.warn(output);
      } else {
        console.log(output);
      }
    }
  }

  /**
   * Log an info message
   */
  info(message: string, context?: LogContext): void {
    this.log("info", message, context);
  }

  /**
   * Log a warning message
   */
  warn(message: string, context?: LogContext): void {
    this.log("warn", message, context);
  }

  /**
   * Log an error message
   */
  error(message: string, context?: LogContext): void {
    this.log("error", message, context);
  }

  /**
   * Log an error object with full details
   */
  logError(error: Error, context?: LogContext): void {
    this.error(error.message, {
      ...context,
      error: {
        name: error.name,
        message: error.message,
        stack: error.stack,
      },
    });
  }
}

/**
 * Create a logger instance based on environment
 */
export function createLogger(env?: "production" | "preview" | "development"): Logger {
  // Treat preview as production for logging purposes
  const isProduction = env === "production" || env === "preview";

  return new Logger({
    minLevel: isProduction ? "info" : "debug",
    service: "toiletmap-api",
    jsonFormat: isProduction,
  });
}

/**
 * Default logger instance
 */
export const logger = createLogger();
