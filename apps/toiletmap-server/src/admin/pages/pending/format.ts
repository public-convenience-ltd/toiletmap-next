/**
 * Pure helpers for the review queue (`/admin/pending`): field labels, how values are shown,
 * removal-category labels, what a change would modify, how far and which way a move goes, the
 * toilets near a new one, whether and how the toilet changed after the change was sent, and the
 * table of several changes to one toilet with what approving them all leaves. Stored payloads are read by
 * services/pending-change/payloads.ts. No rendering here: see view.tsx. Unit tests:
 * test/unit/admin-pending-format.test.ts.
 */
import { formatRange, SHORT_DAYS, sameDay } from "@toiletmap/opening-hours";
import { REVIEW_NEARBY_RADIUS_METRES } from "../../../common/constants";
import {
  diffMutation,
  haversineDistanceMetres,
  isEmptyMutation,
  isStaleBase,
  type LooDiffBase,
} from "../../../services/loo/diff";
import type { LooMutationBase } from "../../../services/loo/loo.service";
import type {
  Coordinates,
  LooMutationAttributes,
  LooResponse,
  RemovalCategory,
} from "../../../services/loo/types";
import { planUpdate } from "../../../services/loo-write/update-steps";
import type { PayloadIssue, PendingChangeRead } from "../../../services/pending-change/payloads";
import type { AreaContext } from "../../../services/pending-change/pending-change.service";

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
 * True when the toilet was saved again after the change was sent: its `updated_at` now differs
 * from the one the change was based on. Unknown either side (a new toilet, an old row) is false.
 */
export const changedSinceSubmission = (
  baseUpdatedAt: Date | null | undefined,
  currentUpdatedAt: string | null | undefined,
): boolean => isStaleBase(baseUpdatedAt ?? null, currentUpdatedAt ?? null);

/** A distance in words: "under 1 m", "23 m", "1.2 km", "12 km" (as the site's location picker). */
export const distanceText = (metres: number): string => {
  if (metres < 1) return "under 1 m";
  if (metres < 1000) return `${Math.round(metres)} m`;
  const km = metres / 1000;
  return km < 10 ? `${km.toFixed(1).replace(/\.0$/, "")} km` : `${Math.round(km)} km`;
};

const COMPASS_POINTS = [
  "north",
  "north-east",
  "east",
  "south-east",
  "south",
  "south-west",
  "west",
  "north-west",
] as const;

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

