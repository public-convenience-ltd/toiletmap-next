import type {
  MediaTypeObject,
  OpenAPIObject,
  ParameterObject,
  ReferenceObject,
  SchemaObject,
} from "openapi3-ts/oas31";
import {
  DEFAULT_PROXIMITY_RADIUS,
  HEAVY_PROXIMITY_RADIUS,
  HEAVY_SEARCH_LIMIT,
  HEAVY_SEARCH_OFFSET,
  MAX_DIRECT_MOVE_METRES,
  MAX_GEOHASH_PREFIX_LENGTH,
  MAX_IDS_PER_REQUEST,
  MAX_PROXIMITY_RADIUS,
  MAX_SEARCH_LIMIT,
  MAX_SEARCH_OFFSET,
  MAX_SEARCH_PAGE,
  MIN_GEOHASH_PREFIX_LENGTH,
  MIN_SEARCH_LIMIT,
  RECENT_WINDOW_DAYS,
  SEARCH_CACHE_SECONDS,
} from "../common/constants";
import { LEGACY_GRAPHQL_LIMITS } from "../routes/legacy-graphql/limits";
import {
  FEEDBACK_EMAIL_MAX_LENGTH,
  FEEDBACK_ROUTE_MAX_LENGTH,
  FEEDBACK_TEXT_MAX_LENGTH,
} from "../services/feedback/feedback.service";
import { TURNSTILE_TOKEN_MAX_LENGTH } from "../services/feedback/turnstile";
import { LOO_ID_LENGTH, SYNC_CURSOR_MAX_AGE_DAYS } from "../services/loo";
import { REMOVAL_CATEGORIES } from "../services/loo/types";
import { DAILY_CAP_WINDOW_HOURS, DEFAULT_ACCOUNT_DAILY_CAP } from "../services/write-caps";
import { openApiInfo, openApiServers, openApiTags } from "./config";

const schemaRef = (name: string): ReferenceObject => ({
  $ref: `#/components/schemas/${name}`,
});

const jsonContent = (schemaName: string): Record<string, MediaTypeObject> => ({
  "application/json": {
    schema: schemaRef(schemaName),
  },
});

const legacyGraphqlDescription = `Compatibility endpoint for clients of the old www.toiletmap.org.uk/api GraphQL API (the Flutter app, the GraphQL explorer, third parties); the site proxies \`/api\` and \`/api/\` here. The schema is frozen and read-only: any mutation is rejected with \`This API is read-only; use the REST API.\` Responses carry \`Deprecation: true\`, a \`Link\` to these docs and, once a date is set, \`Sunset\`. Use the REST endpoints for anything new. Limits: depth ${LEGACY_GRAPHQL_LIMITS.maxDepth}, ${LEGACY_GRAPHQL_LIMITS.maxFields} fields, ${LEGACY_GRAPHQL_LIMITS.maxAliases} aliases, a cost budget per request, \`loos\` pages of at most ${LEGACY_GRAPHQL_LIMITS.maxPageSize}, \`looNamesByIds\` of at most ${LEGACY_GRAPHQL_LIMITS.maxIds} ids, \`maxDistance\` up to ${LEGACY_GRAPHQL_LIMITS.maxDistance.toLocaleString("en-GB")} m, ${LEGACY_GRAPHQL_LIMITS.maxBodyBytes / 1024} KiB request bodies.`;

const legacyGraphqlResponses = {
  200: {
    description:
      "A GraphQL response (`data` and/or `errors`). Validation and resolver errors also use 200, as the legacy API did.",
    content: { "application/json": { schema: { type: "object" as const } } },
  },
  400: { description: "Malformed request, or variables that do not match their types." },
  413: { description: "Query or request body too large." },
  429: { description: "Rate limited (shared with the other public reads)." },
};

const syncCursorSchema: SchemaObject = {
  type: "string",
  format: "date-time",
  description:
    "Server sync cursor: the database clock minus 120 seconds, read before the data was queried. Pass it back unchanged as `since` to `/api/loos/updates`; never substitute the client clock. The overlap means a row can be delivered twice, so apply updates idempotently.",
  example: "2026-11-17T09:58:00.000Z",
};

const etagHeader = (description: string) => ({
  description,
  schema: { type: "string" as const },
});

const cacheControlHeader = (value: string) => ({
  description: `\`${value}\``,
  schema: { type: "string" as const, example: value },
});

const ifNoneMatchParameter = {
  name: "If-None-Match",
  in: "header" as const,
  required: false,
  description: "An ETag from an earlier response. A match returns 304 with no body.",
  schema: { type: "string" as const },
};

const nullableBoolean: SchemaObject = { type: ["boolean", "null"] };
const nullableString = (maxLength?: number): SchemaObject => ({
  type: ["string", "null"],
  ...(maxLength ? { maxLength } : {}),
});
const nullableDateTime: SchemaObject = {
  type: ["string", "null"],
  format: "date-time",
};

const jsonValueSchema: SchemaObject = {
  description: "Arbitrary JSON value.",
  anyOf: [
    { type: "string" },
    { type: "number" },
    { type: "boolean" },
    { type: "array", items: {} },
    { type: "object", additionalProperties: true },
    { type: "null" },
  ],
};

const idSchema: SchemaObject = {
  type: "string",
  minLength: LOO_ID_LENGTH,
  maxLength: LOO_ID_LENGTH,
  pattern: "^[a-f0-9]{24}$",
};

