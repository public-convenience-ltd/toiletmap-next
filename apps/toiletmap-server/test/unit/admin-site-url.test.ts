import type { Context } from "hono";
import { describe, expect, it } from "vitest";
import { siteOrigin, siteUrl } from "../../src/admin/utils/site-url";
import type { Env } from "../../src/types";

const contextWith = (PUBLIC_SITE_URL: string | undefined) =>
  ({ env: { PUBLIC_SITE_URL } }) as unknown as Context<{ Bindings: Env }>;

describe("siteOrigin", () => {
  it.each([
    ["http://localhost:4321", "http://localhost:4321"],
    [
      "https://toiletmap-client.gbtoiletmap.workers.dev",
      "https://toiletmap-client.gbtoiletmap.workers.dev",
    ],
    ["https://www.toiletmap.org.uk/", "https://www.toiletmap.org.uk"],
    ["  https://www.toiletmap.org.uk/some/path?x=1  ", "https://www.toiletmap.org.uk"],
  ])("keeps the origin of %s", (value, expected) => {
    expect(siteOrigin(value)).toBe(expected);
  });

  it.each([
    undefined,
    "",
    "   ",
    "www.toiletmap.org.uk",
    "/loos",
    "javascript:alert(1)",
    "ftp://www.toiletmap.org.uk",
    "https://user:pass@www.toiletmap.org.uk",
  ])("rejects %s", (value) => {
    expect(siteOrigin(value)).toBeNull();
  });
});

describe("siteUrl", () => {
  it("joins a site path to the configured origin", () => {
    const c = contextWith("https://www.toiletmap.org.uk/");
    expect(siteUrl(c, "/loos/add")).toBe("https://www.toiletmap.org.uk/loos/add");
    expect(siteUrl(c, "/loos/abc/edit")).toBe("https://www.toiletmap.org.uk/loos/abc/edit");
  });

  it("returns null when the var is unset or invalid", () => {
    expect(siteUrl(contextWith(undefined), "/loos/add")).toBeNull();
    expect(siteUrl(contextWith("not a url"), "/loos/add")).toBeNull();
  });

  it.each(["loos/add", "//evil.example/loos", "/\\evil.example", "https://evil.example/"])(
    "refuses a path that is not site-relative: %s",
    (path) => {
      expect(siteUrl(contextWith("http://localhost:4321"), path)).toBeNull();
    },
  );
});
