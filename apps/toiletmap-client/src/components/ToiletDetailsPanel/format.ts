import { DAYS, TIME_ZONE } from "@toiletmap/opening-hours";
import type { IconName } from "toiletmap-design-system";
import type { LooDetail } from "../../api/loos";
import { removalCategoryLabel } from "../../api/reports";

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in metres (haversine). */
export function haversineMetres(a: LatLng, b: LatLng): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * The legacy panel's distance: "40m", "350m", "1.2km" (metres rounded, kilometres to one
 * decimal place). Empty for nonsense.
 */
export function formatDistance(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return "";
  if (metres < 1000) return `${Math.round(metres)}m`;
  return `${Math.round(metres / 100) / 10}km`;
}

/** The distance from the viewer ("350m"), or null when either end is unknown. */
export function distanceText(
  from: LatLng | null | undefined,
  to: LatLng | null | undefined,
): string | null {
  if (!from || !to) return null;
  if (![from.lat, from.lng, to.lat, to.lng].every(Number.isFinite)) return null;
  return formatDistance(haversineMetres(from, to)) || null;
}

export interface PlatformInfo {
  userAgent?: string;
  platform?: string;
}

/** iPhone, iPad (including iPadOS, which reports itself as a Mac) and macOS. */
export function isApplePlatform(info: PlatformInfo): boolean {
  const ua = info.userAgent ?? "";
  const platform = info.platform ?? "";
  return (
    /iPhone|iPad|iPod|Macintosh|Mac OS X/i.test(ua) || /^(Mac|iPhone|iPad|iPod)/i.test(platform)
  );
}

/** Walking directions: Apple Maps on Apple platforms, Google Maps everywhere else. */
export function directionsUrl(
  location: LatLng,
  info: PlatformInfo = typeof navigator === "undefined"
    ? {}
    : { userAgent: navigator.userAgent, platform: navigator.platform },
): string {
  const point = `${location.lat},${location.lng}`;
  if (isApplePlatform(info)) {
    return `https://maps.apple.com/?daddr=${point}&dirflg=w`;
  }
  return `https://www.google.com/maps/dir/?api=1&destination=${point}&travelmode=walking`;
}

let londonDateFormatter: Intl.DateTimeFormat | null = null;

/**
 * "16/11/2026, 10:31 PM": the legacy panel's date and time (date-fns "dd/MM/yyyy, hh:mm aa"),
 * in Europe/London. Null for a missing or invalid date.
 */
export function formatDateTime(iso: string | null | undefined): string | null {
  const ms = iso ? Date.parse(iso) : Number.NaN;
  if (!Number.isFinite(ms)) return null;
  londonDateFormatter ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h12",
  });
  const parts = londonDateFormatter.formatToParts(new Date(ms));
  const get = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const hour = get("hour").padStart(2, "0");
  const period = get("dayPeriod").replace(/\./g, "").toUpperCase();
  return `${get("day")}/${get("month")}/${get("year")}, ${hour}:${get("minute")} ${period}`;
}

const MINUTE_MS = 60_000;

/**
 * Which date the panel shows, by the legacy rule: the last verification when the toilet
 * hasn't been updated more than a minute after it (verifying used to touch `updatedAt`),
 * else the last update.
 */