const schemas: Record<string, SchemaObject | ReferenceObject> = {
  Coordinates: {
    type: "object",
    description:
      'Geographic coordinates (WGS84). In writes, lat must be within -90..90 and lng within -180..180; any location in the world is accepted, but a non-admin\'s new or changed location of exactly 0,0 ("Null Island", what an unset or broken location produces) fails with 400 `location_invalid`.',
    properties: {
      lat: { type: "number", minimum: -90, maximum: 90, example: 51.5074 },
      lng: { type: "number", minimum: -180, maximum: 180, example: -0.1278 },
    },
    required: ["lat", "lng"],
  },
  DayOpeningHours: {
    anyOf: [
      {
        type: "array",
        description:
          "A day with opening hours: [open, close] in HH:mm format, 00:00 to 24:00. An equal pair, or 00:00 to 24:00, means open 24 hours; a close before the open runs overnight.",
        items: { type: "string", pattern: "^(([0-1][0-9]|2[0-3]):[0-5][0-9]|24:00)$" },
        minItems: 2,
        maxItems: 2,
        example: ["09:00", "17:00"],
      },
      {
        type: "array",
        description: "A closed day represented as an empty array",
        maxItems: 0,
        example: [],
      },
    ],
  },
  OpeningTimes: {
    type: "array",
    description:
      'Opening times for each day of the week. Array has 7 elements: Monday (0) through Sunday (6). Each element is either ["HH:mm", "HH:mm"] for open days, or [] for closed days. If all opening times are unknown, the entire field is null.',
    items: schemaRef("DayOpeningHours"),
    minItems: 7,
    maxItems: 7,
    example: [
      ["09:00", "17:00"], // Monday
      ["09:00", "17:00"], // Tuesday
      ["09:00", "17:00"], // Wednesday
      ["09:00", "17:00"], // Thursday
      ["09:00", "17:00"], // Friday
      [], // Saturday (closed)
      [], // Sunday (closed)
    ],
  },
  AdminArea: {
    type: "object",
    description: "Administrative subdivision associated with a loo.",
    properties: {
      name: nullableString(),
      type: nullableString(),
    },
  },
  ErrorResponse: {
    type: "object",
    required: ["message"],
    properties: {
      message: { type: "string", example: "Route not found" },
    },
  },
  ValidationErrorResponse: {
    allOf: [
      schemaRef("ErrorResponse"),
      {
        type: "object",
        properties: {
          issues: {},
        },
      },
    ],
  },
  FeedbackRequest: {
    type: "object",
    required: ["text"],
    properties: {
      text: {
        type: "string",
        minLength: 1,
        maxLength: FEEDBACK_TEXT_MAX_LENGTH,
        description: "The message (trimmed).",
      },
      email: {
        type: ["string", "null"],
        maxLength: FEEDBACK_EMAIL_MAX_LENGTH,
        description: "Optional reply address. Empty means none. Never logged or sent to Slack.",
      },
      route: {
        type: ["string", "null"],
        maxLength: FEEDBACK_ROUTE_MAX_LENGTH,
        description:
          "Page path or app version the message was sent from. Longer values are truncated.",
      },
      turnstileToken: {
        type: "string",
        maxLength: TURNSTILE_TOKEN_MAX_LENGTH,
        description: "Cloudflare Turnstile token; required only when the server enables Turnstile.",
      },
    },
  },
  LivenessResponse: {
    type: "object",
    required: ["status", "service", "timestamp"],
    properties: {
      status: { type: "string", enum: ["ok"] },
      service: { type: "string", example: "toiletmap-server" },
      timestamp: { type: "string", format: "date-time", example: "2025-01-21T12:00:00.000Z" },
    },
  },
  HealthResponse: {
    type: "object",
    required: ["status", "service", "timestamp", "user", "message"],
    properties: {
      status: {
        type: "string",
        enum: ["ok", "degraded"],
        description: "`degraded` when the database check fails.",
      },
      service: { type: "string", example: "toiletmap-server" },
      timestamp: { type: "string", format: "date-time", example: "2025-01-21T12:00:00.000Z" },
      user: {
        description:
          "The signed-in caller's own profile, or null. `isAdmin` reflects the token's claim only.",
        anyOf: [
          {
            type: "object",
            required: ["sub", "isAdmin"],
            properties: {
              sub: { type: "string" },
              name: { type: "string" },
              nickname: { type: "string" },
              email: { type: "string" },
              isAdmin: { type: "boolean" },
            },
          },
          { type: "null" },
        ],
      },
      message: { type: "string", example: "Not logged in. Visit /admin/login to authenticate." },
    },
  },
  ReadinessResponse: {
    type: "object",
    required: ["status", "service", "timestamp", "checks"],
    properties: {
      status: { type: "string", enum: ["ok", "degraded"] },
      service: { type: "string", example: "toiletmap-server" },
      timestamp: { type: "string", format: "date-time", example: "2025-01-21T12:00:00.000Z" },
      checks: {
        type: "array",
        items: {
          type: "object",
          required: ["name", "status"],
          properties: {
            name: { type: "string", example: "database" },
            status: { type: "string", enum: ["ok", "error"] },
            message: { type: "string" },
            responseTime: { type: "number", description: "Milliseconds." },
          },
        },
      },
    },
  },
  JsonValue: jsonValueSchema,
  ReportDiffEntry: {
    type: "object",
    required: ["previous", "current"],
    properties: {
      previous: {
        anyOf: [schemaRef("JsonValue"), { type: "null" }],
      },
      current: {
        anyOf: [schemaRef("JsonValue"), { type: "null" }],
      },
    },
  },
  ReportDiff: {
    type: "object",
    additionalProperties: schemaRef("ReportDiffEntry"),
  },
  ReportSummary: {
    type: "object",
    required: ["id", "contributor", "createdAt", "diff"],
    properties: {
      id: { type: "string", example: "9234" },
      contributor: {
        anyOf: [{ type: "string", example: "jane.doe" }, { type: "null" }],
        description: "Contributor identifier. Null unless the caller is a confirmed admin.",
      },
      createdAt: { type: "string", format: "date-time" },
      diff: {
        description: "Field-level changes introduced by the report.",
        anyOf: [schemaRef("ReportDiff"), { type: "null" }],
      },
    },
  },
  LooMutation: {
    type: "object",
    description: "Attributes accepted when creating or updating a loo.",
    properties: {
      name: nullableString(200),
      areaId: {
        ...nullableString(LOO_ID_LENGTH),
        minLength: LOO_ID_LENGTH,
        pattern: "^[a-f0-9]{24}$",
      },
      accessible: nullableBoolean,
      active: {
        type: "boolean",
        description:
          "Admins only (anyone else gets 400 `admin_only_fields`; use `/report` and `/restore`). Whether the loo is shown on the map. Must be true or false; null is rejected.",
      },
      allGender: nullableBoolean,
      attended: nullableBoolean,
      automatic: nullableBoolean,
      babyChange: nullableBoolean,
      children: nullableBoolean,
      men: nullableBoolean,
      women: nullableBoolean,
      urinalOnly: nullableBoolean,
      radar: nullableBoolean,
      notes: nullableString(2000),
      noPayment: nullableBoolean,
      paymentDetails: nullableString(2000),
      removalReason: {
        ...nullableString(2000),
        description: "Admins only (anyone else gets 400 `admin_only_fields`).",
      },
      openingTimes: {
        anyOf: [schemaRef("OpeningTimes"), { type: "null" }],
        description:
          'Opening times for each day of the week. Array has 7 elements: Monday (0) through Sunday (6). Each element is either ["HH:mm", "HH:mm"] for open days, or [] for closed days. If all opening times are unknown, the entire field is null.',
      },
      location: {
        description: `Optional location update. Null clears an existing location (admins only; anyone else gets 400 \`location_required\`). A non-admin move of more than ${MAX_DIRECT_MOVE_METRES} m is queued (202, \`reason: large_move\`).`,
        anyOf: [schemaRef("Coordinates"), { type: "null" }],
      },
    },
  },
  CreateLooRequest: {
    allOf: [
      schemaRef("LooMutation"),
      {
        type: "object",
        properties: {
          id: {
            type: "string",
            minLength: LOO_ID_LENGTH,
            maxLength: LOO_ID_LENGTH,
            pattern: "^[a-f0-9]{24}$",
            description:
              "Admins only; anyone else gets 400 `id_not_allowed` (omit it and an id is generated). Upper case is accepted and lowercased.",
            example: "0123456789abcdef01234567",
          },
        },
      },
    ],
  },
  UpdateLooRequest: {
    allOf: [
      schemaRef("LooMutation"),
      {
        type: "object",
        description:
          "Omitted fields are left unchanged; null clears a field. Fields equal to the stored value are ignored.",
        properties: {
          baseUpdatedAt: {
            type: "string",
            format: "date-time",
            description:
              "The `updatedAt` of the record the client loaded. If the record has changed since, the request fails with 409 and the current record.",
          },
        },
      },
    ],
  },
  ConflictResponse: {
    type: "object",
    required: ["message", "error", "current"],
    properties: {
      message: {
        type: "string",
        example: "This toilet was changed by someone else while you were editing.",
      },
      error: { type: "string", enum: ["conflict"] },
      current: schemaRef("Loo"),
    },
  },
  ReportLooRequest: {
    type: "object",
    required: ["reason"],
    additionalProperties: false,
    properties: {
      reason: {
        type: "string",
        enum: [...REMOVAL_CATEGORIES],
        description:
          "permanently_closed, does_not_exist (or in the wrong place), not_public, duplicate, or other.",
      },
      details: {
        type: "string",
        maxLength: 2000,
        description:
          "Free text, stored as `removalReason`. Required for `other`; otherwise a default sentence for the reason is stored.",
      },
      duplicateOf: {
        ...idSchema,
        description:
          "Required for `duplicate` (and only allowed there): an active loo other than this one.",
      },
      baseUpdatedAt: {
        type: "string",
        format: "date-time",
        description: "The `updatedAt` the client loaded. A mismatch returns 409 `conflict`.",
      },
    },
  },
  RestoreLooRequest: {
    type: "object",
    additionalProperties: false,
    properties: {
      details: {
        type: "string",
        maxLength: 2000,
        description:
          "Optional note for the moderator. Kept on queued restores only; a direct (trusted) restore does not store it and answers with `detailsIgnored: true`.",
      },
      baseUpdatedAt: {
        type: "string",
        format: "date-time",
        description: "The `updatedAt` the client loaded. A mismatch returns 409 `conflict`.",
      },
    },
  },
  StateConflictResponse: {
    type: "object",
    required: ["message", "error", "current"],
    properties: {
      message: { type: "string" },
      error: { type: "string", enum: ["already_removed", "not_removed"] },
      current: schemaRef("Loo"),
    },
  },
  VerifyResponse: {
    type: "object",
    required: ["id", "verifiedAt"],
    properties: {
      id: { type: "string", example: "0123456789abcdef01234567" },
      verifiedAt: { type: "string", format: "date-time" },
    },
  },
  QueuedChangeResponse: {
    type: "object",
    required: ["queued"],
    properties: {
      queued: { type: "boolean" },
      id: { type: "string", format: "uuid", description: "Pending change id (when queued)." },
      unchanged: {
        type: "boolean",
        description: "True when the submission matched the current record and nothing was queued.",
      },
      reason: {
        type: "string",
        enum: ["large_move", "daily_cap", "queue_mode"],
        description: `Why a write from a caller who could otherwise write directly was queued: \`large_move\` when a non-admin moves a loo more than ${MAX_DIRECT_MOVE_METRES} m; \`daily_cap\` when the account has already made its daily allowance of removals and moves (default ${DEFAULT_ACCOUNT_DAILY_CAP} in any ${DAILY_CAP_WINDOW_HOURS} hours; admins exempt); \`queue_mode\` while the write kill switch queues every non-admin write.`,
      },
    },
  },
  Loo: {
    type: "object",
    required: ["id", "area", "reports", "contributorsCount"],
    properties: {
      id: {
        type: "string",
        minLength: LOO_ID_LENGTH,
        maxLength: LOO_ID_LENGTH,
        pattern: "^[a-f0-9]{24}$",
        example: "0123456789abcdef01234567",
      },
      geohash: nullableString(),
      name: nullableString(),
      area: {
        type: "array",
        items: schemaRef("AdminArea"),
        description: "Administrative areas linked to the loo.",
      },
      createdAt: nullableDateTime,
      updatedAt: nullableDateTime,
      verifiedAt: nullableDateTime,
      accessible: nullableBoolean,
      active: nullableBoolean,
      allGender: nullableBoolean,
      attended: nullableBoolean,
      automatic: nullableBoolean,
      babyChange: nullableBoolean,
      children: nullableBoolean,
      men: nullableBoolean,
      women: nullableBoolean,
      urinalOnly: nullableBoolean,
      notes: nullableString(),
      noPayment: nullableBoolean,
      paymentDetails: nullableString(),
      removalReason: nullableString(),
      removalCategory: {
        type: ["string", "null"],
        enum: [...REMOVAL_CATEGORIES, null],
        description: "Why the loo was removed from the map. Null while it is active.",
      },
      duplicateOf: {
        ...nullableString(LOO_ID_LENGTH),
        description: "For a removed duplicate, the id of the loo it duplicates.",
      },
      radar: nullableBoolean,
      openingTimes: {
        anyOf: [schemaRef("OpeningTimes"), { type: "null" }],
        description: "Opening hours for each day of the week, or null if completely unknown.",
      },
      reports: {
        type: "array",
        description: "Recent reports are populated on specific endpoints.",
        items: {},
      },
      contributorsCount: {
        type: "number",
        description: "Number of contributors recorded for the loo.",
        example: 4,
      },
      location: {
        anyOf: [schemaRef("Coordinates"), { type: "null" }],
      },
    },
  },
  NearbyLoo: {
    allOf: [
      schemaRef("Loo"),
      {
        type: "object",
        required: ["distance"],
        properties: {
          distance: {
            type: "number",
            description: "Distance from the requested point in meters.",
            example: 73.2,
          },
          active: {
            type: ["boolean", "null"],
            description:
              "False for removed loos, which are only returned with `includeInactive=true`.",
          },
        },
      },
    ],
  },
  Report: {
    type: "object",
    required: ["id", "contributor", "createdAt", "diff"],
    properties: {
      id: { type: "string", example: "9234" },
      contributor: {
        anyOf: [{ type: "string", example: "jane.doe" }, { type: "null" }],
        description: "Contributor identifier. Null unless the caller is a confirmed admin.",
      },
      createdAt: { type: "string", format: "date-time" },
      verifiedAt: nullableDateTime,
      diff: {
        description: "Field-level changes introduced by the report.",
        anyOf: [schemaRef("ReportDiff"), { type: "null" }],
      },
      accessible: nullableBoolean,
      active: nullableBoolean,
      allGender: nullableBoolean,
      attended: nullableBoolean,
      automatic: nullableBoolean,
      babyChange: nullableBoolean,
      children: nullableBoolean,
      men: nullableBoolean,
      women: nullableBoolean,
      urinalOnly: nullableBoolean,
      notes: nullableString(),
      noPayment: nullableBoolean,
      paymentDetails: nullableString(),
      removalReason: nullableString(),
      removalCategory: {
        type: ["string", "null"],
        enum: [...REMOVAL_CATEGORIES, null],
        description: "Why the loo was removed from the map. Null while it is active.",
      },
      duplicateOf: {
        ...nullableString(LOO_ID_LENGTH),
        description: "For a removed duplicate, the id of the loo it duplicates.",
      },
      openingTimes: {
        anyOf: [schemaRef("OpeningTimes"), { type: "null" }],
      },
      geohash: nullableString(),
      radar: nullableBoolean,
      location: {
        anyOf: [schemaRef("Coordinates"), { type: "null" }],
      },
    },
  },
  AreaListResponse: {
    type: "object",
    required: ["data", "count"],
    properties: {
      data: {
        type: "array",
        items: schemaRef("AdminArea"),
      },
      count: { type: "number", example: 1 },
    },
  },
  LooListResponse: {
    type: "object",
    required: ["data", "count"],
    properties: {
      data: {
        type: "array",
        items: schemaRef("Loo"),
      },
      count: { type: "number", example: 2 },
    },
  },
  LooSearchResponse: {
    type: "object",
    required: ["data", "count", "total", "page", "pageSize", "hasMore"],
    properties: {
      data: {
        type: "array",
        description:
          "Matching loos. Each is a `Loo` without `removalReason` (the free text given when a loo was removed).",
        items: schemaRef("Loo"),
      },
      count: { type: "number", example: 50 },
      total: { type: "number", example: 2500 },
      page: { type: "number", example: 1 },
      pageSize: { type: "number", example: 50 },
      hasMore: { type: "boolean", example: true },
    },
  },
  LooMetricsResponse: {
    type: "object",
    required: ["recentWindowDays", "totals", "areas"],
    properties: {
      recentWindowDays: {
        type: "number",
        description: "Number of days considered when computing recent updates.",
        example: 30,
      },
      totals: {
        type: "object",
        required: [
          "filtered",
          "active",
          "verified",
          "accessible",
          "babyChange",
          "radar",
          "freeAccess",
          "recent",
        ],
        properties: {
          filtered: { type: "number", example: 128 },
          active: { type: "number", example: 120 },
          verified: { type: "number", example: 45 },
          accessible: { type: "number", example: 80 },
          babyChange: { type: "number", example: 30 },
          radar: { type: "number", example: 22 },
          freeAccess: { type: "number", example: 90 },
          recent: {
            type: "number",
            description: "Records updated within the recentWindowDays timeframe.",
            example: 12,
          },
        },
      },
      areas: {
        type: "array",
        description: "Top areas by record count for the current filters.",
        items: {
          type: "object",
          required: ["name", "count"],
          properties: {
            areaId: nullableString(LOO_ID_LENGTH),
            name: { type: "string", example: "City of London" },
            count: { type: "number", example: 37 },
          },
        },
      },
    },
  },
  ToiletCounts: {
    type: "object",
    required: [
      "active",
      "removed",
      "accessible",
      "noPayment",
      "babyChange",
      "radar",
      "allGender",
      "verifiedRecently",
    ],
    properties: {
      active: { type: "number", description: "On the map.", example: 11800 },
      removed: { type: "number", description: "Removed from the map.", example: 3900 },
      accessible: { type: "number", description: "Active and accessible.", example: 6200 },
      noPayment: { type: "number", description: "Active and free to use.", example: 9100 },
      babyChange: { type: "number", description: "Active with baby changing.", example: 5200 },
      radar: { type: "number", description: "Active and needing a RADAR key.", example: 2900 },
      allGender: {
        type: "number",
        description: "Active with gender-neutral toilets.",
        example: 1400,
      },
      verifiedRecently: {
        type: "number",
        description: "Active and verified within `verifiedWindowDays`.",
        example: 2100,
      },
    },
  },
  AreaStatistics: {
    allOf: [
      schemaRef("ToiletCounts"),
      {
        type: "object",
        required: ["name", "type"],
        properties: {
          name: nullableString(),
          type: nullableString(),
        },
      },
    ],
  },
  StatisticsResponse: {
    type: "object",
    required: ["generatedAt", "verifiedWindowDays", "totals", "areas", "unassigned"],
    properties: {
      generatedAt: { type: "string", format: "date-time" },
      verifiedWindowDays: { type: "number", example: 365 },
      totals: schemaRef("ToiletCounts"),
      areas: {
        type: "array",
        description: "Every area, including those with no toilets, ordered by name.",
        items: schemaRef("AreaStatistics"),
      },
      unassigned: {
        ...schemaRef("ToiletCounts"),
        description: "Toilets in no known area.",
      },
    },
  },
  NearbyLooListResponse: {
    type: "object",
    required: ["data", "count"],
    properties: {
      data: {
        type: "array",
        items: schemaRef("NearbyLoo"),
      },
      count: { type: "number", example: 2 },
    },
  },
  ReportListResponse: {
    type: "object",
    required: ["data", "count"],
    properties: {
      data: {
        type: "array",
        description:
          "Summary report entries. Pass hydrate=true to receive full Report objects. Contributor fields are null unless the caller is a confirmed admin.",
        items: schemaRef("ReportSummary"),
      },
      count: { type: "number", example: 2 },
    },
  },
  CompressedLoo: {
    type: "array",
    items: {
      oneOf: [
        { type: "string", description: "ID" },
        { type: "string", description: "Geohash" },
        { type: "number", description: "Filter Mask" },
      ],
    },
    minItems: 3,
    maxItems: 3,
    example: ["0123456789abcdef01234567", "gcpvj", 3],
  },
  CompressedLooListResponse: {
    type: "object",
    required: ["data", "count"],
    properties: {
      data: {
        type: "array",
        items: schemaRef("CompressedLoo"),
      },
      count: { type: "number", example: 2 },
    },
  },
  DumpResponse: {
    type: "object",
    required: ["data", "count", "cursor"],
    properties: {
      data: {
        type: "array",
        items: schemaRef("CompressedLoo"),
      },
      count: { type: "number", example: 2 },
      cursor: syncCursorSchema,
    },
  },
  RichDumpResponse: {
    type: "object",
    required: ["data", "count", "cursor"],
    properties: {
      data: {
        type: "array",
        items: schemaRef("Loo"),
      },
      count: { type: "number", example: 2 },
      cursor: syncCursorSchema,
    },
  },
  SavedLooResponse: {
    allOf: [
      schemaRef("Loo"),
      {
        type: "object",
        required: ["compressed"],
        properties: {
          compressed: {
            oneOf: [schemaRef("CompressedLoo"), { type: "null" }],
            description:
              "The loo's map tuple, exactly as `/api/loos/dump` will serve it, so clients can patch a cached map immediately. `null` when the loo is not on the map (inactive or without a location).",
          },
        },
      },
    ],
  },
  RestoredLooResponse: {
    allOf: [
      schemaRef("SavedLooResponse"),
      {
        type: "object",
        properties: {
          detailsIgnored: {
            type: "boolean",
            enum: [true],
            description:
              "Present when the request carried `details`. Direct restores do not store the note; only queued restores keep it for the moderator.",
          },
        },
      },
    ],
  },
  UpdatesResponse: {
    type: "object",
    required: ["upserted", "deleted", "cursor"],
    properties: {
      upserted: {
        type: "array",
        items: schemaRef("CompressedLoo"),
        description: "Loos on the map that were created or updated after `since`.",
      },
      deleted: {
        type: "array",
        items: { type: "string" },
        description:
          "IDs of loos that left the map (deactivated or without a location) after `since`.",
        example: ["0123456789abcdef01234567", "89abcdef0123456701234567"],
      },
      cursor: syncCursorSchema,
    },
  },
};

