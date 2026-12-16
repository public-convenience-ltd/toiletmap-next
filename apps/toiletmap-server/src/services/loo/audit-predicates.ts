/**
 * What a row of the audit trail (`audit.record_version`, aliased `rv`) records, as SQL
 * conditions: one definition of a removal, a restore and a move for every count that needs
 * one (the daily cap, the removal alert, the admin Overview and the daily summary).
 */
import { Prisma } from "../../prisma";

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
