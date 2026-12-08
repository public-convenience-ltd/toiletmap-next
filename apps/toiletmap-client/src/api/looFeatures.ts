import type { LooDetail } from "./loos";

/**
 * What the site calls each of a toilet's features, in sentence case. The map's filters, the
 * details panel, the add/edit form, the review sheet, the explorer and a toilet page's
 * description all read their wording from here. The form asks some of these as a question
 * ("Is it free to use?"); those questions live with the form.
 */
export const FEATURE_LABELS = {
  women: "Women",
  men: "Men",
  allGender: "All gender",
  children: "Children",
  accessible: "Accessible",
  radar: "RADAR key",
  babyChange: "Baby changing",
  urinalOnly: "Urinal only",
  automatic: "Automatic",
  attended: "Attended",
  noPayment: "Free",
} as const satisfies Partial<Record<keyof LooDetail, string>>;
