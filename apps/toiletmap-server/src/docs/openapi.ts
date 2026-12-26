import type {
  MediaTypeObject,
  OpenAPIObject,
  OperationObject,
  PathsObject,
  ReferenceObject,
  ResponseObject,
  SecurityRequirementObject,
} from "openapi3-ts/oas31";
import {
  HEAVY_SEARCH_LIMIT,
  HEAVY_SEARCH_OFFSET,
  LOO_ID_LENGTH,
  MAX_DIRECT_MOVE_METRES,
  MAX_HISTORY_ROWS,
  MAX_IDS_PER_REQUEST,
  SEARCH_CACHE_SECONDS,
} from "../common/constants";
import { contributionsQuerySchema } from "../routes/contributions";
import { geocodeQuerySchema } from "../routes/geocode";
import { LEGACY_GRAPHQL_LIMITS } from "../routes/legacy-graphql/limits";
import {
  dumpQuerySchema,
  geohashParamSchema,
  geohashQuerySchema,
  idsQuerySchema,
  looIdParamSchema,
  proximitySchema,
  reportsQuerySchema,
  searchQuerySchema,
  updatesQuerySchema,
} from "../routes/loos/schemas";
import { SYNC_CURSOR_MAX_AGE_DAYS } from "../services/loo";
import { REPEAT_CREATE_WINDOW_MINUTES } from "../services/loo/writes";
import { DAILY_CAP_WINDOW_HOURS, DEFAULT_ACCOUNT_DAILY_CAP } from "../services/loo-write/daily-cap";
import { generateComponentSchemas, parametersFrom } from "./components";
import {
  openApiInfo,
  openApiServers,
  openApiTags,
  operationStability,
  stabilityNotes,
} from "./config";

const HTTP_METHODS = new Set(["get", "put", "post", "delete", "options", "head", "patch", "trace"]);

/**
 * Stamps each operation with its `x-stability` from `operationStability` (./config.ts) and
 * starts a non-stable one's description with its note. An operation missing from the list is
 * left unstamped, which test/unit/api-compatibility.test.ts reports.
 */
const withStability = (paths: PathsObject): PathsObject =>
  Object.fromEntries(
    Object.entries(paths).map(([path, item]) => [
      path,
      Object.fromEntries(
        Object.entries(item).map(([method, value]) => {
          const stability = operationStability[`${method.toUpperCase()} ${path}`];
          if (!HTTP_METHODS.has(method) || !stability) return [method, value];
          const operation = value as OperationObject;
          const note = stability === "stable" ? undefined : stabilityNotes[stability];
          const description = note
            ? [note, operation.description].filter(Boolean).join(" ")
            : operation.description;
          return [
            method,
            {
              ...operation,
              ...(description === undefined ? {} : { description }),
              "x-stability": stability,
            },
          ];
        }),
      ),
    ]),
  );

const schemaRef = (name: string): ReferenceObject => ({
  $ref: `#/components/schemas/${name}`,
});

const jsonContent = (schemaName: string): Record<string, MediaTypeObject> => ({
  "application/json": {
    schema: schemaRef(schemaName),
  },
});

/** A JSON response of the schema `schemaName`. */
const json = (
  schemaName: string,
  description: string,
  headers?: ResponseObject["headers"],
): ResponseObject => ({
  description,
  ...(headers && { headers }),
  content: jsonContent(schemaName),
});

/** Credentials are optional: a bearer token, a session cookie or none. */
const anyCaller: SecurityRequirementObject[] = [{ bearerAuth: [] }, { cookieAuth: [] }, {}];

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

/**
 * Verify's 401. Anyone may verify, and a session cookie that fails to verify counts as
 * anonymous, so only a bearer token that fails to verify gets this.
 */
const authErrorResponse = json(
  "ErrorResponse",
  "A bearer token was sent and failed to verify (expired, wrong audience). Send none to verify anonymously.",
);

/**
 * The 401 of an add, edit, report or restore: a bearer token that fails to verify, or a caller
 * who is not signed in (services/contributor-access.ts).
 */
