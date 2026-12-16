/**
 * Pure helpers for the review queue (`/admin/pending`): field labels, how values are shown,
 * removal-category labels, what a change would modify, whether the toilet changed after the
 * change was sent, and what other changes to it are waiting. Stored payloads are read by
 * services/pending-change/payloads.ts. No rendering here: see view.tsx. Unit tests:
 * test/unit/admin-pending-format.test.ts.
 */
import { formatRange, SHORT_DAYS, sameDay } from "@toiletmap/opening-hours";
import { diffMutation, isStaleBase } from "../../../services/loo/diff";
import type {
  LooMutationAttributes,
  LooResponse,
  RemovalCategory,
} from "../../../services/loo/types";
import type { PayloadIssue, PendingChangeRead } from "../../../services/pending-change/payloads";
import type {
  AreaContext,
  SameToilet,
} from "../../../services/pending-change/pending-change.service";

export type FieldKey = keyof LooMutationAttributes;

/** Plain labels for the fields a change can set, in the order the queue lists them. */
export const FIELD_LABELS: Record<FieldKey, string> = {
  active: "On the map",
  removalCategory: "Removal category",
  removalReason: "Removal reason",
  duplicateOf: "Duplicate of",
  name: "Name",
  location: "Location",
  areaId: "Area",
  accessible: "Accessible",
  radar: "RADAR key",
  noPayment: "Free to use",
  paymentDetails: "Payment details",
  openingTimes: "Opening hours",
  women: "Women",
  men: "Men",
  allGender: "All gender",
  children: "Children",
  urinalOnly: "Urinal only",
  babyChange: "Baby change",
  attended: "Attended",
  automatic: "Automatic",
  notes: "Notes",
};

const FIELD_ORDER = Object.keys(FIELD_LABELS) as FieldKey[];

/** Yes / No / Not known fields. */
const TRI_STATE_FIELDS = new Set<FieldKey>([
  "active",
  "accessible",
  "radar",
  "noPayment",
  "women",
  "men",
  "allGender",
  "children",
  "urinalOnly",
  "babyChange",
  "attended",
  "automatic",
]);

/** Moderator-facing names for removal categories. */
export const REMOVAL_CATEGORY_LABELS: Record<RemovalCategory, string> = {
  permanently_closed: "Permanently closed",
  does_not_exist: "Does not exist",
  not_public: "Not open to the public",
  duplicate: "Duplicate",
  other: "Something else",
};

/** The label for a stored removal category, or null for none or an unknown value. */
export const categoryLabel = (category: string | null | undefined): string | null =>
  category && Object.hasOwn(REMOVAL_CATEGORY_LABELS, category)
    ? REMOVAL_CATEGORY_LABELS[category as RemovalCategory]
    : null;

/** A value as the queue shows it: one line of text, or one line per day for opening hours. */
export type DisplayValue =
  | { kind: "text"; text: string }
  | { kind: "week"; days: Array<{ day: string; hours: string }> };

const text = (value: string): DisplayValue => ({ kind: "text", text: value });

const coordinate = new Intl.NumberFormat("en-GB", {
  minimumFractionDigits: 5,
  maximumFractionDigits: 5,
});

const isWeek = (value: unknown): value is unknown[][] =>
  Array.isArray(value) && value.length === 7 && value.every((day) => Array.isArray(day));

/** One field's value in plain words. */
export const formatValue = (key: FieldKey, value: unknown): DisplayValue => {
  if (key === "openingTimes") {
    if (!isWeek(value)) return text("Not known");
    return {
      kind: "week",
      days: value.map((day, index) => ({
        day: SHORT_DAYS[index] ?? `Day ${index + 1}`,
        hours: formatRange(day.map(String)),
      })),
    };
  }
  if (TRI_STATE_FIELDS.has(key)) {
    if (value === true) return text("Yes");
    if (value === false) return text("No");
    return text("Not known");
  }
  if (value === null || value === undefined || value === "") return text("None");
  if (key === "location" && typeof value === "object") {
    const { lat, lng } = value as { lat?: unknown; lng?: unknown };
    if (typeof lat === "number" && typeof lng === "number") {
      return text(`${coordinate.format(lat)}, ${coordinate.format(lng)}`);
    }
    return text("None");
  }
  if (key === "removalCategory") return text(categoryLabel(String(value)) ?? String(value));
  if (typeof value === "object") return text(JSON.stringify(value));
  return text(String(value));
};

/**
 * Indexes of the days whose hours differ between two weeks, so the proposed column can mark
 * them. Empty unless both values are whole weeks.
 */
export const changedDays = (before: unknown, after: unknown): number[] => {
  if (!isWeek(before) || !isWeek(after)) return [];
  return after.flatMap((day, index) =>
    sameDay(day.map(String), (before[index] ?? []).map(String)) ? [] : [index],
  );
};

