/**
 * What a row of the audit trail (`audit.record_version`, aliased `rv`) records, as SQL
 * conditions: one definition of an addition, a removal, a restore, a move, an edit and a
 * confirmation for every count or list that needs one (the daily cap, the removal alert, the
 * admin Overview, the daily summary, an account's contributions and the repeated-create check).
 */
import { Prisma } from "../../prisma";

/** An INSERT of a toilet (`public.toilets`): it was added. */
export const auditToiletInsert = Prisma.sql`(
  rv.op = 'INSERT' AND rv.table_schema = 'public' AND rv.table_name = 'toilets'
)`;

/** An UPDATE of a toilet (`public.toilets`). */
export const auditToiletUpdate = Prisma.sql`(
  rv.op = 'UPDATE' AND rv.table_schema = 'public' AND rv.table_name = 'toilets'
)`;

/** Took the toilet off the map: `active` true to false. */
export const auditRemoval = Prisma.sql`(
  rv.old_record ->> 'active' = 'true' AND rv.record ->> 'active' = 'false'
)`;

/**
 * Put the toilet back on the map: `active` to true from anything else (false or unknown),
 * as a restore accepts.
 */
export const auditRestore = Prisma.sql`(
  rv.old_record ->> 'active' IS DISTINCT FROM 'true' AND rv.record ->> 'active' = 'true'
)`;

/** Changed the location of a toilet that had one. Placing a toilet that had none is not a move. */
export const auditMove = Prisma.sql`(
  jsonb_typeof(rv.old_record -> 'location') = 'object'
  AND rv.record -> 'location' IS DISTINCT FROM rv.old_record -> 'location'
)`;

/**
 * An edit, for an UPDATE: it changed `updated_at` (a "still here" confirmation and the erase
 * runbook leave it alone) without changing `active`, so neither a removal nor a restore is one.
 */
export const auditEdit = Prisma.sql`(
  NOT (rv.old_record ->> 'active' IS DISTINCT FROM rv.record ->> 'active')
  AND rv.record ->> 'updated_at' IS DISTINCT FROM rv.old_record ->> 'updated_at'
)`;

/** A confirmation, for an UPDATE: it set a new `verified_at`. */
export const auditConfirmation = Prisma.sql`(
  rv.record ->> 'verified_at' IS NOT NULL
  AND rv.record ->> 'verified_at' IS DISTINCT FROM rv.old_record ->> 'verified_at'
)`;