const contributorAuthErrorResponse = json(
  "ErrorResponse",
  "Not signed in. A bearer token was sent and failed to verify (expired, wrong audience; no `error` code). Or the caller is not signed in, and adding, editing, reporting or restoring needs an account: `error` is `sign_in_required` when no credentials were sent, `session_expired` when a session cookie had expired. Nothing is queued.",
);

/**
 * The 503 of an add, edit, report or restore: the kill switch's read-only mode, or credentials
 * that cannot be checked just now.
 */
const contributorUnavailableResponse = json(
  "ErrorResponse",
  "Editing is paused: the write kill switch is `read-only`, for every caller including admins (`error: read_only`). Or the caller sent credentials that cannot be checked just now, because Auth0's signing keys cannot be fetched (`error: sign_in_unavailable`). Nothing is written or queued; retry after the `Retry-After` header (seconds).",
  { "Retry-After": { schema: { type: "integer", example: 300 } } },
);

/** The read limit covers every `/api` route; writes and heavy reads add their own limits. */
const rateLimited = json("ErrorResponse", "Rate limited (`error: rate_limit_exceeded`).");

/** A loo write body over `LOO_WRITE_BODY_MAX_BYTES` (src/routes/loos/index.ts). */
const payloadTooLarge = json(
  "ErrorResponse",
  "Request body too large (`error: payload_too_large`).",
);

/** A JSON-body loo write sent with another content type (`validate("json", …)`). */
const unsupportedMediaType = json("ErrorResponse", "The body is not sent as `application/json`.");

/** The error responses that add, edit, report and restore share. */
const contributorWriteErrors = {
  401: contributorAuthErrorResponse,
  413: payloadTooLarge,
  415: unsupportedMediaType,
  429: rateLimited,
  503: contributorUnavailableResponse,
};

/** Every loo write while the write kill switch is read-only (src/services/write-mode.ts). */
const readOnlyErrorResponse = json(
  "ErrorResponse",
  "Editing is paused: the write kill switch is `read-only`, for every caller including admins. `error` is `read_only`; retry after the `Retry-After` header (seconds).",
  { "Retry-After": { schema: { type: "integer", example: 300 } } },
);

/*
 * `?ids=` as idsQuerySchema (src/routes/loos/schemas.ts) reads it: each value is split on
 * commas, each piece trimmed (spaces around an id) and empty pieces dropped (stray commas,
 * an empty repeated value). One value must hold at least one id; a repeated value may hold
 * none.
 */
const hexLooId = `[0-9a-fA-F]{${LOO_ID_LENGTH}}`;
const looIdList = `${hexLooId}(?:\\s*,[\\s,]*${hexLooId})*`;
const idsValuePattern = `^[\\s,]*${looIdList}[\\s,]*$`;
const idsRepeatedValuePattern = `^[\\s,]*(?:${looIdList}[\\s,]*)?$`;

/**
 * The whole document. Generating the component schemas takes a few milliseconds, so the
 * Worker builds it on the first request for it (getOpenApiDocument), not at start-up.
 */
