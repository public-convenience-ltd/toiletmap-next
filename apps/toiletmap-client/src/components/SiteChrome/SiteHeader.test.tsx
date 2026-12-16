import { render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it } from "vitest";
import { hasAdminLinkCookie, hasSessionCookie, siteNavLinks } from "../../utils/siteNav";
import SiteHeader from "./SiteHeader";

/** Sets a cookie the way the browser would see the sign-in's non-httpOnly `signed_in` flag. */
const setCookie = (value: string) => {
  // biome-ignore lint/suspicious/noDocumentCookie: the component reads document.cookie; tests set it
  document.cookie = value;
};

const clearCookies = () => {
  for (const part of document.cookie.split(";")) {
    const name = part.split("=")[0]?.trim();
    if (name) setCookie(`${name}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`);
  }
};

afterEach(() => {
  clearCookies();
});

/** The desktop menu's links (the drawer has the same ones). */
const navHrefs = () =>
  [...document.querySelectorAll(".header__larger-devices a")].map((a) => a.getAttribute("href"));

describe("siteNavLinks", () => {
  it("is the one nav list: blog at /posts, add a toilet, then sign in or out", () => {
    expect(siteNavLinks({ isAuthenticated: false, signInHref: "/auth/login" })).toEqual([
      { href: "/about", label: "About" },
      { href: "/posts", label: "Blog" },
      { href: "/contact", label: "Contact" },
      { href: "/feedback", label: "Feedback" },
      { href: "/loos/add", label: "Add a toilet", button: true },
      { href: "/auth/login", label: "Sign in" },
    ]);
    // Signed in: their own contributions with the plain links, before the button; Sign out last.
    expect(siteNavLinks({ isAuthenticated: true, signInHref: "/auth/login" })).toEqual([
      { href: "/about", label: "About" },
      { href: "/posts", label: "Blog" },
      { href: "/contact", label: "Contact" },
      { href: "/feedback", label: "Feedback" },
      { href: "/contributions", label: "Contributions" },
      { href: "/loos/add", label: "Add a toilet", button: true },
      { href: "/auth/logout", label: "Sign out" },
    ]);
  });

  it("adds Admin after the contributions link only for a signed-in visitor with the flag", () => {
    // With the plain links: directly after Contributions, before the button.
    expect(
      siteNavLinks({ isAuthenticated: true, isAdmin: true, signInHref: "/auth/login" }),
    ).toEqual([
      { href: "/about", label: "About" },
      { href: "/posts", label: "Blog" },
      { href: "/contact", label: "Contact" },
      { href: "/feedback", label: "Feedback" },
      { href: "/contributions", label: "Contributions" },
      { href: "/admin", label: "Admin" },
      { href: "/loos/add", label: "Add a toilet", button: true },
      { href: "/auth/logout", label: "Sign out" },
    ]);
    const hrefs = (isAuthenticated: boolean, isAdmin?: boolean) =>
      siteNavLinks({ isAuthenticated, isAdmin, signInHref: "/auth/login" }).map((l) => l.href);
    expect(hrefs(true, false)).not.toContain("/admin");
    expect(hrefs(true)).not.toContain("/admin");
    // A flag left without a session shows nothing.
    expect(hrefs(false, true)).not.toContain("/admin");
  });
});

describe("hasSessionCookie", () => {
  it("looks for a non-empty signed_in flag", () => {
    expect(hasSessionCookie("a=1; signed_in=1; b=2")).toBe(true);
    expect(hasSessionCookie("signed_in=")).toBe(false);
    expect(hasSessionCookie("not_signed_in=1")).toBe(false);
    expect(hasSessionCookie("user_info=%7B%7D")).toBe(false);
    expect(hasSessionCookie("")).toBe(false);
    expect(hasSessionCookie(undefined)).toBe(false);
  });
});

describe("hasAdminLinkCookie", () => {
  it("looks for a non-empty admin_link flag", () => {
    expect(hasAdminLinkCookie("signed_in=1; admin_link=1")).toBe(true);
    expect(hasAdminLinkCookie("admin_link=")).toBe(false);
    expect(hasAdminLinkCookie("signed_in=1")).toBe(false);
    expect(hasAdminLinkCookie("not_admin_link=1")).toBe(false);
    expect(hasAdminLinkCookie(undefined)).toBe(false);
  });
});

