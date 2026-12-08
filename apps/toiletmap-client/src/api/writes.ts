/**
 * Writes from the browser: the one request the add/edit form, report, restore, verify and
 * feedback send, and the readings of a write response that the form's interpreter
 * (`components/LooForm/saveResponse.ts`) and `reports.ts` share. Requests go to the
 * same-origin `/api/*` proxy, which attaches the session's access token server-side.
 */
import type { LooResponse } from "@toiletmap/api-contract";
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
 * `value.id` when it is a string, blank included. The only check made on the toilet a write
 * returns, the `current` toilet of a conflict, and a 202's pending change id.
 */
export const idOf = (value: unknown): string | null =>
  isRecord(value) && typeof value.id === "string" ? value.id : null;

/**
 * The `current` toilet of a 409 `{ error: "conflict", current }`, or null. Only its `id` is
 * checked (see {@link idOf}).
 */
export const conflictCurrent = (body: unknown): LooResponse | null =>
  isRecord(body) && body.error === "conflict" && idOf(body.current) !== null
    ? (body.current as LooResponse)
    : null;

/**
 * A 400: the server's message (or ours), its `issues` flattened into readable lines, and the
 * raw `issues` for a form that maps them onto its fields.
 */
export function invalidWrite(body: unknown): {
  message: string;
  details: string[];
  issues: unknown;
} {
  const issues = isRecord(body) ? body.issues : undefined;
  return {
    message: messageFrom(body, "Some of the details aren't valid."),
    details: describeIssues(issues),
    issues,
  };
}

/** A 5xx's message: the server's, or ours. */
export const serverErrorMessage = (status: number, body: unknown): string =>
  messageFrom(body, `Something went wrong on our side (error ${status}). Please try again.`);
