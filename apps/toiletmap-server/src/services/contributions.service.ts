import type { ContributionKind, ContributionsResponse } from "@toiletmap/api-contract";
import { Prisma, type PrismaClientInstance } from "../prisma";
import {
  auditConfirmation,
  auditEdit,
  auditRemoval,
  auditRestore,
  auditToiletInsert,
  auditToiletUpdate,
} from "./loo/audit-predicates";
import { readPendingChange } from "./pending-change/payloads";

/** `GET /api/contributions`: how many changes a page lists by default, and at most. */
export const DEFAULT_CONTRIBUTIONS_PAGE_SIZE = 20;
export const MAX_CONTRIBUTIONS_PAGE_SIZE = 50;

/**
 * At most this many waiting changes are listed, oldest first: the queued-write limit and the
 * moderators keep an account well below it, and it bounds the response if they do not.
 */
const MAX_AWAITING = 100;

/**
 * The one kind of an audit row (audit-predicates.ts), or NULL for a row that is none of them
 * (another table, or an UPDATE that changed none of these, such as the erase runbook's). A row
 * that is both an edit and a confirmation is an edit.
 */
const contributionKind = Prisma.sql`CASE
  WHEN ${auditToiletInsert} THEN 'added'
  WHEN NOT ${auditToiletUpdate} THEN NULL
  WHEN ${auditRemoval} THEN 'removed'
  WHEN ${auditRestore} THEN 'restored'
  WHEN ${auditEdit} THEN 'edited'
  WHEN ${auditConfirmation} THEN 'confirmed'
END`;

/**
 * The audit rows of the account's writes: the sub the toilets_set_updated_by_sub trigger
 * stored on the row, on INSERT and UPDATE alike, and for an approved queued change the
 * submitter's. Uses the partial index record_version_updated_by_sub_ts.
 */
const byAccount = (sub: string) => Prisma.sql`rv.record ->> 'updated_by_sub' = ${sub}`;

type KindCount = { kind: ContributionKind; count: number };
type ChangeRow = {
  id: string;
  loo_id: string;
  name: string | null;
  at: Date;
  kind: ContributionKind;
};

export type ContributionsPage = {
  /** The `nextBefore` of the page before: a record_version id. */
  before?: string;
  limit?: number;
};

/**
 * One account's contributions, for its own private page: its changes waiting for a moderator
 * and its changes on the map. Reads nothing about anyone else, and nothing about a change a
 * moderator rejected: only `pending` changes wait, and only what reached the map is counted.
 */
export class ContributionsService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  async forAccount(
    sub: string,
    { before, limit = DEFAULT_CONTRIBUTIONS_PAGE_SIZE }: ContributionsPage = {},
  ): Promise<ContributionsResponse> {
    // Waiting changes first: one approved in between then shows in both lists, never in
    // neither (which would look like a rejection).
    const awaiting = await this.awaiting(sub);
    const summary = await this.summary(sub);
    const { changes, nextBefore } = await this.changes(sub, before, limit);
    return { summary, awaiting, changes, nextBefore };
  }

  private async awaiting(sub: string): Promise<ContributionsResponse["awaiting"]> {
    const rows = await this.prisma.pending_change.findMany({
      where: { status: "pending", submitter_sub: sub },
      orderBy: [{ submitted_at: "asc" }, { id: "asc" }],
      take: MAX_AWAITING,
    });
    const changes = rows.map(readPendingChange);
    const looIds = [
      ...new Set(changes.flatMap((change) => (change.loo_id ? [change.loo_id] : []))),
    ];
    const names = new Map(
      (
        await this.prisma.toilets.findMany({
          where: { id: { in: looIds } },
          select: { id: true, name: true },
        })
      ).map((loo) => [loo.id, loo.name]),
    );
    return changes.map((change) => {
      let fields: string[] = [];
      let name = change.loo_id ? (names.get(change.loo_id) ?? null) : null;
      if (change.type === "create") {
        // A new toilet's unanswered questions are stored as null: it sets only the rest.
        if (change.ok) {
          fields = Object.keys(change.fields).filter(
            (key) => change.fields[key as keyof typeof change.fields] != null,
          );
          name = change.fields.name ?? null;
        } else {
          name = change.name;
        }
      } else if (change.type === "update" && change.ok) {
        // An edit's null clears a field, which is setting it.
        fields = Object.keys(change.fields).filter(
          (key) => change.fields[key as keyof typeof change.fields] !== undefined,
        );
      }
      return {
        id: change.id,
        type: change.type,
        looId: change.loo_id,
        name,
        submittedAt: change.submitted_at.toISOString(),
        fields,
      };
    });
  }

  private async summary(sub: string): Promise<ContributionsResponse["summary"]> {
    const rows = await this.prisma.$queryRaw<KindCount[]>(Prisma.sql`
      SELECT kind, count(*)::int AS count
      FROM (
        SELECT ${contributionKind} AS kind
        FROM audit.record_version rv
        WHERE ${byAccount(sub)}
      ) AS account_rows
      WHERE kind IS NOT NULL
      GROUP BY kind
    `);
    const count = (kind: ContributionKind) =>
      Number(rows.find((row) => row.kind === kind)?.count ?? 0);
    return {
      added: count("added"),
      edited: count("edited"),
      removed: count("removed"),
      restored: count("restored"),
      confirmed: count("confirmed"),
    };
  }

  /**
   * Newest first, `limit` at a time, by (ts, id): the rows of one transaction share a `ts`.
   * `before` is the id of the last row of the page before, whose position is read again here,
   * so the cursor holds no time that could lose precision on the way.
   */
  private async changes(
    sub: string,
    before: string | undefined,
    limit: number,
  ): Promise<Pick<ContributionsResponse, "changes" | "nextBefore">> {
    // Only the caller's own rows place the cursor: another account's id reads as an unknown one,
    // so a forged cursor cannot show whether that row exists or when it was written. Each
    // subquery's own `rv`, as `byAccount` expects, shadows the outer one.
    const cursor = before
      ? Prisma.sql`FROM audit.record_version rv WHERE rv.id = ${before}::bigint AND ${byAccount(sub)}`
      : Prisma.empty;
    const after = before
      ? Prisma.sql`AND rv.ts <= (SELECT rv.ts ${cursor})
          AND (rv.ts, rv.id) < (SELECT rv.ts, rv.id ${cursor})`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<ChangeRow[]>(Prisma.sql`
      SELECT rv.id::text AS id, rv.record ->> 'id' AS loo_id, loo.name, rv.ts AS at, k.kind
      FROM audit.record_version rv
      CROSS JOIN LATERAL (SELECT ${contributionKind} AS kind) AS k
      LEFT JOIN toilets loo ON loo.id = (rv.record ->> 'id')::char(24)
      WHERE ${byAccount(sub)}
        AND k.kind IS NOT NULL
        ${after}
      ORDER BY rv.ts DESC, rv.id DESC
      LIMIT ${limit + 1}
    `);
    const page = rows.slice(0, limit);
    return {
      changes: page.map((row) => ({
        looId: row.loo_id,
        name: row.name,
        kind: row.kind,
        at: row.at.toISOString(),
      })),
      nextBefore: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }
}
