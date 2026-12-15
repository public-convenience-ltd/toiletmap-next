/**
 * Toilet details saved on this device, so a toilet opened before still opens with no
 * connection. Kept in IndexedDB as ONE record under {@link SAVED_LOO_DETAILS_KEY}:
 * `{schemaVersion, entries: {[id]: {loo, etag, savedAt}}}`, written through idb-keyval
 * `update()` so two tabs saving at once cannot lose each other's entries.
 *
 * Only `GET /api/loos/:id` responses are saved, and that response is the same public record
 * for every caller, signed in or not. Everything here is best effort: a failure (no
 * IndexedDB, a full or blocked store) is logged and otherwise ignored.
 */
import { del, get, update } from "idb-keyval";
import { SAVED_LOO_DETAILS_KEY } from "./constants";
import type { LooDetail } from "./loos";

/** The most toilets whose details are kept on the device; the least recently saved go first. */
export const SAVED_LOO_DETAILS_LIMIT = 200;

const SCHEMA_VERSION = 1;

export interface SavedLooDetail {
  loo: LooDetail;
  etag: string | null;
  /** Epoch ms when the server last sent or confirmed this copy. */
  savedAt: number;
}

interface SavedDetailsRecord {
  schemaVersion: typeof SCHEMA_VERSION;
  entries: Record<string, SavedLooDetail>;
}

const isSavedDetail = (id: string, value: unknown): value is SavedLooDetail => {
  if (!value || typeof value !== "object") return false;
  const entry = value as Partial<SavedLooDetail>;
  return (
    !!entry.loo &&
    typeof entry.loo === "object" &&
    entry.loo.id === id &&
    typeof entry.savedAt === "number" &&
    Number.isFinite(entry.savedAt) &&
    (entry.etag === null || typeof entry.etag === "string")
  );
};

const entriesOf = (value: unknown): Record<string, SavedLooDetail> => {
  if (!value || typeof value !== "object") return {};
  const record = value as Partial<SavedDetailsRecord>;
  if (record.schemaVersion !== SCHEMA_VERSION || !record.entries) return {};
  return record.entries;
};

/**
 * Writes run one after another, so a save and a later delete of the same toilet (a 200, then
 * a 404) land in that order.
 */
let writes: Promise<void> = Promise.resolve();

const queueWrite = (write: () => Promise<void>): Promise<void> => {
  writes = writes.then(write).catch((error) => {
    console.error("Couldn't update the saved toilet details:", error);
  });
  return writes;
};

const editEntries = (edit: (entries: Record<string, SavedLooDetail>) => void) =>
  queueWrite(async () => {
    await update<unknown>(SAVED_LOO_DETAILS_KEY, (current) => {
      const entries = { ...entriesOf(current) };
      edit(entries);
      return { schemaVersion: SCHEMA_VERSION, entries } satisfies SavedDetailsRecord;
    });
  });

/** Saves a toilet's details as the server sent (or confirmed) them, keeping at most the limit. */
export function saveLooDetail(loo: LooDetail, etag: string | null): Promise<void> {
  return editEntries((entries) => {
    entries[loo.id] = { loo, etag, savedAt: Date.now() };
    const ids = Object.keys(entries);
    if (ids.length <= SAVED_LOO_DETAILS_LIMIT) return;
    ids.sort((a, b) => entries[a].savedAt - entries[b].savedAt);
    for (const id of ids.slice(0, ids.length - SAVED_LOO_DETAILS_LIMIT)) delete entries[id];
  });
}

/** Forgets one toilet's saved details (the server says it doesn't exist). */
export function forgetSavedLooDetail(id: string): Promise<void> {
  return editEntries((entries) => {
    delete entries[id];
  });
}

/** The details saved for a toilet, or null (none, or IndexedDB isn't available). */
export async function readSavedLooDetail(id: string): Promise<SavedLooDetail | null> {
  try {
    // A save still queued from this tab counts.
    await writes;
    const entry = entriesOf(await get<unknown>(SAVED_LOO_DETAILS_KEY))[id];
    return isSavedDetail(id, entry) ? entry : null;
  } catch (error) {
    console.error("Couldn't read the saved toilet details:", error);
    return null;
  }
}

/** Removes every saved toilet's details (with the map dataset: see clearMapCache). */
export function clearSavedLooDetails(): Promise<void> {
  return queueWrite(() => del(SAVED_LOO_DETAILS_KEY));
}

/** Test helper: resolves once every save and delete queued so far has finished. */
export function savedLooDetailsWritten(): Promise<void> {
  return writes;
}
