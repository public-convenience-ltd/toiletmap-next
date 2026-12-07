// @vitest-environment node
import { defaultFooterLinks } from "toiletmap-design-system";
import { describe, expect, it } from "vitest";
import { CONTACT_LINK, siteFooterLinks, siteNavLinks } from "./siteNav";

describe("siteFooterLinks", () => {
  it("adds Contact us after the privacy policy, keeping the design system's links", () => {
    const links = siteFooterLinks();
    expect(links.map((l) => l.href)).toEqual([
      "/privacy",
      "/contact",
      ...defaultFooterLinks.slice(1).map((l) => l.href),
    ]);
    expect(links[1]).toEqual(CONTACT_LINK);
    expect(CONTACT_LINK).toEqual({ href: "/contact", label: "Contact us" });
  });

  it("does not change the design system's list (map menus use it as it is)", () => {
    siteFooterLinks();
    expect(defaultFooterLinks.some((l) => l.href === "/contact")).toBe(false);
  });

  it("is also in the nav, so the map's small-screen menu has it once", () => {
    const nav = siteNavLinks({ isAuthenticated: false, signInHref: "/auth/login" });
    expect(nav.filter((l) => l.href === "/contact")).toHaveLength(1);
  });

  it("no longer links the feedback form's handler: the form is on the contact page", () => {
    const nav = siteNavLinks({ isAuthenticated: false, signInHref: "/auth/login" });
    expect([...nav, ...siteFooterLinks()].some((l) => l.href === "/feedback")).toBe(false);
  });
});
