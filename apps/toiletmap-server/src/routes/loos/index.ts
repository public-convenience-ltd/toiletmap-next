import type { Context, MiddlewareHandler } from "hono";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { every } from "hono/combine";
import { optionalAuth } from "../../auth/middleware";
import {
  HEAVY_PROXIMITY_RADIUS,
  HEAVY_SEARCH_LIMIT,
  HEAVY_SEARCH_OFFSET,
  MIN_GEOHASH_PREFIX_LENGTH,
  SEARCH_CACHE_SECONDS,
} from "../../common/constants";
import { validate } from "../../common/validator";
import {
  type CacheKeyValue,
  cacheResponse,
  edgeCache,
  normalisedCacheKey,
} from "../../middleware/cache";
import { rateLimiters } from "../../middleware/cloudflare-rate-limit";
import { canWriteDirectly, isConfirmedAdmin } from "../../middleware/require-admin-role";
import { writeModeGate } from "../../middleware/write-mode";
import type { Prisma } from "../../prisma";
import { generateLooId } from "../../services/loo";
import {
  clearRemovalOnReactivate,
  diffMutation,
  isEmptyMutation,
  isStaleBase,
} from "../../services/loo/diff";
import type {
  DailyCapResult,
  LooMutationBase,
  StateChangeResult,
} from "../../services/loo/loo.service";
import { toCompressedLoo, toPublicLoo } from "../../services/loo/mappers";
import type { WriteActor } from "../../services/loo/persistence";
import type { LooResponse } from "../../services/loo/types";
import {
  scheduleDailyCapAlert,
  scheduleModerationAlert,
  scheduleRemovalAlert,
} from "../../services/moderation-alert";
import type {
  PendingChangeType,
  PendingPayload,
} from "../../services/pending-change/pending-change.service";
import { parseAccountDailyCap, runUnderDailyCap } from "../../services/write-caps";
import type { AppVariables, Env, RequestUser } from "../../types";
import { extractContributor } from "../../utils/auth-utils";
import {
  DUMP_CACHE_CONTROL,
  DUMP_EDGE_TTL_SECONDS,
  dumpEtag,
  etagMatches,
  LOO_DETAIL_CACHE_CONTROL,
  LOO_IDS_CACHE_CONTROL,
  looEtag,
  UPDATES_CACHE_CONTROL,
} from "../../utils/http-cache";
import { badRequest, notFound } from "../shared/route-helpers";
import type { MetricsQuery, SearchQuery } from "./schemas";
import {
  createMutationSchema,
  dumpQuerySchema,
  geohashParamSchema,
  geohashQuerySchema,
  idsQuerySchema,
  looIdParamSchema,
  metricsQuerySchema,
  proximitySchema,
  reportSchema,
  reportsQuerySchema,
  restoreSchema,
  searchQuerySchema,
  statisticsQuerySchema,
  updateMutationSchema,
  updatesQuerySchema,
} from "./schemas";
import {
  checkNonAdminFields,
  checkNonAdminLocation,
  idNotAllowedRefusal,
  isLargeMove,
  isMove,
  type WriteRefusal,
} from "./write-guards";

const loosRouter = new Hono<{ Variables: AppVariables; Bindings: Env }>();

// The write kill switch (services/write-mode.ts): read-only refuses every
// POST/PUT here with a 503, whoever sends it; queue mode is applied by each
// write route through decideWrite. Reads never consult it.
loosRouter.use("*", writeModeGate());

/**
 * The 1/min submission limit for writes that are queued for moderation:
 * anonymous callers by IP, signed-in callers (blocked, or block status
 * unknown) by user, so a blocked account cannot fill the queue faster than
 * an anonymous caller can. Anonymous verifies share it too.
 */
