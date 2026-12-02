import type { IconName } from "../components/Icon/Icon";

/**
 * The shared facility vocabulary: one label, short label, icon, polarity and help text per
 * toilet field, so the details panel, the map filters, the add/edit form, the review of a
 * change and the page's meta all say the same thing about the same fact.
 *
 * Keys are the API's field names (LooResponse). `noPayment` is phrased as "Free" so that yes
 * is the good answer, like the others.
 */
export type FacilityKey =
  | "noPayment"
  | "accessible"
  | "radar"
  | "urinalOnly"
  | "allGender"
  | "men"
  | "women"
  | "children"
  | "babyChange"
  | "automatic"
  | "attended";

/**
 * Whether "yes" helps or limits a visitor:
 * - "good": yes is a reason to go there (free, accessible, baby changing);
 * - "limit": yes restricts who can use it (needs a RADAR key, urinals only), so it is shown in
 *   the warning tone, and only when true;
 * - "neutral": a plain fact (men's, women's, automatic).
 */
export type FacilityPolarity = "good" | "limit" | "neutral";

export interface FacilityTerm {
  key: FacilityKey;
  /** The fact as a plain statement, for a list row or a form question ("Baby changing"). */
  label: string;
  /** For a chip, a filter or anywhere tight ("Accessible"). */
  shortLabel: string;
  icon: IconName;
  polarity: FacilityPolarity;
  /** One sentence on what it means, for the form's hint and a tooltip. */
  help: string;
  /** The statement when the answer is yes, no and not known ("Free", "Paid", "Cost not known"). */
  yes: string;
  no: string;
  unknown: string;
}

const term = (t: FacilityTerm) => t;

export const FACILITIES: Readonly<Record<FacilityKey, FacilityTerm>> = {
  noPayment: term({
    key: "noPayment",
    label: "Free to use",
    shortLabel: "Free",
    icon: "sterling-sign",
    polarity: "good",
    help: "Whether it costs anything to use.",
    yes: "Free",
    no: "Paid",
    unknown: "Cost not known",
  }),
  accessible: term({
    key: "accessible",
    label: "Wheelchair accessible",
    shortLabel: "Accessible",
    icon: "wheelchair-move",
    polarity: "good",
    help: "A toilet a wheelchair user can get into and use.",
    yes: "Wheelchair accessible",
    no: "Not accessible",
    unknown: "Accessibility not known",
  }),
  radar: term({
    key: "radar",
    label: "Needs a RADAR key",
    shortLabel: "RADAR key",
    icon: "key",
    polarity: "limit",
    help: "RADAR keys open locked accessible toilets.",
    yes: "Needs a RADAR key",
    no: "No RADAR key needed",
    unknown: "RADAR key not known",
  }),
  urinalOnly: term({
    key: "urinalOnly",
    label: "Urinals only",
    shortLabel: "Urinals only",
    icon: "toilet",
    polarity: "limit",
    help: "There are urinals but no cubicles.",
    yes: "Urinals only, no cubicles",
    no: "Has cubicles",
    unknown: "Cubicles not known",
  }),
  allGender: term({
    key: "allGender",
    label: "All-gender",
    shortLabel: "All-gender",
    icon: "person-half-dress",
    polarity: "good",
    help: "One toilet anyone can use.",
    yes: "All-gender",
    no: "Not all-gender",
    unknown: "All-gender not known",
  }),
  men: term({
    key: "men",
    label: "Men's toilets",
    shortLabel: "Men",
    icon: "person",
    polarity: "neutral",
    help: "Has toilets for men.",
    yes: "Men's toilets",
    no: "No men's toilets",
    unknown: "Men's toilets not known",
  }),
  women: term({
    key: "women",
    label: "Women's toilets",
    shortLabel: "Women",
    icon: "person-dress",
    polarity: "neutral",
    help: "Has toilets for women.",
    yes: "Women's toilets",
    no: "No women's toilets",
    unknown: "Women's toilets not known",
  }),
  children: term({
    key: "children",
    label: "Children's toilets",
    shortLabel: "Children",
    icon: "child",
    polarity: "good",
    help: "Has toilets sized for children.",
    yes: "Children's toilets",
    no: "No children's toilets",
    unknown: "Children's toilets not known",
  }),
  babyChange: term({
    key: "babyChange",
    label: "Baby changing",
    shortLabel: "Baby changing",
    icon: "baby",
    polarity: "good",
    help: "Somewhere to change a baby's nappy.",
    yes: "Baby changing",
    no: "No baby changing",
    unknown: "Baby changing not known",
  }),
  automatic: term({
    key: "automatic",
    label: "Automatic",
    shortLabel: "Automatic",
    icon: "gear",
    polarity: "neutral",
    help: "An automatic, self-cleaning toilet.",
    yes: "Automatic",
    no: "Not automatic",
    unknown: "Automatic not known",
  }),
  attended: term({
    key: "attended",
    label: "Staffed",
    shortLabel: "Staffed",
    icon: "id-badge",
    polarity: "good",
    help: "Someone looks after it while it's open.",
    yes: "Staffed",
    no: "Not staffed",
    unknown: "Staffing not known",
  }),
};

/**
 * The fixed order facilities are listed in: cost and access first (the details panel shows
 * those as essentials), the limits next, then who it is for, then the rest.
 */
export const FACILITY_ORDER: readonly FacilityKey[] = [
  "noPayment",
  "accessible",
  "radar",
  "urinalOnly",
  "allGender",
  "women",
  "men",
  "children",
  "babyChange",
  "attended",
  "automatic",
];

/** The statement for an answer: `yes`, `no` or `unknown` (null, undefined or anything else). */
export function facilityStatement(key: FacilityKey, value: unknown): string {
  const t = FACILITIES[key];
  if (value === true) return t.yes;
  if (value === false) return t.no;
  return t.unknown;
}
