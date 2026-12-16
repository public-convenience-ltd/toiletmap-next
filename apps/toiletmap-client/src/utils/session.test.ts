// @vitest-environment node
import { describe, expect, it } from "vitest";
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