const queuedWriteRateLimitExceeded = async (
  c: Context<{ Variables: AppVariables; Bindings: Env }>,
): Promise<Response | null> => {
  const user = c.get("user");
  const key = user
    ? `anon-write:user:${user.sub}`
    : `anon-write:${c.req.header("cf-connecting-ip") ?? "unknown"}`;
  const { success } = await (c.env.RATE_LIMIT_ANON_WRITE?.limit({ key }) ??
    Promise.resolve({ success: true }));
  if (!success) {
    return c.json(
      {
        message: "Too many submissions, please try again in a minute",
        error: "rate_limit_exceeded",
      },
      429,
    );
  }
  return null;
};

type AppContext = Context<{ Variables: AppVariables; Bindings: Env }>;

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
  onError: (c) => c.json({ message: "Request body is too large", error: "payload_too_large" }, 413),
});

/**
 * The stricter per-IP limit for heavy reads (see `rateLimiters.heavyRead`),
 * applied when `isHeavy` says this request is one. Registered after the
 * route's validators so `isHeavy` can read the validated parameters, and
 * before the edge cache. Confirmed admins are exempt (the admin dataset
 * explorer pages through /search and /metrics); only a token that claims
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

const CONFLICT_MESSAGE = "This toilet was changed by someone else while you were editing.";

const stripMutationBase = ({ areaId: _areaId, ...loo }: LooMutationBase): LooResponse => loo;

/**
 * The loo as this caller may see it: confirmed admins get `removalReason`, everyone
 * else gets {@link toPublicLoo}.
 */
const looForCaller = async (c: AppContext, loo: LooResponse) =>
  (await isConfirmedAdmin(c, c.get("user"))) ? loo : toPublicLoo(loo);

const conflictResponse = async (c: AppContext, current: LooResponse | null) =>
  c.json(
    {
      message: CONFLICT_MESSAGE,
      error: "conflict",
      current: current && (await looForCaller(c, current)),
    },
    409,
  );

/**
 * Body of a successful authenticated create/update: the loo plus its map tuple
 * (`null` when it is no longer on the map), so the client can patch its map
 * cache straight away instead of re-downloading the dump.
 */
const savedLooResponse = async (
  c: AppContext,
  loo: LooResponse,
  status: 200 | 201,
  extra: { detailsIgnored?: true } = {},
) =>
  c.json({ ...(await looForCaller(c, loo)), compressed: toCompressedLoo(loo), ...extra }, status);

/** Bounded retries when a concurrent write lands between our read and our update. */
const MAX_UPDATE_ATTEMPTS = 3;

/**
 * Who a direct write is attributed to: the caller's contributor name and
 * Auth0 sub (stored privately in `toilets.updated_by_sub`); both null when
 * anonymous.
 */
const writeActor = (c: AppContext, user: RequestUser | null | undefined): WriteActor => ({
  contributor: user ? extractContributor(user, c.env.AUTH0_PROFILE_KEY) : null,
  sub: user?.sub ?? null,
});

/** A non-admin write refused by a write guard (see write-guards.ts). */
const refuseWrite = (c: AppContext, refusal: WriteRefusal) => c.json(refusal, 400);

/**
 * Why a write that the caller could otherwise have applied was queued (the
 * 202 body's `reason`):
 * - `large_move`: a non-admin moved a toilet more than 50 m;
 * - `daily_cap`: the account reached its daily cap of removals and moves
 *   (services/write-caps.ts);
 * - `queue_mode`: the write kill switch is in queue mode (services/write-mode.ts).
 * Writes queued because the caller is anonymous or blocked carry no reason.
 */
type QueueReason = "large_move" | "daily_cap" | "queue_mode";

/**
 * Whether a write goes straight to the map. In queue mode only confirmed
 * admins write directly (`isAdmin` is only called then); otherwise the trust
 * rule decides (canWriteDirectly).
 */
