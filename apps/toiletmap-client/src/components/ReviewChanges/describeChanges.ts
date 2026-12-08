import { summariseOpeningTimes } from "@toiletmap/opening-hours";
import type { OpeningTimes } from "toiletmap-design-system";
import type { LatLng } from "../LooForm/geometry";
import {
  bearingDegrees,
  type CompassPoint,
  compassPoint,
  describeMove as describeLocationMove,
} from "../LooForm/LocationPicker/move";
import {
  FIELD_LABELS,
  type LooFormMode,
  type LooFormState,
  type LooPayload,
  type LooPayloadKey,
  TRI_STATE_FIELDS,
  type TriStateField,
  triToBool,
} from "../LooForm/payload";

/** One line of the review sheet: "Label: from → to", or "Label: to" when there's no `from`. */
export interface ReviewItem {
  field: LooPayloadKey;
  label: string;
  from?: string;
  to: string;
}

/**
 * Fields the review sheet names in full, where the form's short label would be unclear on a
 * line of its own ("Free: Yes"). Every other field is named as the form names it.
 */
const FULL_NAMES: Partial<Record<LooPayloadKey, string>> = {
  accessible: "Wheelchair accessible",
  radar: "Needs a RADAR key",
  noPayment: "Free to use",
  automatic: "Automatic toilet",
};

/** The review sheet's name for a field. */
const reviewLabel = (field: LooPayloadKey): string => FULL_NAMES[field] ?? FIELD_LABELS[field];

/** Every field, in the order the form asks the questions: the review sheet's order. */
const FIELD_ORDER = Object.keys({
  name: true,
  location: true,
  women: true,
  men: true,
  allGender: true,
  children: true,
  urinalOnly: true,
  babyChange: true,
  accessible: true,
  radar: true,
  noPayment: true,
  paymentDetails: true,
  openingTimes: true,
  notes: true,
  automatic: true,
} satisfies Record<LooPayloadKey, true>) as LooPayloadKey[];

const TRI_FIELDS = new Set<string>(TRI_STATE_FIELDS);

const NOTHING = "Nothing";

/** Matches the form's own Yes / No / Don't know answers. */
export const describeBoolean = (value: boolean | null | undefined): string =>
  value === true ? "Yes" : value === false ? "No" : "Don't know";

const describeText = (value: string | null | undefined): string => {
  const trimmed = (value ?? "").trim();
  return trimmed.length ? trimmed : NOTHING;
};

/** Initial great-circle bearing from `a` to `b`, as one of eight compass directions. */
export const compassDirection = (a: LatLng, b: LatLng): CompassPoint =>
  compassPoint(bearingDegrees(a, b));

/**
 * "Moved 23 m north-east": the same words (and distance format) as the line under the
 * picker's map. "Placed on the map" when there was no location before.
 */
export function describeMove(from: LatLng | null, to: LatLng): string {
  if (!from) return "Placed on the map";
  return describeLocationMove(from, to).label;
}

export const describeOpeningTimes = (value: OpeningTimes | null | undefined): string =>
  summariseOpeningTimes(value ?? null);

const fromValue = (field: LooPayloadKey, initialForm: LooFormState): string => {
  if (TRI_FIELDS.has(field)) return describeBoolean(triToBool(initialForm[field as TriStateField]));
  switch (field) {
    case "openingTimes":
      return describeOpeningTimes(initialForm.openingTimes);
    case "name":
    case "notes":
    case "paymentDetails":
      return describeText(initialForm[field]);
    default:
      return "";
  }
};

const toValue = (field: LooPayloadKey, payload: LooPayload): string => {
  if (TRI_FIELDS.has(field)) return describeBoolean(payload[field as TriStateField]);
  switch (field) {
    case "openingTimes":
      return describeOpeningTimes(payload.openingTimes);
    case "name":
    case "notes":
    case "paymentDetails":
      return describeText(payload[field]);
    default:
      return "";
  }
};

/**
 * The review sheet's lines for a save, built from the request body so the sheet shows
 * exactly what will be sent.
 *
 * - edit: one "old → new" line per changed key.
 * - add: one line per answered question (unanswered "Don't know" ones are left out), and no
 *   line for the location.
 */
export function describeChanges({
  mode,
  initialForm,
  payload,
}: {
  mode: LooFormMode;
  initialForm: LooFormState;
  payload: LooPayload;
}): ReviewItem[] {
  const items: ReviewItem[] = [];
  for (const field of FIELD_ORDER) {
    if (!(field in payload)) continue;
    const label = reviewLabel(field);

    if (field === "location") {
      // Adding, the pin is where the toilet is: there is nothing to say about it here.
      if (!payload.location || mode === "add") continue;
      items.push({ field, label, to: describeMove(initialForm.location, payload.location) });
      continue;
    }

    if (mode === "add") {
      const value = payload[field];
      if (value === null || value === undefined) continue;
      items.push({ field, label, to: toValue(field, payload) });
      continue;
    }

    items.push({ field, label, from: fromValue(field, initialForm), to: toValue(field, payload) });
  }
  return items;
}
