import type {
  LooListResponse,
  LooSearchResponse,
  NearbyLooListResponse,
  QueuedChangeResponse,
  StatisticsResponse,
  WriteAccessResponse,
} from "@toiletmap/api-contract";
import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { every } from "hono/combine";
import { canWriteDirectly, isConfirmedAdmin } from "../../auth/access";
import {
  HEAVY_PROXIMITY_RADIUS,
  HEAVY_SEARCH_LIMIT,
  HEAVY_SEARCH_OFFSET,
  MIN_GEOHASH_PREFIX_LENGTH,
  SEARCH_CACHE_SECONDS,
} from "../../common/constants";
import type { ErrorResponse, ValidationErrorResponse } from "../../common/responses";
import { validate } from "../../common/validator";
import {
  type CacheKeyValue,
  cacheResponse,
  edgeCache,
  normalisedCacheKey,
} from "../../middleware/cache";
import {
  clientIpKey,
  isOverRateLimit,
  rateLimiters,
  rateLimitResponse,
} from "../../middleware/cloudflare-rate-limit";
import {
  contributorRefusalResponse,
  readContributorAccess,
  refuseWithoutAccount,
} from "../../middleware/contributor-access";
import { writeModeGate } from "../../middleware/write-mode";
import { getContributorAccess } from "../../services/contributor-access";
import type { StateChangeResult } from "../../services/loo/loo.service";
import { toCompressedLoo, toSearchLoo } from "../../services/loo/mappers";
import type { LooResponse } from "../../services/loo/types";
import type { WriteRefusal } from "../../services/loo-write/write-guards";
import {
  createLoo,
  type QueueReason,
  reportLoo,
  restoreLoo,
  updateLoo,
  verifyLoo,
  type WriteRequest,
  writeAccess,
} from "../../services/loo-write/write-pipeline";
import {
  scheduleDailyCapAlert,
  scheduleModerationAlert,
  scheduleRemovalAlert,
} from "../../services/moderation-alert";
import { getWriteMode } from "../../services/write-mode";
import type { AppContext, AppVariables, Env } from "../../types";
import {
  DUMP_CACHE_CONTROL,
  DUMP_EDGE_TTL_SECONDS,
  dumpEtag,
  etagMatches,
  LOO_DETAIL_CACHE_CONTROL,
  LOO_IDS_CACHE_CONTROL,
  looEtag,
  PERSONAL_CACHE_CONTROL,
  UPDATES_CACHE_CONTROL,
} from "../../utils/http-cache";
import { badRequest, notFound } from "../shared/route-helpers";
import {
  CONFLICT_MESSAGE,
  type CompressedLooListResponse,
  type ConflictResponse,
  type DumpResponse,
  type ReportListResponse,
  type RestoredLooResponse,
  type SavedLooResponse,
  type StateConflictResponse,
  type UpdatesResponse,
  type VerifyResponse,
} from "./responses";
import {
  createMutationSchema,
  dumpQuerySchema,
  geohashParamSchema,
  geohashQuerySchema,
  idsQuerySchema,
  looIdParamSchema,
  proximitySchema,
  reportSchema,
  reportsQuerySchema,
  restoreSchema,
  searchQuerySchema,
  statisticsQuerySchema,
  updateMutationSchema,
  updatesQuerySchema,
  writeAccessQuerySchema,
} from "./schemas";

// Mounted under app.ts's `/api/*` optionalAuth, so `c.get("user")` is already
// set for a signed-in caller.
const loosRouter = new Hono<{ Variables: AppVariables; Bindings: Env }>();

// The write kill switch (services/write-mode.ts): read-only refuses every
// POST/PUT here with a 503, whoever sends it; queue mode is applied by the
// write pipeline through decideWrite. Reads never consult it.
loosRouter.use("*", writeModeGate());
// Who may suggest changes (services/contributor-access.ts): read here for every
// POST/PUT; the add, edit, report and restore routes refuse a caller who may
// not contribute before anything else (refuseWithoutAccount).
loosRouter.use("*", readContributorAccess());

const signedInWriteLimiters = every(rateLimiters.write, rateLimiters.writeIp);

/**
 * Applies the write rate limiters to authenticated mutations: per user, and
 * per IP so one person cannot multiply the per-user budget by switching
 * accounts. Anonymous mutations are limited separately (see
 * queuedWriteRateLimitExceeded). Like every Cloudflare limiter here, a
 * missing binding fails open.
 */