const decideWrite = async (
  c: AppContext,
  user: RequestUser | null | undefined,
  isAdmin: () => Promise<boolean>,
): Promise<{ direct: true } | { direct: false; reason?: QueueReason }> => {
  if (c.get("writeMode") === "queue") {
    return (await isAdmin()) ? { direct: true } : { direct: false, reason: "queue_mode" };
  }
  return (await canWriteDirectly(c, user)) ? { direct: true } : { direct: false };
};

/**
 * Runs a removal or move by `user`, who could write directly, under their
 * account's daily cap (services/write-caps.ts): `{ overCap: true }` means
 * nothing was written and the change must be queued. Confirmed admins are
 * exempt, and their write runs on its own.
 */
const writeUnderDailyCap = async <T>(
  c: AppContext,
  user: RequestUser | null | undefined,
  admin: boolean,
  write: (tx?: Prisma.TransactionClient) => Promise<T>,
): Promise<DailyCapResult<T>> =>
  user && !admin ? runUnderDailyCap(c, user, write) : { overCap: false, result: await write() };

/**
 * Queues a change for moderation and alerts moderators (when configured).
 * Signed-in submitters are recorded (name and Auth0 sub) so approval
 * credits them. `reason` explains a queued write from a caller who could
 * otherwise have written directly; a `daily_cap` one also posts the
 * daily-cap alert.
 */
const queueForModeration = async (
  c: AppContext,
  type: PendingChangeType,
  payload: PendingPayload,
  looId: string | null,
  baseUpdatedAt: string | Date | null | undefined,
  reason?: QueueReason,
) => {
  const user = c.get("user");
  const submitter = writeActor(c, user);
  const { id } = await c.get("pendingChangeService").queue(type, payload, {
    looId,
    ip: c.req.header("cf-connecting-ip") ?? null,
    baseUpdatedAt: baseUpdatedAt ? new Date(baseUpdatedAt) : null,
    submittedBy: submitter.contributor,
    submitterSub: submitter.sub,
  });
  scheduleModerationAlert(c);
  if (reason === "daily_cap" && user && looId) {
    scheduleDailyCapAlert(c, {
      sub: user.sub,
      looId,
      cap: parseAccountDailyCap(c.env.ACCOUNT_DAILY_CAP),
    });
  }
  return c.json(reason ? { queued: true, id, reason } : { queued: true, id }, 202);
};

/** Maps a refused or completed report/restore to its HTTP response. */
const stateChangeResponse = async (c: AppContext, result: StateChangeResult) => {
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
          current: await looForCaller(c, result.current),
        },
        409,
      );
    case "not_removed":
      return c.json(
        {
          message: "This toilet is already on the map.",
          error: "not_removed",
          current: await looForCaller(c, result.current),
        },
        409,
      );
    case "invalid_duplicate":
      return badRequest(c, "Invalid report request body", {
        _errors: [],
        duplicateOf: { _errors: [result.message] },
      });
  }
};

/**
 * GET /loos/updates?since=<cursor>
 *
 * Map changes since a cursor previously returned by `/dump` or `/updates`.
 * Clients must send back the server's cursor, never their own clock. The
 * returned cursor trails the database clock by 120s (read before the query),
 * so rows near the boundary can be delivered twice; apply idempotently.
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
    return c.json({ ...updates, cursor }, 200, { "Cache-Control": UPDATES_CACHE_CONTROL });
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
    const { active, compressed, summary } = c.req.valid("query");
    const looService = c.get("looService");

    if (compressed) {
      const loos = await looService.getWithinGeohashCompressed(geohash, active);
      c.set("resultCount", loos.length);
      return c.json({ data: loos, count: loos.length });
    }

    // Cached for everyone, so never carries admin-only fields.
    const loos = (
      summary
        ? await looService.getWithinGeohashSummary(geohash, active)
        : await looService.getWithinGeohash(geohash, active)
    ).map(toPublicLoo);
    c.set("resultCount", loos.length);
    return c.json({ data: loos, count: loos.length });
  },
);

/**
 * GET /loos/dump[?rich=true]
 *
 * Every active, located loo: compressed `[id, geohash, filterMask]` tuples by
 * default, full LooResponse objects with `rich=true` (heavy; for API
 * consumers). The body carries a sync `cursor` for `/updates`.
 *
 * Freshness: the ETag is a dataset version (see LooService.getDatasetVersion), so
 * `If-None-Match` revalidation is a single cheap query and a 304. The
 * colo-local edge cache is keyed by that version too, so a write never needs a
 * purge: readers simply move to a new key. A body served from the edge cache
 * carries the cursor from when it was built, which is older and therefore
 * still safe (it only widens the next `/updates` window).
 */
