// @vitest-environment node
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DATASET_COLUMNS, DATASET_FIELD_GROUPS } from "./datasetFields";

/**
 * The server's pinned export fixtures: the first records of the real export, byte for byte
 * (see their README). Read straight from the server app: no build step needed.
 */
const fixture = (name: string) =>
  readFileSync(
    new URL(`../../../toiletmap-server/test/fixtures/dataset-export/${name}`, import.meta.url),
    "utf8",
  );

const csvHeader = fixture("legacy-sample.csv").split("\n")[0]?.split(",") ?? [];
const jsonRecords = JSON.parse(fixture("legacy-sample.json")) as Record<string, unknown>[];

const documented = DATASET_FIELD_GROUPS.flatMap((group) => group.fields);
const sorted = (names: readonly string[]) => [...names].sort();

describe("the /dataset page's field list", () => {
  it("documents every CSV column, and no other", () => {
    expect(sorted(documented.map((field) => field.name))).toEqual(sorted(csvHeader));
  });

  it("documents every JSON key, marking the CSV-only columns", () => {
    const jsonFields = documented.filter((field) => !field.csvOnly).map((field) => field.name);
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
    expect(DATASET_COLUMNS.join(",")).toBe(csvHeader.join(","));
  });
});