const authenticatedWriteRateLimit: MiddlewareHandler<{
  Variables: AppVariables;
  Bindings: Env;
}> = async (c, next) => {
  if (!c.get("user")) {
    await next();
    return;
  }
  return signedInWriteLimiters(c, next);
};

/**
 * Largest JSON body a loo write route reads. A legitimate body is at most
 * about 26 KB (three 2000-character text fields of 4-byte characters plus the
 * rest), so this leaves room for escaping while stopping oversized bodies
 * before they are parsed.
 */
export const LOO_WRITE_BODY_MAX_BYTES = 64 * 1024;

const writeBodyLimit = bodyLimit({
  maxSize: LOO_WRITE_BODY_MAX_BYTES,
  onError: (c) =>
    c.json(
      { message: "Request body is too large", error: "payload_too_large" } satisfies ErrorResponse,
      413,
    ),
});

/**
 * The stricter per-IP limit for heavy reads (see `rateLimiters.heavyRead`),
 * applied when `isHeavy` says this request is one. Registered after the
 * route's validators so `isHeavy` can read the validated parameters, and
 * before the edge cache. Confirmed admins are exempt (the admin dataset
 * explorer pages through /search); only a token that claims
 * `access:admin` costs an Auth0 Management lookup, cached per user for 60s.
 */
const heavyReadLimit =
  (
    isHeavy: (c: AppContext) => boolean,
  ): MiddlewareHandler<{ Variables: AppVariables; Bindings: Env }> =>
  async (c, next) => {
    if (!isHeavy(c) || (await isConfirmedAdmin(c, c.get("user")))) {
      await next();
      return;
    }
    return rateLimiters.heavyRead(c, next);
  };

/**
 * {@link cacheResponse} for anonymous callers only. A signed-in caller (an admin paging
 * the dataset just after an edit, say) always gets a fresh answer.
 */
const cacheForAnonymous =
  (
    ttl: number,
    key: (c: Context) => string,
  ): MiddlewareHandler<{ Variables: AppVariables; Bindings: Env }> =>
  async (c, next) => {
    if (c.get("user")) {
      await next();
      return;
    }
    return cacheResponse(ttl, key)(c, next);
  };

/** Validated query and path parameters of the current request (registered validators only). */
const validated = (c: Context, target: "query" | "param"): Record<string, CacheKeyValue> =>
  (c.req.valid as (target: "query" | "param") => Record<string, CacheKeyValue>)(target);

/**
 * The 1/min submission limit for writes that are queued for moderation:
 * anonymous callers by IP, signed-in callers (blocked, or block status
 * unknown) by user, so a blocked account cannot fill the queue faster than
 * an anonymous caller can. Anonymous verifies share it too. True when the
 * caller is over it (answered with {@link tooManySubmissions}).
 */
const queuedWriteRateLimitExceeded = (c: AppContext): Promise<boolean> => {
  const user = c.get("user");
  return isOverRateLimit(c, {
    binding: "RATE_LIMIT_ANON_WRITE",
    key: user ? `anon-write:user:${user.sub}` : `anon-write:${clientIpKey(c)}`,
    name: "anon-write",
  });
};

const tooManySubmissions = (c: AppContext) =>
  rateLimitResponse(c, "Too many submissions, please try again in a minute");

/**
 * This request as the write pipeline (services/loo-write/write-pipeline.ts)
 * takes it: the caller, the services, and the checks and alerts that need the
 * request, bound to it.
 */
const writeRequest = (c: AppContext): WriteRequest => {
  const user = c.get("user");
  return {
    user,
    writeMode: c.get("writeMode"),
    contributorAccess: c.get("contributorAccess"),
    unverifiedCredentials: c.get("unverifiedCredentials"),
    env: c.env,
    ip: c.req.header("cf-connecting-ip") ?? null,
    looService: c.get("looService"),
    pendingChangeService: c.get("pendingChangeService"),
    canWriteDirectly: () => canWriteDirectly(c, user),
    isConfirmedAdmin: () => isConfirmedAdmin(c, user),
    queuedWriteLimited: () => queuedWriteRateLimitExceeded(c),
    alerts: {
      queued: () => scheduleModerationAlert(c),
      dailyCap: (details) => scheduleDailyCapAlert(c, details),
      removal: (looId) => scheduleRemovalAlert(c, looId),
    },
  };
};

const conflictResponse = (c: AppContext, current: LooResponse) =>
  c.json({ message: CONFLICT_MESSAGE, error: "conflict", current } satisfies ConflictResponse, 409);