loosRouter.get(
  "/dump",
  validate("query", dumpQuerySchema, "Invalid dump query"),
  heavyReadLimit((c) => validated(c, "query").rich === true),
  async (c) => {
    const { rich } = c.req.valid("query");
    const looService = c.get("looService");

    // Read before the dump query: see LooService.getSyncCursor.
    const version = await looService.getDatasetVersion();
    const etag = dumpEtag(version, rich);
    const headers = { "Cache-Control": DUMP_CACHE_CONTROL, ETag: etag };

    if (etagMatches(c.req.header("If-None-Match"), etag)) {
      return c.body(null, 304, headers);
    }

    const { origin } = new URL(c.req.url);
    const key = `${origin}/api/loos/dump?rich=${rich}&v=${encodeURIComponent(etag)}`;
    const cached = await edgeCache.match(c, key, DUMP_CACHE_CONTROL);
    if (cached) return cached;

    const data = rich
      ? (await looService.getAll()).map(toPublicLoo)
      : await looService.getAllCompressed();
    const response = c.json({ data, count: data.length, cursor: version.cursor }, 200, headers);
    edgeCache.put(c, key, response, DUMP_EDGE_TTL_SECONDS);
    return response;
  },
);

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
    const loos = (
      await looService.getByProximity(lat, lng, radius, { includeInactive, excludeId: exclude })
    ).map(toPublicLoo);
    return c.json({ data: loos, count: loos.length });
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
      data: data.map(toPublicLoo),
      count: data.length,
      total,
      page: params.page,
      pageSize: params.limit,
      hasMore,
    });
  },
);

/** GET /loos/metrics */
loosRouter.get(
  "/metrics",
  validate("query", metricsQuerySchema, "Invalid metrics query"),
  heavyReadLimit(() => true),
  async (c) => {
    const looService = c.get("looService");
    const { recentWindowDays, ...params } = c.req.valid("query") as MetricsQuery;
    const metrics = await looService.getSearchMetrics(params as SearchQuery, {
      recentWindowDays,
    });
    return c.json(metrics);
  },
);

/**
 * Seconds `/loos/statistics` is cached, in browsers and the edge cache. The counts are a
 * public overview, so ten minutes of staleness is fine.
 */
export const STATISTICS_CACHE_SECONDS = 600;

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
    return c.json(await looService.getStatistics());
  },
);

/** GET /loos/:id/reports */
loosRouter.get(
  "/:id/reports",
  optionalAuth,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("query", reportsQuerySchema, "Invalid reports query parameter"),
  async (c) => {
    const { id } = c.req.valid("param");
    const { hydrate } = c.req.valid("query");
    const looService = c.get("looService");
    const reports = await looService.getReports(id, {
      hydrate,
      // Contributors and values are for admins only. Auth0 must still grant
      // access:admin (and not block the user): the token's claim alone would
      // outlive a revocation by up to 24 h.
      admin: await isConfirmedAdmin(c, c.get("user")),
    });
    return c.json({ data: reports, count: reports.length });
  },
);