/**
 * Where a stored payload failed, for the unreadable card: field paths and Zod codes only. A
 * failure at the top (an unknown key, or a payload that is not an object) is named "the change",
 * never by the stored key.
 */
export const issueSummary = (issues: PayloadIssue[]): string =>
  [...new Set(issues.map(({ path, code }) => `${path || "the change"} (${code})`))].join(", ");

export type ChangeKind = "create" | "edit" | "removal" | "restore";

/** What a queued change does. An edit that takes a toilet off the map counts as a removal. */
export const changeKind = (change: PendingChangeRead): ChangeKind => {
  if (change.type === "create") return "create";
  if (change.type === "remove") return "removal";
  if (change.type === "restore") return "restore";
  return change.ok && change.fields.active === false ? "removal" : "edit";
};

export const CHANGE_KIND_LABELS: Record<ChangeKind, string> = {
  create: "New toilet",
  edit: "Edit",
  removal: "Removal",
  restore: "Restore",
};

/** A proposed value for display: an area id becomes the area's name when it is known. */
const shownValue = (key: FieldKey, value: unknown, areas: AreaContext): unknown =>
  key === "areaId" && typeof value === "string" ? (areas.areaNames?.get(value) ?? value) : value;

/** The current value of a field on a toilet, for the "Now" column. */
const currentValue = (current: LooResponse, key: FieldKey): unknown => {
  // LooResponse has no areaId; show the area's name instead.
  if (key === "areaId") return current.area[0]?.name ?? null;
  return current[key];
};

export type FieldChange = { key: FieldKey; label: string; before: unknown; after: unknown };

/**
 * The fields an edit would change on the toilet as it is now, in display order, and how many
 * submitted fields already match (and would be skipped).
 */
export const editChanges = (
  payload: LooMutationAttributes,
  current: LooResponse,
  areas: AreaContext = {},
): { changes: FieldChange[]; unchanged: number } => {
  const submitted = FIELD_ORDER.filter((key) => payload[key] !== undefined);
  const base =
    areas.currentAreaId === undefined ? current : { ...current, areaId: areas.currentAreaId };
  const diff = diffMutation(payload, base);
  const changes = FIELD_ORDER.filter((key) => diff[key] !== undefined).map((key) => ({
    key,
    label: FIELD_LABELS[key],
    before: currentValue(current, key),
    after: shownValue(key, diff[key], areas),
  }));
  return { changes, unchanged: submitted.length - changes.length };
};

/** The values a new toilet would get: every submitted field with a value, in display order. */
export const createValues = (
  payload: LooMutationAttributes,
  areas: AreaContext = {},
): FieldChange[] =>
  FIELD_ORDER.filter(
    (key) => payload[key] !== undefined && payload[key] !== null && payload[key] !== "",
  ).map((key) => ({
    key,
    label: FIELD_LABELS[key],
    before: null,
    after: shownValue(key, payload[key], areas),
  }));

/** "3 fields unchanged" (or null for none). */
export const unchangedLabel = (count: number): string | null =>
  count > 0 ? `${count} ${count === 1 ? "field" : "fields"} unchanged` : null;

/**
 * What a card says when other changes to its toilet are waiting: how many, whether they come
 * before it, and the fields an earlier one also sets, which it would replace if approved after.
 */
export const sameToiletText = ({ others, earlier, shared, sharedBy }: SameToilet): string => {
  const waiting =
    others === 1
      ? "1 other change to this toilet is waiting"
      : `${others} other changes to this toilet are waiting`;
  const all = others === 1 ? "" : others === 2 ? "both " : "all ";
  const when =
    earlier === 0
      ? `${all}sent after this one`
      : earlier === others
        ? `${all}sent before this one`
        : `${earlier} sent before this one`;
  const text = `${waiting}, ${when}. Review them oldest first.`;
  if (shared.length === 0) return text;
  const labels = FIELD_ORDER.filter((key) => shared.includes(key))
    .map((key) => FIELD_LABELS[key])
    .join(", ");
  return sharedBy === 1
    ? `${text} An earlier change also sets: ${labels}. Approving this one first means the earlier one will replace it there if approved later.`
    : `${text} Earlier changes also set: ${labels}. Approving this one first means they will replace it there if approved later.`;
};

/**
 * True when the toilet was saved again after the change was sent: its `updated_at` now differs
 * from the one the change was based on. Unknown either side (a new toilet, an old row) is false.
 */
export const changedSinceSubmission = (
  baseUpdatedAt: Date | null | undefined,
  currentUpdatedAt: string | null | undefined,
): boolean => isStaleBase(baseUpdatedAt ?? null, currentUpdatedAt ?? null);
