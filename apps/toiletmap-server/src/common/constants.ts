import { MAX_SEARCH_OFFSET } from "@toiletmap/api-contract/limits";

/**
 * The required length for loo IDs.
 * IDs are 24 characters (12 bytes in hex encoding).
 */
export const LOO_ID_LENGTH = 24;

/**
 * Maximum number of results that can be returned in a search query
 */
export const MAX_SEARCH_LIMIT = 200;

/**
 * Minimum number of results that can be requested in a search query
 */
export const MIN_SEARCH_LIMIT = 1;

/**
 * Most history rows read for one toilet, the newest ones: each holds the whole toilet twice, so
 * reading a much-edited toilet's whole history could exhaust the Worker's memory.
 */
export const MAX_HISTORY_ROWS = 500;

/**
 * Default proximity radius in meters when searching for nearby loos
 */
export const DEFAULT_PROXIMITY_RADIUS = 1000;

/**
 * Maximum proximity radius in meters for nearby loo searches
 */
export const MAX_PROXIMITY_RADIUS = 50000;

/** Highest `page` the search endpoint accepts (reachable only at `limit=1`). */
export const MAX_SEARCH_PAGE = MAX_SEARCH_OFFSET + 1;

/**
 * A search counts as a heavy read (the stricter per-IP limit) only when it asks
 * for more than this many rows, or starts past {@link HEAVY_SEARCH_OFFSET}. The
 * website's /explorer asks for 25 at a time, so ordinary browsing only uses the
 * read limit.
 */
export const HEAVY_SEARCH_LIMIT = 50;
export const HEAVY_SEARCH_OFFSET = 1000;

/** Seconds an anonymous search answer is cached, in browsers and the edge cache. */
export const SEARCH_CACHE_SECONDS = 60;

/** Most ids one `GET /api/loos?ids=` request may ask for (after removing duplicates). */
export const MAX_IDS_PER_REQUEST = 100;

/**
 * Geohash prefixes for `GET /api/loos/geohash/:geohash`: base32 characters
 * only, at least 4 (a cell about 39 km by 20 km; the legacy GraphQL API calls
 * shorter prefixes "broad") and at most 12 (full geohash precision).
 */
export const MIN_GEOHASH_PREFIX_LENGTH = 4;
export const MAX_GEOHASH_PREFIX_LENGTH = 12;

/**
 * The geohash alphabet as a regex character class: lowercase base32 without a,
 * i, l and o. It holds no LIKE wildcard (`%`, `_`) or escape character (`\`).
 */
export const GEOHASH_CHARACTER_CLASS = "[0-9bcdefghjkmnpqrstuvwxyz]";

/**
 * Proximity searches wider than this (metres) count as heavy reads and take
 * the stricter per-IP limit. The website asks for 100-150 m and the Flutter
 * app's radius setting tops out at 5000 m.
 */
export const HEAVY_PROXIMITY_RADIUS = 5000;

/**
 * Decimal places proximity `lat`/`lng` are rounded to (about 1 m) before the
 * query and the edge-cache key, so near-identical coordinates share one
 * cache entry instead of each minting a new one.
 */
export const PROXIMITY_COORDINATE_DECIMALS = 5;

/**
 * Loo ids: 24 lowercase hexadecimal characters (12 random bytes, the format
 * of the legacy MongoDB ObjectIds and of `generateLooId`). Inputs are
 * lowercased before they are checked.
 */
export const LOO_ID_PATTERN = /^[0-9a-f]{24}$/;

/**
 * Furthest (metres) a non-admin may move an existing toilet directly. A
 * bigger move is queued for moderation even for a trusted contributor
 * (matches the client's "big move" warning).
 */
export const MAX_DIRECT_MOVE_METRES = 50;

/**
 * How close (metres) a toilet already on the map must be to a proposed new one for the review
 * queue to list it. The site's add form asks "same toilet?" within the same distance
 * (`DUPLICATE_RADIUS_METERS` in the client's LocationPicker/nearby.ts).
 */
export const REVIEW_NEARBY_RADIUS_METRES = 30;

/** Methods that cannot change state: the CSRF check and the write kill switch let them through. */
export const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);
