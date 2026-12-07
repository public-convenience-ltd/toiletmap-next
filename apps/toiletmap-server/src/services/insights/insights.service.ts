import { Prisma, type PrismaClientInstance } from "../../prisma";

/**
 * The admin Overview (`GET /admin`): what needs doing and how the map is doing. Aggregates
 * only: no contributor names, emails, IPs, Auth0 subs, removal reasons or pending payloads
 * are read, so none can reach the page.
 *
 * Cost (EXPLAIN ANALYZE locally, 860 toilets and 77k audit rows): one seq scan of `toilets`
 * (about 14k rows in production), seq scans of `pending_change` and `feedback` (both small),
 * and a bitmap scan of `audit.record_version` on the BRIN index `record_version_ts` for the
 * last 60 days (audit rows are append-only, so BRIN bounds it well). Each query took under
 * 35 ms, so no index was added.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** The Activity windows: the last 30 days, compared with the 30 before. */
export const ACTIVITY_WINDOW_DAYS = 30;
/** "Checked recently": `verified_at` within this many days (as the public explorer). */
const CONFIRMED_WINDOW_DAYS = 365;
/** "May be out of date": neither verified nor updated within this many days. */
export const OUT_OF_DATE_DAYS = 730;
/** How many areas "Areas needing attention" lists. */
export const AREAS_NEEDING_ATTENTION = 10;
/** The window of {@link InsightsService.getDailyActivity} (the daily Slack summary). */
export const DAILY_ACTIVITY_HOURS = 24;

/** A count in the last window and in the one before it. */
export type WindowCount = { current: number; previous: number };

export type InsightsOverview = {
  generatedAt: string;
  todo: {
    /** Pending changes waiting for review. */
    waiting: number;
    /** When the oldest of them was sent, or null when none are waiting. */
    oldestWaitingAt: string | null;
    /** Feedback messages received in the last {@link ACTIVITY_WINDOW_DAYS} days. */
    feedback: number;
  };
  health: {
    active: number;
    removed: number;
    /** The counts below cover active toilets only. */
    confirmedRecently: number;
    mayBeOutOfDate: number;
    openingHours: number;
    accessible: number;
    radar: number;
    noPayment: number;
    babyChange: number;
  };
  activity: {
    added: WindowCount;
    edits: WindowCount;
    removals: WindowCount;
    restores: WindowCount;
    confirmations: WindowCount;
    approved: WindowCount;
    rejected: WindowCount;
  };
  /** Areas with the most active toilets that may be out of date, most first. */
  areas: Array<{ name: string; active: number; outOfDate: number }>;
};

/** The Overview's Activity counts, plus feedback, for one window. */
export type DailyActivity = Record<keyof InsightsOverview["activity"] | "feedback", number>;

type Windows = {
  now: Date;
  /** Start of the current window (inclusive). */
  current: Date;
  /** Start of the previous window (inclusive); it ends where the current one starts. */
  previous: Date;
  confirmedSince: Date;
  outOfDateBefore: Date;
};

const windowsFor = (now: Date): Windows => ({
  now,
  current: new Date(now.getTime() - ACTIVITY_WINDOW_DAYS * DAY_MS),
  previous: new Date(now.getTime() - 2 * ACTIVITY_WINDOW_DAYS * DAY_MS),
  confirmedSince: new Date(now.getTime() - CONFIRMED_WINDOW_DAYS * DAY_MS),
  outOfDateBefore: new Date(now.getTime() - OUT_OF_DATE_DAYS * DAY_MS),
});

/** `count(*) FILTER (WHERE …)` for the current and the previous window of `column`. */
const windowCounts = (column: Prisma.Sql, condition: Prisma.Sql, w: Windows, name: string) => {
  const current = Prisma.raw(`${name}_current`);
  const previous = Prisma.raw(`${name}_previous`);
  return Prisma.sql`
    (count(*) FILTER (WHERE ${condition} AND ${column} >= ${w.current} AND ${column} <= ${w.now}))::int
      AS ${current},
    (count(*) FILTER (WHERE ${condition} AND ${column} >= ${w.previous} AND ${column} < ${w.current}))::int
      AS ${previous}`;
};

/** An active toilet neither verified nor updated since the cut-off (nulls count as never). */
const outOfDate = (w: Windows) => Prisma.sql`(
  loo.active IS TRUE
  AND (loo.verified_at IS NULL OR loo.verified_at < ${w.outOfDateBefore})
  AND (loo.updated_at IS NULL OR loo.updated_at < ${w.outOfDateBefore})
)`;

/**
 * Opening hours are known when at least one day has times: a week of empty days means
 * "closed or unknown" (see AGENTS.md, Opening Hours).
 */
const hoursKnown = Prisma.sql`(
  jsonb_typeof(loo.opening_times) = 'array'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(loo.opening_times) AS day
    WHERE jsonb_typeof(day) = 'array' AND jsonb_array_length(day) > 0
  )
)`;