/** GET /loos/:id */
loosRouter.get(
  "/:id",
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  async (c) => {
    const { id } = c.req.valid("param");

    const looService = c.get("looService");
    const loo = await looService.getById(id);
    if (!loo) return notFound(c, "Loo not found");
    // Private cache, so an admin may get `removalReason`; the ETag hashes the body sent.
    const dto = await looForCaller(c, loo);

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
  const admin = await isConfirmedAdmin(c, c.get("user"));
  const loos = (await looService.getByIds(ids)).map((loo) => (admin ? loo : toPublicLoo(loo)));
  return c.json({ data: loos, count: loos.length }, 200, {
    "Cache-Control": LOO_IDS_CACHE_CONTROL,
  });
});

/** POST /loos */
loosRouter.post(
  "/",
  optionalAuth,
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("json", createMutationSchema, "Invalid create request body"),
  async (c) => {
    const user = c.get("user");
    const { id: requestedId, ...rest } = c.req.valid("json");

    // Only confirmed admins choose ids or set the admin-only fields; the
    // write guards apply whether the create is written or queued.
    const admin = await isConfirmedAdmin(c, user);
    if (!admin) {
      if (requestedId !== undefined) return refuseWrite(c, idNotAllowedRefusal());
      const refused = checkNonAdminFields(rest) ?? checkNonAdminLocation(rest.location);
      if (refused) return refuseWrite(c, refused);
    }

    const decision = await decideWrite(c, user, async () => admin);
    if (!decision.direct) {
      // Anonymous, blocked, block status unknown, or queue mode: queue for
      // approval. Approval generates the id.
      const limited = await queuedWriteRateLimitExceeded(c);
      if (limited) return limited;
      return queueForModeration(c, "create", rest, null, null, decision.reason);
    }

    // Signed in and not blocked: direct write
    const id = requestedId ?? generateLooId();

    const looService = c.get("looService");
    const existing = await looService.getById(id);
    if (existing) return c.json({ message: `Loo with id ${id} already exists` }, 409);

    const created = await looService.create(id, rest, writeActor(c, user));
    if (!created) throw new Error(`Failed to reload loo ${id} after creation`);
    return savedLooResponse(c, created, 201);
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
 * Only confirmed admins may create a toilet with PUT (an unknown id is a 404
 * for everyone else) or use the admin-only fields; a non-admin move of more
 * than 50 m is queued even for a trusted caller (202, `reason: "large_move"`).
 * See write-guards.ts.
 */
loosRouter.put(
  "/:id",
  optionalAuth,
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("json", updateMutationSchema, "Invalid upsert request body"),
  async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const { baseUpdatedAt, ...mutation } = c.req.valid("json");
    const looService = c.get("looService");

    const admin = await isConfirmedAdmin(c, user);
    if (!admin) {
      const refused = checkNonAdminFields(mutation);
      if (refused) return refuseWrite(c, refused);
    }

    const decision = await decideWrite(c, user, async () => admin);
    if (!decision.direct) {
      // Anonymous, blocked, block status unknown, or queue mode: queue the
      // diff for approval. The queued-write limit is spent only on a change
      // that is actually queued, so a refused one can be fixed and resent.
      const existing = await looService.getMutationBase(id);
      // Untrusted callers can only suggest edits to toilets that exist.
      if (!existing) return notFound(c, "Loo not found");
      if (isStaleBase(baseUpdatedAt, existing.updatedAt)) {
        return conflictResponse(c, stripMutationBase(existing));
      }

      const changes = diffMutation(mutation, existing);
      if (!admin) {
        const refused = checkNonAdminLocation(changes.location);
        if (refused) return refuseWrite(c, refused);
      }
      if (isEmptyMutation(changes)) {
        return c.json({ queued: false, unchanged: true }, 200);
      }

      const limited = await queuedWriteRateLimitExceeded(c);
      if (limited) return limited;
      return queueForModeration(
        c,
        "update",
        changes,
        id,
        baseUpdatedAt ?? existing.updatedAt,
        decision.reason,
      );
    }

    // Signed in and not blocked: direct write
    const actor = writeActor(c, user);

    for (let attempt = 1; attempt <= MAX_UPDATE_ATTEMPTS; attempt++) {
      const existing = await looService.getMutationBase(id);

      if (!existing) {
        // Only admins may create with PUT (upsert); for everyone else an
        // unknown id is a 404, as for queued edits. The client only PUTs
        // to toilets it loaded and creates with POST.
        if (!admin) return notFound(c, "Loo not found");
        const saved = await looService.upsert(id, mutation, actor);
        if (!saved) throw new Error(`Failed to reload loo ${id} after upsert`);
        return savedLooResponse(c, saved, 201);
      }

      if (isStaleBase(baseUpdatedAt, existing.updatedAt)) {
        return conflictResponse(c, stripMutationBase(existing));
      }

      const changes = clearRemovalOnReactivate(diffMutation(mutation, existing), existing);

      if (!admin) {
        // Checked on the diff, so an unchanged location never blocks other edits.
        const refused = checkNonAdminLocation(changes.location);
        if (refused) return refuseWrite(c, refused);
        if (isLargeMove(existing.location, changes.location)) {
          // A big move goes to a moderator even from a trusted contributor.
          const limited = await queuedWriteRateLimitExceeded(c);
          if (limited) return limited;
          return queueForModeration(
            c,
            "update",
            changes,
            id,
            baseUpdatedAt ?? existing.updatedAt,
            "large_move",
          );
        }
      }

      if (isEmptyMutation(changes)) {
        return savedLooResponse(c, stripMutationBase(existing), 200);
      }

      // Guard the write with the version we diffed against so a concurrent
      // edit between read and write is never silently overwritten. A move
      // counts toward the daily cap, so it is written under the cap's lock.
      const update = (tx?: Prisma.TransactionClient) =>
        looService.updateExisting(id, changes, actor, {
          expectedUpdatedAt: existing.updatedAt,
          tx,
        });
      const capped = isMove(existing.location, changes.location)
        ? await writeUnderDailyCap(c, user, admin, update)
        : { overCap: false as const, result: await update() };
      if (capped.overCap) {
        const limited = await queuedWriteRateLimitExceeded(c);
        if (limited) return limited;
        return queueForModeration(
          c,
          "update",
          changes,
          id,
          baseUpdatedAt ?? existing.updatedAt,
          "daily_cap",
        );
      }
      const result = capped.result;

      if (result.status === "updated") {
        if (!result.loo) throw new Error(`Failed to reload loo ${id} after update`);
        // Only an admin can take a toilet off the map with PUT.
        if (changes.active === false && existing.active !== false) scheduleRemovalAlert(c, id);
        return savedLooResponse(c, result.loo, 200);
      }

      // The record changed (or vanished) under us. A client that sent a base
      // version gets an explicit conflict; otherwise re-read and re-diff.
      if (baseUpdatedAt !== undefined) {
        const current = await looService.getMutationBase(id);
        if (current) return conflictResponse(c, stripMutationBase(current));
      }
    }

    return conflictResponse(c, await looService.getById(id));
  },
);

/**
 * POST /loos/:id/report
 *
 * "Report a problem": the toilet is gone, never existed, is not public, or
 * duplicates another. Trusted callers (signed in, not blocked) remove it
 * from the map immediately (200, with `compressed: null`); everyone else gets
 * a 202 and a pending `remove` change. Refusals: 404 unknown, 409
 * `already_removed`, 409 `conflict` (stale `baseUpdatedAt`), 400 validation.
 */
loosRouter.post(
  "/:id/report",
  optionalAuth,
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("json", reportSchema, "Invalid report request body"),
  async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const { baseUpdatedAt, ...input } = c.req.valid("json");
    const looService = c.get("looService");

    const isAdmin = () => isConfirmedAdmin(c, user);
    const decision = await decideWrite(c, user, isAdmin);
    let reason = decision.direct ? undefined : decision.reason;
    if (decision.direct) {
      const actor = writeActor(c, user);
      const capped = await writeUnderDailyCap(c, user, await isAdmin(), (tx) =>
        looService.report(id, input, actor, { baseUpdatedAt, tx }),
      );
      if (!capped.overCap) {
        if (capped.result.status === "updated") scheduleRemovalAlert(c, id);
        return stateChangeResponse(c, capped.result);
      }
      reason = "daily_cap";
    }

    const checked = await looService.checkReport(id, input, { baseUpdatedAt });
    if (checked.status !== "ok") return stateChangeResponse(c, checked);

    const limited = await queuedWriteRateLimitExceeded(c);
    if (limited) return limited;

    const payload = {
      reason: input.reason,
      ...(input.details ? { details: input.details } : {}),
      ...(input.duplicateOf ? { duplicateOf: input.duplicateOf } : {}),
    };
    return queueForModeration(
      c,
      "remove",
      payload,
      id,
      baseUpdatedAt ?? checked.base.updatedAt,
      reason,
    );
  },
);

