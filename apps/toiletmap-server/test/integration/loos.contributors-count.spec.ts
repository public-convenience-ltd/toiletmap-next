import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixtureFactory } from "./utils/fixtures";
import type { ListBody, LooResponse, NearbyLooResponse, SearchBody } from "./utils/response-types";
import { callApi } from "./utils/test-client";

const fixtures = createFixtureFactory();

/**
 * Every read that returns a full loo reports how many people contributed to
 * it, and none of them returns the contributors' names.
 */
describe("contributorsCount on loo reads", () => {
  it("counts contributors from /:id, ?ids=, /search and /proximity without naming them", async () => {
    const marker = `contributors-count-${randomBytes(4).toString("hex")}`;
    const first = `first-contributor-${randomBytes(4).toString("hex")}`;
    const second = `second-contributor-${randomBytes(4).toString("hex")}`;
    const location = { lat: 52.123, lng: -1.987 };
    const loo = await fixtures.loos.create({ name: marker, location, contributor: first });
    await fixtures.loos.update(loo.id, { notes: "updated" }, second);

    const read = async <T>(path: string): Promise<T> => {
      const response = await callApi(path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(first);
      expect(text).not.toContain(second);
      return JSON.parse(text) as T;
    };

    const byId = await read<LooResponse>(`/api/loos/${loo.id}`);
    expect(byId.contributorsCount).toBe(2);

    const byIds = await read<ListBody<LooResponse>>(`/api/loos?ids=${loo.id}`);
    expect(byIds.data.map((entry) => entry.contributorsCount)).toEqual([2]);

    const search = await read<SearchBody>(`/api/loos/search?search=${marker}`);
    expect(search.data.map((entry) => entry.contributorsCount)).toEqual([2]);

    const nearby = await read<ListBody<NearbyLooResponse>>(
      `/api/loos/proximity?lat=${location.lat}&lng=${location.lng}&radius=50`,
    );
    expect(nearby.data.find((entry) => entry.id === loo.id)?.contributorsCount).toBe(2);
  });
});
