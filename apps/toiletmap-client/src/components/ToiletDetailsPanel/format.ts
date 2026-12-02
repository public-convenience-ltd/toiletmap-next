import { DAYS, isOpen24Every, isOpenNow, normaliseOpeningTimes } from "@toiletmap/opening-hours";
import {
  FACILITIES,
  FACILITY_ORDER,
  type FacilityKey,
  type FeatureItem,
  facilityStatement,
  type IconName,
} from "toiletmap-design-system";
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

/** "40 m", "850 m", "1.2 km", "14 km". Metres are rounded to 10 below 1 km. */
export function formatDistance(metres: number): string {
  if (!Number.isFinite(metres) || metres < 0) return "";
  if (metres < 995) return `${Math.max(10, Math.round(metres / 10) * 10)} m`;
  const km = metres / 1000;
  return km < 9.95 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`;
}

/** The distance line ("350 m away"), or null when either end is unknown. */
export function distanceText(
  from: LatLng | null | undefined,
  to: LatLng | null | undefined,
): string | null {
  if (!from || !to) return null;
  if (![from.lat, from.lng, to.lat, to.lng].every(Number.isFinite)) return null;
  const text = formatDistance(haversineMetres(from, to));
  return text ? `${text} away` : null;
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

/**
 * Whether the toilet keeps UK time (Europe/London), so "open now" can be worked out from its
 * hours: Great Britain, Northern Ireland, the Isle of Man and the Channel Islands, and also
 * Ireland, whose clocks always match London's. A coarse box: northern France (Normandy and
 * the Calais coast) is cut out of its south-east corner.
 *
 * Outside it the panel shows the hours without an open / closed verdict, as working out the
 * local time zone from the coordinates would need a time-zone boundary dataset.
 */
export function usesLondonClock(location: LatLng | null | undefined): boolean {
  if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng)) return true;
  const { lat, lng } = location;
  if (lat < 49 || lat > 61 || lng < -11 || lng > 1.8) return false;
  // East of the Channel Islands, south of the English coast: France.
  if (lng > -1.9 && lat < 50.5) return false;
  // The Pas-de-Calais coast, south of Dover.
  if (lng > 1.4 && lat < 51) return false;
  return true;
}

export type StatusTone = "open" | "closed" | "unknown";

/** The open-now badge: "Open · closes 6pm", "Closed · opens 9am tomorrow", … */
export function openStatus(
  openingTimes: LooDetail["openingTimes"] | undefined,
  now: Date,
): { tone: StatusTone; text: string } {
  const status = isOpenNow(openingTimes, now);
  if (status.state === "open") {
    if (status.closesAt) return { tone: "open", text: `Open · closes ${status.closesAt}` };
    return { tone: "open", text: isOpen24Every(openingTimes) ? "Open 24 hours" : "Open now" };
  }
  if (status.state === "closed") {
    return { tone: "closed", text: status.opensAt ? `Closed · opens ${status.opensAt}` : "Closed" };
  }
  return { tone: "unknown", text: "Hours not known" };
}

/**
 * The status for a toilet outside UK time, as we can't tell its local time. Open 24 hours
 * and closed every day hold in any time zone; otherwise it says only that the hours are local
 * ones, with no verdict. The week itself is under Opening hours, so it isn't repeated here,
 * and the badge stays short enough for the sheet's one-line header.
 */
export function hoursOnlyStatus(openingTimes: LooDetail["openingTimes"] | undefined): {
  tone: StatusTone;
  text: string;
} {
  if (!Array.isArray(openingTimes) || openingTimes.length !== DAYS.length) {
    return { tone: "unknown", text: "Hours not known" };
  }
  if (isOpen24Every(openingTimes)) return { tone: "open", text: "Open 24 hours" };
  if (normaliseOpeningTimes(openingTimes).every((day) => day.length !== 2)) {
    return { tone: "closed", text: "Closed" };
  }
  return { tone: "unknown", text: LOCAL_HOURS_STATUS };
}

/** The status outside UK time when the toilet keeps hours: no open / closed verdict. */
export const LOCAL_HOURS_STATUS = "Hours in local time";

/** The first area's name ("Hackney"), or null. */
export function areaName(toilet: Pick<LooDetail, "area">): string | null {
  const areas = toilet.area;
  if (!Array.isArray(areas)) return null;
  for (const area of areas) {
    const name =
      area && typeof area === "object" && typeof (area as { name?: unknown }).name === "string"
        ? (area as { name: string }).name.trim()
        : "";
    if (name) return name;
  }
  return null;
}

/** "Hackney · 350 m away", "Hackney", "350 m away", or null. */
export function whereText(area: string | null, distance: string | null): string | null {
  const parts = [area, distance].filter((part): part is string => !!part);
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function formatDate(iso: string | null): string {
  if (!iso) return "Unknown";
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(new Date(iso));
}

const DAY_MS = 86_400_000;

/** "today", "yesterday", "5 days ago", "3 months ago", "2 years ago". */
export function relativeAge(thenMs: number, nowMs: number): string {
  const days = Math.floor(Math.max(0, nowMs - thenMs) / DAY_MS);
  if (days < 1) return "today";
  if (days < 2) return "yesterday";
  if (days < 31) return `${days} days ago`;
  if (days < 365) {
    const months = Math.max(1, Math.floor(days / 30.44));
    return months === 1 ? "1 month ago" : `${months} months ago`;
  }
  const years = Math.floor(days / 365) || 1;
  return years === 1 ? "1 year ago" : `${years} years ago`;
}

/** After this long without a check or an edit, the freshness line turns to the warning tone. */
export const STALE_AFTER_MS = 365 * DAY_MS;

export interface Freshness {
  /** "Checked 2 years ago", "Updated 3 months ago", or "Not checked yet". */
  text: string;
  /** The exact date ("2 March 2024") for the hover title and screen readers, or null. */
  date: string | null;
  /** The ISO time, for `<time datetime>`, or null. */
  iso: string | null;
  /** Over 12 months since anyone checked or changed it. */
  stale: boolean;
}

/**
 * When someone last confirmed the toilet: whichever of the last verification ("Checked") and
 * the last edit ("Updated") is more recent (verifying doesn't bump `updatedAt`, and an edit
 * doesn't verify).
 */
export function freshness(
  verifiedAt: string | null | undefined,
  updatedAt: string | null | undefined,
  now: Date,
): Freshness {
  const time = (iso: string | null | undefined) => {
    const ms = iso ? Date.parse(iso) : Number.NaN;
    return Number.isFinite(ms) ? ms : null;
  };
  const verified = time(verifiedAt);
  const updated = time(updatedAt);
  const useVerified = verified !== null && (updated === null || verified >= updated);
  const ms = useVerified ? verified : updated;
  const iso = useVerified ? (verifiedAt ?? null) : (updatedAt ?? null);
  if (ms === null) return { text: "Not checked yet", date: null, iso: null, stale: true };
  return {
    text: `${useVerified ? "Checked" : "Updated"} ${relativeAge(ms, now.getTime())}`,
    date: formatDate(iso),
    iso,
    stale: now.getTime() - ms > STALE_AFTER_MS,
  };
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
 * Why a removed toilet was removed, as labelled facts: the category ("Permanently closed or
 * demolished") and the reporter's words. A reason that only restates the category ("Reported
 * as not open to the public." under "Not open to the public") is left out.
 */
export function removalDetails(toilet: LooDetail): {
  category: string | null;
  reason: string | null;
} {
  const label = removalCategoryLabel(toilet.removalCategory);
  const given = typeof toilet.removalReason === "string" ? toilet.removalReason.trim() : "";
  const reason = label && restates(given, toilet.removalCategory, label) ? "" : given;
  return { category: label, reason: reason || null };
}

/** "Free", "Paid" or "Paid: 20p", or null when it isn't known whether it costs anything. */
export function paymentText(
  toilet: Pick<LooDetail, "noPayment" | "paymentDetails">,
): string | null {
  if (toilet.noPayment === true) return FACILITIES.noPayment.yes;
  if (toilet.noPayment === false) {
    const details = typeof toilet.paymentDetails === "string" ? toilet.paymentDetails.trim() : "";
    return details ? `${FACILITIES.noPayment.no}: ${details}` : FACILITIES.noPayment.no;
  }
  return null;
}

export interface Essential {
  key: "cost" | "access" | "radar" | "urinalOnly";
  text: string;
  icon: IconName;
  tone: "neutral" | "success" | "warning";
}

/**
 * The essentials, in fixed slots: cost and access always (saying "not known" when they
 * aren't), then, in the warning tone and only when true, the limits (a RADAR key, urinals
 * only).
 */
export function essentials(toilet: LooDetail): Essential[] {
  const cost = paymentText(toilet);
  const list: Essential[] = [
    {
      key: "cost",
      text: cost ?? FACILITIES.noPayment.unknown,
      icon: FACILITIES.noPayment.icon,
      tone: toilet.noPayment === true ? "success" : "neutral",
    },
    {
      key: "access",
      text: facilityStatement("accessible", toilet.accessible),
      icon: FACILITIES.accessible.icon,
      tone: toilet.accessible === true ? "success" : "neutral",
    },
  ];
  if (toilet.radar === true) {
    list.push({
      key: "radar",
      text: FACILITIES.radar.yes,
      icon: FACILITIES.radar.icon,
      tone: "warning",
    });
  }
  if (toilet.urinalOnly === true) {
    list.push({
      key: "urinalOnly",
      text: FACILITIES.urinalOnly.yes,
      icon: FACILITIES.urinalOnly.icon,
      tone: "warning",
    });
  }
  return list;
}

/**
 * The facilities list, in the shared fixed order, without what the essentials already say:
 * cost and access always, and a limit (RADAR key, urinals only) when it is true.
 */
export function facilityItems(toilet: LooDetail): FeatureItem[] {
  return FACILITY_ORDER.filter((key: FacilityKey) => {
    if (key === "noPayment" || key === "accessible") return false;
    if ((key === "radar" || key === "urinalOnly") && toilet[key] === true) return false;
    return true;
  }).map((key) => {
    const value = toilet[key];
    return {
      key,
      label: FACILITIES[key].label,
      icon: FACILITIES[key].icon,
      value: typeof value === "boolean" ? value : null,
    };
  });
}
