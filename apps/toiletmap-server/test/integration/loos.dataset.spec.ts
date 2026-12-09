import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { baseMutationSchema } from "../../src/routes/loos/schemas";
import { getTestContext } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import { type LegacyToiletRecord, legacyRecordToMutation } from "./utils/legacy-records";
import { callApi, jsonRequest } from "./utils/test-client";

const datasetPath = new URL("../fixtures/legacy-dataset/toilets-2025-11-04.json", import.meta.url);
const toiletsDataset = JSON.parse(readFileSync(datasetPath, "utf-8")) as LegacyToiletRecord[];

const fixtures = createFixtureFactory();

describe("Legacy dataset write coverage", () => {
  it("successfully parses the entire dataset with the Zod mutation schema", () => {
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

  it("writes representative records to their toilets via the API without validation errors", async () => {
    const sampleIndexes = [0, Math.floor(toiletsDataset.length / 2), toiletsDataset.length - 1];
    const { issueToken, prisma } = getTestContext();
    // An admin: legacy records carry `active` and `removalReason`.
    const token = issueToken({ permissions: ["access:admin"] });

    for (const index of sampleIndexes) {
      const record = toiletsDataset[index];
      const payload = legacyRecordToMutation(record);

      if (payload.areaId) {
        try {
          await prisma.areas.upsert({
            where: { id: payload.areaId },
            update: {},
            create: {
              id: payload.areaId,
              name: `${payload.areaId}-integration`,
              type: record.areas?.type ?? "legacy",
              dataset_id: 99,
              version: 1,
              priority: index + 1,
            },
          });
        } catch (error) {
          if (error instanceof Error && /permission denied/i.test(error.message)) {
            payload.areaId = null;
          } else {
            throw error;
          }
        }
      }

      // PUT never creates, so the toilet must exist first (some sample records are seeded).
      if (!(await prisma.toilets.findUnique({ where: { id: record.id }, select: { id: true } }))) {
        await fixtures.loos.create({ id: record.id });
      }

      const response = await callApi(
        `/api/loos/${record.id}`,
        jsonRequest("PUT", payload, { Authorization: `Bearer ${token}` }),
      );
      expect(response.status).toBe(200);
      cleanupManager.trackLoo(record.id);
    }
  }, 90_000);
});
