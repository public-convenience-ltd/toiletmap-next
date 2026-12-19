import type { IconName } from "toiletmap-design-system";
import type { LooDetail } from "./loos";

/** A toilet's yes / no / unknown features: every nullable-boolean field but `active`. */
type LooFeatureKey = Exclude<
  { [K in keyof LooDetail]-?: LooDetail[K] extends boolean | null ? K : never }[keyof LooDetail],
  "active"
>;

/**
 * What the site calls each of a toilet's features, in sentence case. The map's filters, the
 * details panel, the add/edit form, the review sheet, the explorer and a toilet page's
 * description all read their wording from here. The form asks some of these as a question
 * ("Is it free to use?"); those questions live with the form.
 */
export const FEATURE_LABELS = {
  women: "Women",
  men: "Men",
  allGender: "Gender neutral",
  children: "Children's toilet",
  accessible: "Accessible",
  radar: "RADAR key",
  babyChange: "Baby changing",
  urinalOnly: "Urinal only",
  automatic: "Automatic",
  attended: "Attended",
  noPayment: "Free",
} as const satisfies Record<LooFeatureKey, string>;

/**
 * Each feature's icon, beside its label wherever the site shows one: the map's filters, the
 * details panel and the explorer. Attended and Automatic have none because the site does not
 * show them with one (Automatic is not shown at all).
 * Urinal only shares Gender neutral's toilet icon: the sprite has no urinal icon.
 */
export const FEATURE_ICONS = {
  women: "person-dress",
  men: "person",
  allGender: "toilet",
  children: "child",
  accessible: "wheelchair-move",
  radar: "key",
  babyChange: "baby",
  urinalOnly: "toilet",
  noPayment: "sterling-sign",
} as const satisfies Record<Exclude<LooFeatureKey, "attended" | "automatic">, IconName>;

/**
 * The features named in full, for a toilet page's schema.org amenities, where a bare
 * "Accessible" or "Men" would be unclear to a machine. The price is not an amenity there
 * (`isAccessibleForFree`), so it has none.
 */
export const FEATURE_DESCRIPTIONS = {
  accessible: "Wheelchair accessible",
  radar: "RADAR key",
  babyChange: "Baby changing",
  allGender: "Gender-neutral toilets",
  men: "Men's toilets",
  women: "Women's toilets",
  children: "Children's toilets",
  automatic: "Automatic",
  attended: "Attended",
  urinalOnly: "Urinal only",
} as const satisfies Record<Exclude<LooFeatureKey, "noPayment">, string>;
