/**
 * What a queued change stores in `pending_change.payload`, by type, and how it is read back.
 * Writers (src/services/loo-write/write-pipeline.ts, through PendingChangeService.queue) are
 * typed from these schemas, so a writer cannot store what the reader would refuse. Unit tests:
 * test/unit/pending-payloads.test.ts.
 *
 * Stored payloads are read with the CURRENT schemas. A row can wait in the queue across
 * deploys, so a change the current schema refuses is unreadable: it cannot be approved and
 * stays in the queue until a moderator rejects it or the reader is fixed. Only where a payload
 * failed is reported (path and Zod code), never what it holds.
 */
import { z } from "zod";
import {
  baseMutationSchema,
  reportPayloadSchema,
  restorePayloadSchema,
} from "../../routes/loos/schemas";
import type { LooMutationAttributes } from "../loo/types";

/**
 * A queued create or edit: what the mutation schema accepts. Writers store its output (a create
 * without `id`) or a diff of it (an edit, without `baseUpdatedAt`), which it accepts again. A
 * LooMutationAttributes key the schema does not list (`removalCategory`, `duplicateOf`) is
 * ruled out, so storing one does not compile.
 */
type MutationPendingPayload = z.input<typeof baseMutationSchema> & {
  [K in Exclude<keyof LooMutationAttributes, keyof z.input<typeof baseMutationSchema>>]?: never;
};

/** What each change type stores: what its reader below accepts. */
export type PendingPayloads = {
  create: MutationPendingPayload;
  update: MutationPendingPayload;
  remove: z.input<typeof reportPayloadSchema>;
  restore: z.input<typeof restorePayloadSchema>;
};

type RemovePendingPayload = z.output<typeof reportPayloadSchema>;
type RestorePendingPayload = z.output<typeof restorePayloadSchema>;

/**
 * How a stored create or edit is read. Strict, like the schema: no writer stores a key it does
 * not list (see MutationPendingPayload), so an unknown key means the row is not what was sent,
 * and dropping it would approve part of a change.
 *
 * Rows queued under older rules: `active: null` (before `active` became true/false only) is
 * accepted and dropped, as approving it would hide the toilet without a decision. Between
 * 538c6e4 and 2bda7f2 the write schema also took any 24-character `areaId` (no hex check) and a
 * `location` with no range check; such rows are unreadable on purpose (a non-hex area id would
 * fail the foreign key anyway) and can be rejected by hand.
 */
const storedMutationSchema = baseMutationSchema.extend({
  active: z.boolean().nullable().optional(),
});

/** Where and how a stored payload failed: never its values, unknown key names or Zod's message. */
export type PayloadIssue = { path: string; code: string };

export type ReadPayload<T> = { ok: true; fields: T } | { ok: false; issues: PayloadIssue[] };

const read = <T>(
  result: { success: true; data: T } | { success: false; error: z.ZodError },
): ReadPayload<T> =>
  result.success
    ? { ok: true, fields: result.data }
    : {
        ok: false,
        issues: result.error.issues.map(({ path, code }) => ({
          path: path.map(String).join("."),
          code,
        })),
      };

/** A queued create's or edit's fields. A legacy `active: null` is dropped. */
export const parseMutationPayload = (payload: unknown): ReadPayload<LooMutationAttributes> => {
  const result = read(storedMutationSchema.safeParse(payload));
  if (!result.ok) return result;
  const { active, ...fields } = result.fields;
  return {
    ok: true,
    fields: active === null || active === undefined ? fields : { ...fields, active },
  };
};

/** A queued removal's report fields, read with the report schema's rules. */
export const parseRemovePayload = (payload: unknown): ReadPayload<RemovePendingPayload> =>
  read(reportPayloadSchema.safeParse(payload));

/** A queued restore's note. */
export const parseRestorePayload = (payload: unknown): ReadPayload<RestorePendingPayload> =>
  read(restorePayloadSchema.safeParse(payload));

/** Where a stored change of any type fails to read, or null when it reads. */
export const pendingPayloadIssues = (change: {
  type: keyof PendingPayloads;
  payload: unknown;
}): PayloadIssue[] | null => {
  const result =
    change.type === "remove"
      ? parseRemovePayload(change.payload)
      : change.type === "restore"
        ? parseRestorePayload(change.payload)
        : parseMutationPayload(change.payload);
  return result.ok ? null : result.issues;
};
