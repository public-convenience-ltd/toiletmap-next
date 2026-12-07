import { describe, expect, it } from "vitest";
import { isPlausibleLooId, notFoundResponse } from "./looPage";

const ID = "0123456789abcdef01234567";

describe("isPlausibleLooId", () => {
  it("accepts API-shaped ids", () => {
    expect(isPlausibleLooId(ID)).toBe(true);
    expect(isPlausibleLooId("abc_DEF-123")).toBe(true);
  });
});

describe("notFoundResponse", () => {
  it("is a body-less 404, so Astro renders the site's 404 page", () => {
    const response = notFoundResponse();
    expect(response.status).toBe(404);
    expect(response.body).toBeNull();
  });
});