/**
 * Body of a successful authenticated create/update: the loo plus its map tuple
 * (`null` when it is no longer on the map), so the client can patch its map
 * cache straight away instead of re-downloading the dump.
 */
const savedLooResponse = (c: AppContext, loo: LooResponse, status: 200 | 201) =>
  c.json({ ...loo, compressed: toCompressedLoo(loo) } satisfies SavedLooResponse, status);

/** A non-admin write refused by a write guard (see services/loo-write/write-guards.ts). */
const refuseWrite = (c: AppContext, refusal: WriteRefusal) =>
  c.json(refusal satisfies ValidationErrorResponse, 400);

/** A change queued for moderation; `reason` only when the caller could have written directly. */
const queuedResponse = (c: AppContext, { id, reason }: { id: string; reason?: QueueReason }) =>
  c.json(
    (reason ? { queued: true, id, reason } : { queued: true, id }) satisfies QueuedChangeResponse,
    202,
  );

/** Maps a refused or completed report/restore to its HTTP response. */
const stateChangeResponse = (c: AppContext, result: StateChangeResult) => {
  switch (result.status) {
    case "updated":
      return savedLooResponse(c, result.loo, 200);
    case "not_found":
      return notFound(c, "Loo not found");
    case "conflict":
      return conflictResponse(c, result.current);
    case "already_removed":
      return c.json(
        {
          message: "This toilet has already been removed from the map.",
          error: "already_removed",
          current: result.current,
        } satisfies StateConflictResponse,
        409,
      );
    case "not_removed":
      return c.json(
        {
          message: "This toilet is already on the map.",
          error: "not_removed",
          current: result.current,
        } satisfies StateConflictResponse,
        409,
      );
    case "invalid_duplicate":
      return badRequest(c, "Invalid report request body", {
        _errors: [],
        duplicateOf: { _errors: [result.message] },
      });
    default:
      return result satisfies never;
  }
};

/**
 * GET /loos/updates?since=<cursor>
 *
 * Map changes since a cursor previously returned by `/dump` or `/updates`.
 * Clients must send back the server's cursor, never their own clock. The
 * returned cursor trails the database clock by SYNC_CURSOR_OVERLAP_SECONDS
 * (read before the query), so rows near the boundary can be delivered twice;
 * apply idempotently.
 * Never cached, so mutations are visible immediately.
 */
loosRouter.get(
  "/updates",
  validate("query", updatesQuerySchema, "Invalid updates query"),
  async (c) => {
    const { since } = c.req.valid("query");
    const looService = c.get("looService");
    const cursor = await looService.getSyncCursor();
    const updates = await looService.getUpdates(new Date(since));
    return c.json({ ...updates, cursor } satisfies UpdatesResponse, 200, {
      "Cache-Control": UPDATES_CACHE_CONTROL,
    });
  },
);

/** GET /loos/geohash/:geohash */

loosRouter.get(
  "/geohash/:geohash",
  validate("param", geohashParamSchema, "Invalid geohash path parameter"),
  validate("query", geohashQuerySchema, "Invalid geohash query parameter"),
  // The shortest allowed prefixes cover the most ground.
  heavyReadLimit((c) => String(validated(c, "param").geohash).length <= MIN_GEOHASH_PREFIX_LENGTH),
  cacheResponse(
    (c) => {
      const geohash = String(validated(c, "param").geohash);
      const resultCount = c.get("resultCount");
      const broad = geohash.length <= MIN_GEOHASH_PREFIX_LENGTH;

      // If we have a result count, use it to decide caching
      if (typeof resultCount === "number") {
        return resultCount > 100 ? (broad ? 3600 : 300) : 0;
      }

      // Fallback for cases where resultCount might not be set (shouldn't happen in this route)
      return broad ? 3600 : 300;
    },
    (c) =>
      normalisedCacheKey(c, "loos/geohash", { ...validated(c, "param"), ...validated(c, "query") }),
  ),
  async (c) => {
    const { geohash } = c.req.valid("param");
    // `summary` is accepted (and kept in the cache key) but returns the full loos.
    const { active, compressed } = c.req.valid("query");
    const looService = c.get("looService");

    if (compressed) {
      const loos = await looService.getWithinGeohashCompressed(geohash, active);
      c.set("resultCount", loos.length);
      return c.json({ data: loos, count: loos.length } satisfies CompressedLooListResponse);
    }

    const loos = await looService.getWithinGeohash(geohash, active);
    c.set("resultCount", loos.length);
    return c.json({ data: loos, count: loos.length } satisfies LooListResponse);
  },
);

