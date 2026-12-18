/**
 * Writes from the browser: the one request the add/edit form, report, restore, verify and
 * feedback send, the one reading of a toilet write's response ({@link readWriteResponse}),
 * and the wording its outcomes share. Requests go to the same-origin `/api/*` proxy, which
 * attaches the session's access token server-side.
 */
import type { LooResponse, QueuedChangeResponse } from "@toiletmap/api-contract";
import { BIG_MOVE_METERS } from "../components/LooForm/LocationPicker/move";
import { isRecord } from "../lib/guards";
import { describeIssues } from "./issues";

export interface WriteOptions {
  method?: "POST" | "PUT";
  /** Sent as JSON. Without one, no body and no `content-type`. */
  body?: unknown;
  /**
   * Send `accept: application/json`. The add/edit form has never sent it (the browser's
   * default `Accept` goes instead); everything else does.
   */
  accept?: boolean;
}

/** Send a write. Rejects when the request can't be made (offline, blocked). */
export function sendWrite(
  path: string,
  { method = "POST", body, accept = true }: WriteOptions = {},
): Promise<Response> {
  return fetch(path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(accept ? { accept: "application/json" } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

/** A response's JSON body, or null when it has none or it isn't JSON. */
export const readJson = (response: Response): Promise<unknown> => response.json().catch(() => null);

/** The server's `message` when it sent a non-blank one, else `fallback`. */
export const messageFrom = (body: unknown, fallback: string): string =>
  isRecord(body) && typeof body.message === "string" && body.message.trim()
    ? body.message
    : fallback;

/**
 * Wording the toilet writes (add, edit, report, restore, verify) share. Each caller adds only
 * what is its own: the link to sign in again, "Your changes are still here".
 */
export const WRITE_MESSAGES = {
  /** 429: the server's rate limit. */
  rateLimited: "You've sent a lot of requests in a short time. Please try again later.",
  /** A 401, or a session that ended since the page loaded. Followed by a "Sign in again" link. */
  signInExpired: "Your sign-in has expired",
  /**
   * A 401 `sign_in_required` for a visitor who was not signed in: contributing needs an account
   * now (the server's `contributor_access`), though the page was loaded when it did not.
   */
  signInRequired: "You need to sign in to do that",
  /**
   * 503 `{ error: "read_only" }`: the server's write kill switch (toiletmap-server
   * `write_mode`, see its docs/runbooks/kill-switch.md), passed through by the proxy.
   */
  pausedTitle: "Editing is paused",
  paused:
    "Changes to the Toilet Map are switched off for a short while. Nothing was saved; please try again later.",
  /** A 2xx without the toilet the write should have returned. */
  unexpectedResponse:
    "The server sent an unexpected response, so we couldn't confirm your change was saved. Please check the toilet's page before trying again.",
} as const;

/** Why the server queued a write from someone who could otherwise write directly (a 202's `reason`). */
export type QueuedReason = NonNullable<QueuedChangeResponse["reason"]>;

/**
 * What a queued write was, for {@link queuedExplanation}: what happens if a moderator approves
 * it. Never a promise that they will.
 */
type QueuedWrite = "edit" | "add" | "report" | "restore";

const IF_APPROVED: Record<QueuedWrite, string> = {
  edit: "your change will appear on the map if a moderator approves it",
  add: "the new toilet will appear on the map if a moderator approves it",
  report: "the toilet will come off the map if a moderator approves your report",
  restore: "the toilet will go back on the map if a moderator approves your request",
};

/** Why a moderator checks it, by the 202's `reason`. */
const QUEUED_BECAUSE: Record<QueuedReason, (ifApproved: string) => string> = {
  large_move: (ifApproved) =>
    `Because the toilet moved more than ${BIG_MOVE_METERS} m, ${ifApproved}.`,
  daily_cap: (ifApproved) =>
    `You've removed, restored or moved a lot of toilets recently, so ${ifApproved}.`,
  queue_mode: (ifApproved) =>
    `Moderators are checking every change at the moment, so ${ifApproved}.`,
};

/**
 * Said when a write the visitor was told would go live straight away was queued instead. A 202
 * without a `reason` gives none on purpose (docs/write-safety.md), so neither does this.
 */
export function queuedExplanation(reason: QueuedReason | null, write: QueuedWrite): string {
  const ifApproved = IF_APPROVED[write];
  return reason
    ? QUEUED_BECAUSE[reason](ifApproved)
    : `We couldn't confirm your account just now, so ${ifApproved}.`;
}

/** A 202 body's `reason` when it is one we know, else null. */
const queuedReason = (body: unknown): QueuedReason | null =>
  isRecord(body) && typeof body.reason === "string" && Object.hasOwn(QUEUED_BECAUSE, body.reason)
    ? (body.reason as QueuedReason)
    : null;

type WriteError = { kind: "error"; message: string };

/** What a toilet write's response says happened. Callers add only the cases that are theirs. */
export type WriteOutcome =
  /** 2xx: the change is live. `id` is the body's `id` unless blank; the caller checks it. */
  | { kind: "applied"; id: string | null; body: unknown }
  /**
   * 202: queued for a moderator. `pendingId` is the pending change's id, unless blank; `reason`
   * is why a write that could have gone live was queued, when the server says.
   */
  | { kind: "queued"; pendingId: string | null; reason: QueuedReason | null }
  /** 200 `{ unchanged: true }`: the stored record already matched (an anonymous edit). */
  | { kind: "unchanged" }
  /**
   * 409. `code` is its `error` (`conflict`, `already_removed`, `not_removed`, `removed`), and
   * `current` the newer toilet a `conflict` carries (unless its id is blank).
   */
  | { kind: "conflict"; code: string | null; current: LooResponse | null }
  | { kind: "notFound" }
  /**
   * 401: the session expired, or (`signInRequired`, the body's `error` is `sign_in_required`)
   * the visitor is not signed in and contributing needs an account.
   */
  | { kind: "auth"; signInRequired: boolean }
  | { kind: "rateLimited" }
  /** 503 `read_only`: editing is paused. */
  | { kind: "paused" }
  /**
   * 400: the server's message (or ours), its `issues` flattened into readable lines, and the
   * raw `issues` for a form that maps them onto its fields.
   */
  | { kind: "invalid"; message: string; details: string[]; issues: unknown }
  | WriteError;

/** `value.id` when it is a non-blank string. */
const nonBlankId = (value: unknown): string | null =>
  isRecord(value) && typeof value.id === "string" && value.id.trim() ? value.id : null;

/** Read a toilet write's response. */
export function readWriteResponse(status: number, body: unknown): WriteOutcome {
  if (status === 202) {
    return { kind: "queued", pendingId: nonBlankId(body), reason: queuedReason(body) };
  }
  if (status >= 200 && status < 300) {
    if (isRecord(body) && body.unchanged === true) return { kind: "unchanged" };
    return { kind: "applied", id: nonBlankId(body), body };
  }
  if (status === 409) {
    const code = isRecord(body) && typeof body.error === "string" ? body.error : null;
    const current =
      code === "conflict" && isRecord(body) && nonBlankId(body.current)
        ? (body.current as LooResponse)
        : null;
    return { kind: "conflict", code, current };
  }
  if (status === 401) {
    return { kind: "auth", signInRequired: isRecord(body) && body.error === "sign_in_required" };
  }
  if (status === 404) return { kind: "notFound" };
  if (status === 429) return { kind: "rateLimited" };
  if (status === 400) {
    const issues = isRecord(body) ? body.issues : undefined;
    return {
      kind: "invalid",
      message: messageFrom(body, "Some of the details aren't valid."),
      details: describeIssues(issues),
      issues,
    };
  }
  if (status === 503 && isRecord(body) && body.error === "read_only") return { kind: "paused" };
  return unexpectedStatus(status, body);
}

/** The error for a status the caller has no answer for: the server's message, or ours. */
export const unexpectedStatus = (status: number, body: unknown): WriteError => ({
  kind: "error",
  message: messageFrom(
    body,
    status >= 500
      ? `Something went wrong on our side (error ${status}). Please try again.`
      : `Error ${status}. Please try again.`,
  ),
});

/** A 2xx without the toilet the write should have returned. */
export const UNEXPECTED_RESPONSE: WriteError = {
  kind: "error",
  message: WRITE_MESSAGES.unexpectedResponse,
};
