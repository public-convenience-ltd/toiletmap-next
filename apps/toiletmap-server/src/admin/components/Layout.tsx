import { tryGetContext } from "hono/context-storage";
import { html } from "hono/html";
import type { Child } from "hono/jsx";
import type { AppVariables } from "../../types";
import { Badge, Center, cx, Logo, Tag, VisuallyHidden } from "./ds";

/**
 * The admin's page shell: the site's header look (logo, a small "Admin" tag, a nav that wraps
 * on small screens and needs no script), a skip link and one centred column. Styles come from
 * /admin/styles.css: the design system's stylesheet plus src/admin/styles/admin.css.
 */

type AdminContextVars = { Variables: AppVariables };

/**
 * Pending-change count for the nav badge, set per request by the admin router
 * (see `admin/index.tsx`). Null outside a request or when the count failed.
 */
const currentPendingCount = (): number | null => {
  const count = tryGetContext<AdminContextVars>()?.var.pendingCount;
  return typeof count === "number" ? count : null;
};

const currentPath = (): string => tryGetContext<AdminContextVars>()?.req.path ?? "";

type NavItem = { href: string; label: string; current: (path: string) => boolean };

const NAV_ITEMS: NavItem[] = [
  {
    href: "/admin",
    label: "Toilets",
    current: (path) => path === "/admin" || path === "/admin/" || path.startsWith("/admin/loos"),
  },
  {
    href: "/admin/pending",
    label: "Pending",
    current: (path) => path.startsWith("/admin/pending"),
  },
  {
    href: "/admin/feedback",
    label: "Feedback",
    current: (path) => path.startsWith("/admin/feedback"),
  },
  {
    href: "/admin/users/statistics",
    label: "Statistics",
    current: (path) => path.startsWith("/admin/users"),
  },
];

const PendingCount = () => {
  const count = currentPendingCount();
  if (!count) return null;
  const label = `${count} ${count === 1 ? "change" : "changes"} awaiting review`;
  return (
    <>
      <Badge tone="warning" aria-hidden="true" data-nav-count="">
        {count > 99 ? "99+" : count}
      </Badge>
      <VisuallyHidden>({label})</VisuallyHidden>
    </>
  );
};

/**
 * What the header links to:
 * - "admin": every admin page, and Sign out (the default);
 * - "sign-out": only Sign out (signed in, but not an admin);
 * - "none": no links (signed out, e.g. a failed sign-in).
 */
export type LayoutNav = "admin" | "sign-out" | "none";

const Header = ({ nav }: { nav: LayoutNav }) => {
  const path = currentPath();
  const items = nav === "admin" ? NAV_ITEMS : [];
  return (
    <header class="header admin-header">
      <Center gutter>
        <div class="header__stack admin-header__stack">
          <a href="/admin" class="admin-header__brand" aria-label="Toilet Map admin home">
            <Logo />
            <Tag>Admin</Tag>
          </a>
          {nav !== "none" && (
            <nav aria-label="Admin">
              <ul class="header__nav admin-header__nav">
                {items.map((item) => (
                  <li>
                    <a
                      class="header__link"
                      href={item.href}
                      aria-current={item.current(path) ? "page" : undefined}
                    >
                      <span class="admin-header__label">{item.label}</span>
                      {item.href === "/admin/pending" && <PendingCount />}
                    </a>
                  </li>
                ))}
                <li>
                  <a class="header__link" href="/admin/logout">
                    <span class="admin-header__label">Sign out</span>
                  </a>
                </li>
              </ul>
            </nav>
          )}
        </div>
      </Center>
    </header>
  );
};

export const Layout = (props: {
  title: string;
  children: Child | Promise<unknown>;
  nav?: LayoutNav;
  /** Extra class on <main>, e.g. for a narrow message page. */
  mainClass?: string;
}) =>
  html`<!DOCTYPE html>${(
    <html lang="en">
      <head>
        <meta charset="UTF-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>{props.title} - Toilet Map Admin</title>
        <link rel="preconnect" href="https://fonts.googleapis.com" />
        <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="" />
        <link
          href="https://fonts.googleapis.com/css2?family=Open+Sans:wght@400;500;600;700&display=swap"
          rel="stylesheet"
        />
        <link rel="stylesheet" href="/admin/styles.css" />
      </head>
      <body>
        <a class="admin-skip-link" href="#main">
          Skip to content
        </a>
        <Header nav={props.nav ?? "admin"} />
        <Center as="main" id="main" gutter class={cx("admin-main", props.mainClass)}>
          {props.children as Child}
        </Center>
      </body>
    </html>
  )}`;
