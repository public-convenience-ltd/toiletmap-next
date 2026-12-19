import { describe, expect, it } from "vitest";
import { API_BASE_URL } from "./developerApi";
import {
  isNonProductionEnvironment,
  isPreviewEnvironment,
  previewChangesStayOffLiveMap,
} from "./environment";

describe("isPreviewEnvironment", () => {
  it.each(["preview", " Preview ", "PREVIEW"])("%j is a preview", (environment) => {
    expect(isPreviewEnvironment(environment)).toBe(true);
  });

  it.each(["production", "development", "local", "staging", "", null, undefined])(
    "%j is not a preview",
    (environment) => {
      expect(isPreviewEnvironment(environment)).toBe(false);
    },
  );

  it("every preview is also non-production", () => {
    expect(isNonProductionEnvironment("preview")).toBe(true);
  });
});

describe("previewChangesStayOffLiveMap", () => {
  it("is true for a branch's own preview server", () => {
    expect(
      previewChangesStayOffLiveMap({
        apiUrl: "https://my-branch-toiletmap-server.gbtoiletmap.workers.dev",
        hasApiBinding: false,
      }),
    ).toBe(true);
  });

  it.each([API_BASE_URL, `${API_BASE_URL}/`, `${API_BASE_URL}/api`, "", "not a url"])(
    "is false for production's API or an unreadable address (%j)",
    (apiUrl) => {
      expect(previewChangesStayOffLiveMap({ apiUrl, hasApiBinding: false })).toBe(false);
    },
  );

  it("is false with production's service binding, whatever the address", () => {
    expect(
      previewChangesStayOffLiveMap({ apiUrl: "https://other.example.dev", hasApiBinding: true }),
    ).toBe(false);
  });
});