// What the Activity rows count in the audit log: UPDATEs of toilets. An edit changes
// updated_at (a "still here" confirmation and the erase runbook leave it alone) without
// flipping active.
const toiletUpdates = Prisma.sql`(
  rv.op = 'UPDATE' AND rv.table_schema = 'public' AND rv.table_name = 'toilets'
)`;
const auditFlip = (from: string, to: string) =>
  Prisma.sql`(rv.old_record ->> 'active' = ${from} AND rv.record ->> 'active' = ${to})`;
const activeFlipped = Prisma.sql`(rv.old_record ->> 'active' IS DISTINCT FROM rv.record ->> 'active')`;
const isEdit = Prisma.sql`(
  NOT ${activeFlipped}
  AND rv.record ->> 'updated_at' IS DISTINCT FROM rv.old_record ->> 'updated_at'
)`;
const isRemoval = auditFlip("true", "false");
const isRestore = auditFlip("false", "true");
const isConfirmation = Prisma.sql`(
  rv.record ->> 'verified_at' IS NOT NULL
  AND rv.record ->> 'verified_at' IS DISTINCT FROM rv.old_record ->> 'verified_at'
)`;

type TodoRow = { waiting: number; oldest_waiting_at: Date | null; feedback: number };

type ToiletRow = {
  active: number;
  removed: number;
  confirmed_recently: number;
  may_be_out_of_date: number;
  opening_hours: number;
  accessible: number;
  radar: number;
  no_payment: number;
  baby_change: number;
  added_current: number;
  added_previous: number;
};

type AuditRow = {
  edits_current: number;
  edits_previous: number;
  removals_current: number;
  removals_previous: number;
  restores_current: number;
  restores_previous: number;
  confirmations_current: number;
  confirmations_previous: number;
};

type ReviewRow = {
  approved_current: number;
  approved_previous: number;
  rejected_current: number;
  rejected_previous: number;
};

type AreaRow = { name: string; active: number; out_of_date: number };

const pair = (row: Record<string, number> | undefined, name: string): WindowCount => ({
  current: Number(row?.[`${name}_current`] ?? 0),
  previous: Number(row?.[`${name}_previous`] ?? 0),
});

