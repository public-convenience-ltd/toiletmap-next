import { Prisma, type PrismaClientInstance } from "../../prisma";
import { getAreaContext, getByIds } from "../loo/reads";
import type { LooMutationAttributes, LooResponse } from "../loo/types";
import {
  type PendingChange,
  type PendingChangeRead,
  type PendingPayloads,
  readPayload,
  readPendingChange,
} from "./payloads";

/** What each type stores, and how it is read back: payloads.ts. */
export type PendingChangeType = keyof PendingPayloads;

export type QueueOptions = {
  looId: string | null;
  ip: string | null;
  /** updated_at of the toilet the change was computed against. */
  baseUpdatedAt?: Date | null;
  /** Contributor name of a signed-in submitter; null when anonymous. */
  submittedBy?: string | null;
  /** Auth0 sub of a signed-in submitter (private); null when anonymous. */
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

/** A change in the review queue, with what its card shows beside it. */
export type ReviewItem = {
  change: PendingChange;
  /** The toilet as it is now (absent for a new toilet, or one that no longer exists). */
  current?: LooResponse;
  /** For a duplicate removal, the toilet it duplicates. */
  duplicate?: LooResponse;
  /** The toilet's area id now, and area names, for a change that sets an area. */
  areas?: AreaContext;
  /** Other changes to the same toilet awaiting review, when there are any. */
  sameToilet?: SameToilet;
};

type FieldKey = keyof LooMutationAttributes;

/**
 * Other changes to one toilet awaiting review, on any page of the queue. Approval writes a
 * change's fields over the toilet as it is then, so where two set a field, the one approved last
 * is kept. Counts and field names only: nothing about who sent them.
 */
export type SameToilet = {
  /** How many other changes to the toilet are waiting. */
  others: number;
  /** How many of them come before this one in the queue, oldest first. */
  earlier: number;
  /** Fields this change sets that an earlier one also sets (an unreadable one is not compared). */
  shared: FieldKey[];
  /** How many earlier changes set any of `shared`. */
  sharedBy: number;
};

/** The fields a change sets (none for a removal or restore), or null when it cannot be read. */
const fieldsSet = (change: PendingChangeRead): FieldKey[] | null => {
  if (!change.ok) return null;
  if (change.type !== "create" && change.type !== "update") return [];
  const { fields } = change;
  return (Object.keys(fields) as FieldKey[]).filter((key) => fields[key] !== undefined);
};

type QueuePosition = { id: string; submitted_at: Date };

/** True when `a` comes before `b` in the queue's oldest-first order (submitted_at, then id). */
const queuedBefore = (a: QueuePosition, b: QueuePosition): boolean => {
  const difference = a.submitted_at.getTime() - b.submitted_at.getTime();
  return difference < 0 || (difference === 0 && a.id < b.id);
};

export type ReviewPage = {
  items: ReviewItem[];
  total: number;
  page: number;
  pageSize: number;
  pageCount: number;
};

/** `oldestAgeSeconds` is null when nothing is waiting. */
export type PendingQueueSummary = { count: number; oldestAgeSeconds: number | null };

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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Pending-change ids are UUIDs; anything else can never match a row. */
const isPendingChangeId = (id: string): boolean => UUID_PATTERN.test(id);

export class PendingChangeService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  async queue<T extends PendingChangeType>(
    type: T,
    payload: PendingPayloads[T],
    { looId, ip, baseUpdatedAt = null, submittedBy = null, submitterSub = null }: QueueOptions,
  ): Promise<{ id: string }> {
    const result = await this.prisma.pending_change.create({
      data: {
        type,
        loo_id: looId,
        payload: payload as Prisma.InputJsonValue,
        ip,
        base_updated_at: baseUpdatedAt,
        submitted_by: submittedBy,
        submitter_sub: submitterSub,
      },
      select: { id: true },
    });
    return { id: result.id };
  }

  /**
   * A `create` still awaiting review that the same submitter queued with exactly this payload in
   * the last `windowMinutes` (database clock), or null: saving the same new toilet again after a
   * lost answer then gets the change already queued. A signed-in submitter is matched by Auth0
   * sub, an anonymous one by IP; an anonymous change without an IP never matches.
   */
  async findPendingCreate(
    payload: PendingPayloads["create"],
    { ip, submitterSub }: { ip: string | null; submitterSub: string | null },
    windowMinutes: number,
  ): Promise<{ id: string } | null> {
    const submitter = submitterSub
      ? Prisma.sql`submitter_sub = ${submitterSub}`
      : ip
        ? Prisma.sql`submitter_sub IS NULL AND ip = ${ip}`
        : null;
    if (!submitter) return null;
    const [row] = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT id::text AS id
      FROM pending_change
      WHERE type = 'create'
        AND status = 'pending'
        AND submitted_at >= now() - make_interval(mins => ${windowMinutes}::int)
        AND payload = ${JSON.stringify(payload)}::jsonb
        AND ${submitter}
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
   * The queue's size and how long its oldest change has waited, for the Slack
   * alerts. The age is worked out by the database, whose clock set
   * `submitted_at`. Reads no other column.
   */
  async queueSummary(): Promise<PendingQueueSummary> {
    const [row] = await this.prisma.$queryRaw<
      Array<{ count: number; oldest_age_seconds: number | null }>
    >`
      SELECT
        count(*)::int AS count,
        floor(extract(epoch FROM now() - min(submitted_at)))::int AS oldest_age_seconds
      FROM pending_change
      WHERE status = 'pending'
    `;
    return { count: row?.count ?? 0, oldestAgeSeconds: row?.oldest_age_seconds ?? null };
  }

  /**
   * One page of the moderation queue, each change with the toilets and areas its card shows.
   * `page` is clamped to the available range, so a stale link past the end shows the last page.
   */
  async listForReview(
    options: { page?: number; pageSize?: number; order?: PendingOrder } = {},
  ): Promise<ReviewPage> {
    const pageSize = Math.max(1, Math.min(options.pageSize ?? PENDING_PAGE_SIZE, 200));
    const total = await this.countPending();
    const pageCount = Math.max(1, Math.ceil(total / pageSize));
    const requested = Number.isFinite(options.page) ? Math.floor(options.page ?? 1) : 1;
    const page = Math.min(Math.max(1, requested), pageCount);
    const direction = options.order === "oldest" ? "asc" : "desc";

    const rows = await this.prisma.pending_change.findMany({
      where: { status: "pending" },
      orderBy: [{ submitted_at: direction }, { id: direction }],
      skip: (page - 1) * pageSize,
      take: pageSize,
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

    const sameToilet = await this.sameToilet(changes);

    const items = changes.map((change) => {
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
        sameToilet: sameToilet.get(change.id),
      };
    });
    return { items, total, page, pageSize, pageCount };
  }

  /**
   * For each change on a page that names a toilet, the other changes to that toilet still
   * waiting, wherever they are in the queue: one read for the whole page.
   */
  private async sameToilet(changes: PendingChange[]): Promise<Map<string, SameToilet>> {
    const looIds = [...new Set(changes.flatMap(({ loo_id }) => (loo_id ? [loo_id] : [])))];
    if (looIds.length === 0) return new Map();
    const rows = await this.prisma.pending_change.findMany({
      where: { status: "pending", loo_id: { in: looIds } },
      // No submitter columns: the card says nothing about who sent the others.
      select: { id: true, loo_id: true, type: true, payload: true, submitted_at: true },
    });
    const fieldsById = new Map(
      rows.map((row) => [row.id, fieldsSet(readPayload(row.type, row.payload))]),
    );

    const result = new Map<string, SameToilet>();
    for (const change of changes) {
      if (!change.loo_id) continue;
      const others = rows.filter((row) => row.loo_id === change.loo_id && row.id !== change.id);
      if (others.length === 0) continue;
      const own = fieldsSet(change);
      const earlier = others.filter((row) => queuedBefore(row, change));
      const shared = new Set<FieldKey>();
      let sharedBy = 0;
      for (const row of earlier) {
        const common = (fieldsById.get(row.id) ?? []).filter((key) => own?.includes(key));
        if (common.length === 0) continue;
        sharedBy += 1;
        for (const key of common) shared.add(key);
      }
      result.set(change.id, {
        others: others.length,
        earlier: earlier.length,
        shared: [...shared],
        sharedBy,
      });
    }
    return result;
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
   * @param decision - The intended status. For `rejected`, `apply` is optional.
   * @param apply - Runs inside the transaction with the claimed change, read. Its
   *   returned status is what gets recorded, so an approval can turn itself
   *   into a rejection when it cannot be applied safely.
   */
  review<T>(
    id: string,
    decision: "approved" | "rejected",
    reviewedBy: string,
    apply?: (tx: Prisma.TransactionClient, change: PendingChange) => Promise<ReviewApplyOutcome<T>>,
  ): Promise<ReviewResult<T>> {
    if (!isPendingChangeId(id)) return Promise.resolve({ status: "not_found" });

    return this.prisma.$transaction(async (tx): Promise<ReviewResult<T>> => {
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

      if (!apply) return { status: decision, detail: null };

      const claimedRow = await tx.pending_change.findUniqueOrThrow({ where: { id } });
      const outcome = await apply(tx, readPendingChange(claimedRow));

      if (outcome.status !== decision) {
        await tx.pending_change.update({
          where: { id },
          data: { status: outcome.status },
        });
      }

      return { status: outcome.status, detail: outcome.detail };
    });
  }
}
