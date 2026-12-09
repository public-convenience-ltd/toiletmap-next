/**
 * Object keys and the manifest of the public dataset in the EXPORTS R2 bucket.
 *
 *   latest/toilets.json, latest/toilets.csv   today's files (overwritten daily)
 *   latest/manifest.json                      describes the latest files; written last
 *   archive/YYYY-MM-DD/toilets.{json,csv}     one copy per UTC day, never deleted
 *   archive/YYYY-MM-DD/manifest.json          that day's manifest
 *   _state/run.json                           run bookkeeping (not served publicly)
 *
 * The client worker serves `latest/*` and `archive/*` at `/dataset/...`. The manifest's
 * schema, the key prefixes and the file table are shared with it, in @toiletmap/api-contract.
 */
import {
  DATASET_ARCHIVE_PREFIX,
  type DATASET_FILES,
  type DatasetManifest,
  type DatasetManifestFile,
  DatasetManifestSchema,
} from "@toiletmap/api-contract";
import { z } from "zod";
import { logger as defaultLogger } from "../../utils/logger";

export type { DatasetManifest };

export const RUN_STATE_KEY = "_state/run.json";

export const archivePrefix = (date: string) => `${DATASET_ARCHIVE_PREFIX}${date}/`;

/** A file this export writes: one of `DATASET_FILES`. */
export type ManifestFile = DatasetManifestFile & {
  name: (typeof DATASET_FILES)[number]["name"];
  format: (typeof DATASET_FILES)[number]["format"];
};

/**
 * The licence and the credit line the licence asks for, as the /dataset page
 * words them. Carried in every manifest so that anyone who fetches the files
 * directly can find them (the JSON and CSV cannot hold a notice without
 * breaking their format).
 */
export const DATASET_LICENCE = {
  licence: "CC-BY-4.0",
  licenceUrl: "https://creativecommons.org/licenses/by/4.0/",
  attribution: "Contains data from the Toilet Map © 2025 – CC BY 4.0",
  source: "https://www.toiletmap.org.uk/dataset",
} as const;

/** Bookkeeping for the run guards. Not published. */
export type RunState = {
  startedAt: string;
  finishedAt?: string;
  trigger: "scheduled" | "admin";
  outcome?: string;
};

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

type WarnLogger = Pick<typeof defaultLogger, "warn">;

/**
 * What every manifest the export has written carries, and all the run guards read.
 * This accepts exactly what the reader before the shared schema accepted, so a
 * manifest that is off the schema elsewhere never switches the guards off.
 */
const ManifestHeaderSchema = DatasetManifestSchema.pick({
  schemaVersion: true,
  generatedAt: true,
  date: true,
  rowCount: true,
}).extend({
  files: z.array(z.unknown()),
  archives: z.array(z.unknown()),
});
export type ManifestHeader = z.infer<typeof ManifestHeaderSchema>;

/** Logs, by field path and issue code only, a manifest that is off the shared schema. */
const checkFullManifest = (value: unknown, log: WarnLogger) => {
  const result = DatasetManifestSchema.safeParse(value);
  if (result.success) return result.data;
  log.warn("Dataset manifest does not match the shared schema", {
    issues: result.error.issues.map((issue) => `${issue.path.join(".")} (${issue.code})`),
  });
  return null;
};

/**
 * The stored manifest's header for the run guards, or null when it is missing, not
 * JSON or not a manifest. A manifest that has the header but is off the full schema
 * is still read (and logged).
 */
export const parseManifestHeader = (
  text: string | null,
  log: WarnLogger = defaultLogger,
): ManifestHeader | null => {
  if (!text) return null;
  const value = parseJson(text);
  const header = ManifestHeaderSchema.safeParse(value);
  if (!header.success) return null;
  checkFullManifest(value, log);
  return header.data;
};

/**
 * The whole stored manifest, for display, or null when it is missing or not one we
 * wrote. One that has the header but is off the full schema is logged.
 */
export const parseManifest = (
  text: string | null,
  log: WarnLogger = defaultLogger,
): DatasetManifest | null => {
  if (!text) return null;
  const value = parseJson(text);
  if (!ManifestHeaderSchema.safeParse(value).success) return null;
  return checkFullManifest(value, log);
};

/**
 * What the run guards read back from {@link RUN_STATE_KEY}: any object with a string
 * `startedAt`. `finishedAt` is kept as stored, whatever its type, because the guards
 * test it for truthiness.
 */
const StoredRunStateSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.unknown().optional(),
});
export type StoredRunState = z.infer<typeof StoredRunStateSchema>;

export const parseRunState = (text: string | null): StoredRunState | null => {
  if (!text) return null;
  const result = StoredRunStateSchema.safeParse(parseJson(text));
  return result.success ? result.data : null;
};

/** The UTC day of a time, as YYYY-MM-DD. */
export const utcDate = (time: Date): string => time.toISOString().slice(0, 10);
