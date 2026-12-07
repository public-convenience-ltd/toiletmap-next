/** Dates for the admin's review pages: a short relative time, and the full date beside it. */

const fullDate = new Intl.DateTimeFormat("en-GB", {
  weekday: "short",
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/London",
});

/** "Mon, 7 Dec 2026, 14:05" in UK time. */
export const formatDateTime = (date: Date): string => fullDate.format(date);

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const ago = (count: number, unit: string) => `${count} ${unit}${count === 1 ? "" : "s"} ago`;

/**
 * "just now", "5 minutes ago", "3 hours ago", "2 days ago", "4 months ago", "1 year ago".
 * A time in the future (clock skew) reads as "just now".
 */
export const relativeTime = (date: Date, now: Date = new Date()): string => {
  const elapsed = now.getTime() - date.getTime();
  if (elapsed < MINUTE) return "just now";
  if (elapsed < HOUR) return ago(Math.floor(elapsed / MINUTE), "minute");
  if (elapsed < DAY) return ago(Math.floor(elapsed / HOUR), "hour");
  if (elapsed < 30 * DAY) return ago(Math.floor(elapsed / DAY), "day");
  if (elapsed < 365 * DAY) return ago(Math.floor(elapsed / (30 * DAY)), "month");
  return ago(Math.floor(elapsed / (365 * DAY)), "year");
};
