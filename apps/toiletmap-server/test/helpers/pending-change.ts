import type { pending_change } from "../../src/generated/prisma/client";
import { type PendingChange, readPendingChange } from "../../src/services/pending-change/payloads";

/**
 * A queued change as the review queue and approval get it: a `pending_change` row (an anonymous
 * edit unless `fields` say otherwise), read by the one reader. `payload` takes any value, as the
 * JSON column can hold one.
 */
export const pendingChange = (
  fields: Partial<Omit<pending_change, "payload">> & { payload?: unknown } = {},
): PendingChange =>
  readPendingChange({
    id: "00000000-0000-4000-8000-000000000001",
    type: "update",
    loo_id: "a".repeat(24),
    ip: null,
    submitted_at: new Date("2026-12-07T09:00:00.000Z"),
    status: "pending",
    reviewed_by: null,
    reviewed_at: null,
    base_updated_at: null,
    submitted_by: null,
    submitter_sub: null,
    ...fields,
    payload: ("payload" in fields ? fields.payload : {}) as pending_change["payload"],
  });
