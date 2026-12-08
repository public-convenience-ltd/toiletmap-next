import type { LooDetail } from "../../api/loos";
import { isEditingPaused } from "../../api/writeMode";
import {
  conflictCurrent,
  idOf,
  invalidWrite,
  messageFrom,
  serverErrorMessage,
} from "../../api/writes";
import { isRecord } from "../../lib/guards";
import type { LooFormMode } from "./payload";

/** What the form should do with a response from POST /api/loos or PUT /api/loos/:id. */
export type SaveAction =
  /** 202 `{ queued: true, id }`: the change was queued for moderation (`id` is the pending change). */
  | { kind: "queued"; pendingId?: string }
  /** 200/201 with a record: the change was written; go to the toilet's page. */
  | { kind: "saved"; id: string }
  /** 200 `{ queued: false, unchanged: true }`: the stored record already matched (anonymous PUT). */
  | { kind: "unchanged" }
  /** 409 `{ error: "conflict", current }`: someone else changed the toilet since it was loaded. */
  | { kind: "conflict"; current: LooDetail }
  /** 401: the session expired. */
  | { kind: "auth" }
  /** 404 on edit: the toilet no longer exists. */
  | { kind: "notFound" }
  /** 503 `{ error: "read_only" }`: the server's write kill switch has paused editing. */
  | { kind: "paused" }
  /**
   * Anything else. For a 400, `issues` is the server's raw validation payload, so the form
   * can map it onto its fields; `details` is the same, flattened into readable lines.
   */
  | { kind: "error"; message: string; details?: string[]; issues?: unknown };

/** The id `value` carries, unless it is blank: the form, unlike report and restore, refuses one. */
const nonBlankId = (value: unknown): string | null => {
  const id = idOf(value);
  return id?.trim() ? id : null;
};

export const UNEXPECTED_RESPONSE_MESSAGE =
  "The server sent an unexpected response, so we couldn't confirm your change was saved. Please check the toilet's page before trying again.";

export function interpretSaveResponse(
  status: number,
  body: unknown,
  mode: LooFormMode,
): SaveAction {
  if (status === 202) {
    const pendingId = nonBlankId(body);
    return pendingId ? { kind: "queued", pendingId } : { kind: "queued" };
  }

  if (status >= 200 && status < 300) {
    if (isRecord(body) && body.unchanged === true) return { kind: "unchanged" };
    const id = nonBlankId(body);
    if (id) return { kind: "saved", id };
    return { kind: "error", message: UNEXPECTED_RESPONSE_MESSAGE };
  }

  const current = status === 409 ? conflictCurrent(body) : null;
  if (current && nonBlankId(current)) return { kind: "conflict", current };

  if (status === 401) return { kind: "auth" };

  if (status === 404 && mode === "edit") return { kind: "notFound" };

  if (status === 400) {
    const { message, details, issues } = invalidWrite(body);
    return {
      kind: "error",
      message,
      ...(details.length > 0 ? { details } : {}),
      ...(issues !== undefined ? { issues } : {}),
    };
  }

  if (isEditingPaused(status, body)) return { kind: "paused" };

  if (status >= 500) return { kind: "error", message: serverErrorMessage(status, body) };

  return { kind: "error", message: messageFrom(body, `Error ${status}`) };
}
