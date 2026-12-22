// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { hasAdminLinkFlag } from "./session";

const cookies = (values: Record<string, string>) => ({
  get: (name: string) => (name in values ? { value: values[name] as string } : undefined),
});

describe("hasAdminLinkFlag", () => {
  it("is true only for a non-empty admin_link cookie", () => {
    expect(hasAdminLinkFlag(cookies({ admin_link: "1" }))).toBe(true);
    expect(hasAdminLinkFlag(cookies({ admin_link: "" }))).toBe(false);
    expect(hasAdminLinkFlag(cookies({ signed_in: "1" }))).toBe(false);
  });
});

describe("in a deployed build", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("the flags count only with the __Host- prefix, on the server and in the browser", async () => {
    vi.stubEnv("DEV", false);
    vi.resetModules();
    const session = await import("./session");
    const siteNav = await import("./siteNav");
    const prefixed = { "__Host-signed_in": "1", "__Host-admin_link": "1" };
    const plain = { signed_in: "1", admin_link: "1" };
    const header = (values: Record<string, string>) =>
      Object.entries(values)
        .map(([name, value]) => `${name}=${value}`)
        .join("; ");

    for (const [values, counts] of [
      [prefixed, true],
      [plain, false],
    ] as const) {
      expect(session.hasSignedInFlag(cookies(values))).toBe(counts);
      expect(session.hasAdminLinkFlag(cookies(values))).toBe(counts);
      expect(siteNav.hasSessionCookie(header(values))).toBe(counts);
      expect(siteNav.hasAdminLinkCookie(header(values))).toBe(counts);
    }
  });
});