/**
 * POST /loos/:id/restore
 *
 * "It's still here": puts a removed toilet back on the map. Trusted callers
 * apply it (200 with the loo and its `compressed` tuple); everyone else
 * queues a `restore` change (202). 409 `not_removed` when it is on the map.
 * `details` is a moderator note: kept on queued restores only. A trusted
 * restore does not store it and answers `detailsIgnored: true` when sent.
 */
loosRouter.post(
  "/:id/restore",
  optionalAuth,
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  validate("json", restoreSchema, "Invalid restore request body"),
  async (c) => {
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const { baseUpdatedAt, details } = c.req.valid("json");
    const looService = c.get("looService");

    const decision = await decideWrite(c, user, () => isConfirmedAdmin(c, user));
    if (decision.direct) {
      const result = await looService.restore(id, writeActor(c, user), { baseUpdatedAt });
      // `details` is a note for moderators; a direct restore has no
      // moderator and no field to store it in, so it is not kept. Say so
      // rather than drop it silently.
      if (result.status === "updated" && details) {
        return savedLooResponse(c, result.loo, 200, { detailsIgnored: true });
      }
      return stateChangeResponse(c, result);
    }

    const checked = await looService.checkRestore(id, { baseUpdatedAt });
    if (checked.status !== "ok") return stateChangeResponse(c, checked);

    const limited = await queuedWriteRateLimitExceeded(c);
    if (limited) return limited;

    return queueForModeration(
      c,
      "restore",
      details ? { details } : {},
      id,
      baseUpdatedAt ?? checked.base.updatedAt,
      decision.reason,
    );
  },
);