export class InsightsService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  /** `areaLimit` is for tests: the page always lists {@link AREAS_NEEDING_ATTENTION}. */
  async getOverview(
    now: Date = new Date(),
    { areaLimit = AREAS_NEEDING_ATTENTION }: { areaLimit?: number } = {},
  ): Promise<InsightsOverview> {
    const w = windowsFor(now);
    const thirtyDaysAgo = w.current;

    const ts = Prisma.sql`rv.ts`;
    const reviewedAt = Prisma.sql`pc.reviewed_at`;

    const [todoRows, toiletRows, auditRows, reviewRows, areaRows] = await this.prisma.$transaction([
      this.prisma.$queryRaw<TodoRow[]>(Prisma.sql`
          SELECT
            (SELECT count(*)::int FROM pending_change WHERE status = 'pending') AS waiting,
            (SELECT min(submitted_at) FROM pending_change WHERE status = 'pending')
              AS oldest_waiting_at,
            (SELECT count(*)::int FROM feedback
              WHERE created_at >= ${thirtyDaysAgo} AND created_at <= ${now}) AS feedback
        `),
      this.prisma.$queryRaw<ToiletRow[]>(Prisma.sql`
          SELECT
            (count(*) FILTER (WHERE loo.active IS TRUE))::int AS active,
            (count(*) FILTER (WHERE loo.active IS FALSE))::int AS removed,
            (count(*) FILTER (WHERE loo.active IS TRUE AND loo.verified_at >= ${w.confirmedSince}))::int
              AS confirmed_recently,
            (count(*) FILTER (WHERE ${outOfDate(w)}))::int AS may_be_out_of_date,
            (count(*) FILTER (WHERE loo.active IS TRUE AND ${hoursKnown}))::int AS opening_hours,
            (count(*) FILTER (WHERE loo.active IS TRUE AND loo.accessible IS TRUE))::int AS accessible,
            (count(*) FILTER (WHERE loo.active IS TRUE AND loo.radar IS TRUE))::int AS radar,
            (count(*) FILTER (WHERE loo.active IS TRUE AND loo.no_payment IS TRUE))::int AS no_payment,
            (count(*) FILTER (WHERE loo.active IS TRUE AND loo.baby_change IS TRUE))::int AS baby_change,
            ${windowCounts(Prisma.sql`loo.created_at`, Prisma.sql`TRUE`, w, "added")}
          FROM toilets loo
        `),
      this.prisma.$queryRaw<AuditRow[]>(Prisma.sql`
          SELECT
            ${windowCounts(ts, isEdit, w, "edits")},
            ${windowCounts(ts, isRemoval, w, "removals")},
            ${windowCounts(ts, isRestore, w, "restores")},
            ${windowCounts(ts, isConfirmation, w, "confirmations")}
          FROM audit.record_version rv
          WHERE rv.ts >= ${w.previous}
            AND rv.ts <= ${now}
            AND ${toiletUpdates}
        `),
      this.prisma.$queryRaw<ReviewRow[]>(Prisma.sql`
          SELECT
            ${windowCounts(reviewedAt, Prisma.sql`pc.status = 'approved'`, w, "approved")},
            ${windowCounts(reviewedAt, Prisma.sql`pc.status = 'rejected'`, w, "rejected")}
          FROM pending_change pc
          WHERE pc.status IN ('approved', 'rejected')
            AND pc.reviewed_at >= ${w.previous}
            AND pc.reviewed_at <= ${now}
        `),
      this.prisma.$queryRaw<AreaRow[]>(Prisma.sql`
          SELECT
            area.name,
            count(*)::int AS active,
            (count(*) FILTER (WHERE ${outOfDate(w)}))::int AS out_of_date
          FROM toilets loo
          JOIN areas area ON area.id = loo.area_id
          WHERE loo.active IS TRUE AND area.name IS NOT NULL
          GROUP BY area.id, area.name
          HAVING count(*) FILTER (WHERE ${outOfDate(w)}) > 0
          ORDER BY out_of_date DESC, area.name ASC
          LIMIT ${areaLimit}
        `),
    ]);

    const todo = todoRows[0];
    const toilets = toiletRows[0];
    const audit = auditRows[0] as Record<string, number> | undefined;
    const reviews = reviewRows[0] as Record<string, number> | undefined;

    return {
      generatedAt: now.toISOString(),
      todo: {
        waiting: Number(todo?.waiting ?? 0),
        oldestWaitingAt: todo?.oldest_waiting_at
          ? new Date(todo.oldest_waiting_at).toISOString()
          : null,
        feedback: Number(todo?.feedback ?? 0),
      },
      health: {
        active: Number(toilets?.active ?? 0),
        removed: Number(toilets?.removed ?? 0),
        confirmedRecently: Number(toilets?.confirmed_recently ?? 0),
        mayBeOutOfDate: Number(toilets?.may_be_out_of_date ?? 0),
        openingHours: Number(toilets?.opening_hours ?? 0),
        accessible: Number(toilets?.accessible ?? 0),
        radar: Number(toilets?.radar ?? 0),
        noPayment: Number(toilets?.no_payment ?? 0),
        babyChange: Number(toilets?.baby_change ?? 0),
      },
      activity: {
        added: pair(toilets as unknown as Record<string, number> | undefined, "added"),
        edits: pair(audit, "edits"),
        removals: pair(audit, "removals"),
        restores: pair(audit, "restores"),
        confirmations: pair(audit, "confirmations"),
        approved: pair(reviews, "approved"),
        rejected: pair(reviews, "rejected"),
      },
      areas: areaRows.map((row) => ({
        name: row.name,
        active: Number(row.active),
        outOfDate: Number(row.out_of_date),
      })),
    };
  }

  /**
   * The Overview's Activity counts, by the same definitions, and the feedback received, for
   * the last {@link DAILY_ACTIVITY_HOURS} hours. The window ends at the database's clock
   * (`now` is for tests). One statement; the audit scan is bounded by `ts` (the BRIN index).
   */
  async getDailyActivity({ now }: { now?: Date } = {}): Promise<DailyActivity> {
    const end = now ? Prisma.sql`${now}::timestamptz` : Prisma.sql`now()`;
    const start = Prisma.sql`${end} - make_interval(hours => ${DAILY_ACTIVITY_HOURS}::int)`;
    const within = (column: Prisma.Sql) =>
      Prisma.sql`${column} >= ${start} AND ${column} <= ${end}`;

    const [row] = await this.prisma.$queryRaw<DailyActivity[]>(Prisma.sql`
      SELECT *
      FROM
        (SELECT count(*)::int AS added FROM toilets loo
          WHERE ${within(Prisma.sql`loo.created_at`)}) AS toilet_counts,
        (SELECT
            (count(*) FILTER (WHERE ${isEdit}))::int AS edits,
            (count(*) FILTER (WHERE ${isRemoval}))::int AS removals,
            (count(*) FILTER (WHERE ${isRestore}))::int AS restores,
            (count(*) FILTER (WHERE ${isConfirmation}))::int AS confirmations
          FROM audit.record_version rv
          WHERE ${within(Prisma.sql`rv.ts`)} AND ${toiletUpdates}) AS audit_counts,
        (SELECT
            (count(*) FILTER (WHERE pc.status = 'approved'))::int AS approved,
            (count(*) FILTER (WHERE pc.status = 'rejected'))::int AS rejected
          FROM pending_change pc
          WHERE pc.status IN ('approved', 'rejected')
            AND ${within(Prisma.sql`pc.reviewed_at`)}) AS review_counts,
        (SELECT count(*)::int AS feedback FROM feedback fb
          WHERE ${within(Prisma.sql`fb.created_at`)}) AS feedback_counts
    `);
    return {
      added: Number(row?.added ?? 0),
      edits: Number(row?.edits ?? 0),
      removals: Number(row?.removals ?? 0),
      restores: Number(row?.restores ?? 0),
      confirmations: Number(row?.confirmations ?? 0),
      approved: Number(row?.approved ?? 0),
      rejected: Number(row?.rejected ?? 0),
      feedback: Number(row?.feedback ?? 0),
    };
  }
}