const idPathParameter: ParameterObject = {
  name: "id",
  in: "path" as const,
  required: true,
  description: "24 character loo identifier.",
  schema: idSchema,
};

/**
 * A write's 401. Anonymous writes are queued (202), and a session cookie that fails to verify
 * counts as anonymous, so only a bearer token that fails to verify gets this.
 */
const authErrorResponse = {
  description:
    "A bearer token was sent and failed to verify (expired, wrong audience). Send none to have the change queued instead.",
  content: jsonContent("ErrorResponse"),
};

/** The read limit covers every `/api` route; writes and heavy reads add their own limits. */
const rateLimited = {
  description: "Rate limited (`error: rate_limit_exceeded`).",
  content: jsonContent("ErrorResponse"),
};

/** A loo write body over `LOO_WRITE_BODY_MAX_BYTES` (src/routes/loos/index.ts). */
const payloadTooLarge = {
  description: "Request body too large (`error: payload_too_large`).",
  content: jsonContent("ErrorResponse"),
};

/** Every loo write while the write kill switch is read-only (src/services/write-mode.ts). */
const readOnlyErrorResponse = {
  description:
    "Editing is paused: the write kill switch is `read-only`, for every caller including admins. `error` is `read_only`; retry after the `Retry-After` header (seconds).",
  headers: { "Retry-After": { schema: { type: "integer", example: 300 } } },
  content: jsonContent("ErrorResponse"),
};

