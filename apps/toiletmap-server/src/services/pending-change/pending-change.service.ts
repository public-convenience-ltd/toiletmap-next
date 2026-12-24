import { REVIEW_NEARBY_RADIUS_METRES } from "../../common/constants";
import { Prisma, type PrismaClientInstance } from "../../prisma";
import { auditToiletUpdate } from "../loo/audit-predicates";
import { isStaleBase } from "../loo/diff";
import { MUTATION_COLUMNS } from "../loo/mutation";
import { getAreaContext, getByIds } from "../loo/reads";
import type { LooMutationAttributes, LooResponse } from "../loo/types";
import { type PendingChange, type PendingPayloads, readPendingChange } from "./payloads";

/** What each type stores, and how it is read back: payloads.ts. */
export type PendingChangeType = keyof PendingPayloads;

export type QueueOptions = {
  looId: string | null;
  /** updated_at of the toilet the change was computed against. */
  baseUpdatedAt?: Date | null;
  /** Contributor name of the submitter. */
  submittedBy?: string | null;
  /** Auth0 sub of the submitter (private). */
  submitterSub?: string | null;
};

/** Default page size of the moderation queue. */
const PENDING_PAGE_SIZE = 25;

export type PendingOrder = "newest" | "oldest";

/**
 * What the queue knows about areas, which LooResponse leaves out. Without `currentAreaId` a
 * submitted area always counts as a change.
 */
export type AreaContext = {
  /** The toilet's area id now (null for none), when known. */
  currentAreaId?: string | null;
  /** Area names by id, to show a proposed area by name rather than by id. */
  areaNames?: ReadonlyMap<string, string | null>;
};

/** How many toilets near a new one the queue names; the rest are counted. */
const NEARBY_LISTED = 5;

/**
 * Toilets on the map within {@link REVIEW_NEARBY_RADIUS_METRES} of a proposed new toilet: how
 * many, and the nearest {@link NEARBY_LISTED}, nearest first (distance in metres).
 */
export type NearbyToilets = {
  count: number;
  nearest: Array<{ id: string; name: string | null; distance: number }>;
};

/** A change in the review queue, with what its card shows beside it. */
export type ReviewItem = {
  change: PendingChange;
  /** The toilet as it is now (absent for a new toilet, or one that no longer exists). */
  current?: LooResponse;
  /** For a duplicate removal, the toilet it duplicates. */
  duplicate?: LooResponse;
  /** The toilet's area id now, and area names, for a change that sets an area. */
  areas?: AreaContext;
  /**
   * In a toilet's block, the first earlier change in it that may be from the same sender: its
   * position (from 1), and whether it is the same account, or both not signed in from the same
   * address (which people on one network share, so only possibly the same person). Never the
   * values.
   */
  sameSenderAs?: { position: number; by: SameSenderBy };
  /** For a new toilet with a location: the toilets already on the map near it. */
  nearby?: NearbyToilets;
  /**
   * For a change whose toilet was saved again after it was sent: the fields that differ now from
   * the toilet as it was then, by the audit trail. Absent when the toilet was not saved since, or
   * the audit trail has no copy of it as it was.
   */
  changedSince?: FieldKey[];
};

type FieldKey = keyof LooMutationAttributes;

/** The `toilets` column each field is stored in, as the audit trail's snapshots name them. */
const FIELD_BY_COLUMN: ReadonlyMap<string, FieldKey> = new Map<string, FieldKey>([
  ...(Object.entries(MUTATION_COLUMNS) as [FieldKey, string][]).map(
    ([field, column]): [string, FieldKey] => [column, field],
  ),
  ["opening_times", "openingTimes"],
  ["location", "location"],
]);

/** How two changes may share a sender: one account, or one IP with neither signed in. */
type SameSenderBy = "account" | "address";

/**
 * Whether two changes may come from the same sender: "account" for the same account, or, when
 * neither was signed in, "address" for the same IP; null otherwise. Unknown (no account and no
 * IP) is never the same. Only changes from before an account was needed have an IP, until the
 * retention step (services/retention.ts) clears it.
 */
const sameSender = (a: PendingChange, b: PendingChange): SameSenderBy | null => {
  if (a.submitter_sub || b.submitter_sub) {
    return a.submitter_sub === b.submitter_sub ? "account" : null;
  }
  return a.ip !== null && a.ip === b.ip ? "address" : null;
};

/**
 * One entry of the review queue: a single change, or every change waiting for one toilet, in
 * the order they were sent. A new toilet is always on its own.
 */