/**
 * GET /loos/dump
 *
 * Every active, located loo as compressed `[id, geohash, filterMask]` tuples,
 * with a sync `cursor` for `/updates`.
 *
 * Freshness: the ETag is a dataset version (see LooService.getDatasetVersion), so
 * `If-None-Match` revalidation is a single cheap query and a 304. The
 * colo-local edge cache is keyed by that version too, so a write never needs a
 * purge: readers simply move to a new key. A body served from the edge cache
 * carries the cursor from when it was built, which is older and therefore
 * still safe (it only widens the next `/updates` window).
 */
loosRouter.get("/dump", validate("query", dumpQuerySchema, "Invalid dump query"), async (c) => {
  const looService = c.get("looService");

  // Read before the dump query: see LooService.getSyncCursor.
  const version = await looService.getDatasetVersion();
  const etag = dumpEtag(version);
  const headers = { "Cache-Control": DUMP_CACHE_CONTROL, ETag: etag };

  if (etagMatches(c.req.header("If-None-Match"), etag)) {
    return c.body(null, 304, headers);
  }

  const { origin } = new URL(c.req.url);
  const key = `${origin}/api/loos/dump?v=${encodeURIComponent(etag)}`;
  const cached = await edgeCache.match(c, key, DUMP_CACHE_CONTROL);
  if (cached) return cached;

  const data = await looService.getAllCompressed();
  const body = { data, count: data.length, cursor: version.cursor } satisfies DumpResponse;
  const response = c.json(body, 200, headers);
  edgeCache.put(c, key, response, DUMP_EDGE_TTL_SECONDS);
  return response;
});

/** GET /loos/proximity */
loosRouter.get(
  "/proximity",
  validate("query", proximitySchema, "Invalid proximity query"),
  heavyReadLimit((c) => Number(validated(c, "query").radius) > HEAVY_PROXIMITY_RADIUS),
  // Short TTL: the add/edit duplicate prompt should see reports and restores soon.
  cacheResponse(60, (c) => normalisedCacheKey(c, "loos/proximity", validated(c, "query"))),
  async (c) => {
    const { lat, lng, radius, includeInactive, exclude } = c.req.valid("query");
    const looService = c.get("looService");
    const loos = await looService.getByProximity(lat, lng, radius, {
      includeInactive,
      excludeId: exclude,
    });
    return c.json({ data: loos, count: loos.length } satisfies NearbyLooListResponse);
  },
);

/**
 * GET /loos/search
 *
 * Only a big page (more than HEAVY_SEARCH_LIMIT rows) or a deep one (past
 * HEAVY_SEARCH_OFFSET) is a heavy read, so the website's explorer (25 a page) only uses
 * the read limit. The answer is the same for every caller (no `removalReason`), so
 * anonymous searches are cached for a minute under their validated parameters.
 */
loosRouter.get(
  "/search",
  validate("query", searchQuerySchema, "Invalid search query"),
  heavyReadLimit((c) => {
    const { limit, page } = validated(c, "query") as { limit: number; page: number };
    return limit > HEAVY_SEARCH_LIMIT || (page - 1) * limit > HEAVY_SEARCH_OFFSET;
  }),
  cacheForAnonymous(SEARCH_CACHE_SECONDS, (c) =>
    normalisedCacheKey(c, "loos/search", validated(c, "query")),
  ),
  async (c) => {
    const params = c.req.valid("query");
    const looService = c.get("looService");
    const { data, total } = await looService.search(params);

    const offset = (params.page - 1) * params.limit;
    const hasMore = offset + data.length < total;

    return c.json({
      data: data.map(toSearchLoo),
      count: data.length,
      total,
      page: params.page,
      pageSize: params.limit,
      hasMore,
    } satisfies LooSearchResponse);
  },
);

/**
 * Seconds `/loos/statistics` is cached, in browsers and the edge cache. The counts are a
 * public overview, so ten minutes of staleness is fine.
 */
const STATISTICS_CACHE_SECONDS = 600;

/**
 * GET /loos/statistics: headline and per-area counts for the website's explorer page.
 * Aggregates only (no names, notes, contributors or removal reasons). Takes no parameters
 * and is the same for every caller, so it is cached; one cheap aggregate per miss, so it
 * is not a heavy read.
 */
