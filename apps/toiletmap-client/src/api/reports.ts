/**
 * Browser helpers for the "report a problem", "restore" and "it's still here"
 * actions (`POST /api/loos/:id/report|restore|verify`), plus the localStorage
 * record of changes this browser suggested that are awaiting moderation.
 *
 * Requests go to the same-origin `/api/*` proxy (which attaches the session's
 * access token server-side).
 *
 * On a 200 from report/restore the change is already live: the map cache is
 * patched and the in-memory detail evicted ({@link applyWriteLocally}).
 */
import type { RemovalCategory } from "@toiletmap/api-contract/limits";
import { isRecord } from "../lib/guards";
import { sessionEndedSinceLoad } from "../utils/siteNav";
import { evictLooDetail, type LooDetail } from "./loos";
import { applyLocalMutation, isCompressedLoo } from "./mapCache";
import { fetchNearbyLoos, type NearbyLoo } from "./nearby";
import {
  messageFrom,
  type QueuedReason,
  readJson,
  readWriteResponse,
  sendWrite,
  UNEXPECTED_RESPONSE,
  unexpectedStatus,
} from "./writes";

/** A report's `reason`: one of the API's `REMOVAL_CATEGORIES`. */
export type ReportReason = RemovalCategory;

/** Short labels for a removal category, as shown on a removed toilet. */
const REMOVAL_CATEGORY_LABELS: Record<ReportReason, string> = {
  permanently_closed: "Permanently closed or demolished",
  does_not_exist: "Doesn't exist",
  not_public: "Not open to the public",
  duplicate: "Duplicate of another toilet",
  other: "Other",
};

/** Label for a stored `removalCategory`, or null for an unknown/missing one. */
export function removalCategoryLabel(category: unknown): string | null {
  if (typeof category !== "string") return null;
  return (REMOVAL_CATEGORY_LABELS as Record<string, string>)[category] ?? null;
}

export interface ReportInput {
  reason: ReportReason;
  details?: string;
  /** Required for `duplicate`: the id of the toilet this one duplicates. */
  duplicateOf?: string;
  /** The `updatedAt` the user saw, so the server can refuse a stale report (409). */
  baseUpdatedAt?: string | null;
  /** The visitor was signed in when the page loaded (see {@link sessionEndedSinceLoad}). */
  signedInAtLoad: boolean;
}

export interface RestoreInput {
  details?: string;
  baseUpdatedAt?: string | null;
  /** The visitor was signed in when the page loaded (see {@link sessionEndedSinceLoad}). */
  signedInAtLoad: boolean;
}

/** Outcome of a report or restore request. */
export type ChangeOutcome =
  /** 200: the change is live. `loo` is the updated toilet. */
  | { kind: "applied"; loo: LooDetail }
  /** 202: queued for a moderator; `reason` as in {@link WriteOutcome}. */
  | { kind: "queued"; pendingId: string | null; reason: QueuedReason | null }
  /** 409 `already_removed` (report) — the toilet is already off the map. */
  | { kind: "alreadyRemoved" }
  /** 409 `not_removed` (restore) — the toilet is already on the map. */
  | { kind: "notRemoved" }
  /** 409 `conflict`: someone changed the toilet since it was loaded. */
  | { kind: "conflict"; current: LooDetail | null }
  | { kind: "notFound" }
  /** 401: the session expired, or it ended since the page loaded and nothing was sent. */
  | { kind: "auth" }
  | { kind: "rateLimited" }
  /** 503 `read_only`: editing is paused by the server's write kill switch. */
  | { kind: "paused" }
  | { kind: "error"; message: string; details?: string[] };

export type VerifyOutcome =
  | { kind: "verified"; verifiedAt: string | null }
  /** 409 `removed`: the toilet is no longer on the map. */
  | { kind: "removed" }
  | { kind: "notFound" }
  | { kind: "rateLimited" }
  /** 503 `read_only`: editing is paused by the server's write kill switch. */
  | { kind: "paused" }
  | { kind: "error"; message: string };

const NETWORK_MESSAGE = "We couldn't reach the server. Check your connection and try again.";

const looPath = (id: string, action: string) => `/api/loos/${encodeURIComponent(id)}/${action}`;

async function post(
  path: string,
  body?: unknown,
): Promise<{ status: number; body: unknown } | null> {
  try {
    const response = await sendWrite(path, { body });
    return { status: response.status, body: await readJson(response) };
  } catch (error) {
    console.error(`Request to ${path} failed:`, error);
    return null;
  }
}

