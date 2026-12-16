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
import type { pending_change } from "../../generated/prisma/client";
import {
  baseMutationSchema,
  newLooSchema,
  reportPayloadSchema,
  restorePayloadSchema,
} from "../../routes/loos/schemas";
import type { LooMutationAttributes } from "../loo/types";

/**
 * A queued create or edit: what the mutation schema accepts. Writers store its output (a create
 * without `id`, which has a location: newLooSchema) or a diff of it (an edit, without
 * `baseUpdatedAt`), which it accepts again. A LooMutationAttributes key the schema does not
 * list (`removalCategory`, `duplicateOf`) is ruled out, so storing one does not compile.
 */
type MutationPendingPayload<Schema extends z.ZodType = typeof baseMutationSchema> =
  z.input<Schema> & {
    [K in Exclude<keyof LooMutationAttributes, keyof z.input<Schema>>]?: never;
  };

/** What each change type stores: what its reader below accepts. */
export type PendingPayloads = {
  create: MutationPendingPayload<typeof newLooSchema>;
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
 * fail the foreign key anyway) and can be rejected by hand. So is a create queued without a
 * location, before POST required one: approving it would add a toilet nobody can find.
 */
const legacyActive = { active: z.boolean().nullable().optional() };
const storedMutationSchema = baseMutationSchema.extend(legacyActive);
const storedCreateSchema = newLooSchema.extend(legacyActive);

/** Where and how a stored payload failed: never its values, unknown key names or Zod's message. */
export type PayloadIssue = { path: string; code: string };

type ReadPayload<T> = { ok: true; fields: T } | { ok: false; issues: PayloadIssue[] };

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

/** Stored fields read with `schema`. A legacy `active: null` is dropped. */
const readMutation = (
  schema: typeof storedMutationSchema | typeof storedCreateSchema,
  payload: unknown,
): ReadPayload<LooMutationAttributes> => {
  const result = read(schema.safeParse(payload));
  if (!result.ok) return result;
  const { active, ...fields } = result.fields;
  return {
    ok: true,
    fields: active === null || active === undefined ? fields : { ...fields, active },
  };
};

/**
 * A queued change's payload, read by the schema for its type: its fields, or where it failed.
 * A create the create schema refuses also carries the name it was sent with when the edit schema
 * reads it (one queued before a location was required), so the queue can still name it.
 */
export type PendingChangeRead =
  | ({ type: "create" } & (
      | { ok: true; fields: LooMutationAttributes }
      | { ok: false; issues: PayloadIssue[]; name: string | null }
    ))
  | ({ type: "update" } & ReadPayload<LooMutationAttributes>)
  | ({ type: "remove" } & ReadPayload<RemovePendingPayload>)
  | ({ type: "restore" } & ReadPayload<RestorePendingPayload>);

/** A `pending_change` row with its payload read once. `payload` is still the stored value. */
export type PendingChange = Omit<pending_change, "type"> & PendingChangeRead;

/** A stored payload read by the schema for its type (readPendingChange reads a whole row). */
export const readPayload = (type: string, payload: unknown): PendingChangeRead => {
  switch (type) {
    case "create": {
      const create = readMutation(storedCreateSchema, payload);
      if (create.ok) return { type, ...create };
      const edit = readMutation(storedMutationSchema, payload);
      return { type, ...create, name: (edit.ok && edit.fields.name) || null };
    }
    case "update":
      return { type, ...readMutation(storedMutationSchema, payload) };
    case "remove":
      return { type, ...read(reportPayloadSchema.safeParse(payload)) };
    case "restore":
      return { type, ...read(restorePayloadSchema.safeParse(payload)) };
    default:
      // The column's CHECK constraint allows only the four types above.
      throw new Error("Unknown pending change type");
  }
};

/** Reads a stored change: with readPayload, the one place a `pending_change.payload` is parsed. */
export const readPendingChange = (row: pending_change): PendingChange => ({
  ...row,
  ...readPayload(row.type, row.payload),
});