/**
 * POST /loos/:id/verify
 *
 * "Yes, it's still here": anyone may confirm a toilet, which only sets
 * `verified_at` to now. It goes through the same block check as other
 * writes: anonymous callers, blocked users and users whose block status
 * cannot be confirmed still verify, but share the queued-write limiter
 * (1/min, per user when signed in), as for their other changes.
 */
loosRouter.post(
  "/:id/verify",
  optionalAuth,
  authenticatedWriteRateLimit,
  writeBodyLimit,
  validate("param", looIdParamSchema, "Invalid id path parameter"),
  async (c) => {
    const { id } = c.req.valid("param");
    const user = c.get("user");
    // In queue mode a non-admin still verifies, but under the queued-write limit.
    if (!(await decideWrite(c, user, () => isConfirmedAdmin(c, user))).direct) {
      const limited = await queuedWriteRateLimitExceeded(c);
      if (limited) return limited;
    }

    const result = await c.get("looService").verify(id, user?.sub ?? null);
    if (result.status === "not_found") return notFound(c, "Loo not found");
    if (result.status === "removed") {
      return c.json(
        { message: "This toilet has been removed from the map.", error: "removed" },
        409,
      );
    }
    return c.json({ id, verifiedAt: result.verifiedAt }, 200);
  },
);

export { loosRouter };