/**
 * Read-your-writes after a write that went live (a save, report or restore): patch the cached
 * map row (IndexedDB, so it survives a full navigation) and mark it with the write's
 * `updatedAt`, so an in-flight delta read before the write can't undo it; and drop the stale
 * in-memory detail. Best effort: the write has succeeded, and the next delta re-delivers it
 * anyway (its cursor overlaps).
 *
 * `body.compressed` is the toilet's new map row, or null when it has left the map. A row that
 * is missing, malformed or another toilet's leaves the map to the next delta, rather than
 * deleting a toilet that is still on it; `removes` (a report) takes it off whatever the body says.
 */
export async function applyWriteLocally(id: string, body: unknown, { removes = false } = {}) {
  evictLooDetail(id);
  const sent = isRecord(body) ? body.compressed : undefined;
  const row = sent === null ? null : isCompressedLoo(sent) && sent[0] === id ? sent : undefined;
  const compressed = removes ? (row ?? null) : row;
  if (compressed === undefined) return;
  const updatedAt = isRecord(body) && typeof body.updatedAt === "string" ? body.updatedAt : null;
  try {
    await applyLocalMutation(id, compressed, updatedAt);
  } catch (error) {
    console.error("Couldn't update the cached map data:", error);
  }
}

const trimmedOrUndefined = (text: string | undefined) => {
  const value = text?.trim();
  return value ? value : undefined;
};

async function sendChange(
  id: string,
  action: "report" | "restore",
  payload: Record<string, unknown>,
  signedInAtLoad: boolean,
): Promise<ChangeOutcome> {
  // Signed in at page load, but the session has ended since: sent now, the change would be
  // refused. Not sent: every caller asks the visitor to sign in again, as for a 401.
  if (sessionEndedSinceLoad(signedInAtLoad)) return { kind: "auth" };
  const result = await post(looPath(id, action), payload);
  if (!result) return { kind: "error", message: NETWORK_MESSAGE };
  const outcome = readWriteResponse(result.status, result.body);
  switch (outcome.kind) {
    case "applied":
      if (outcome.id !== id) return UNEXPECTED_RESPONSE;
      await applyWriteLocally(id, outcome.body, { removes: action === "report" });
      return { kind: "applied", loo: outcome.body as LooDetail };
    case "unchanged":
      // Only an edit that would have been queued answers this: a report or restore never does.
      return UNEXPECTED_RESPONSE;
    case "conflict":
      if (outcome.code === "already_removed") return { kind: "alreadyRemoved" };
      if (outcome.code === "not_removed") return { kind: "notRemoved" };
      if (outcome.code === "conflict") return { kind: "conflict", current: outcome.current };
      return unexpectedStatus(result.status, result.body);
    case "invalid": {
      // The raw `issues` stay out: nothing here maps them onto fields.
      const { message, details } = outcome;
      return { kind: "error", message, ...(details.length > 0 ? { details } : {}) };
    }
    default:
      return outcome;
  }
}

/** `POST /api/loos/:id/report` — remove a toilet from the map (or queue the report). */
export function reportLoo(id: string, input: ReportInput): Promise<ChangeOutcome> {
  const details = trimmedOrUndefined(input.details);
  const payload: Record<string, unknown> = { reason: input.reason };
  if (details) payload.details = details;
  if (input.reason === "duplicate" && input.duplicateOf) payload.duplicateOf = input.duplicateOf;
  if (input.baseUpdatedAt) payload.baseUpdatedAt = input.baseUpdatedAt;
  return sendChange(id, "report", payload, input.signedInAtLoad);
}

/** `POST /api/loos/:id/restore` — put a removed toilet back on the map (or queue the request). */
export function restoreLoo(id: string, input: RestoreInput): Promise<ChangeOutcome> {
  const details = trimmedOrUndefined(input.details);
  const payload: Record<string, unknown> = {};
  if (details) payload.details = details;
  if (input.baseUpdatedAt) payload.baseUpdatedAt = input.baseUpdatedAt;
  return sendChange(id, "restore", payload, input.signedInAtLoad);
}

/**
 * `POST /api/loos/:id/verify` — "Yes, it's still here". Only bumps `verified_at`, which
 * doesn't change the toilet's map row, so the map cache is left alone; the cached detail
 * is evicted so the next open shows the new date.
 */
export async function verifyLoo(id: string): Promise<VerifyOutcome> {
  const result = await post(looPath(id, "verify"));
  if (!result) return { kind: "error", message: NETWORK_MESSAGE };
  const { status, body } = result;
  const outcome = readWriteResponse(status, body);
  switch (outcome.kind) {
    case "applied":
    case "queued":
    case "unchanged": {
      evictLooDetail(id);
      const verifiedAt =
        isRecord(body) && typeof body.verifiedAt === "string" ? body.verifiedAt : null;
      return { kind: "verified", verifiedAt };
    }
    case "conflict":
      return { kind: "removed" };
    case "notFound":
    case "rateLimited":
    case "paused":
      return outcome;
    default:
      return {
        kind: "error",
        message: messageFrom(body, "We couldn't record that just now. Please try again."),
      };
  }
}

