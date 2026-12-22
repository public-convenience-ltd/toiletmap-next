// @vitest-environment node
import { describe, expect, it } from "vitest";
import { DATASET_REFERENCE_PATH } from "./legacyRedirects";
import { robotsTxt } from "./robots";

const SITE = "https://www.toiletmap.org.uk";

describe("robotsTxt", () => {
  it("in production, keeps crawlers out of the CMS, auth, API, dev pages, per-toilet forms and filtered explorer views", () => {
    const text = robotsTxt({ environment: "production", site: SITE });
    const lines = text.split("\n");
    expect(lines[0]).toBe("User-agent: *");
    for (const path of [
      "/cms",
      "/auth",
      "/api",
      "/dev/",
      "/loos/*/edit",
      "/loos/*/remove",
      "/explorer?",
    ]) {
      expect(lines, path).toContain(`Disallow: ${path}`);
    }
    // Crawlable, so that its noindex is seen (robots.ts).
    expect(lines).not.toContain("Disallow: /loos/add");
    // Toilet pages themselves stay crawlable.
    expect(lines).not.toContain("Disallow: /loos");
    // The plain explorer page stays crawlable.
    expect(lines).not.toContain("Disallow: /explorer");
    // The API page stays crawlable: no rule is a prefix of /developers.
    for (const line of lines.filter((l) => l.startsWith("Disallow: "))) {
      expect("/developers".startsWith(line.slice("Disallow: ".length)), line).toBe(false);
    }
    // The open dataset page and its downloads stay crawlable.
    expect(text).not.toMatch(/^Disallow: \/dataset/m);
    expect(lines).not.toContain("Disallow: /");
    expect(lines).toContain(`Sitemap: ${SITE}/sitemap.xml`);
    // The dataset reference stays crawlable too: no rule is a prefix of it.
    for (const line of lines.filter((l) => l.startsWith("Disallow: "))) {
      expect(DATASET_REFERENCE_PATH.startsWith(line.slice("Disallow: ".length)), line).toBe(false);
    }
  });

  it("treats an unset ENVIRONMENT as production", () => {
    expect(robotsTxt({ environment: undefined, site: SITE })).toContain("Sitemap:");
  });

  it("turns every crawler away from preview and development deployments", () => {
    for (const environment of ["preview", "development", "local"]) {
      const text = robotsTxt({ environment, site: SITE });
      expect(text.split("\n"), environment).toContain("Disallow: /");
      expect(text, environment).not.toContain("Sitemap:");
    }
  });
});
