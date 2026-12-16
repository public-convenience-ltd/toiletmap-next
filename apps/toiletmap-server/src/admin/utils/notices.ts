/**
 * Notices after an admin form post. The handler redirects with a fixed code (`?notice=deleted`),
 * never free text, and the page looks the code up in its own table, so nothing user-controlled
 * is reflected into the page.
 */
import type { NoticeTone } from "../components/ds";

/** A page's notices, by code. */
export type NoticeTable = Record<string, { tone: NoticeTone; text: string }>;

/**
 * The notice for `code`, or null when it is missing or not one of the table's own codes
 * (`Object.hasOwn`, so `toString` and the like are not codes).
 */
export const findNotice = <T extends NoticeTable>(
  notices: T,
  code: string | null | undefined,
): T[keyof T] | null => (code && Object.hasOwn(notices, code) ? notices[code as keyof T] : null);

/** `href` with `notice=<code>` added to its query. */
export const withNotice = (href: string, code: string) =>
  `${href}${href.includes("?") ? "&" : "?"}notice=${code}`;