export type ReviewEntry = ReviewItem[];

/** One page of the queue: `pageSize` entries; `total` counts changes, not entries. */
export type ReviewPage = {
  entries: ReviewEntry[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

/** `oldestAgeSeconds` is null when nothing is waiting. */
export type PendingQueueSummary = {
  count: number;
  byType: Record<PendingChangeType, number>;
  oldestAgeSeconds: number | null;
};

/**
 * What the review callback decided to do with a claimed change. `rejected`
 * lets an approval downgrade itself (e.g. the toilet no longer exists) inside
 * the same transaction.
 */
export type ReviewApplyOutcome<T> = { status: "approved" | "rejected"; detail: T };

export type ReviewResult<T> =
  | { status: "not_found" }
  | { status: "already_reviewed" }
  | { status: "approved" | "rejected"; detail: T | null };

/** Thrown inside {@link PendingChangeService.approveAll} to roll back when a change cannot be claimed. */
class UnclaimedError extends Error {
  constructor(readonly status: "not_found" | "already_reviewed") {
    super("A pending change could not be claimed");
  }
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pending-change ids are UUIDs; anything else can never match a row. */
const isPendingChangeId = (id: string): boolean => UUID_PATTERN.test(id);

export class PendingChangeService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  async queue<T extends PendingChangeType>(
    type: T,
    payload: PendingPayloads[T],
    { looId, baseUpdatedAt = null, submittedBy = null, submitterSub = null }: QueueOptions,
  ): Promise<{ id: string }> {
    const result = await this.prisma.pending_change.create({
      data: {
        type,
        loo_id: looId,
        payload: payload as Prisma.InputJsonValue,
        base_updated_at: baseUpdatedAt,
        submitted_by: submittedBy,
        submitter_sub: submitterSub,
      },
      select: { id: true },
    });
    return { id: result.id };
  }

  /**
   * A `create` still awaiting review that the same account (Auth0 sub) queued with exactly this
   * payload in the last `windowMinutes` (database clock), or null: saving the same new toilet
   * again after a lost answer then gets the change already queued. Without a sub nothing
   * matches.
   */
  async findPendingCreate(
    payload: PendingPayloads["create"],
    submitterSub: string | null,
    windowMinutes: number,
  ): Promise<{ id: string } | null> {
    if (!submitterSub) return null;
    const [row] = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id::text AS id
      FROM pending_change
      WHERE type = 'create'
        AND status = 'pending'
        AND submitted_at >= now() - make_interval(mins => ${windowMinutes}::int)
        AND payload = ${JSON.stringify(payload)}::jsonb
        AND submitter_sub = ${submitterSub}
      ORDER BY submitted_at DESC
      LIMIT 1
    `);
    return row ? { id: row.id } : null;
  }

  /** Number of changes awaiting review (indexed on status; cheap enough for every admin page). */
  countPending(): Promise<number> {
    return this.prisma.pending_change.count({ where: { status: "pending" } });
  }

  /**
   * The queue's size, by type, and how long its oldest change has waited, for the Slack
   * alerts. The age is worked out by the database, whose clock set
   * `submitted_at`. Reads no other column.
   */
  async queueSummary(): Promise<PendingQueueSummary> {
    const [row] = await this.prisma.$queryRaw<
      Array<Record<PendingChangeType | "count", number> & { oldest_age_seconds: number | null }>
    >`
      SELECT
        count(*)::int AS count,
        (count(*) FILTER (WHERE type = 'create'))::int AS create,
        (count(*) FILTER (WHERE type = 'update'))::int AS update,
        (count(*) FILTER (WHERE type = 'remove'))::int AS remove,
        (count(*) FILTER (WHERE type = 'restore'))::int AS restore,
        floor(extract(epoch FROM now() - min(submitted_at)))::int AS oldest_age_seconds
      FROM pending_change
      WHERE status = 'pending'
    `;
    return {
      count: row?.count ?? 0,
      byType: {
        create: row?.create ?? 0,
        update: row?.update ?? 0,
        remove: row?.remove ?? 0,
        restore: row?.restore ?? 0,
      },
      oldestAgeSeconds: row?.oldest_age_seconds ?? null,
    };
  }

  /**
   * One page of the moderation queue, each change with the toilets and areas its card shows.
   * Every change waiting for one toilet is one entry, in the queue where its oldest change sits,
   * so it is never split across pages; `pageSize` counts entries. `page` is clamped to the
   * available range, so a stale link past the end shows the last page.
   */
  async listForReview(
    options: { page?: number; pageSize?: number; order?: PendingOrder } = {},
  ): Promise<ReviewPage> {
    const pageSize = Math.max(1, Math.min(options.pageSize ?? PENDING_PAGE_SIZE, 200));
    // An entry is a toilet, or a change that names none (a new toilet).
    const [counts] = await this.prisma.$queryRaw<Array<{ changes: number; entries: number }>>`
      SELECT count(*)::int AS changes, count(DISTINCT coalesce(loo_id, id::text))::int AS entries
      FROM pending_change
      WHERE status = 'pending'
    `;
    const total = counts?.changes ?? 0;
    const pageCount = Math.max(1, Math.ceil((counts?.entries ?? 0) / pageSize));
    const requested = Number.isFinite(options.page) ? Math.floor(options.page ?? 1) : 1;
    const page = Math.min(Math.max(1, requested), pageCount);
    const direction = options.order === "oldest" ? Prisma.sql`ASC` : Prisma.sql`DESC`;

    // The page's entries, each placed by its oldest change.
    const firsts = await this.prisma.$queryRaw<Array<{ id: string; loo_id: string | null }>>(
      Prisma.sql`
      SELECT id::text AS id, loo_id
      FROM (
        SELECT id, loo_id, submitted_at,
          row_number() OVER (
            PARTITION BY coalesce(loo_id, id::text) ORDER BY submitted_at, id
          ) AS position
        FROM pending_change
        WHERE status = 'pending'
      ) queued
      WHERE position = 1
      ORDER BY submitted_at ${direction}, id ${direction}
      OFFSET ${(page - 1) * pageSize}
      LIMIT ${pageSize}
    `,
    );
    const looIds = firsts.flatMap(({ loo_id }) => (loo_id ? [loo_id] : []));
    const rows = await this.prisma.pending_change.findMany({
      where: {
        status: "pending",
        OR: [
          { id: { in: firsts.filter(({ loo_id }) => !loo_id).map(({ id }) => id) } },
          { loo_id: { in: looIds } },
        ],
      },
      orderBy: [{ submitted_at: "asc" }, { id: "asc" }],
    });
    const changes = rows.map(readPendingChange);

    // One read for every toilet on the page, and for the toilets removals say they duplicate.
    const ids = new Set<string>();
    for (const change of changes) {
      if (change.loo_id) ids.add(change.loo_id);
      if (change.type === "remove" && change.ok && change.fields.duplicateOf) {
        ids.add(change.fields.duplicateOf);
      }
    }
    const loos = new Map((await getByIds(this.prisma, [...ids])).map((loo) => [loo.id, loo]));

    // The public response has no area id, so changes that set an area need it read separately:
    // the toilet's area now (to skip an unchanged area) and the proposed area's name.
    const areaLooIds = new Set<string>();
    const areaIds = new Set<string>();
    for (const change of changes) {
      if ((change.type !== "update" && change.type !== "create") || !change.ok) continue;
      const { areaId } = change.fields;
      if (areaId === undefined) continue;
      if (change.loo_id) areaLooIds.add(change.loo_id);
      if (typeof areaId === "string") areaIds.add(areaId);
    }
    const { looAreas, areaNames } = await getAreaContext(
      this.prisma,
      [...areaLooIds],
      [...areaIds],
    );

    const nearby = await this.nearby(changes);
    const changedSince = await this.changedSince(
      changes.flatMap((change) => {
        const current = change.loo_id ? loos.get(change.loo_id) : undefined;
        return change.loo_id &&
          change.base_updated_at &&
          isStaleBase(change.base_updated_at, current?.updatedAt)
          ? [{ id: change.id, looId: change.loo_id, base: change.base_updated_at }]
          : [];
      }),
    );

    const items = changes.map((change): ReviewItem => {
      const duplicateOf = change.type === "remove" && change.ok ? change.fields.duplicateOf : null;
      return {
        change,
        current: change.loo_id ? loos.get(change.loo_id) : undefined,
        duplicate: duplicateOf ? loos.get(duplicateOf) : undefined,
        areas: {
          currentAreaId:
            change.loo_id && looAreas.has(change.loo_id) ? looAreas.get(change.loo_id) : undefined,
          areaNames,
        },
        nearby: nearby.get(change.id),
        changedSince: changedSince.get(change.id),
      };
    });

    const entries = firsts.map(({ id, loo_id }): ReviewEntry => {
      const entry = items.filter(({ change }) =>
        loo_id ? change.loo_id === loo_id : change.id === id,
      );
      return entry.map((item, index) => {
        const earlier = entry
          .slice(0, index)
          .findIndex(({ change }) => sameSender(change, item.change) !== null);
        const by = earlier === -1 ? null : sameSender(entry[earlier].change, item.change);
        return by ? { ...item, sameSenderAs: { position: earlier + 1, by } } : item;
      });
    });
    return { entries, total, page, pageSize, pageCount };
  }

  /**
   * For each readable new toilet on a page, the toilets on the map near it: one read for the
   * page, at most {@link NEARBY_LISTED} rows per new toilet. Distances as the proximity search
   * measures them (`buildProximityQuery`). `ST_DWithin` on the geography (idx_toilets_geography)
   * only narrows the rows: it measures on the spheroid, the distance on a sphere, so it reaches
   * 1 m further and the sphere distance decides, keeping counts as the proximity search has them.
   */
  private async nearby(changes: PendingChange[]): Promise<Map<string, NearbyToilets>> {
    const points = changes.flatMap((change) =>
      change.type === "create" && change.ok && change.fields.location
        ? [{ id: change.id, ...change.fields.location }]
        : [],
    );
    const result = new Map<string, NearbyToilets>();
    if (points.length === 0) return result;
    for (const { id } of points) result.set(id, { count: 0, nearest: [] });

    const rows = await this.prisma.$queryRaw<
      Array<{ change_id: string; id: string; name: string | null; distance: number; total: number }>
    >(Prisma.sql`
      SELECT c.change_id, near.id, near.name, near.distance, near.total
      FROM unnest(
        ${points.map(({ id }) => id)}::text[],
        ${points.map(({ lat }) => lat)}::float8[],
        ${points.map(({ lng }) => lng)}::float8[]
      ) AS c(change_id, lat, lng)
      CROSS JOIN LATERAL (
        SELECT loo.id::text AS id, loo.name, d.distance, (count(*) OVER ())::int AS total
        FROM toilets loo
        CROSS JOIN LATERAL (
          SELECT ST_DistanceSphere(loo.geography::geometry, ST_MakePoint(c.lng, c.lat)) AS distance
        ) d
        WHERE loo.active = TRUE
          AND ST_DWithin(
            loo.geography,
            ST_SetSRID(ST_MakePoint(c.lng, c.lat), 4326)::geography,
            ${REVIEW_NEARBY_RADIUS_METRES + 1}
          )
          AND d.distance <= ${REVIEW_NEARBY_RADIUS_METRES}
        ORDER BY d.distance ASC, loo.id ASC
        LIMIT ${NEARBY_LISTED}
      ) near
    `);
    for (const row of rows) {
      const entry = result.get(row.change_id);
      if (!entry) continue;
      entry.count = row.total;
      entry.nearest.push({ id: row.id, name: row.name, distance: Number(row.distance) });
    }
    return result;
  }

  /**
   * For each change whose toilet was saved after it was sent, the fields that differ between the
   * toilet now and the toilet as it was at the change's base: the first audit snapshot taken
   * from that version (matched to the millisecond, as the write's version check is). One read
   * for the page, one row per change; column names only, never values.
   */
  private async changedSince(
    stale: Array<{ id: string; looId: string; base: Date }>,
  ): Promise<Map<string, FieldKey[]>> {
    if (stale.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<Array<{ change_id: string; changed: string[] }>>(
      Prisma.sql`
        SELECT DISTINCT ON (c.change_id)
          c.change_id,
          ARRAY(
            SELECT was.key
            FROM jsonb_each(rv.old_record) AS was(key, value)
            WHERE was.key = ANY(${[...FIELD_BY_COLUMN.keys()]}::text[])
              AND was.value IS DISTINCT FROM to_jsonb(loo) -> was.key
          ) AS changed
        FROM unnest(
          ${stale.map(({ id }) => id)}::text[],
          ${stale.map(({ looId }) => looId)}::text[],
          ${stale.map(({ base }) => base.toISOString())}::timestamptz[]
        ) AS c(change_id, loo_id, base)
        -- toilets.id is char(24): cast the id, not the column, so the primary key is used.
        JOIN toilets loo ON loo.id = c.loo_id::bpchar
        JOIN audit.record_version rv ON rv.record ->> 'id' = c.loo_id
        WHERE ${auditToiletUpdate}
          AND (rv.old_record ->> 'updated_at')::timestamptz > c.base - interval '1 millisecond'
          AND (rv.old_record ->> 'updated_at')::timestamptz < c.base + interval '1 millisecond'
        ORDER BY c.change_id, rv.ts ASC, rv.id ASC
      `,
    );
    return new Map(
      rows.map((row) => [
        row.change_id,
        row.changed.flatMap((column) => {
          const field = FIELD_BY_COLUMN.get(column);
          return field ? [field] : [];
        }),
      ]),
    );
  }

  /**
   * Atomically reviews a pending change.
   *
   * Inside one transaction the change is claimed with
   * `UPDATE ... WHERE id = ? AND status = 'pending'`; only the caller that wins
   * the claim runs `apply`, so a double-submitted approve (or an approve racing
   * a reject) applies at most once. If `apply` throws, the transaction rolls
   * back and the change stays pending.
   *
   * @param decision - The intended status.
   * @param apply - Runs inside the transaction with the claimed change, read. Its
   *   returned status is what gets recorded, so an approval can turn itself
   *   into a rejection when it cannot be applied safely.
   */
  review<T>(
    id: string,
    decision: "approved" | "rejected",
    reviewedBy: string,
    apply: (tx: Prisma.TransactionClient, change: PendingChange) => Promise<ReviewApplyOutcome<T>>,
  ): Promise<ReviewResult<T>> {
    if (!isPendingChangeId(id)) return Promise.resolve({ status: "not_found" });

    return this.prisma.$transaction((tx) =>
      this.claimAndApply(tx, id, decision, reviewedBy, apply),
    );
  }

  /**
   * Decides several pending changes in one transaction, oldest first, each claimed and applied
   * as {@link review} does: approved, or rejected for the ids in `rejecting` (claimed as the
   * queue's Reject claims one). All of them or none: if any cannot be claimed (already
   * reviewed, or not found) or `apply` throws, the transaction rolls back and every change
   * stays pending.
   */
  async approveAll<T>(
    ids: string[],
    reviewedBy: string,
    apply: (tx: Prisma.TransactionClient, change: PendingChange) => Promise<ReviewApplyOutcome<T>>,
    rejecting: ReadonlySet<string>,
  ): Promise<
    | { status: "not_found" | "already_reviewed" }
    | {
        status: "reviewed";
        results: Array<{ id: string; status: "approved" | "rejected"; detail: T | null }>;
      }
  > {
    const unique = [...new Set(ids)];
    if (unique.length === 0 || !unique.every(isPendingChangeId)) return { status: "not_found" };
    try {
      return await this.prisma.$transaction(async (tx) => {
        const queued = await tx.pending_change.findMany({
          where: { id: { in: unique } },
          select: { id: true },
          orderBy: [{ submitted_at: "asc" }, { id: "asc" }],
        });
        if (queued.length !== unique.length) throw new UnclaimedError("not_found");
        const results = [];
        for (const { id } of queued) {
          const decision = rejecting.has(id) ? "rejected" : "approved";
          const result = await this.claimAndApply(tx, id, decision, reviewedBy, apply);
          if (result.status === "not_found" || result.status === "already_reviewed") {
            throw new UnclaimedError(result.status);
          }
          results.push({ id, ...result });
        }
        return { status: "reviewed" as const, results };
      });
    } catch (error) {
      if (error instanceof UnclaimedError) return { status: error.status };
      throw error;
    }
  }

  /**
   * Claims one pending change inside `tx` (`UPDATE ... WHERE id = ? AND status = 'pending'`) and,
   * when claimed, runs `apply` on it and records what it decided.
   */
  private async claimAndApply<T>(
    tx: Prisma.TransactionClient,
    id: string,
    decision: "approved" | "rejected",
    reviewedBy: string,
    apply: (tx: Prisma.TransactionClient, change: PendingChange) => Promise<ReviewApplyOutcome<T>>,
  ): Promise<ReviewResult<T>> {
    const reviewedAt = new Date();
    const claimed = await tx.pending_change.updateMany({
      where: { id, status: "pending" },
      data: { status: decision, reviewed_by: reviewedBy, reviewed_at: reviewedAt },
    });

    if (claimed.count === 0) {
      const existing = await tx.pending_change.findUnique({
        where: { id },
        select: { id: true },
      });
      return existing ? { status: "already_reviewed" } : { status: "not_found" };
    }

    const claimedRow = await tx.pending_change.findUniqueOrThrow({ where: { id } });
    const outcome = await apply(tx, readPendingChange(claimedRow));

    if (outcome.status !== decision) {
      await tx.pending_change.update({
        where: { id },
        data: { status: outcome.status },
      });
    }

    return { status: outcome.status, detail: outcome.detail };
  }
}
