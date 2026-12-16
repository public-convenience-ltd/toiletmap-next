/**
 * What the /developers page (src/pages/developers.astro) says about the API: where it lives,
 * its stable operations with an example call each, and the limits it quotes.
 * `developerApi.test.ts` compares all of it with the server's committed OpenAPI document
 * (apps/toiletmap-server/docs/openapi.json), so the page cannot drift from it: the operations
 * must be exactly those stamped `x-stability: stable`, and the address and numbers must match.
 * The rate limits are compared with the server's production configuration instead.
 */

/** The page's path. */
export const DEVELOPERS_PATH = "/developers";

/**
 * The server's public address: the OpenAPI document's "Production" server
 * (`openApiServers` in apps/toiletmap-server/src/docs/config.ts). Change both together when
 * the server gets its own hostname (docs/runbooks/cutover-checklist.md).
 */
export const API_BASE_URL = "https://toiletmap-server.gbtoiletmap.workers.dev";

/** Swagger UI and the OpenAPI document (src/app.ts on the server). */
export const API_DOCS_URL = `${API_BASE_URL}/api/docs`;
export const OPENAPI_URL = `${API_BASE_URL}/api/docs/openapi.json`;

/** A real-looking toilet id, as in the OpenAPI document's examples. */
const EXAMPLE_ID = "0123456789abcdef01234567";

export interface StableOperation {
  method: "GET";
  /** The path as the OpenAPI document writes it. */
  path: string;
  /** One line: what it returns. */
  summary: string;
  /** Path and query of the example call. */
  example: string;
  /** A line after the example, if it needs one. */
  note?: string;
}

/** The stable operations, most used first. */
export const STABLE_OPERATIONS: readonly StableOperation[] = [
  {
    method: "GET",
    path: "/api/loos/proximity",
    summary: "Toilets within a radius of a point, nearest first, each with its distance in metres.",
    example: "/api/loos/proximity?lat=51.5074&lng=-0.1278&radius=500",
  },
  {
    method: "GET",
    path: "/api/loos/geohash/{geohash}",
    summary: "Toilets whose geohash starts with a prefix: a tile of the map.",
    example: "/api/loos/geohash/gcpvj",
  },
  {
    method: "GET",
    path: "/api/loos/{id}",
    summary: "One toilet, with an ETag to revalidate it cheaply.",
    example: `/api/loos/${EXAMPLE_ID}`,
    note: "The id is a placeholder: take a real one from another answer, such as proximity.",
  },
  {
    method: "GET",
    path: "/api/loos",
    summary: "Several toilets by id. Ids that do not exist are left out.",
    example: `/api/loos?ids=${EXAMPLE_ID},89abcdef0123456701234567`,
    note: "These ids are placeholders too.",
  },
  {
    method: "GET",
    path: "/api/loos/search",
    summary: "A page of toilets matching filters such as area, text and features.",
    example: "/api/loos/search?areaName=Camden&accessible=true&active=true&limit=20",
  },
  {
    method: "GET",
    path: "/api/loos/statistics",
    summary:
      "Counts for the whole map and for each area: toilets on the map, removed, and with each feature.",
    example: "/api/loos/statistics",
  },
  {
    method: "GET",
    path: "/api/areas",
    summary: "The administrative areas toilets belong to, with their names and types.",
    example: "/api/areas",
  },
];

/** A copy-pasteable request. */
export const curlCommand = (operation: StableOperation): string =>
  `curl "${API_BASE_URL}${operation.example}"`;

/**
 * A trimmed answer to the first example (proximity). Every key is a real field of the
 * response (checked against the OpenAPI document).
 */
export const EXAMPLE_RESPONSE = {
  data: [
    {
      id: EXAMPLE_ID,
      name: "Example Gardens",
      distance: 225.8,
      active: true,
      accessible: true,
      babyChange: true,
      noPayment: true,
      radar: false,
      openingTimes: [
        ["07:30", "20:00"],
        ["07:30", "20:00"],
        ["07:30", "20:00"],
        ["07:30", "20:00"],
        ["07:30", "20:00"],
        ["09:00", "18:00"],
        [],
      ],
      location: { lat: 51.50812, lng: -0.12475 },
      area: [{ name: "Westminster", type: "London Borough" }],
      updatedAt: "2026-10-02T14:21:07.000Z",
    },
  ],
  count: 1,
};

/**
 * The limits the page quotes, as the OpenAPI document states them (the server's
 * `MAX_SEARCH_LIMIT`, `MIN_GEOHASH_PREFIX_LENGTH`, `MAX_GEOHASH_PREFIX_LENGTH`,
 * `MAX_PROXIMITY_RADIUS`, `HEAVY_SEARCH_LIMIT`, `HEAVY_SEARCH_OFFSET` and
 * `HEAVY_PROXIMITY_RADIUS` in src/common/constants.ts), and the production rate limits a
 * minute per IP address (the server's wrangler.jsonc, `env.production.ratelimits`: the read
 * limiter's binding and the heavy-read limiter's, both named in
 * src/middleware/cloudflare-rate-limit.ts).
 */
export const API_LIMITS = {
  searchLimitMax: 200,
  searchLimitDefault: 50,
  geohashPrefixMin: 4,
  geohashPrefixMax: 12,
  proximityRadiusMax: 50_000,
  proximityRadiusDefault: 1000,
  heavySearchLimit: 50,
  heavySearchOffset: 1000,
  heavyProximityRadius: 5000,
  readRequestsPerMinute: 400,
  heavyRequestsPerMinute: 20,
} as const;

/** The public repository, where problems with the API can be reported. */
export const ISSUES_URL = "https://github.com/public-convenience-ltd/toiletmap-next/issues";
