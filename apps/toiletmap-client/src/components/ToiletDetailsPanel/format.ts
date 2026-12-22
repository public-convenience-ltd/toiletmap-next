import { FILTER_BITS } from "@toiletmap/api-contract/limits";
import { DAYS, TIME_ZONE } from "@toiletmap/opening-hours";
import type { IconName } from "toiletmap-design-system";
import { FEATURE_ICONS, FEATURE_LABELS } from "../../api/looFeatures";
import type { LooDetail } from "../../api/loos";
import { removalCategoryLabel } from "../../api/reports";
import { distanceMeters, formatDistance, type LatLng, PANEL_DISTANCE } from "../LooForm/geometry";

/** The distance from the viewer ("350m"), or null when either end is unknown. */
export function distanceText(
  from: LatLng | null | undefined,
  to: LatLng | null | undefined,
): string | null {
  if (!from || !to) return null;
  if (![from.lat, from.lng, to.lat, to.lng].every(Number.isFinite)) return null;
  return formatDistance(distanceMeters(from, to), PANEL_DISTANCE) || null;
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
/** The heading for a toilet with no name. */
export const UNNAMED_TOILET = "Unnamed Toilet";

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
 * recorded (the generic {@link REMOVED_MESSAGE} is shown instead).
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
type FeatureValue = boolean | null;

/** A known answer the panel shows: unknown ones get no row. */
interface Feature {
  label: string;
  icon: IconName;
  value: boolean;
}

const answer = (value: unknown): FeatureValue => (typeof value === "boolean" ? value : null);

/** The heading of the group that says who the toilets are for. */
export const WHO_FOR_HEADING = "These toilets are for…";
export const FEATURES_HEADING = "Features";
/** The line under the lists when an answer is missing, before its link. */
export const KNOW_MORE_TEXT = "Know more?";
export const ADD_DETAILS_LABEL = "Add details";

export type WhoFor = "Everyone" | "Women only" | "Men only" | "Women" | "Men" | "Men (urinal only)";

/**
 * The signs beside the phrase, only where the toilets are known to be for one gender. "Women"
 * and "Men" get none: the other answer is unknown.
 */
export const WHO_FOR_ICONS: Partial<Record<WhoFor, readonly IconName[]>> = {
  "Women only": [FEATURE_ICONS.women],
  "Men only": [FEATURE_ICONS.men],
  "Men (urinal only)": [FEATURE_ICONS.men, FEATURE_ICONS.urinalOnly],
};

export interface WhoForAnswers {
  women: FeatureValue;
  men: FeatureValue;
  allGender: FeatureValue;
  urinalOnly: FeatureValue;
}

/**
 * Who the toilets are for, saying only what is known: null when the answers can't tell (both
 * unknown, both no, or one no and the other unknown). Urinal only makes it "Men (urinal only)"
 * unless another answer contradicts that (for women, for everyone, or not for men).
 * `foldsUrinal`: the phrase already says it, so Urinal only gets no row of its own.
 */
export function whoFor({ women, men, allGender, urinalOnly }: WhoForAnswers): {
  phrase: WhoFor | null;
  foldsUrinal: boolean;
} {
  if (urinalOnly === true && women !== true && men !== false && allGender !== true) {
    return { phrase: "Men (urinal only)", foldsUrinal: true };
  }
  let phrase: WhoFor | null = null;
  if (allGender === true || (women === true && men === true)) phrase = "Everyone";
  else if (women === true && men === false) phrase = "Women only";
  else if (men === true && women === false) phrase = "Men only";
  else if (women === true && men === null) phrase = "Women";
  else if (men === true && women === null) phrase = "Men";
  return { phrase, foldsUrinal: false };
}

export interface FeatureGroups {
  /** "These toilets are for…": null when it can't be told. */
  whoFor: WhoFor | null;
  /** "Features": the known answers, in the legacy panel's order. */
  features: Feature[];
  /** An answer the panel would show is unknown: it asks for more ("Know more?"). */
  incomplete: boolean;
}

/**
 * The panel's two groups: who the toilets are for (from Women, Men, Gender neutral and Urinal
 * only: see {@link whoFor}), then the features in the legacy panel's order, RADAR key only for
 * an accessible toilet and free (noPayment) last. Unknown answers get no row. Urinal only gets
 * one only when it is yes, and then Gender neutral, Children's toilet and Baby changing get
 * none, whatever their answers: they would hide that there are only urinals. Automatic is
 * stored but not shown on the site.
 */
export function getFeatureGroups(toilet: LooDetail): FeatureGroups {
  const women = answer(toilet.women);
  const men = answer(toilet.men);
  const urinalOnly = answer(toilet.urinalOnly);
  const who = whoFor({ women, men, allGender: answer(toilet.allGender), urinalOnly });
  const keys: (keyof typeof FEATURE_ICONS)[] = [
    "accessible",
    ...(toilet.accessible === true ? (["radar"] as const) : []),
    ...(urinalOnly === true ? [] : (["allGender", "children", "babyChange"] as const)),
    // A no says nothing useful, so it gets no row; an unknown is still asked for.
    ...(who.foldsUrinal || urinalOnly === false ? [] : (["urinalOnly"] as const)),
    "noPayment",
  ];
  const features: Feature[] = [];
  let incomplete = false;
  for (const key of keys) {
    const value = answer(toilet[key]);
    if (value === null) incomplete = true;
    else features.push({ label: FEATURE_LABELS[key], icon: FEATURE_ICONS[key], value });
  }
  // "Women" or "Men" leaves the other unknown; no phrase at all, unless both are no.
  const whoKnown =
    who.phrase === null
      ? women === false && men === false
      : who.phrase !== "Women" && who.phrase !== "Men";
  return { whoFor: who.phrase, features, incomplete: incomplete || !whoKnown };
}

/**
 * The features a map row's filter mask (FILTER_BITS) can tell, in the panel's order. The
 * AUTOMATIC bit is not shown on the site.
 */
const MASK_FEATURES: { bit: number; label: string; icon: IconName }[] = [
  { bit: FILTER_BITS.ACCESSIBLE, label: FEATURE_LABELS.accessible, icon: FEATURE_ICONS.accessible },
  { bit: FILTER_BITS.RADAR, label: FEATURE_LABELS.radar, icon: FEATURE_ICONS.radar },
  { bit: FILTER_BITS.ALL_GENDER, label: FEATURE_LABELS.allGender, icon: FEATURE_ICONS.allGender },
  { bit: FILTER_BITS.BABY_CHNG, label: FEATURE_LABELS.babyChange, icon: FEATURE_ICONS.babyChange },
  { bit: FILTER_BITS.NO_PAYMENT, label: FEATURE_LABELS.noPayment, icon: FEATURE_ICONS.noPayment },
];

/**
 * What a map row's filter mask says a toilet has. An unset bit means "no" and "not known"
 * alike, so only the set ones are listed, each as a yes; the Gender neutral bit also says it
 * is for everyone, as the details would.
 */
export function maskFeatureGroups(mask: number): Omit<FeatureGroups, "incomplete"> {
  const has = (bit: number) => (mask & bit) === bit;
  return {
    whoFor: whoFor({
      women: null,
      men: null,
      allGender: has(FILTER_BITS.ALL_GENDER) ? true : null,
      urinalOnly: null,
    }).phrase,
    features: MASK_FEATURES.filter(({ bit }) => has(bit)).map(({ label, icon }) => ({
      label,
      icon,
      value: true,
    })),
  };
}