const triStateFilterSchema = {
  type: "string",
  enum: ["true", "false", "unknown"],
} satisfies SchemaObject;

const booleanFilterSchema = {
  type: "string",
  enum: ["any", "true", "false"],
  default: "any",
} satisfies SchemaObject;

const sortFilterSchema = {
  type: "string",
  enum: [
    "updated-desc",
    "updated-asc",
    "created-desc",
    "created-asc",
    "verified-desc",
    "verified-asc",
    "name-asc",
    "name-desc",
  ],
  default: "updated-desc",
} satisfies SchemaObject;

const limitParamSchema = {
  type: "integer",
  minimum: MIN_SEARCH_LIMIT,
  maximum: MAX_SEARCH_LIMIT,
  default: 50,
} satisfies SchemaObject;

const pageParamSchema = {
  type: "integer",
  minimum: 1,
  maximum: MAX_SEARCH_PAGE,
  default: 1,
} satisfies SchemaObject;

const searchFilterParameters: ParameterObject[] = [
  {
    name: "search",
    in: "query" as const,
    required: false,
    description: "Keyword search across id, name, geohash, and notes.",
    schema: { type: "string", maxLength: 200 } as SchemaObject,
  },
  {
    name: "areaName",
    in: "query" as const,
    required: false,
    description: "Matches administrative area name (case-insensitive).",
    schema: { type: "string", maxLength: 200 } as SchemaObject,
  },
  {
    name: "area",
    in: "query" as const,
    required: false,
    description:
      "One administrative area by its exact name (case-insensitive). `areaName` matches any part of a name.",
    schema: { type: "string", maxLength: 200 } as SchemaObject,
  },
  {
    name: "areaType",
    in: "query" as const,
    required: false,
    description: "Matches administrative area type (case-insensitive).",
    schema: { type: "string", maxLength: 100 } as SchemaObject,
  },
  {
    name: "active",
    in: "query" as const,
    required: false,
    description:
      "Active status. Omit to include all values, or use `unknown` for records where active status is not available.",
    schema: triStateFilterSchema,
  },
  {
    name: "accessible",
    in: "query" as const,
    required: false,
    description:
      "Whether the toilet is accessible. Omit to include all values, or use `unknown` for records where accessibility information is not available.",
    schema: triStateFilterSchema,
  },
  {
    name: "allGender",
    in: "query" as const,
    required: false,
    description:
      "Whether the toilet is all-gender. Omit to include all values, or use `unknown` for records where this information is not available.",
    schema: triStateFilterSchema,
  },
  {
    name: "radar",
    in: "query" as const,
    required: false,
    description:
      "Whether a RADAR key is required. Omit to include all values, or use `unknown` for records where RADAR key information is not available.",
    schema: triStateFilterSchema,
  },
  {
    name: "babyChange",
    in: "query" as const,
    required: false,
    description:
      "Whether baby change facilities are available. Omit to include all values, or use `unknown` for records where this information is not available.",
    schema: triStateFilterSchema,
  },
  {
    name: "noPayment",
    in: "query" as const,
    required: false,
    description:
      "Whether the toilet is free (no payment required). Omit to include all values, or use `unknown` for records where payment information is not available.",
    schema: triStateFilterSchema,
  },
  {
    name: "verified",
    in: "query" as const,
    required: false,
    description: "Verification status. Use `any` to include all values.",
    schema: booleanFilterSchema,
  },
  {
    name: "hasLocation",
    in: "query" as const,
    required: false,
    description:
      "Filter by whether the record has a known location. Use `any` to include all values.",
    schema: booleanFilterSchema,
  },
  {
    name: "sort",
    in: "query" as const,
    required: false,
    description: "Sort order for results.",
    schema: sortFilterSchema,
  },
  {
    name: "limit",
    in: "query" as const,
    required: false,
    description: `Maximum results per page (${MIN_SEARCH_LIMIT}–${MAX_SEARCH_LIMIT}, default 50).`,
    schema: limitParamSchema,
  },
  {
    name: "page",
    in: "query" as const,
    required: false,
    description: `Page number (1-indexed, default 1). \`(page - 1) * limit\` must be at most ${MAX_SEARCH_OFFSET}.`,
    schema: pageParamSchema,
  },
];

