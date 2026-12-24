import { Prisma, type PrismaClientInstance } from "../../prisma";
import {
  auditEdit,
  auditRemoval,
  auditRestore,
  auditToiletInsert,
  auditToiletUpdate,
} from "./audit-predicates";
import { isLegacyLocationSnapshot } from "./legacy-location-report";
import { mapAuditRecordToReport, UNNAMED_CONTRIBUTOR_LABEL } from "./mappers";
import { buildAuditHistoryQuery } from "./sql";
import type { ReportResponse, ReportSummaryResponse } from "./types";

/** An `audit.record_version` row as `$queryRaw` returns it: int8 as bigint, jsonb parsed. */
type AuditRow = Parameters<typeof mapAuditRecordToReport>[0];

/** The Auth0 sub an audit snapshot records for its write, if any. */
const recordedSub = (record: unknown): string | null => {
  if (typeof record !== "object" || record === null) return null;
  const sub = (record as { updated_by_sub?: unknown }).updated_by_sub;
  return typeof sub === "string" && sub !== "" ? sub : null;
};

/**
 * Retrieves the audit history (reports) for a specific loo: the newest MAX_HISTORY_ROWS.
 *
 * @param id - The ID of the loo.
 * @param options.hydrate - If true, fully hydrates the report with diffs.
 *                          If false, returns a summary.
 */
export async function getReports(
  prisma: PrismaClientInstance,
  id: string,
  options: { hydrate?: boolean; includeContributors?: boolean } = {},
): Promise<ReportResponse[] | ReportSummaryResponse[]> {
  const { hydrate = false, includeContributors = false } = options;
  const reportRecords = await prisma.$queryRaw<AuditRow[]>(
    buildAuditHistoryQuery(id, { oldRecord: true }),
  );

  // Legacy system location rows are not user-contributed: the legacy app
  // records each location change as a separate row (see
  // isLegacyLocationSnapshot for the exact marker).
  const mapped = reportRecords
    .filter((entry: { record: unknown }) => !isLegacyLocationSnapshot(entry.record))
    .map((entry: Parameters<typeof mapAuditRecordToReport>[0]) => mapAuditRecordToReport(entry));

  const sortedReports = [...mapped].sort((a, b) => {
    const timeA = Date.parse(a.createdAt);
    const timeB = Date.parse(b.createdAt);

    if (!Number.isNaN(timeA) && !Number.isNaN(timeB) && timeA !== timeB) {
      return timeA - timeB;
    }

    return a.id.localeCompare(b.id);
  });

  // A signed-in user with no nickname or name is credited under their Auth0
  // sub (extractContributor falls back to it). The sub is private, so even
  // an admin sees a label in its place, as on /admin/pending. Every snapshot
  // records the sub of its write (`updated_by_sub`), so a contributor name
  // equal to any of them is a sub.
  const subs = new Set(reportRecords.map((entry) => recordedSub(entry.record)));
  const sanitizedReports = includeContributors
    ? sortedReports.map((report) =>
        report.contributor && subs.has(report.contributor)
          ? { ...report, contributor: UNNAMED_CONTRIBUTOR_LABEL }
          : report,
      )
    : sortedReports.map((report) => ({ ...report, contributor: null }));

  if (hydrate) return sanitizedReports;

  return sanitizedReports.map(({ id: reportId, contributor, createdAt, diff }) => ({
    id: reportId,
    contributor,
    createdAt,
    diff,
  }));
}

/**
 * The newest MAX_HISTORY_ROWS audit snapshots recorded for a loo, unfiltered and unmapped, in
 * recording order: the record_version id plus the toilets row as stored
 * (timestamps stay the Postgres JSON strings). For the legacy GraphQL
 * `reportsForLoo` adapter, which must reproduce the old mapping, including
 * the system location rows that {@link getReports} leaves out.
 */
export async function getAuditSnapshots(
  prisma: PrismaClientInstance,
  id: string,
): Promise<Array<{ id: string; record: unknown }>> {
  const rows = await prisma.$queryRaw<Pick<AuditRow, "id" | "record">[]>(
    buildAuditHistoryQuery(id),
  );
  return rows.map((row) => ({ id: row.id.toString(), record: row.record }));
}

/**
 * How many toilets were taken off the map (`active` true to false, see
 * audit-predicates.ts) in the last `windowHours`, by anyone (this app or the legacy one), for the
 * removal alert. The `ts` range uses the BRIN index on record_version.
 */
export async function countRecentRemovals(
  prisma: PrismaClientInstance,
  windowHours: number,
): Promise<number> {
  const [row] = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
      SELECT count(*)::int AS count
      FROM audit.record_version rv
      WHERE rv.ts >= now() - make_interval(hours => ${windowHours}::int)
        AND ${auditToiletUpdate}
        AND ${auditRemoval}
    `);
  return row?.count ?? 0;
}

/**
 * How many changes the account `sub` made to toilets in the last `windowHours` (database clock):
 * additions, edits, removals and restores, but not "still here" confirmations. Includes its
 * queued changes that a moderator approved (approval records the submitter's sub). Uses the
 * partial index record_version_updated_by_sub_ts.
 */
export async function countRecentChangesByAccount(
  prisma: PrismaClientInstance,
  sub: string,
  windowHours: number,
): Promise<number> {
  const [row] = await prisma.$queryRaw<Array<{ count: number }>>(Prisma.sql`
      SELECT count(*)::int AS count
      FROM audit.record_version rv
      WHERE rv.record ->> 'updated_by_sub' = ${sub}
        AND rv.ts >= now() - make_interval(hours => ${windowHours}::int)
        AND (
          ${auditToiletInsert}
          OR (${auditToiletUpdate} AND (${auditEdit} OR ${auditRemoval} OR ${auditRestore}))
        )
    `);
  return row?.count ?? 0;
}
