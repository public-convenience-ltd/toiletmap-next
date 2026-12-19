import { describe, expect, it } from "vitest";
import { isNonProductionEnvironment, isPreviewEnvironment } from "./environment";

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