export const openApiDocument: OpenAPIObject = {
  openapi: "3.1.0",
  info: openApiInfo,
  servers: openApiServers,
  tags: openApiTags,
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description:
          "An Auth0 access token for this API. A user's token writes loo data directly unless the user is blocked in Auth0. A machine-to-machine (client-credentials) token writes directly only when it carries `access:admin`; otherwise its changes are queued for moderation.",
      },
      cookieAuth: {
        type: "apiKey",
        in: "cookie",
        name: "access_token",
        description:
          "Session cookie issued via `/admin/login`: the Auth0 access-token JWT, the session's only credential. The `id_token` cookie only supplies profile claims (name, email). A request other than GET, HEAD or OPTIONS that carries the session cookie must be same-origin, or it gets 403 `csrf`.",
      },
    },
    schemas,
  },
  paths: {
    "/": {
      get: {
        tags: ["Meta"],
        summary: "Service health check",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
        responses: {
          200: {
            description: "Service is running, with the caller's sign-in state.",
            content: jsonContent("HealthResponse"),
          },
        },
      },
    },
    "/health/live": {
      get: {
        tags: ["Meta"],
        summary: "Liveness check",
        description: "Answers whenever the worker runs; touches no dependency.",
        responses: {
          200: { description: "Running.", content: jsonContent("LivenessResponse") },
        },
      },
    },
    "/health/ready": {
      get: {
        tags: ["Meta"],
        summary: "Readiness check",
        description:
          "Checks the database. The result is reused for a few seconds, so polling does not query on every request.",
        responses: {
          200: {
            description: "Ready.",
            headers: { "Cache-Control": cacheControlHeader("no-store") },
            content: jsonContent("ReadinessResponse"),
          },
          503: {
            description: "A dependency failed (`status: degraded`).",
            headers: { "Cache-Control": cacheControlHeader("no-store") },
            content: jsonContent("ReadinessResponse"),
          },
        },
      },
    },
    "/api/feedback": {
      post: {
        tags: ["Feedback"],
        summary: "Send feedback to the Toilet Map team",
        description:
          "Public and unauthenticated. Accepts JSON or a URL-encoded form with the same fields (the legacy website and the Flutter app use these shapes). `email` is optional; an empty string means none. Unknown fields are refused (400). Stored for the team; Slack only gets a count of recent messages (never the text, `route`, email or IP). Rate limited per IP. When the server has a Turnstile secret configured, `turnstileToken` (or `cf-turnstile-response`) is required.",
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: schemaRef("FeedbackRequest") },
            "application/x-www-form-urlencoded": { schema: schemaRef("FeedbackRequest") },
          },
        },
        responses: {
          200: {
            description: "Stored. (200, not 201, for compatibility with the Flutter app.)",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["ok", "message"],
                  properties: {
                    ok: { type: "boolean", const: true },
                    message: { type: "string", example: "Thank you for your feedback." },
                  },
                },
              },
            },
          },
          400: {
            description: "Missing or too-long text, an invalid email address, or a malformed body.",
            content: jsonContent("ValidationErrorResponse"),
          },
          403: {
            description: "Turnstile is enabled and the token is missing or invalid.",
            content: jsonContent("ErrorResponse"),
          },
          413: { description: "Body too large.", content: jsonContent("ErrorResponse") },
          415: {
            description: "Not JSON or a form.",
            content: jsonContent("ErrorResponse"),
          },
          429: { description: "Too many messages.", content: jsonContent("ErrorResponse") },
          503: {
            description: "Turnstile is enabled but could not be reached.",
            content: jsonContent("ErrorResponse"),
          },
        },
      },
    },
    "/api/geocode": {
      get: {
        tags: ["Geocoding"],
        summary: "Search for a place or postcode in Great Britain",
        description:
          "Public and unauthenticated; rate limited with the other reads, and explicit searches also by a stricter per-IP limit. Anything shaped like a UK postcode or outcode is looked up on postcodes.io first; everything else (and unknown postcodes) is searched on OpenStreetMap's Nominatim, limited to Great Britain. `mode=suggest` is for search-as-you-type: it only looks postcodes and outcodes up and never asks Nominatim, whose usage policy forbids autocomplete. Results are cached for 24 hours, keyed on the mode and the normalised query. Nominatim results carry OpenStreetMap's attribution, which must be shown with them.",
        parameters: [
          {
            name: "q",
            in: "query",
            required: true,
            description:
              "The place, address or postcode. Whitespace is collapsed and case ignored.",
            schema: { type: "string", minLength: 2, maxLength: 200, example: "SW1A 1AA" },
          },
          {
            name: "mode",
            in: "query",
            required: false,
            description:
              "`search` (the default: an explicit search, which may use Nominatim) or `suggest` (typing: postcodes and outcodes only, an empty list for anything else).",
            schema: { type: "string", enum: ["search", "suggest"], default: "search" },
          },
        ],
        responses: {
          200: {
            description: "Up to five results, best first. An empty list means nothing matched.",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["results", "attribution"],
                  properties: {
                    results: {
                      type: "array",
                      items: {
                        type: "object",
                        required: ["label", "lat", "lng", "kind"],
                        properties: {
                          label: { type: "string", example: "SW1A 1AA, Westminster" },
                          lat: { type: "number", example: 51.501009 },
                          lng: { type: "number", example: -0.141588 },
                          bbox: {
                            type: "array",
                            description: "The result's extent as [west, south, east, north].",
                            items: { type: "number" },
                            minItems: 4,
                            maxItems: 4,
                          },
                          kind: { type: "string", enum: ["postcode", "place"] },
                        },
                      },
                    },
                    attribution: {
                      type: ["string", "null"],
                      description:
                        "Attribution to show with the results, or null when none is needed.",
                      example:
                        "Data © OpenStreetMap contributors, ODbL 1.0. https://osm.org/copyright",
                    },
                  },
                },
              },
            },
          },
          400: {
            description: "Missing, too short or too long `q`, or an unknown `mode`.",
            content: jsonContent("ErrorResponse"),
          },
          429: {
            description:
              "Too many requests (the read limit, or the per-IP limit on explicit searches).",
            content: jsonContent("ErrorResponse"),
          },
          502: {
            description: "The upstream geocoder failed or timed out.",
            content: jsonContent("ErrorResponse"),
          },
          503: {
            description:
              "Place search is busy (Nominatim's one request a second is used up); retry after `Retry-After` seconds.",
            content: jsonContent("ErrorResponse"),
          },
        },
      },
    },
    "/api/areas": {
      get: {
        tags: ["Areas"],
        summary: "List administrative areas",
        responses: {
          200: {
            description: "Areas available for association with loos.",
            content: jsonContent("AreaListResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/graphql": {
      get: {
        tags: ["Legacy GraphQL"],
        deprecated: true,
        summary: "Legacy GraphQL API (read-only, frozen)",
        description: legacyGraphqlDescription,
        parameters: [
          {
            name: "query",
            in: "query" as const,
            required: true,
            description: `GraphQL query document (at most ${LEGACY_GRAPHQL_LIMITS.maxQueryLength.toLocaleString("en-GB")} characters).`,
            schema: { type: "string" },
          },
          {
            name: "variables",
            in: "query" as const,
            required: false,
            description: "JSON-encoded variables object.",
            schema: { type: "string" },
          },
          {
            name: "operationName",
            in: "query" as const,
            required: false,
            schema: { type: "string" },
          },
        ],
        responses: legacyGraphqlResponses,
      },
      post: {
        tags: ["Legacy GraphQL"],
        deprecated: true,
        summary: "Legacy GraphQL API (read-only, frozen)",
        description: legacyGraphqlDescription,
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["query"],
                properties: {
                  query: { type: "string" },
                  variables: { type: "object", additionalProperties: true },
                  operationName: { type: "string" },
                },
              },
            },
          },
        },
        responses: legacyGraphqlResponses,
      },
    },
    "/api/loos": {
      get: {
        tags: ["Loos"],
        summary: "Fetch loos by ID",
        parameters: [
          {
            name: "ids",
            in: "query",
            required: true,
            description: `Comma separated IDs (?ids=a,b) or repeat the parameter (?ids=a&ids=b). Duplicates are ignored; at most ${MAX_IDS_PER_REQUEST} distinct ids, each ${LOO_ID_LENGTH} characters.`,
            schema: {
              oneOf: [
                {
                  type: "string",
                  pattern: `^([a-f0-9]{${LOO_ID_LENGTH}})(,[a-f0-9]{${LOO_ID_LENGTH}})*$`,
                  example: "0123456789abcdef01234567,89abcdef0123456701234567",
                },
                {
                  type: "array",
                  items: {
                    type: "string",
                    minLength: LOO_ID_LENGTH,
                    maxLength: LOO_ID_LENGTH,
                    pattern: "^[a-f0-9]{24}$",
                  },
                  example: ["0123456789abcdef01234567", "89abcdef0123456701234567"],
                },
              ],
            },
            style: "form",
            explode: true,
          },
        ],
        responses: {
          200: {
            description: "Matching loos.",
            headers: { "Cache-Control": cacheControlHeader("private, max-age=60") },
            content: jsonContent("LooListResponse"),
          },
          400: {
            description: "Missing or invalid query parameters.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
      post: {
        tags: ["Loos"],
        summary: "Create a loo",
        description:
          "Signed-in callers create the loo directly (201) unless they are blocked in Auth0. Anonymous and blocked callers have the new loo queued for moderation (202), as does anyone whose block status cannot be confirmed. Loos may be placed anywhere in the world. Only admins may send `id`, `active`, `removalReason` or `location: null`, or place a loo at exactly 0,0; anyone else gets 400 with an `error` code (`id_not_allowed`, `admin_only_fields`, `location_required`, `location_invalid`).",
        security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
        requestBody: {
          required: true,
          description: "Attributes to set for the new loo.",
          content: jsonContent("CreateLooRequest"),
        },
        responses: {
          503: readOnlyErrorResponse,
          201: {
            description: "Loo created. Includes its `compressed` map tuple.",
            content: jsonContent("SavedLooResponse"),
          },
          400: {
            description:
              "Invalid request payload, or a field or location only an admin may set (`error` names the rule).",
            content: jsonContent("ValidationErrorResponse"),
          },
          202: {
            description: "Queued for moderation.",
            content: jsonContent("QueuedChangeResponse"),
          },
          401: authErrorResponse,
          409: {
            description: "A loo with the supplied ID already exists.",
            content: jsonContent("ErrorResponse"),
          },
          413: payloadTooLarge,
          429: rateLimited,
        },
      },
    },
    "/api/loos/updates": {
      get: {
        tags: ["Loos"],
        summary: "Fetch incremental updates",
        description: `Map changes since a sync cursor: loos created or updated (\`upserted\`) and loos that left the map (\`deleted\`). Pass the \`cursor\` from \`/api/loos/dump\` or the previous \`/updates\` response as \`since\`, and store the new \`cursor\` for next time. A cursor more than ${SYNC_CURSOR_MAX_AGE_DAYS} days old, or one in the future, gets a 400: fetch \`/api/loos/dump\` again and continue from its cursor. Never cached.`,
        parameters: [
          {
            name: "since",
            in: "query",
            required: true,
            description:
              "A `cursor` returned by `/api/loos/dump` or `/api/loos/updates` (ISO 8601). Do not send the client clock.",
            schema: { type: "string", format: "date-time" },
          },
        ],
        responses: {
          200: {
            description: "Incremental updates and the next cursor.",
            headers: { "Cache-Control": cacheControlHeader("no-store") },
            content: jsonContent("UpdatesResponse"),
          },
          400: {
            description: `\`since\` is not a timestamp, is more than ${SYNC_CURSOR_MAX_AGE_DAYS} days old or is in the future.`,
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/{id}": {
      get: {
        tags: ["Loos"],
        summary: "Fetch a single loo",
        description:
          "Revalidated on every use: send the previous `ETag` as `If-None-Match` to get a 304 while the loo is unchanged.",
        parameters: [idPathParameter, ifNoneMatchParameter],
        responses: {
          200: {
            description: "Loo detail.",
            headers: {
              ETag: etagHeader(
                'Weak per-record version: `W/"loo-<id>-<updatedAt epoch ms>-<body hash>"`. Also changes when joined data such as the area name does.',
              ),
              "Cache-Control": cacheControlHeader("private, max-age=0, must-revalidate"),
            },
            content: jsonContent("Loo"),
          },
          304: {
            description: "Not modified: the `If-None-Match` ETag is current.",
          },
          400: {
            description: "Invalid loo identifier.",
            content: jsonContent("ValidationErrorResponse"),
          },
          404: {
            description: "Loo not found.",
            content: jsonContent("ErrorResponse"),
          },
          429: rateLimited,
        },
      },
      put: {
        tags: ["Loos"],
        summary: "Update a loo (admins: or create it)",
        description: `Signed-in callers write directly unless they are blocked in Auth0. Only admins may create a loo with PUT (an unknown id is a 404 for everyone else), send \`active\`, \`removalReason\` or \`location: null\` (400 \`admin_only_fields\` / \`location_required\`; use \`/report\` and \`/restore\`), or move a loo to exactly 0,0 (400 \`location_invalid\`); anywhere else in the world is accepted. A non-admin move of more than ${MAX_DIRECT_MOVE_METRES} m is queued even for a trusted caller (202, \`reason: large_move\`). Anonymous and blocked callers (and anyone whose block status cannot be confirmed) can only suggest changes to existing loos: the changed fields are queued for moderation (202). Only fields that differ from the stored record are applied or queued. Reactivating a removed loo also clears its \`removalCategory\` and \`duplicateOf\`.`,
        parameters: [idPathParameter],
        security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
        requestBody: {
          required: true,
          description: "Attributes to change.",
          content: jsonContent("UpdateLooRequest"),
        },
        responses: {
          503: readOnlyErrorResponse,
          200: {
            description:
              "Existing loo updated, or returned unchanged when nothing differed; both include the `compressed` map tuple. Anonymous or blocked callers' no-op submissions return `{ queued: false, unchanged: true }`.",
            content: {
              "application/json": {
                schema: {
                  anyOf: [schemaRef("SavedLooResponse"), schemaRef("QueuedChangeResponse")],
                },
              },
            },
          },
          201: {
            description: "New loo created (admins only). Includes its `compressed` map tuple.",
            content: jsonContent("SavedLooResponse"),
          },
          202: {
            description: `Change queued for moderation (anonymous, blocked in Auth0, block status could not be confirmed, a non-admin move of more than ${MAX_DIRECT_MOVE_METRES} m, a move past the account's daily cap, or queue mode); see \`reason\`.`,
            content: jsonContent("QueuedChangeResponse"),
          },
          400: {
            description:
              "Invalid identifier or payload, or a field or location only an admin may set (`error` names the rule).",
            content: jsonContent("ValidationErrorResponse"),
          },
          401: authErrorResponse,
          404: {
            description: "No loo has this id (only admins create with PUT).",
            content: jsonContent("ErrorResponse"),
          },
          409: {
            description: "The loo changed since `baseUpdatedAt`.",
            content: jsonContent("ConflictResponse"),
          },
          413: payloadTooLarge,
          429: rateLimited,
        },
      },
    },
    "/api/loos/{id}/report": {
      post: {
        tags: ["Loos"],
        summary: "Report a problem (remove a loo from the map)",
        description: `Signed-in callers who are not blocked in Auth0 remove the loo immediately: \`active=false\`, \`removalCategory=reason\`, \`removalReason=details\` (or a default sentence) and, for duplicates, \`duplicateOf\`. Everyone else queues a \`remove\` change for moderation, limited to one queued change a minute per caller. A non-admin account that has already made its daily allowance of removals and moves (default ${DEFAULT_ACCOUNT_DAILY_CAP} in any ${DAILY_CAP_WINDOW_HOURS} hours) is queued too (202, \`reason: daily_cap\`), and while the write kill switch is in queue mode every non-admin report is (\`reason: queue_mode\`).`,
        parameters: [idPathParameter],
        security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
        requestBody: { required: true, content: jsonContent("ReportLooRequest") },
        responses: {
          503: readOnlyErrorResponse,
          200: {
            description: "Removed. `compressed` is null: drop the loo from any cached map.",
            content: jsonContent("SavedLooResponse"),
          },
          202: {
            description: "Queued for moderation.",
            content: jsonContent("QueuedChangeResponse"),
          },
          400: {
            description:
              "Invalid body: unknown reason, missing details for `other`, or a missing/invalid `duplicateOf` (unknown, removed, or this loo).",
            content: jsonContent("ValidationErrorResponse"),
          },
          404: { description: "Loo not found.", content: jsonContent("ErrorResponse") },
          409: {
            description:
              "`already_removed` (StateConflictResponse) or a stale `baseUpdatedAt` (`conflict`, ConflictResponse).",
            content: {
              "application/json": {
                schema: {
                  anyOf: [schemaRef("StateConflictResponse"), schemaRef("ConflictResponse")],
                },
              },
            },
          },
          401: authErrorResponse,
          413: payloadTooLarge,
          429: rateLimited,
        },
      },
    },
    "/api/loos/{id}/restore": {
      post: {
        tags: ["Loos"],
        summary: "Restore a removed loo",
        description:
          "Signed-in callers who are not blocked in Auth0 put the loo back on the map and clear its removal category, reason and duplicate link (kept in the audit history). Everyone else queues a `restore` change. The body is optional.",
        parameters: [idPathParameter],
        security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
        requestBody: { required: false, content: jsonContent("RestoreLooRequest") },
        responses: {
          503: readOnlyErrorResponse,
          200: {
            description:
              "Restored, with its `compressed` map tuple. `detailsIgnored: true` when `details` was sent: direct restores do not store it.",
            content: jsonContent("RestoredLooResponse"),
          },
          202: {
            description: "Queued for moderation.",
            content: jsonContent("QueuedChangeResponse"),
          },
          400: { description: "Invalid body.", content: jsonContent("ValidationErrorResponse") },
          404: { description: "Loo not found.", content: jsonContent("ErrorResponse") },
          409: {
            description:
              "`not_removed` (StateConflictResponse) or a stale `baseUpdatedAt` (`conflict`, ConflictResponse).",
            content: {
              "application/json": {
                schema: {
                  anyOf: [schemaRef("StateConflictResponse"), schemaRef("ConflictResponse")],
                },
              },
            },
          },
          401: authErrorResponse,
          413: payloadTooLarge,
          429: rateLimited,
        },
      },
    },
    "/api/loos/{id}/verify": {
      post: {
        tags: ["Loos"],
        summary: "Confirm a loo is still there",
        description:
          "Anyone may verify. Anonymous callers, and signed-in callers who are blocked or whose block status cannot be confirmed, share the 1/min queued-write limit. Sets `verifiedAt` to now and changes nothing else (`updatedAt` is unchanged). No request body.",
        parameters: [idPathParameter],
        security: [{ bearerAuth: [] }, { cookieAuth: [] }, {}],
        responses: {
          503: readOnlyErrorResponse,
          200: { description: "Verified.", content: jsonContent("VerifyResponse") },
          400: {
            description: "Invalid loo identifier.",
            content: jsonContent("ValidationErrorResponse"),
          },
          401: authErrorResponse,
          404: { description: "Loo not found.", content: jsonContent("ErrorResponse") },
          409: {
            description: "`removed`: the loo is not on the map.",
            content: jsonContent("ErrorResponse"),
          },
          413: payloadTooLarge,
          429: rateLimited,
        },
      },
    },
    "/api/loos/{id}/reports": {
      get: {
        tags: ["Loos"],
        summary: "List reports for a loo",
        description:
          "Contributor identifiers are redacted unless the caller is a confirmed admin (by bearer token or session cookie).",
        parameters: [
          idPathParameter,
          {
            name: "hydrate",
            in: "query",
            required: false,
            description: "Set to true to include full report snapshots instead of diffs.",
            schema: { type: "boolean", default: false },
          },
        ],
        responses: {
          200: {
            description:
              "Reports associated with the loo. Returns diffs by default; full records when hydrate=true.",
            content: jsonContent("ReportListResponse"),
          },
          400: {
            description: "Invalid loo identifier.",
            content: jsonContent("ValidationErrorResponse"),
          },
          401: {
            description:
              "A bearer token was sent and failed to verify. This endpoint is otherwise public.",
            content: jsonContent("ErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/dump": {
      get: {
        tags: ["Loos"],
        summary: "Dump all active loos",
        description:
          "Every active loo with a location, as compressed `[id, geohash, filterMask]` tuples (or full records with `rich=true`), plus a sync `cursor` for `/api/loos/updates`. Browsers may cache it for 60s and revalidate in the background for 300s more; edits made meanwhile arrive through `/updates`. The ETag is a dataset version, so `If-None-Match` revalidation is cheap.",
        parameters: [
          {
            name: "rich",
            in: "query",
            required: false,
            description:
              'Return full loo details instead of compressed tuples. WARNING: Large response size. Has its own ETag (`W/"dump-rich-..."`).',
            schema: { type: "boolean", default: false },
          },
          ifNoneMatchParameter,
        ],
        responses: {
          200: {
            description: "All active loos (compressed or full) and a sync cursor.",
            headers: {
              ETag: etagHeader(
                'Weak dataset version: `W/"dump-<max updated_at epoch ms>-<row count>-<sum of updated_at epoch µs>"`. Changes on every write, including out-of-order commits.',
              ),
              "Cache-Control": cacheControlHeader("public, max-age=60, stale-while-revalidate=300"),
            },
            content: {
              "application/json": {
                schema: {
                  oneOf: [schemaRef("DumpResponse"), schemaRef("RichDumpResponse")],
                },
              },
            },
          },
          304: {
            description:
              "Not modified: the dataset has not changed since the `If-None-Match` ETag. Keep the cached body and its cursor.",
          },
          400: {
            description: "Invalid query parameters.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/geohash/{geohash}": {
      get: {
        tags: ["Loos"],
        summary: "List loos by geohash prefix",
        parameters: [
          {
            name: "geohash",
            in: "path",
            required: true,
            description: `Geohash prefix to match: ${MIN_GEOHASH_PREFIX_LENGTH}-${MAX_GEOHASH_PREFIX_LENGTH} geohash (base32) characters. Upper case is accepted and lowercased before the (case-sensitive) prefix match. Prefixes of exactly ${MIN_GEOHASH_PREFIX_LENGTH} characters take the stricter heavy-read rate limit.`,
            schema: {
              type: "string",
              minLength: MIN_GEOHASH_PREFIX_LENGTH,
              maxLength: MAX_GEOHASH_PREFIX_LENGTH,
              pattern: `^[0-9bcdefghjkmnpqrstuvwxyzBCDEFGHJKMNPQRSTUVWXYZ]{${MIN_GEOHASH_PREFIX_LENGTH},${MAX_GEOHASH_PREFIX_LENGTH}}$`,
              example: "gcpvj",
            },
          },
          {
            name: "active",
            in: "query",
            required: false,
            description: "Filter loos by activity status. Use `any` to disable the filter.",
            schema: {
              type: "string",
              enum: ["true", "false", "any", "all"],
            },
          },
          {
            name: "compressed",
            in: "query",
            required: false,
            description:
              "Return compressed data optimized for map rendering. If true, returns CompressedLoo objects.",
            schema: {
              type: "boolean",
              default: false,
            },
          },
          {
            name: "summary",
            in: "query",
            required: false,
            description:
              "Return summary data (more detailed than compressed, less than full). If true, returns Loo objects.",
            schema: {
              type: "boolean",
              default: false,
            },
          },
        ],

        responses: {
          200: {
            description: "Loos matching the supplied geohash prefix.",
            content: {
              "application/json": {
                schema: {
                  oneOf: [schemaRef("LooListResponse"), schemaRef("CompressedLooListResponse")],
                },
              },
            },
          },
          400: {
            description: "Invalid geohash or query parameters.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/proximity": {
      get: {
        tags: ["Loos"],
        summary: "Find loos near a location",
        parameters: [
          {
            name: "lat",
            in: "query",
            required: true,
            description: "Latitude in decimal degrees.",
            schema: {
              type: "number",
              minimum: -90,
              maximum: 90,
              example: 51.5074,
            },
          },
          {
            name: "lng",
            in: "query",
            required: true,
            description: "Longitude in decimal degrees.",
            schema: {
              type: "number",
              minimum: -180,
              maximum: 180,
              example: -0.1278,
            },
          },
          {
            name: "radius",
            in: "query",
            required: false,
            description: `Search radius in meters (default ${DEFAULT_PROXIMITY_RADIUS}). A radius over ${HEAVY_PROXIMITY_RADIUS} takes the stricter heavy-read rate limit.`,
            schema: {
              type: "integer",
              minimum: 1,
              maximum: MAX_PROXIMITY_RADIUS,
              default: DEFAULT_PROXIMITY_RADIUS,
            },
          },
          {
            name: "includeInactive",
            in: "query",
            required: false,
            description:
              "Also return removed (inactive) loos, flagged `active: false`. Default: active loos only.",
            schema: { type: "boolean", default: false },
          },
          {
            name: "exclude",
            in: "query",
            required: false,
            description: "A loo id to leave out (e.g. the loo being edited).",
            schema: idSchema,
          },
        ],
        responses: {
          200: {
            description: "Loos ordered by distance (nearest first). Cached for 60 seconds.",
            content: jsonContent("NearbyLooListResponse"),
          },
          400: {
            description: "Invalid query parameters.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/search": {
      get: {
        tags: ["Loos"],
        summary: "Search loos with filters",
        description: `Results leave out \`removalReason\`. A page of more than ${HEAVY_SEARCH_LIMIT} rows, or one starting past row ${HEAVY_SEARCH_OFFSET}, takes the stricter heavy-read rate limit (admins exempt). Anonymous answers are cached for ${SEARCH_CACHE_SECONDS} seconds.`,
        parameters: searchFilterParameters,
        responses: {
          200: {
            description: "Paged search results.",
            content: jsonContent("LooSearchResponse"),
          },
          400: {
            description: "Invalid query parameters.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/statistics": {
      get: {
        tags: ["Loos"],
        summary: "Dataset statistics, overall and per area",
        description:
          "Counts for the whole dataset and for every area: toilets on the map, removed, and active toilets with each feature. Aggregates only. Takes no parameters. Cached for 10 minutes.",
        responses: {
          200: {
            description: "Dataset statistics.",
            content: jsonContent("StatisticsResponse"),
          },
          400: {
            description: "Any query parameter.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
    "/api/loos/metrics": {
      get: {
        tags: ["Loos"],
        summary: "Retrieve aggregate metrics for filtered loos",
        description:
          "Returns counts and top-area information for the same query parameters accepted by `/api/loos/search`.",
        parameters: [
          ...searchFilterParameters,
          {
            name: "recentWindowDays",
            in: "query" as const,
            required: false,
            description:
              'Overrides the number of days considered when calculating the "recent" total (default 30, max 365).',
            schema: {
              type: "integer",
              minimum: 1,
              maximum: 365,
              default: RECENT_WINDOW_DAYS,
            },
          },
        ],
        responses: {
          200: {
            description: "Aggregated metrics for the supplied filters.",
            content: jsonContent("LooMetricsResponse"),
          },
          400: {
            description: "Invalid query parameters.",
            content: jsonContent("ValidationErrorResponse"),
          },
          429: rateLimited,
        },
      },
    },
  },
};