/** The nearest of the eight compass points to the direction from `from` to `to`. */
export const compassDirection = (from: Coordinates, to: Coordinates): string => {
  const lat1 = toRadians(from.lat);
  const lat2 = toRadians(to.lat);
  const dLng = toRadians(to.lng - from.lng);
  const y = Math.sin(dLng) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng);
  // Initial great-circle bearing, degrees clockwise from north.
  const bearing = ((((Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360;
  return COMPASS_POINTS[Math.round(bearing / 45) % 8] ?? "north";
};

/** "Moved 23 m north-east": how far and which way a move takes the toilet. */
export const moveText = (from: Coordinates, to: Coordinates): string =>
  `Moved ${distanceText(haversineDistanceMetres(from, to))} ${compassDirection(from, to)}`;

/** "2 toilets on the map within 30 m", or that there are none. */
export const nearbyText = (count: number): string => {
  const within = `within ${REVIEW_NEARBY_RADIUS_METRES} m`;
  if (count === 0) return `No toilets on the map ${within}.`;
  return `${count} ${count === 1 ? "toilet" : "toilets"} on the map ${within}:`;
};

/**
 * What a card says when its toilet was saved after the change was sent: the fields that differ
 * from then (marking those this change also sets), or, when that is not known, only that it
 * changed.
 */
export const changedSinceText = (
  changed: FieldKey[] | undefined,
  own: readonly FieldKey[],
): string => {
  if (!changed) return "This toilet has changed since this was sent. Check before approving.";
  if (changed.length === 0) {
    return "This toilet was saved again since this was sent, but its details are as they were then.";
  }
  const fields = FIELD_ORDER.filter((key) => changed.includes(key)).map((key) =>
    own.includes(key) ? `${FIELD_LABELS[key]} (this change sets it too)` : FIELD_LABELS[key],
  );
  return `Changed on the toilet since this was sent: ${fields.join(", ")}. Check before approving.`;
};

/** How close the site's map opens on a link from the queue. */
const MAP_LINK_ZOOM = 18;

/** The site's map centred on a point: `/?lat=…&lng=…&zoom=…`, as its map reads a link. */
export const mapViewPath = ({ lat, lng }: Coordinates): string =>
  `/?${new URLSearchParams({
    lat: String(Number(lat.toFixed(6))),
    lng: String(Number(lng.toFixed(6))),
    zoom: String(MAP_LINK_ZOOM),
  })}`;

/** A proposal's cell in a toilet's block: what it sets the field to, if anything. */
export type BlockCell =
  /** The proposal does not set this field. */
  | { sets: false }
  | {
      sets: true;
      value: unknown;
      /** The toilet already has this value now. */
      unchanged: boolean;
      /** Positions of the other proposals that set this field to a different value. */
      conflictsWith: number[];
    };

/** One row of a toilet's block: a field, its value now, each proposal's cell and the result. */
export type BlockRow = {
  key: FieldKey;
  label: string;
  now: unknown;
  cells: BlockCell[];
  /** What the field holds once every proposal is approved in order. */
  result: unknown;
};

/** True when two values of `key` are equal as approval compares them (diffMutation). */
const sameValue = (key: FieldKey, a: unknown, b: unknown): boolean =>
  isEmptyMutation(
    diffMutation({ [key]: a } as LooMutationAttributes, { [key]: b } as unknown as LooDiffBase),
  );

/**
 * Several edits to one toilet side by side (`edits`: each with its position in the block, in
 * the order they were sent): a row per field any of them would change on the toilet now, and
 * what approving all of them in this order leaves in each, worked out as approval does, by
 * applying each edit's `planUpdate` in turn to the toilet as the one before left it.
 */
export const blockRows = (
  edits: Array<{ position: number; fields: LooMutationAttributes }>,
  current: LooResponse,
  areas: AreaContext = {},
): BlockRow[] => {
  const base: LooMutationBase = { ...current, areaId: areas.currentAreaId ?? null };
  let state = base;
  for (const { fields } of edits) {
    state = { ...state, ...planUpdate(fields, state).changes } as LooMutationBase;
  }
  const changing = new Set(
    edits.flatMap(({ fields }) =>
      editChanges(fields, current, areas).changes.map(({ key }) => key),
    ),
  );
  return FIELD_ORDER.filter((key) => changing.has(key)).map((key) => ({
    key,
    label: FIELD_LABELS[key],
    now: currentValue(current, key),
    cells: edits.map(({ position, fields }): BlockCell => {
      const value = fields[key];
      if (value === undefined) return { sets: false };
      return {
        sets: true,
        value: shownValue(key, value, areas),
        unchanged: editChanges({ [key]: value }, current, areas).changes.length === 0,
        conflictsWith: edits
          .filter(
            (other) =>
              other.position !== position &&
              other.fields[key] !== undefined &&
              !sameValue(key, value, other.fields[key]),
          )
          .map((other) => other.position),
      };
    }),
    result:
      key === "areaId" && sameValue(key, state.areaId, base.areaId)
        ? currentValue(current, key)
        : shownValue(key, state[key], areas),
  }));
};

/** "Conflicts with change 2", "Conflicts with changes 1 and 3". */
export const conflictText = (positions: number[]): string => {
  const list =
    positions.length === 1
      ? `change ${positions[0]}`
      : `changes ${positions.slice(0, -1).join(", ")} and ${positions.at(-1)}`;
  return `Conflicts with ${list}`;
};
