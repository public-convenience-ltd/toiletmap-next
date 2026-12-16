import type { LooDetail } from "../../api/loos";
import {
  readWriteResponse,
  UNEXPECTED_RESPONSE,
  unexpectedStatus,
  type WriteOutcome,
} from "../../api/writes";
import type { LooFormMode } from "./payload";

/**
 * What the form should do with a response from POST /api/loos or PUT /api/loos/:id: the
 * shared reading of a write, with the form's own rules for a save, a conflict and a 404.
 */
export type SaveAction =
  | Exclude<WriteOutcome, { kind: "applied" | "conflict" }>
  /** 200/201 with a record: the change was written; go to the toilet's page. */
  | { kind: "saved"; id: string }
  /** 409 `{ error: "conflict", current }`: someone else changed the toilet since it was loaded. */
  | { kind: "conflict"; current: LooDetail };

export function interpretSaveResponse(
  status: number,
  body: unknown,
  mode: LooFormMode,
): SaveAction {
  const outcome = readWriteResponse(status, body);
  switch (outcome.kind) {
    case "applied":
      // Never a redirect to a toilet without an id.
      return outcome.id ? { kind: "saved", id: outcome.id } : UNEXPECTED_RESPONSE;
    case "conflict":
      // Only a conflict that carries the newer toilet can be loaded and kept editing.
      return outcome.code === "conflict" && outcome.current
        ? { kind: "conflict", current: outcome.current }
        : unexpectedStatus(status, body);
    case "notFound":
      // A new toilet has nothing to lose: a 404 there is just an error.
      return mode === "edit" ? outcome : unexpectedStatus(status, body);
    default:
      return outcome;
  }
}
