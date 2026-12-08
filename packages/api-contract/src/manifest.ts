import { z } from "zod";

/*
 * The public dataset's manifest (`latest/manifest.json` and `archive/<date>/manifest.json`
 * in the EXPORTS bucket, served by the site at /dataset/...). The server's daily export
 * writes it; the server's admin and the site read it. Like the loo schemas, these strip
 * keys they do not list, and a file's `name` and `format` are plain strings, so that a
 * reader survives a field or a file added later.
 */

/** One published file. */
export const DatasetManifestFileSchema = z.object({
  /** e.g. `toilets.csv`. */
  name: z.string(),
  /** e.g. `csv`. */
  format: z.string(),
  /** Key of the latest copy, e.g. `latest/toilets.csv`. */
  key: z.string(),
  /** Key of the same bytes in that day's archive. */
  archiveKey: z.string(),
  contentType: z.string(),
  /** Bytes. */
  size: z.number(),
  /** Lower-case hex SHA-256 of the file. */
  sha256: z.string(),
});
export type DatasetManifestFile = z.infer<typeof DatasetManifestFileSchema>;

export const DatasetManifestSchema = z.object({
  schemaVersion: z.literal(1),
  /** ISO 8601 UTC time the data was read. */
  generatedAt: z.string(),
  /** UTC day of `generatedAt` (YYYY-MM-DD), the archive folder. */
  date: z.string(),
  rowCount: z.number(),
  licence: z.string(),
  licenceUrl: z.string(),
  /** The credit line to show wherever the data is used. */
  attribution: z.string(),
  /** The page describing the dataset. */
  source: z.string(),
  files: z.array(DatasetManifestFileSchema),
  /** Archived days (YYYY-MM-DD), newest first, including this one. */
  archives: z.array(z.string()),
});
export type DatasetManifest = z.infer<typeof DatasetManifestSchema>;