loosRouter.get(
  "/statistics",
  validate("query", statisticsQuerySchema, "Invalid statistics query"),
  cacheResponse(STATISTICS_CACHE_SECONDS, (c) => normalisedCacheKey(c, "loos/statistics", {})),
  async (c) => {
    const looService = c.get("looService");
    return c.json((await looService.getStatistics()) satisfies StatisticsResponse);
  },
);

/**
 * GET /loos/write-access: whether this caller's loo writes would go live
 * straight away now, be queued, or be refused until they sign in (see
 * writeAccess). The site asks before showing a form, so its promise is the
 * server's. Per caller: never stored by any cache. Reads skip writeModeGate
 * and readContributorAccess, so both settings are read here.
 */
loosRouter.get(
  "/write-access",
  validate("query", writeAccessQuerySchema, "Invalid write-access query"),
  async (c) => {
    const [writeMode, contributorAccess] = await Promise.all([
      getWriteMode(c.env),
      getContributorAccess(c.env),
    ]);
    const access = await writeAccess({ ...writeRequest(c), writeMode, contributorAccess });
    return c.json(access satisfies WriteAccessResponse, 200, {
      "Cache-Control": PERSONAL_CACHE_CONTROL,
    });
  },
);

/** GET /loos/:id/reports */
loosRouter.get(
  "/:id/reports",
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("query", reportsQuerySchema, "Invalid reports query parameter"),
  async (c) => {
    const { id } = c.req.valid("param");
    const { hydrate } = c.req.valid("query");
    const looService = c.get("looService");
    // Auth0 must still grant access:admin (and not block the user): the
    // token's claim alone would outlive a revocation by up to 24 h.
    const includeContributors = await isConfirmedAdmin(c, c.get("user"));
    const reports = await looService.getReports(id, { hydrate, includeContributors });
    // Contributor names are personal: no cache may keep that copy.
    const headers = includeContributors ? { "Cache-Control": PERSONAL_CACHE_CONTROL } : undefined;
    return c.json(
      { data: reports, count: reports.length } satisfies ReportListResponse,
      200,
      headers,
    );
  },
);

/** GET /loos/:id */
loosRouter.get(
  "/:id",
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  async (c) => {
    const { id } = c.req.valid("param");

    const looService = c.get("looService");
    const dto = await looService.getById(id);
    if (!dto) return notFound(c, "Loo not found");

    // Always revalidate; an unchanged record costs a 304 with no body.
    const etag = looEtag(dto);
    const headers = { "Cache-Control": LOO_DETAIL_CACHE_CONTROL, ETag: etag };
    if (etagMatches(c.req.header("If-None-Match"), etag)) {
      return c.body(null, 304, headers);
    }
    return c.json(dto, 200, headers);
  },
);

/** GET /loos?ids= */
loosRouter.get("/", validate("query", idsQuerySchema, "Invalid ids query parameter"), async (c) => {
  const { ids } = c.req.valid("query");
  const looService = c.get("looService");
  const loos = await looService.getByIds(ids);
  return c.json({ data: loos, count: loos.length } satisfies LooListResponse, 200, {
    "Cache-Control": LOO_IDS_CACHE_CONTROL,
  });
});

/** POST /loos */
loosRouter.post(
  "/",
  refuseWithoutAccount(),
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("json", createMutationSchema, "Invalid create request body"),
  async (c) => {
    const result = await createLoo(writeRequest(c), c.req.valid("json"));
    switch (result.status) {
      case "sign_in":
        return contributorRefusalResponse(c, result.refusal);
      case "refused":
        return refuseWrite(c, result.refusal);
      case "rate_limited":
        return tooManySubmissions(c);
      case "queued":
        return queuedResponse(c, result);
      case "created":
        return savedLooResponse(c, result.loo, 201);
      default:
        return result satisfies never;
    }
  },
);

/**
 * PUT /loos/:id
 *
 * Semantics: omitted fields are left unchanged, `null` clears a field, and
 * fields equal to the stored value are dropped. If nothing would change, the
 * existing record is returned without writing. An optional `baseUpdatedAt`
 * (the `updatedAt` the client loaded) turns on optimistic concurrency: a
 * mismatch returns 409 with the current record.
 *
 * PUT never creates: an unknown id is a 404 for every caller, admins included
 * (new toilets are POSTed). Only confirmed admins may use the admin-only
 * fields; a non-admin move of more than 50 m is queued even for a trusted
 * caller (202, `reason: "large_move"`). See services/loo-write/write-guards.ts.
 */
