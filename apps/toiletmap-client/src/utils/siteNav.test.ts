// @vitest-environment node
import { defaultFooterLinks } from "toiletmap-design-system";
import { describe, expect, it } from "vitest";
import { siteNavLinks } from "./siteNav";

describe("the contact page in the menus", () => {
  it("is in the nav once, and not in the footer's links (map menus show both lists)", () => {
    const nav = siteNavLinks({ isAuthenticated: false, signInHref: "/auth/login" });
    expect(nav.filter((l) => l.href === "/contact")).toHaveLength(1);
    expect(defaultFooterLinks.some((l) => l.href === "/contact")).toBe(false);
  });

  it("has no link to /feedback, which only redirects to it", () => {
    const nav = siteNavLinks({ isAuthenticated: true, isAdmin: true, signInHref: "/auth/login" });
    expect([...nav, ...defaultFooterLinks].some((l) => l.href === "/feedback")).toBe(false);
  });
});
