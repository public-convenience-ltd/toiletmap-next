/**
 * Every record of the legacy dataset passes the REST mutation schema. Writing a
 * sample of them through the API is in test/integration/loos.mutation.spec.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { baseMutationSchema } from "../../src/routes/loos/schemas";
import {
  type LegacyToiletRecord,
  legacyRecordToMutation,
} from "../integration/utils/legacy-records";

const datasetPath = new URL("../fixtures/legacy-dataset/toilets-2025-11-04.json", import.meta.url);

describe("Legacy dataset write coverage", () => {
  it("successfully parses the entire dataset with the Zod mutation schema", () => {
    const toiletsDataset = JSON.parse(readFileSync(datasetPath, "utf-8")) as LegacyToiletRecord[];
    const failures: Array<{ id: string; issue: string }> = [];
    for (const record of toiletsDataset) {
      const payload = legacyRecordToMutation(record);
      const parsed = baseMutationSchema.safeParse(payload);
      if (!parsed.success) {
        failures.push({
          id: record.id,
          issue: parsed.error.message,
        });
      }
    }
    expect(failures).toEqual([]);
  }, 60_000);
});
