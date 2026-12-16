// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// Test-only, and safe to import here: format.ts imports nothing. Never import it from site code.
import {
  EXPORT_CSV_COLUMNS,
  EXPORT_JSON_COLUMNS,
} from "../../../toiletmap-server/src/services/export/format";
import { DATASET_COLUMNS, DATASET_FIELD_GROUPS } from "./datasetFields";

/**
 * The reference page's field list against what the export writes, two ways:
 * - the export's own column lists (`EXPORT_CSV_COLUMNS` and `EXPORT_JSON_COLUMNS` in the
 *   server's format.ts), so a column added to or removed from them fails here;
 * - the server's pinned export fixtures, the first records of the real export byte for
 *   byte (see their README), read straight from the server app with no build step.
 */
const fixture = (name: string) =>
  readFileSync(
    new URL(`../../../toiletmap-server/test/fixtures/dataset-export/${name}`, import.meta.url),
    "utf8",
  );

const csvHeader = fixture("legacy-sample.csv").split("\n")[0]?.split(",") ?? [];
const jsonRecords = JSON.parse(fixture("legacy-sample.json")) as Record<string, unknown>[];

const documented = DATASET_FIELD_GROUPS.flatMap((group) => group.fields);
const jsonFields = documented.filter((field) => !field.csvOnly).map((field) => field.name);
const sorted = (names: readonly string[]) => [...names].sort();

describe("the dataset reference's field list", () => {
  it("documents every column of the export, and no other", () => {
    expect(sorted(documented.map((field) => field.name))).toEqual(sorted(EXPORT_CSV_COLUMNS));
    expect(sorted(jsonFields)).toEqual(sorted(EXPORT_JSON_COLUMNS));
  });

  it("documents every CSV column of the fixture, and no other", () => {
    expect(sorted(documented.map((field) => field.name))).toEqual(sorted(csvHeader));
  });

  it("documents every JSON key of the fixture, marking the CSV-only columns", () => {
    expect(jsonRecords.length).toBeGreaterThan(0);
    for (const record of jsonRecords) {
      expect(sorted(jsonFields)).toEqual(sorted(Object.keys(record)));
    }
  });

  it("names each field once", () => {
    const names = documented.map((field) => field.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("shows the CSV header in the files' order", () => {
    expect(DATASET_COLUMNS).toEqual(EXPORT_CSV_COLUMNS);
    expect(DATASET_COLUMNS.join(",")).toBe(csvHeader.join(","));
  });
});
