import { AreaListResponseSchema } from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import type { AreasBody } from "./utils/response-types";
import { bearer } from "./utils/session";
import { callApi, readContract } from "./utils/test-client";

describe("GET /api/areas", () => {
  it("returns persisted areas with count metadata", async () => {
    const response = await callApi("/api/areas", { headers: bearer() });
    expect(response.status).toBe(200);

    const body = await readContract<AreasBody>(response, AreaListResponseSchema);
    expect(body).toMatchObject({
      count: expect.any(Number),
      data: expect.any(Array),
    });
    expect(body.count).toBe(body.data.length);
    if (body.count > 0) {
      expect(body.data[0]).toMatchObject({
        name: expect.anything(),
      });
    }
  });
});