export function lastChecked(
  verifiedAt: string | null | undefined,
  updatedAt: string | null | undefined,
): { label: "verified" | "updated"; iso: string | null } {
  const time = (iso: string | null | undefined) => {
    const ms = iso ? Date.parse(iso) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  const verified = time(verifiedAt);
  const updated = time(updatedAt);
  if (verified !== null && (updated === null || updated < verified + MINUTE_MS)) {
    return { label: "verified", iso: verifiedAt ?? null };
  }
  return { label: "updated", iso: updated === null ? null : (updatedAt ?? null) };
}

/** "Last verified: 16/11/2026, 10:31 PM" or "Last updated: …" (see {@link lastChecked}). */
export function freshnessLine(
  verifiedAt: string | null | undefined,
  updatedAt: string | null | undefined,
): string {
  const { label, iso } = lastChecked(verifiedAt, updatedAt);
  return `Last ${label}: ${formatDateTime(iso) ?? "Unknown"}`;
}

/** Monday first, as `openingTimes` is. */
export const WEEKDAYS = DAYS;

/**
 * One day's hours as the legacy panel showed them: "07:30 - 20:30", "24 Hours" (open and
 * close the same, i.e. 00:00-00:00), "Closed" ([]) or "Unknown".
 */
export function timeRangeLabel(range: readonly string[] | null | undefined): string {
  if (Array.isArray(range) && range.length === 0) return "Closed";
  if (Array.isArray(range) && range.length === 2) {
    if (range[0] === range[1]) return "24 Hours";
    return range.join(" - ");
  }
  return "Unknown";
}

export const REMOVED_MESSAGE = "This toilet has been removed from the map";

/**
 * The sentence the server stores as `removalReason` when a report gives no details
 * (loo.service.ts): it only restates the category.
 */
const DEFAULT_REMOVAL_REASONS: Record<string, string> = {
  permanently_closed: "Reported as permanently closed.",
  does_not_exist: "Reported as not existing at this location.",
  not_public: "Reported as not open to the public.",
  duplicate: "Reported as a duplicate of another toilet.",
  other: "Reported as no longer available.",
};

/** Whether `reason` says no more than the category already does. */
function restates(reason: string, category: unknown, label: string): boolean {
  const plain = (text: string) =>
    text
      .toLowerCase()
      .replace(/^reported as\s+/, "")
      .replace(/[.!\s]+$/, "");
  const defaultReason = typeof category === "string" ? DEFAULT_REMOVAL_REASONS[category] : null;
  return reason === defaultReason || plain(reason) === plain(label);
}

/**
 * "Removed from the map: <category> — <reason>" for a removed toilet, or null when neither is
 * recorded (the generic {@link REMOVED_MESSAGE} is shown instead). Public reads leave the
 * reason out (the website's GETs carry no token), so the panel normally shows the category
 * alone.
 */
export function removalSummary(toilet: LooDetail): string | null {
  const label = removalCategoryLabel(toilet.removalCategory);
  const given = typeof toilet.removalReason === "string" ? toilet.removalReason.trim() : "";
  // A reason that only restates the category ("Reported as not open to the public." under
  // "Not open to the public") says nothing new: show the category alone.
  const reason = label && restates(given, toilet.removalCategory, label) ? "" : given;
  if (!label && !reason) return null;
  return `Removed from the map${label ? `: ${label}` : ""}${reason ? ` — ${reason}` : ""}`;
}

/** A feature's answer: yes, no, or not known (null, or missing from older records). */
export type FeatureValue = boolean | null;

export interface Feature {
  label: string;
  icon: IconName;
  value: FeatureValue;
}

const answer = (value: unknown): FeatureValue => (typeof value === "boolean" ? value : null);

/**
 * The feature rows, as the legacy panel listed them: RADAR Key only for an accessible
 * toilet, and "Free" last (noPayment).
 */
export function getFeatures(toilet: LooDetail): Feature[] {
  return [
    { label: "Women", icon: "person-dress", value: answer(toilet.women) },
    { label: "Men", icon: "person", value: answer(toilet.men) },
    { label: "Accessible", icon: "wheelchair-move", value: answer(toilet.accessible) },
    ...(toilet.accessible === true
      ? [{ label: "RADAR Key", icon: "key" as const, value: answer(toilet.radar) }]
      : []),
    { label: "Gender Neutral", icon: "toilet", value: answer(toilet.allGender) },
    { label: "Children", icon: "child", value: answer(toilet.children) },
    { label: "Baby Changing", icon: "baby", value: answer(toilet.babyChange) },
    { label: "Urinal Only", icon: "toilet", value: answer(toilet.urinalOnly) },
    { label: "Automatic", icon: "gear", value: answer(toilet.automatic) },
    { label: "Free", icon: "sterling-sign", value: answer(toilet.noPayment) },
  ];
}
