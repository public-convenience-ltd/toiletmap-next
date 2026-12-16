import { render, screen, waitFor } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTRIBUTIONS_DOT_KEY_PREFIX,
  PENDING_KEY_PREFIX,
  PENDING_STATUS_CHECK_INTERVAL_MS,
} from "../../api/pendingChanges";
import { jsonResponse, stubFetch, stubLocalStorage } from "../../test/stubs.testutil";
import { hasSessionCookie, siteNavLinks } from "../../utils/siteNav";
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
    expect(
      siteNavLinks({ isAuthenticated: true, signInHref: "/auth/login", contributionsDot: true })[4],
    ).toEqual({ href: "/contributions", label: "Contributions", dot: "new" });
    // Never for a signed-out visitor.
    expect(
      siteNavLinks({ isAuthenticated: false, signInHref: "/auth/login", contributionsDot: true }),
    ).not.toContainEqual(expect.objectContaining({ href: "/contributions" }));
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

  describe("the Contributions dot", () => {
    const ALICE = "a1a1a1a1a1a1a1a1";
    const BOB = "b2b2b2b2b2b2b2b2";
    const LOO = "0123456789abcdef01234567";
    const P1 = "11111111-1111-4111-8111-111111111111";
    const originalPath = `${window.location.pathname}${window.location.search}`;
    let fetchMock: ReturnType<typeof stubFetch>;

    beforeEach(() => {
      stubLocalStorage();
      fetchMock = stubFetch(async () =>
        jsonResponse(200, { data: [{ id: P1, status: "accepted" }] }),
      );
      window.history.replaceState(null, "", "/");
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      window.history.replaceState(null, "", originalPath);
    });

    const queued = (account: string) =>
      localStorage.setItem(
        `${PENDING_KEY_PREFIX}${LOO}`,
        JSON.stringify([{ kind: "edit", pendingId: P1, at: new Date().toISOString(), account }]),
      );
    const dots = () => document.querySelectorAll('a[href="/contributions"] .header__dot');
    const renderHeader = (pendingAccount: string | null | undefined, isAuthenticated = true) =>
      render(
        <SiteHeader
          logoSrc="/logo.svg"
          isAuthenticated={isAuthenticated}
          signInHref="/auth/login"
          pendingAccount={pendingAccount}
        />,
      );

    it("shows on the link in both menus once this account's change is accepted", async () => {
      queued(ALICE);
      renderHeader(ALICE);
      await waitFor(() => expect(dots()).toHaveLength(2));
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`/api/pending-changes/status?ids=${P1}`);
      expect(screen.getAllByRole("link", { name: "Contributions (new)" })).toHaveLength(2);
    });

    it("never shows for another account's change on a shared browser", async () => {
      queued(BOB);
      renderHeader(ALICE);
      // Bob's change is not Alice's to ask about.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(dots()).toHaveLength(0);
      localStorage.setItem(`${CONTRIBUTIONS_DOT_KEY_PREFIX}${BOB}`, JSON.stringify({ dot: true }));
      renderHeader(ALICE);
      expect(dots()).toHaveLength(0);
    });

    it("never shows without an account key (prerendered pages) or signed out", async () => {
      queued(ALICE);
      localStorage.setItem(
        `${CONTRIBUTIONS_DOT_KEY_PREFIX}${ALICE}`,
        JSON.stringify({ dot: true }),
      );
      renderHeader(undefined);
      renderHeader(ALICE, false);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetchMock).not.toHaveBeenCalled();
      expect(dots()).toHaveLength(0);
    });

    it("asks the server at most once an interval", async () => {
      queued(ALICE);
      fetchMock.mockImplementation(async () =>
        jsonResponse(200, { data: [{ id: P1, status: "waiting" }] }),
      );
      const first = renderHeader(ALICE);
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
      first.unmount();
      renderHeader(ALICE);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(PENDING_STATUS_CHECK_INTERVAL_MS).toBeGreaterThan(0);
    });

    it("is cleared by opening the contributions page", async () => {
      localStorage.setItem(
        `${CONTRIBUTIONS_DOT_KEY_PREFIX}${ALICE}`,
        JSON.stringify({ dot: true }),
      );
      const before = renderHeader(ALICE);
      expect(dots()).toHaveLength(2);
      before.unmount();

      window.history.replaceState(null, "", "/contributions");
      const onPage = renderHeader(ALICE);
      await waitFor(() => expect(dots()).toHaveLength(0));
      onPage.unmount();

      window.history.replaceState(null, "", "/");
      renderHeader(ALICE);
      expect(dots()).toHaveLength(0);
    });
  });
});
