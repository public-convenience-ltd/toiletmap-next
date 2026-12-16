/**
 * The fields of the open dataset, as the dataset reference (/dataset/reference) documents
 * them; /dataset sums them up. The export (toiletmap-server
 * `src/services/export/format.ts`, columns allowlisted in `LooService.getAllForExport`)
 * decides what is in the files; this list follows it.
 * `datasetFields.test.ts` compares the names with the server's `EXPORT_CSV_COLUMNS` and
 * with its pinned export fixtures (`apps/toiletmap-server/test/fixtures/dataset-export/`),
 * so a column added to or removed from the export's column list fails the client's tests
 * until this list is updated.
 */

type DatasetField = {
  name: string;
  /** What a value can be, nulls included. */
  type: string;
  /** Plain text, in which `backticks` mark code (field names and values). */
  meaning: string;
  /** A typical value, shown as code: from the export fixtures where they have one. */
  example?: string;
  /** In the CSV only (derived from `location`); the JSON has no such key. */
  csvOnly?: true;
};

type DatasetFieldGroup = { id: string; title: string; fields: readonly DatasetField[] };

const YES_NO = "true, false or null";
const DATE_TIME = "date-time or null";

/** The fields by topic, as the page lists them. The files' own order is {@link DATASET_COLUMNS}. */
export const DATASET_FIELD_GROUPS: readonly DatasetFieldGroup[] = [
  {
    id: "fields-toilet",
    title: "The toilet",
    fields: [
      {
        name: "id",
        type: "text",
        meaning:
          "Unique ID of 24 hexadecimal characters. It never changes. The toilet's page is `/loos/{id}`.",
        example: "0008810c8a58ea5f7d41c04a",
      },
      {
        name: "name",
        type: "text or null",
        meaning: "The name on the sign, or a short description of where it is.",
        example: "St George's hall",
      },
      {
        name: "notes",
        type: "text or null",
        meaning:
          "Anything else contributors wrote, such as how to find it. Free text that can run over several lines.",
      },
    ],
  },
  {
    id: "fields-location",
    title: "Location",
    fields: [
      {
        name: "location",
        type: "GeoJSON Point or null",
        meaning: "Where it is: `coordinates` are `[longitude, latitude]` in WGS 84 (GPS) degrees.",
        example: '{"type":"Point","coordinates":[-2.98007369,53.408572537]}',
      },
      {
        name: "longitude",
        type: "number, or empty",
        meaning: "CSV only: the longitude from `location`. Empty when there is no location.",
        example: "-2.98007369",
        csvOnly: true,
      },
      {
        name: "latitude",
        type: "number, or empty",
        meaning: "CSV only: the latitude from `location`. Empty when there is no location.",
        example: "53.408572537",
        csvOnly: true,
      },
      {
        name: "geohash",
        type: "text or null",
        meaning: "The location as a 20-character geohash.",
        example: "gcmzu4tzrr80bnb50hbp",
      },
      {
        name: "area_id",
        type: "text or null",
        meaning: "ID of the area the toilet is in. `null` when it is in no known area.",
        example: "5ef9eb2c52244558fd02f298",
      },
      {
        name: "areas",
        type: "object or null",
        meaning: "The same area with its name. `null` when `area_id` is `null`.",
        example: '{"name":"Liverpool","id":"5ef9eb2c52244558fd02f298"}',
      },
    ],
  },
  {
    id: "fields-who",
    title: "Who can use it",
    fields: [
      { name: "women", type: YES_NO, meaning: "Has toilets for women." },
      { name: "men", type: YES_NO, meaning: "Has toilets for men." },
      { name: "all_gender", type: YES_NO, meaning: "Has gender-neutral toilets." },
      { name: "children", type: YES_NO, meaning: "Has toilets for children." },
    ],
  },
  {
    id: "fields-access",
    title: "Access and facilities",
    fields: [
      {
        name: "accessible",
        type: YES_NO,
        meaning:
          "Has an accessible toilet. The site now asks “Is there a wheelchair-accessible toilet?”; older records were collected as “accessible”.",
      },
      {
        name: "radar",
        type: YES_NO,
        meaning:
          "A RADAR key (the National Key Scheme key that opens locked accessible toilets) is needed, usually for the accessible toilet.",
      },
      { name: "baby_change", type: YES_NO, meaning: "Has baby changing facilities." },
      { name: "urinal_only", type: YES_NO, meaning: "Has urinals but no cubicles." },
      { name: "automatic", type: YES_NO, meaning: "An automatic (self-cleaning) toilet." },
      { name: "attended", type: YES_NO, meaning: "Has an attendant." },
    ],
  },
  {
    id: "fields-hours",
    title: "Opening times",
    fields: [
      {
        name: "opening_times",
        type: "list of 7 days, or null",
        meaning:
          'Opening hours in UK time, Monday first. Each day is `["HH:mm", "HH:mm"]` (opens, closes), or `[]` when it is closed all day. Equal times, or `["00:00", "24:00"]`, mean open 24 hours. A closing time earlier than the opening time means it closes after midnight, the next day (a `00:00` close is midnight at the end of the same day). `null` when the hours are not known: treat any other shape the same way.',
        example:
          '[["09:00","17:00"],["09:00","17:00"],["09:00","17:00"],["09:00","17:00"],["09:00","17:00"],[],[]]',
      },
    ],
  },
  {
    id: "fields-cost",
    title: "Cost",
    fields: [
      {
        name: "no_payment",
        type: YES_NO,
        meaning: "`true` when it is free to use, `false` when it charges.",
      },
      {
        name: "payment_details",
        type: "text or null",
        meaning: "What it costs and how to pay.",
        example: "50p, contactless only",
      },
    ],
  },
  {
    id: "fields-status",
    title: "Status and dates",
    fields: [
      {
        name: "active",
        type: "true",
        meaning: "Always `true`: removed toilets are left out of the files.",
      },
      { name: "created_at", type: DATE_TIME, meaning: "When the toilet was added to the map." },
      {
        name: "updated_at",
        type: DATE_TIME,
        meaning:
          "When the details last changed. Confirming them (`verified_at`) does not change it.",
      },
      {
        name: "verified_at",
        type: DATE_TIME,
        meaning: "When someone last confirmed on the map that the details are correct.",
      },
    ],
  },
];

/**
 * A meaning split for display: even-numbered parts are text, odd-numbered parts were
 * between backticks and are shown as code.
 */
export const meaningParts = (meaning: string): string[] => meaning.split("`");

/** The CSV header, in the files' order. The JSON has the same keys, less the last two. */
export const DATASET_COLUMNS = [
  "id",
  "created_at",
  "accessible",
  "active",
  "attended",
  "automatic",
  "baby_change",
  "men",
  "name",
  "no_payment",
  "notes",
  "payment_details",
  "radar",
  "women",
  "updated_at",
  "urinal_only",
  "all_gender",
  "children",
  "geohash",
  "verified_at",
  "area_id",
  "opening_times",
  "location",
  "areas",
  "longitude",
  "latitude",
] as const;