// ---------------------------------------------------------------------------
// "You suggested a change" (localStorage)
// ---------------------------------------------------------------------------
//
// Each entry records whose it is: the account key the page was given (`pendingAccountKey` in
// src/server/pendingAccount.ts). Only the same visitor sees it, so after switching accounts on
// a shared browser nobody sees another's notices. An entry whose account is null was stored by
// a signed-out visitor before an account was needed; a signed-out visitor still sees those
// until they expire (`PENDING_TTL_MS`). Changes are now sent only by signed-in visitors.

export type PendingKind = "edit" | "remove" | "restore";

export interface PendingChange {
  kind: PendingKind;
  pendingId: string | null;
  /** ISO time the suggestion was sent. */
  at: string;
}

export const PENDING_KEY_PREFIX = "toiletmap-pending:";
/** Pending notices are forgotten after 30 days. */
export const PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const PENDING_KINDS = new Set<PendingKind>(["edit", "remove", "restore"]);

const storage = (): Storage | null => {
  try {
    const store = typeof localStorage === "undefined" ? null : localStorage;
    return store && typeof store.getItem === "function" ? store : null;
  } catch {
    return null;
  }
};

/**
 * Records that `account` (the page's `pendingAccountKey`) suggested a change to `looId` in this
 * browser (after a 202). Best effort.
 */
export function rememberPendingChange(
  looId: string,
  kind: PendingKind,
  pendingId: string | null,
  account: string | null,
  now: Date = new Date(),
): void {
  // A missing pendingId is stored as ""; readPendingChange turns it back into null.
  const entry = { kind, pendingId: pendingId ?? "", at: now.toISOString(), account };
  try {
    storage()?.setItem(`${PENDING_KEY_PREFIX}${looId}`, JSON.stringify(entry));
  } catch {
    // Storage full or blocked: the notice is a nicety.
  }
}

/**
 * `account`'s pending suggestion for `looId` (null: signed out, which matches only entries
 * stored before an account was needed, until they expire), or null: none, someone else's
 * (left in place, to expire), or malformed, without an account, older than 30 days or sent
 * before the toilet's `updatedAt` (removed: a change written since means it is no longer
 * waiting, whoever's it is).
 */
export function readPendingChange(
  looId: string,
  account: string | null,
  { updatedAt, now = new Date() }: { updatedAt?: string | null; now?: Date } = {},
): PendingChange | null {
  const store = storage();
  if (!store) return null;
  const key = `${PENDING_KEY_PREFIX}${looId}`;
  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = null;
  }
  const record = isRecord(value) ? value : null;
  const at = record && typeof record.at === "string" ? Date.parse(record.at) : Number.NaN;
  // Unknown or unparseable (NaN) clears nothing: NaN > at is false.
  const changedSince = updatedAt ? Date.parse(updatedAt) > at : false;
  if (
    !record ||
    !PENDING_KINDS.has(record.kind as PendingKind) ||
    !Number.isFinite(at) ||
    now.getTime() - at >= PENDING_TTL_MS ||
    changedSince ||
    // Written before entries recorded their account: nobody can tell whose it is.
    !(record.account === null || typeof record.account === "string")
  ) {
    try {
      store.removeItem(key);
    } catch {
      // ignore
    }
    return null;
  }
  if (record.account !== account) return null;
  return {
    kind: record.kind as PendingKind,
    pendingId: typeof record.pendingId === "string" && record.pendingId ? record.pendingId : null,
    at: record.at as string,
  };
}

// ---------------------------------------------------------------------------
// Nearby toilets (duplicate picker)
// ---------------------------------------------------------------------------

/**
 * The choices for "it's a duplicate of": other active toilets within `radius` metres of a
 * point, nearest first. Leaves out inactive toilets and `excludeId` here too, in case the
 * server ignores the query options. Throws on a network or server error.
 */
export async function fetchDuplicateCandidates(
  location: { lat: number; lng: number },
  { radius = 100, excludeId }: { radius?: number; excludeId?: string } = {},
): Promise<NearbyLoo[]> {
  const rows = await fetchNearbyLoos(location, { radius, excludeId });
  return rows
    .filter((row) => row.id !== excludeId && row.active)
    .sort((a, b) => (a.distance || 0) - (b.distance || 0));
}