export const buildOpenApiDocument = (): OpenAPIObject => {
  const idPathParameters = parametersFrom(looIdParamSchema, "path");

  return {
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
          name: "__Host-access_token",
          description:
            "Session cookie issued via `/admin/login`: the Auth0 access-token JWT, the session's only credential. The `__Host-id_token` cookie only supplies profile claims (name, email). In local development the names have no `__Host-`. A request other than GET, HEAD or OPTIONS that carries the session cookie must be same-origin, or it gets 403 `csrf`.",
        },
      },
      // Every component is generated (./components.ts); none is written by hand here.
      schemas: generateComponentSchemas(),
    },
    paths: withStability({
      "/": {
        get: {
          tags: ["Meta"],
          summary: "Service health check",
          description:
            "Service status from the same cached database check as `/health/ready`. Takes no credentials and is the same for every caller.",
          responses: {
            200: json("HealthResponse", "Service is running.", {
              "Cache-Control": cacheControlHeader("no-store"),
            }),
          },
        },
      },
      "/health/live": {
        get: {
          tags: ["Meta"],
          summary: "Liveness check",
          description: "Answers whenever the worker runs; touches no dependency.",
          responses: {
            200: json("LivenessResponse", "Running."),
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
            200: json("ReadinessResponse", "Ready.", {
              "Cache-Control": cacheControlHeader("no-store"),
            }),
            503: json("ReadinessResponse", "A dependency failed (`status: degraded`).", {
              "Cache-Control": cacheControlHeader("no-store"),
            }),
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
            200: json(
              "FeedbackResponse",
              "Stored. (200, not 201, for compatibility with the Flutter app.)",
            ),
            400: json(
              "ValidationErrorResponse",
              "Missing or too-long text, an invalid email address, or a malformed body.",
            ),
            403: json("ErrorResponse", "Turnstile is enabled and the token is missing or invalid."),
            413: json("ErrorResponse", "Body too large."),
            415: json("ErrorResponse", "Not JSON or a form."),
            429: json("ErrorResponse", "Too many messages."),
            503: json("ErrorResponse", "Turnstile is enabled but could not be reached."),
          },
        },
      },
      "/api/geocode": {
        get: {
          tags: ["Geocoding"],
          summary: "Search for a place or postcode in Great Britain",
          description:
            "The Toilet Map website's own place search, not for other applications: the server may refuse callers other than the site. Unauthenticated; rate limited with the other reads, and explicit searches also by a stricter per-IP limit. Anything shaped like a UK postcode or outcode is looked up on postcodes.io first; everything else (and unknown postcodes) is searched on OpenStreetMap's Nominatim, limited to Great Britain. `mode=suggest` is for search-as-you-type: it only looks postcodes and outcodes up and never asks Nominatim, whose usage policy forbids autocomplete. Results are cached for 24 hours, keyed on the mode and the normalised query. Nominatim results carry OpenStreetMap's attribution, which must be shown with them.",
          parameters: parametersFrom(geocodeQuerySchema, "query"),
          responses: {
            200: json(
              "GeocodeResponse",
              "Up to five results, best first. An empty list means nothing matched.",
            ),
            400: json("ErrorResponse", "Missing, too short or too long `q`, or an unknown `mode`."),
            403: json("ErrorResponse", "The caller is not the Toilet Map website (`forbidden`)."),
            429: json(
              "ErrorResponse",
              "Too many requests (the read limit, or the per-IP limit on explicit searches).",
            ),
            502: json("ErrorResponse", "The upstream geocoder failed or timed out."),
            503: json(
              "ErrorResponse",
              "Place search is busy (Nominatim's one request a second is used up); retry after `Retry-After` seconds.",
            ),
          },
        },
      },
      "/api/areas": {
        get: {
          tags: ["Areas"],
          summary: "List administrative areas",
          responses: {
            200: json("AreaListResponse", "Areas available for association with loos."),
            429: rateLimited,
          },
        },
      },
      "/api/contributions": {
        get: {
          tags: ["Loos"],
          summary: "The caller's own contributions",
          description:
            "The signed-in caller's changes waiting for a moderator and their changes on the map, with counts: only the verified token's own account, and only what reached the map or still waits. Never cached.",
          security: [{ bearerAuth: [] }, { cookieAuth: [] }],
          parameters: parametersFrom(contributionsQuerySchema, "query"),
          responses: {
            200: json("ContributionsResponse", "The caller's contributions.", {
              "Cache-Control": cacheControlHeader("no-store"),
            }),
            400: json(
              "ValidationErrorResponse",
              "An unknown query parameter, or a `before` or `limit` out of range.",
            ),
            401: json("ErrorResponse", "No credentials, or a bearer token that failed to verify."),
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
          parameters: parametersFrom(idsQuerySchema, "query", {
            ids: {
              name: "ids",
              in: "query",
              required: true,
              description: `Comma separated IDs (?ids=a,b) or repeat the parameter (?ids=a&ids=b); a repeated value may also hold several. Spaces around an id, empty items and case are ignored, and so are duplicates. At least one and at most ${MAX_IDS_PER_REQUEST} distinct ids, each ${LOO_ID_LENGTH} hex characters.`,
              schema: {
                oneOf: [
                  {
                    type: "string",
                    pattern: idsValuePattern,
                    example: "0123456789abcdef01234567,89abcdef0123456701234567",
                  },
                  {
                    type: "array",
                    items: { type: "string", pattern: idsRepeatedValuePattern },
                    example: ["0123456789abcdef01234567", "89abcdef0123456701234567"],
                  },
                ],
              },
              style: "form",
              explode: true,
            },
          }),
          responses: {
            200: json("LooListResponse", "Matching loos.", {
              "Cache-Control": cacheControlHeader("private, max-age=60"),
            }),
            400: json("ValidationErrorResponse", "Missing or invalid query parameters."),
            429: rateLimited,
          },
        },
        post: {
          tags: ["Loos"],
          summary: "Create a loo",
          description: `Signed-in callers create the loo directly (201) unless they are blocked in Auth0. Blocked callers have the new loo queued for moderation (202), as does anyone whose block status cannot be confirmed. A caller who is not signed in is refused (401 \`sign_in_required\`). Every new loo needs a \`location\`: without one (or with \`null\`) the request is a 400 for everyone and nothing is queued. Loos may be placed anywhere in the world. The id is always generated: a body that carries \`id\` is a 400 \`id_not_allowed\` for everyone, admins included. Only admins may send \`active\` or \`removalReason\`, or place a loo at exactly 0,0; anyone else gets 400 with an \`error\` code (\`admin_only_fields\`, \`location_invalid\`). The same request sent again by the same caller within ${REPEAT_CREATE_WINDOW_MINUTES} minutes (every field equal, the same place) adds nothing: it is answered with the loo the first one created, or the change it queued.`,
          security: anyCaller,
          requestBody: {
            required: true,
            description: "Attributes to set for the new loo.",
            content: jsonContent("CreateLooRequest"),
          },
          responses: {
            201: json("SavedLooResponse", "Loo created. Includes its `compressed` map tuple."),
            400: json(
              "ValidationErrorResponse",
              "Invalid request payload or a body that is not valid JSON, a body that carries `id`, or a field or location only an admin may set (`error` names the rule).",
            ),
            202: json("QueuedChangeResponse", "Queued for moderation."),
            ...contributorWriteErrors,
          },
        },
      },
      "/api/loos/updates": {
        get: {
          tags: ["Loos"],
          summary: "Fetch incremental updates",
          description: `Map changes since a sync cursor: loos created or updated (\`upserted\`) and loos that left the map (\`deleted\`). Pass the \`cursor\` from \`/api/loos/dump\` or the previous \`/updates\` response as \`since\`, and store the new \`cursor\` for next time. A cursor more than ${SYNC_CURSOR_MAX_AGE_DAYS} days old, or one in the future, gets a 400: fetch \`/api/loos/dump\` again and continue from its cursor. Never cached.`,
          parameters: parametersFrom(updatesQuerySchema, "query"),
          responses: {
            200: json("UpdatesResponse", "Incremental updates and the next cursor.", {
              "Cache-Control": cacheControlHeader("no-store"),
            }),
            400: json(
              "ValidationErrorResponse",
              `\`since\` is not a timestamp, is more than ${SYNC_CURSOR_MAX_AGE_DAYS} days old or is in the future.`,
            ),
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
          parameters: [...idPathParameters, ifNoneMatchParameter],
          responses: {
            200: json("Loo", "Loo detail.", {
              ETag: etagHeader(
                'Weak per-record version: `W/"loo-<id>-<updatedAt epoch ms>-<body hash>"`. Also changes when joined data such as the area name does.',
              ),
              "Cache-Control": cacheControlHeader("private, max-age=0, must-revalidate"),
            }),
            304: {
              description: "Not modified: the `If-None-Match` ETag is current.",
            },
            400: json("ValidationErrorResponse", "Invalid loo identifier."),
            404: json("ErrorResponse", "Loo not found."),
            429: rateLimited,
          },
        },
        put: {
          tags: ["Loos"],
          summary: "Update a loo",
          description: `Updates a loo that exists: an unknown id is a 404 for everyone, admins included (create loos with \`POST /api/loos\`). Signed-in callers write directly unless they are blocked in Auth0. Only admins may send \`active\`, \`removalReason\` or \`location: null\` (400 \`admin_only_fields\` / \`location_required\`; use \`/report\` and \`/restore\`), or move a loo to exactly 0,0 (400 \`location_invalid\`); anywhere else in the world is accepted. A non-admin move of more than ${MAX_DIRECT_MOVE_METRES} m is queued even for a trusted caller (202, \`reason: large_move\`). Blocked callers (and anyone whose block status cannot be confirmed) can only suggest changes to existing loos: the changed fields are queued for moderation (202). A caller who is not signed in is refused (401 \`sign_in_required\`). Only fields that differ from the stored record are applied or queued. Reactivating a removed loo also clears its \`removalCategory\` and \`duplicateOf\`.`,
          parameters: idPathParameters,
          security: anyCaller,
          requestBody: {
            required: true,
            description: "Attributes to change.",
            content: jsonContent("UpdateLooRequest"),
          },
          responses: {
            200: {
              description:
                "Existing loo updated, or returned unchanged when nothing differed; both include the `compressed` map tuple. A no-op submission that would have been queued (blocked or unconfirmed callers, queue mode) returns `{ queued: false, unchanged: true }`.",
              content: {
                "application/json": {
                  schema: {
                    anyOf: [schemaRef("SavedLooResponse"), schemaRef("QueuedChangeResponse")],
                  },
                },
              },
            },
            202: json(
              "QueuedChangeResponse",
              `Change queued for moderation (blocked in Auth0, block status could not be confirmed, a non-admin move of more than ${MAX_DIRECT_MOVE_METRES} m, a move past the account's daily cap, or queue mode); see \`reason\`.`,
            ),
            400: json(
              "ValidationErrorResponse",
              "Invalid identifier, invalid payload or a body that is not valid JSON, or a field or location only an admin may set (`error` names the rule).",
            ),
            404: json(
              "ErrorResponse",
              "No loo has this id, or it went away while the update was being retried.",
            ),
            409: json("ConflictResponse", "The loo changed since `baseUpdatedAt`."),
            ...contributorWriteErrors,
          },
        },
      },
      "/api/loos/{id}/report": {
        post: {
          tags: ["Loos"],
          summary: "Report a problem (remove a loo from the map)",
          description: `Signed-in callers who are not blocked in Auth0 remove the loo immediately: \`active=false\`, \`removalCategory=reason\`, \`removalReason=details\` (or a default sentence) and, for duplicates, \`duplicateOf\`. Other signed-in callers queue a \`remove\` change for moderation, limited to one queued change a minute per caller. Callers who are not signed in are refused (401 \`sign_in_required\`). A non-admin account that has already made its daily allowance of removals, restores and moves (default ${DEFAULT_ACCOUNT_DAILY_CAP} in any ${DAILY_CAP_WINDOW_HOURS} hours) is queued too (202, \`reason: daily_cap\`), and while the write kill switch is in queue mode every non-admin report is (\`reason: queue_mode\`).`,
          parameters: idPathParameters,
          security: anyCaller,
          requestBody: { required: true, content: jsonContent("ReportLooRequest") },
          responses: {
            200: json(
              "SavedLooResponse",
              "Removed. `compressed` is null: drop the loo from any cached map.",
            ),
            202: json("QueuedChangeResponse", "Queued for moderation."),
            400: json(
              "ValidationErrorResponse",
              "Invalid body: not valid JSON, an unknown reason, missing details for `other`, or a missing/invalid `duplicateOf` (unknown, removed, or this loo).",
            ),
            404: json("ErrorResponse", "Loo not found."),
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
            ...contributorWriteErrors,
          },
        },
      },
      "/api/loos/{id}/restore": {
        post: {
          tags: ["Loos"],
          summary: "Restore a removed loo",
          description: `Signed-in callers who are not blocked in Auth0 put the loo back on the map and clear its removal category, reason and duplicate link (kept in the audit history). Other signed-in callers queue a \`restore\` change. Callers who are not signed in are refused (401 \`sign_in_required\`). A non-admin account that has already made its daily allowance of removals, restores and moves (default ${DEFAULT_ACCOUNT_DAILY_CAP} in any ${DAILY_CAP_WINDOW_HOURS} hours) is queued too (202, \`reason: daily_cap\`). The body is optional.`,
          parameters: idPathParameters,
          security: anyCaller,
          requestBody: { required: false, content: jsonContent("RestoreLooRequest") },
          responses: {
            200: json(
              "RestoredLooResponse",
              "Restored, with its `compressed` map tuple. `detailsIgnored: true` when `details` was sent: direct restores do not store it.",
            ),
            202: json("QueuedChangeResponse", "Queued for moderation."),
            400: json("ValidationErrorResponse", "Invalid body, or a body that is not valid JSON."),
            404: json("ErrorResponse", "Loo not found."),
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
            ...contributorWriteErrors,
          },
        },
      },
      "/api/loos/{id}/verify": {
        post: {
          tags: ["Loos"],
          summary: "Verify a loo's details",
          description:
            "Anyone may verify: no account is needed. Anonymous callers, and signed-in callers who are blocked or whose block status cannot be confirmed, share the 1/min queued-write limit. Sets `verifiedAt` to now and changes nothing else (`updatedAt` is unchanged). No request body.",
          parameters: idPathParameters,
          security: anyCaller,
          responses: {
            503: readOnlyErrorResponse,
            200: json("VerifyResponse", "Verified."),
            400: json("ValidationErrorResponse", "Invalid loo identifier."),
            401: authErrorResponse,
            404: json("ErrorResponse", "Loo not found."),
            409: json("ErrorResponse", "`removed`: the loo is not on the map."),
            413: payloadTooLarge,
            429: rateLimited,
          },
        },
      },
      "/api/loos/write-access": {
        get: {
          tags: ["Loos"],
          summary: "Whether the caller's writes go live straight away",
          description: `Whether a loo write from this caller would be applied straight away now (\`direct: true\`), queued for moderation, or refused until the caller signs in (\`reason: sign_in_required\`), decided as a write decides it, and whether a move of more than ${MAX_DIRECT_MOVE_METRES} m would be applied straight away too (\`largeMovesDirect\`). Leaves out the daily cap, so a write may still be queued with \`reason: daily_cap\`. Takes no parameters. Never cached.`,
          security: anyCaller,
          responses: {
            200: json("WriteAccessResponse", "The caller's write access.", {
              "Cache-Control": cacheControlHeader("no-store"),
            }),
            400: json("ValidationErrorResponse", "Any query parameter."),
            401: json(
              "ErrorResponse",
              "A bearer token was sent and failed to verify. Send none to get the anonymous answer.",
            ),
            429: rateLimited,
          },
        },
      },
      "/api/loos/{id}/reports": {
        get: {
          tags: ["Loos"],
          summary: "List reports for a loo",
          description: `At most the newest ${MAX_HISTORY_ROWS} reports, oldest first. Contributor identifiers are redacted unless the caller is a confirmed admin (by bearer token or session cookie).`,
          parameters: [...idPathParameters, ...parametersFrom(reportsQuerySchema, "query")],
          responses: {
            200: json(
              "ReportListResponse",
              "Reports associated with the loo. Returns diffs by default; full records when hydrate=true.",
            ),
            400: json("ValidationErrorResponse", "Invalid loo identifier."),
            401: json(
              "ErrorResponse",
              "A bearer token was sent and failed to verify. This endpoint is otherwise public.",
            ),
            429: rateLimited,
          },
        },
      },
      "/api/loos/dump": {
        get: {
          tags: ["Loos"],
          summary: "Dump all active loos",
          description:
            "Every active loo with a location, as compressed `[id, geohash, filterMask]` tuples, plus a sync `cursor` for `/api/loos/updates`. Browsers may cache it for 60s and revalidate in the background for 300s more; edits made meanwhile arrive through `/updates`. The ETag is a dataset version, so `If-None-Match` revalidation is cheap.",
          parameters: [...parametersFrom(dumpQuerySchema, "query"), ifNoneMatchParameter],
          responses: {
            200: json("DumpResponse", "All active loos and a sync cursor.", {
              ETag: etagHeader(
                'Weak dataset version: `W/"dump-<max updated_at epoch ms>-<row count>-<sum of updated_at epoch µs>"`. Changes on every write, including out-of-order commits.',
              ),
              "Cache-Control": cacheControlHeader("public, max-age=60, stale-while-revalidate=300"),
            }),
            304: {
              description:
                "Not modified: the dataset has not changed since the `If-None-Match` ETag. Keep the cached body and its cursor.",
            },
            400: json("ValidationErrorResponse", "Invalid query parameters."),
            429: rateLimited,
          },
        },
      },
      "/api/loos/geohash/{geohash}": {
        get: {
          tags: ["Loos"],
          summary: "List loos by geohash prefix",
          parameters: [
            ...parametersFrom(geohashParamSchema, "path"),
            ...parametersFrom(geohashQuerySchema, "query", {
              // Any value is accepted (anything not listed means `true`), which the
              // schema's enum cannot say.
              active: {
                name: "active",
                in: "query",
                required: false,
                description:
                  "Filter loos by activity status. Use `any` to disable the filter. Absent, or any value not listed, means `true` (active loos only); `all` means `any`.",
                schema: {
                  type: "string",
                  enum: ["true", "false", "any", "all"],
                },
              },
            }),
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
            400: json("ValidationErrorResponse", "Invalid geohash or query parameters."),
            429: rateLimited,
          },
        },
      },
      "/api/loos/proximity": {
        get: {
          tags: ["Loos"],
          summary: "Find loos near a location",
          parameters: parametersFrom(proximitySchema, "query"),
          responses: {
            200: json(
              "NearbyLooListResponse",
              "Loos ordered by distance (nearest first). Cached for 60 seconds.",
            ),
            400: json("ValidationErrorResponse", "Invalid query parameters."),
            429: rateLimited,
          },
        },
      },
      "/api/loos/search": {
        get: {
          tags: ["Loos"],
          summary: "Search loos with filters",
          description: `Results leave out \`removalReason\`. A page of more than ${HEAVY_SEARCH_LIMIT} rows, or one skipping more than ${HEAVY_SEARCH_OFFSET} rows, takes the stricter heavy-read rate limit (admins exempt). Anonymous answers are cached for ${SEARCH_CACHE_SECONDS} seconds.`,
          parameters: parametersFrom(searchQuerySchema, "query"),
          responses: {
            200: json("LooSearchResponse", "Paged search results."),
            400: json("ValidationErrorResponse", "Invalid query parameters."),
            429: rateLimited,
          },
        },
      },
      "/api/loos/statistics": {
        get: {
          tags: ["Loos"],
          summary: "Dataset statistics, overall and per area",
          description:
            "Counts for the whole dataset and for every area: toilets on the map, removed, and active toilets with each feature, with each feature's active toilets split into yes, no and unknown. Aggregates only. Takes no parameters. Cached for 10 minutes.",
          responses: {
            200: json("StatisticsResponse", "Dataset statistics."),
            400: json("ValidationErrorResponse", "Any query parameter."),
            429: rateLimited,
          },
        },
      },
    }),
  };
};

let built: OpenAPIObject | undefined;

/** The document the Worker serves, built once per isolate on first use. */
export const getOpenApiDocument = (): OpenAPIObject => {
  built ??= buildOpenApiDocument();
  return built;
};