describe("SiteHeader", () => {
  it("uses the server's sign-in state when given", () => {
    setCookie("signed_in=1; path=/");
    render(
      <SiteHeader
        logoSrc="/logo.svg"
        isAuthenticated={false}
        signInHref="/auth/login?returnTo=%2F"
      />,
    );
    expect(navHrefs()).toContain("/auth/login?returnTo=%2F");
    expect(navHrefs()).not.toContain("/auth/logout");
    expect(navHrefs()).not.toContain("/contributions");
  });

  it("reads the session cookie itself on prerendered pages (no server state)", async () => {
    setCookie("signed_in=1; path=/");
    render(<SiteHeader logoSrc="/logo.svg" signInHref="/auth/login" />);
    expect(await screen.findAllByRole("link", { name: "Sign out" })).not.toHaveLength(0);
    expect(navHrefs()).toContain("/auth/logout");
    expect(navHrefs()).toContain("/contributions");
  });

  it("reads the admin-link flag itself on prerendered pages", async () => {
    setCookie("signed_in=1; path=/");
    setCookie("admin_link=1; path=/");
    render(<SiteHeader logoSrc="/logo.svg" signInHref="/auth/login" />);
    expect(await screen.findAllByRole("link", { name: "Admin" })).not.toHaveLength(0);
    const hrefs = navHrefs();
    expect(hrefs.indexOf("/admin")).toBe(hrefs.indexOf("/contributions") + 1);
    expect(hrefs.indexOf("/admin")).toBeLessThan(hrefs.indexOf("/loos/add"));
  });

  it("shows no Admin link without the flag", async () => {
    setCookie("signed_in=1; path=/");
    render(<SiteHeader logoSrc="/logo.svg" signInHref="/auth/login" />);
    await screen.findAllByRole("link", { name: "Sign out" });
    expect(navHrefs()).not.toContain("/admin");
  });

  it("never shows Admin signed out, even with a stale flag", () => {
    setCookie("admin_link=1; path=/");
    render(<SiteHeader logoSrc="/logo.svg" signInHref="/auth/login" />);
    expect(navHrefs()).toContain("/auth/login");
    expect(navHrefs()).not.toContain("/admin");
  });

  it("uses the server's admin-link state when given", () => {
    setCookie("admin_link=1; path=/");
    render(
      <SiteHeader logoSrc="/logo.svg" isAuthenticated isAdmin={false} signInHref="/auth/login" />,
    );
    expect(navHrefs()).not.toContain("/admin");
    render(<SiteHeader logoSrc="/logo.svg" isAuthenticated isAdmin signInHref="/auth/login" />);
    expect(navHrefs()).toContain("/admin");
  });

  it("shows Sign in when there is no session", () => {
    render(<SiteHeader logoSrc="/logo.svg" signInHref="/auth/login" />);
    expect(navHrefs()).toContain("/auth/login");
    expect(navHrefs()).toContain("/posts");
  });

  it("passes drawer links to the small-screen menu", () => {
    render(
      <SiteHeader
        logoSrc="/logo.svg"
        isAuthenticated
        signInHref="/auth/login"
        drawerLinks={[{ href: "/privacy", label: "Privacy Policy" }]}
      />,
    );
    expect(
      [...document.querySelectorAll(".header__smaller-devices a")].map((a) =>
        a.getAttribute("href"),
      ),
    ).toContain("/privacy");
  });

  describe("sign-in follows the page", () => {
    const originalPath = `${window.location.pathname}${window.location.search}`;
    afterEach(() => {
      window.history.replaceState(null, "", originalPath);
    });

    const signInLinks = () =>
      [...document.querySelectorAll<HTMLAnchorElement>("a")].filter((a) =>
        (a.getAttribute("href") ?? "").startsWith("/auth/login"),
      );

    it("returns to the page the browser is on, as the map changes the URL", () => {
      window.history.replaceState(null, "", "/");
      render(
        <SiteHeader
          logoSrc="/logo.svg"
          isAuthenticated={false}
          signInHref="/auth/login?returnTo=%2F"
          signInFollowsPage
        />,
      );
      expect(navHrefs()).toContain("/auth/login?returnTo=%2F");

      // The map selects a toilet: the URL changes without a reload.
      window.history.pushState(null, "", "/loos/abc?x=1");
      const link = signInLinks()[0];
      if (!link) throw new Error("no sign-in link");
      // Keep the test page where it is.
      const stop = (event: Event) => event.preventDefault();
      document.addEventListener("click", stop);
      link.click();
      document.removeEventListener("click", stop);
      expect(link.getAttribute("href")).toBe(
        `/auth/login?returnTo=${encodeURIComponent("/loos/abc?x=1")}`,
      );
    });

    it("keeps a fixed returnTo when the page chose one", () => {
      window.history.replaceState(null, "", "/somewhere");
      render(<SiteHeader logoSrc="/logo.svg" isAuthenticated={false} signInHref="/auth/login" />);
      expect(navHrefs()).toContain("/auth/login");
      expect(navHrefs()).not.toContain(`/auth/login?returnTo=${encodeURIComponent("/somewhere")}`);
    });
  });
});
