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
 * schema is shared with it, in @toiletmap/api-contract.
 */
import {
  type DatasetManifest,
  type DatasetManifestFile,
  DatasetManifestSchema,
} from "@toiletmap/api-contract";
import { z } from "zod";

export type { DatasetManifest };

export const LATEST_PREFIX = "latest/";
export const ARCHIVE_PREFIX = "archive/";
export const MANIFEST_NAME = "manifest.json";
export const LATEST_MANIFEST_KEY = `${LATEST_PREFIX}${MANIFEST_NAME}`;
export const RUN_STATE_KEY = "_state/run.json";

export const archivePrefix = (date: string) => `${ARCHIVE_PREFIX}${date}/`;

export const DATA_FILES = [
  { name: "toilets.json", format: "json", contentType: "application/json; charset=utf-8" },
  { name: "toilets.csv", format: "csv", contentType: "text/csv; charset=utf-8" },
] as const;

export type DataFileName = (typeof DATA_FILES)[number]["name"];

export const MANIFEST_CONTENT_TYPE = "application/json; charset=utf-8";

/** A file this export writes: one of {@link DATA_FILES}. */
export type ManifestFile = DatasetManifestFile & {
  name: DataFileName;
  format: (typeof DATA_FILES)[number]["format"];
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

/** A stored manifest, or null when it is missing or not one we wrote. */
export const parseManifest = (text: string | null): DatasetManifest | null => {
  if (!text) return null;
  const result = DatasetManifestSchema.safeParse(parseJson(text));
  return result.success ? result.data : null;
};

/** What the run guards read back from {@link RUN_STATE_KEY}. */
const StoredRunStateSchema = z.object({
  startedAt: z.string(),
  finishedAt: z.string().optional().catch(undefined),
});

export const parseRunState = (
  text: string | null,
): Pick<RunState, "startedAt" | "finishedAt"> | null => {
  if (!text) return null;
  const result = StoredRunStateSchema.safeParse(parseJson(text));
  return result.success ? result.data : null;
};

/** The UTC day of a time, as YYYY-MM-DD. */
export const utcDate = (time: Date): string => time.toISOString().slice(0, 10);
