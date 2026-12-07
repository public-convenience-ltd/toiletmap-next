import { summariseOpeningTimes } from "@toiletmap/opening-hours";

/**
 * Plain-English labels and values for a report's diff (field name → previous/current),
 * shared by the toilet page's history and the statistics page.
 */

const numberFormatter = new Intl.NumberFormat("en-GB");
const coordinateFormatter = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 5 });

const diffLabelMap: Record<string, string> = {
  accessible: "Accessible",
  active: "Active status",
  notes: "Public notes",
  paymentDetails: "Payment details",
  payment_details: "Payment details",
  removalReason: "Removal reason",
  removal_reason: "Removal reason",
  removalCategory: "Removal category",
  removal_category: "Removal category",
  duplicateOf: "Duplicate of",
  duplicate_of: "Duplicate of",
  verifiedAt: "Verification date",
  verified_at: "Verification date",
  updated_at: "Last updated",
  openingTimes: "Opening hours",
  opening_times: "Opening hours",
  noPayment: "Free to use",
  no_payment: "Free to use",
  babyChange: "Baby change",
  baby_change: "Baby change",
  radar: "Radar key",
  area_id: "Area",
};

export const formatDiffLabel = (field: string) => {
  if (diffLabelMap[field]) return diffLabelMap[field];
  return field
    .replace(/_/g, " ")
    .replace(
      /([a-z])([A-Z])/g,
      (_match, last: string, next: string) => `${last} ${next.toLowerCase()}`,
    )
    .replace(/^\w/, (char) => char.toUpperCase());
};

const coordinatesOf = (value: object): { lat: number; lng: number } | null => {
  const record = value as { lat?: unknown; lng?: unknown; coordinates?: unknown };
  if (typeof record.lat === "number" && typeof record.lng === "number") {
    return { lat: record.lat, lng: record.lng };
  }
  if (Array.isArray(record.coordinates) && record.coordinates.length >= 2) {
    const [lng, lat] = record.coordinates;
    if (typeof lat === "number" && typeof lng === "number") return { lat, lng };
  }
  return null;
};

const isOpeningTimes = (value: unknown[]) =>
  value.length === 7 && value.every((day) => Array.isArray(day));

export const formatDiffValue = (value: unknown): string => {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return numberFormatter.format(value);
  if (Array.isArray(value)) {
    if (isOpeningTimes(value)) return summariseOpeningTimes(value as string[][]);
    return value.length === 0 ? "—" : value.map((item) => formatDiffValue(item)).join(", ");
  }
  if (typeof value === "object") {
    const point = coordinatesOf(value);
    if (point) {
      return `${coordinateFormatter.format(point.lat)}, ${coordinateFormatter.format(point.lng)}`;
    }
    return JSON.stringify(value);
  }
  return String(value);
};