loosRouter.put(
  "/:id",
  refuseWithoutAccount(),
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("json", updateMutationSchema, "Invalid upsert request body"),
  async (c) => {
    const result = await updateLoo(writeRequest(c), c.req.valid("param").id, c.req.valid("json"));
    switch (result.status) {
      case "sign_in":
        return contributorRefusalResponse(c, result.refusal);
      case "refused":
        return refuseWrite(c, result.refusal);
      case "rate_limited":
        return tooManySubmissions(c);
      case "queued":
        return queuedResponse(c, result);
      case "not_found":
        return notFound(c, "Loo not found");
      case "conflict":
        return conflictResponse(c, result.current);
      case "unchanged":
        return c.json({ queued: false, unchanged: true } satisfies QueuedChangeResponse, 200);
      case "saved":
        return savedLooResponse(c, result.loo, 200);
      default:
        return result satisfies never;
    }
  },
);

/**
 * POST /loos/:id/report
 *
 * "Report a problem": the toilet is gone, never existed, is not public, or
 * duplicates another. Trusted callers (signed in, not blocked) remove it
 * from the map immediately (200, with `compressed: null`); other signed-in
 * callers, and anonymous ones where contributor access allows them, get a
 * 202 and a pending `remove` change; otherwise 401 `sign_in_required`. Refusals: 404 unknown, 409
 * `already_removed`, 409 `conflict` (stale `baseUpdatedAt`), 400 validation.
 */
loosRouter.post(
  "/:id/report",
  refuseWithoutAccount(),
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("json", reportSchema, "Invalid report request body"),
  async (c) => {
    const result = await reportLoo(writeRequest(c), c.req.valid("param").id, c.req.valid("json"));
    switch (result.status) {
      case "sign_in":
        return contributorRefusalResponse(c, result.refusal);
      case "rate_limited":
        return tooManySubmissions(c);
      case "queued":
        return queuedResponse(c, result);
      default:
        return stateChangeResponse(c, result);
    }
  },
);

/**
 * POST /loos/:id/restore
 *
 * "It's still here": puts a removed toilet back on the map. Trusted callers
 * apply it (200 with the loo and its `compressed` tuple); other signed-in
 * callers, and anonymous ones where contributor access allows them, queue a
 * `restore` change (202); otherwise 401 `sign_in_required`. 409 `not_removed` when it is on the map.
 * `details` is a moderator note: kept on queued restores only. A trusted
 * restore does not store it and answers `detailsIgnored: true` when sent.
 */
loosRouter.post(
  "/:id/restore",
  refuseWithoutAccount(),
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("json", restoreSchema, "Invalid restore request body"),
  async (c) => {
    const result = await restoreLoo(writeRequest(c), c.req.valid("param").id, c.req.valid("json"));
    switch (result.status) {
      case "sign_in":
        return contributorRefusalResponse(c, result.refusal);
      case "rate_limited":
        return tooManySubmissions(c);
      case "queued":
        return queuedResponse(c, result);
      case "details_ignored":
        return c.json(
          {
            ...result.loo,
            compressed: toCompressedLoo(result.loo),
            detailsIgnored: true,
          } satisfies RestoredLooResponse,
          200,
        );
      default:
        return stateChangeResponse(c, result);
    }
  },
);

/**
 * POST /loos/:id/verify
 *
 * "Yes, it's still here": anyone may confirm a toilet, which only sets
 * `verified_at` to now, whatever the contributor access: no account needed.
 * It goes through the same decision as other writes: anonymous callers,
 * blocked users and users whose block status cannot be confirmed still
 * verify, but share the queued-write limiter (1/min, per user when signed
 * in), as for their other changes.
 */
loosRouter.post(
  "/:id/verify",
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  async (c) => {
    const { id } = c.req.valid("param");
    const result = await verifyLoo(writeRequest(c), id);
    switch (result.status) {
      case "rate_limited":
        return tooManySubmissions(c);
      case "not_found":
        return notFound(c, "Loo not found");
      case "removed":
        return c.json(
          {
            message: "This toilet has been removed from the map.",
            error: "removed",
          } satisfies ErrorResponse,
          409,
        );
      case "verified":
        return c.json({ id, verifiedAt: result.verifiedAt } satisfies VerifyResponse, 200);
      default:
        return result satisfies never;
    }
  },
);

export { loosRouter };
