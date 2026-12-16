/**
 * The changes this browser queued for a moderator (localStorage), and what became of them.
 *
 * Each entry records whose it is: the account key the page was given (`pendingAccountKey` in
 * src/server/pendingAccount.ts), or null for a signed-out visitor. Only the same visitor sees
 * it, so after switching accounts on a shared browser nobody sees another's notices.
 *
 * The site asks `GET /api/pending-changes/status` (through the same-origin `/api` proxy) about
 * the ids it kept: one still `waiting` stays, one `accepted` is said once ("now on the map")
 * and dropped, and one left out of the answer is dropped without a word. The server leaves a
 * rejected change out exactly as it does an unknown id, and nothing here may say or imply that
 * a change was rejected. A failed request changes nothing.
 */
import type { PendingChangeStatus } from "@toiletmap/api-contract";
import { MAX_PENDING_STATUS_IDS } from "@toiletmap/api-contract/limits";
import { isRecord } from "../lib/guards";

export type PendingKind = "edit" | "remove" | "restore" | "add";

export interface PendingChange {
  kind: PendingKind;
  pendingId: string | null;
  /** ISO time the suggestion was sent. */
  at: string;
}

/** Each toilet's entries are kept under this prefix and its id. */
export const PENDING_KEY_PREFIX = "toiletmap-pending:";
/** A queued new toilet has no id or page yet: its entries are kept under this key. */
export const NEW_TOILET_PENDING_KEY = `${PENDING_KEY_PREFIX}new`;
/** Pending notices are forgotten after 30 days, whatever the server says. */
export const PENDING_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** The "Contributions" link's dot: per account, whether to show it and when the server was last asked. */
export const CONTRIBUTIONS_DOT_KEY_PREFIX = "toiletmap-contributions:";
/** The header asks the server about waiting changes at most this often. */
export const PENDING_STATUS_CHECK_INTERVAL_MS = 10 * 60 * 1000;

const PENDING_KINDS = new Set<PendingKind>(["edit", "remove", "restore", "add"]);

interface StoredEntry {
  kind: PendingKind;
  /** "" when the 202 carried no id: such an entry is never asked about. */
  pendingId: string;
  at: string;
  account: string | null;
  /** The server said it was approved; not yet shown on its toilet. */
  accepted?: true;
}

const storage = (): Storage | null => {
  try {
    const store = typeof localStorage === "undefined" ? null : localStorage;
    return store && typeof store.getItem === "function" ? store : null;
  } catch {
    return null;
  }
};

const keyFor = (looId: string | null) =>
  looId === null ? NEW_TOILET_PENDING_KEY : `${PENDING_KEY_PREFIX}${looId}`;

/** A stored entry, or null for one malformed, without an account or expired. */
const readEntry = (value: unknown, now: Date): StoredEntry | null => {
  if (!isRecord(value)) return null;
  const at = typeof value.at === "string" ? Date.parse(value.at) : Number.NaN;
  if (
    !PENDING_KINDS.has(value.kind as PendingKind) ||
    !Number.isFinite(at) ||
    now.getTime() - at >= PENDING_TTL_MS ||
    // Written before entries recorded their account: nobody can tell whose it is.
    !(value.account === null || typeof value.account === "string")
  ) {
    return null;
  }
  return {
    kind: value.kind as PendingKind,
    pendingId: typeof value.pendingId === "string" ? value.pendingId : "",
    at: value.at as string,
    account: value.account,
    ...(value.accepted === true ? { accepted: true as const } : {}),
  };
};

const writeEntries = (store: Storage, key: string, entries: StoredEntry[]) => {
  try {
    if (entries.length === 0) store.removeItem(key);
    else store.setItem(key, JSON.stringify(entries));
  } catch {
    // Storage full or blocked: the notice is a nicety.
  }
};

/**
 * Every account's live entries under `key`. An entry in the old single shape reads as a list
 * of one; malformed, unowned and expired entries are removed from storage as they are read.
 */
const readEntries = (store: Storage, key: string, now: Date): StoredEntry[] => {
  let raw: string | null;
  try {
    raw = store.getItem(key);
  } catch {
    return [];
  }
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    value = null;
  }
  const list = Array.isArray(value) ? value : [value];
  const entries = list.flatMap((item) => readEntry(item, now) ?? []);
  if (entries.length !== list.length || !Array.isArray(value)) writeEntries(store, key, entries);
  return entries;
};

/**
 * Records that `account` (null: signed out) queued a change to `looId` (null: a new toilet) in
 * this browser, after a 202. Kept beside any earlier ones. Best effort. A signed-out visitor's
 * new toilet is not kept: only the signed-in header's dot ever reads that key.
 */
export function rememberPendingChange(
  looId: string | null,
  kind: PendingKind,
  pendingId: string | null,
  account: string | null,
  now: Date = new Date(),
): void {
  const store = storage();
  if (!store || (looId === null && account === null)) return;
  const key = keyFor(looId);
  const entry: StoredEntry = { kind, pendingId: pendingId ?? "", at: now.toISOString(), account };
  writeEntries(store, key, [...readEntries(store, key, now), entry]);
}

const toChange = ({ kind, pendingId, at }: StoredEntry): PendingChange => ({
  kind,
  pendingId: pendingId || null,
  at,
});

/**
 * `account`'s changes to `looId` still waiting for a moderator, as far as this browser knows,
 * oldest first. Someone else's are left in place, to expire.
 */
export function readPendingChanges(
  looId: string,
  account: string | null,
  now: Date = new Date(),
): PendingChange[] {
  const store = storage();
  if (!store) return [];
  return readEntries(store, keyFor(looId), now)
    .filter((entry) => entry.account === account && !entry.accepted)
    .map(toChange);
}

/** Every key this browser keeps queued changes under. */
const allPendingKeys = (store: Storage): string[] => {
  const keys: string[] = [];
  try {
    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (key?.startsWith(PENDING_KEY_PREFIX)) keys.push(key);
    }
  } catch {
    return [];
  }
  return keys;
};

/** The ids of `account`'s entries not yet known to be accepted, oldest first. */
const idsToAsk = (store: Storage, keys: string[], account: string | null, now: Date) =>
  keys
    .flatMap((key) => readEntries(store, key, now))
    .filter((entry) => entry.account === account && entry.pendingId && !entry.accepted)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    .map((entry) => entry.pendingId);

/**
 * `GET /api/pending-changes/status` for `ids`: each one waiting or accepted, or null when the
 * request failed or the answer was not one this understands (then nothing is changed).
 */
async function fetchPendingStatuses(
  ids: readonly string[],
): Promise<Map<string, PendingChangeStatus> | null> {
  try {
    const query = ids.map(encodeURIComponent).join(",");
    const response = await fetch(`/api/pending-changes/status?ids=${query}`, {
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.data)) return null;
    const statuses = new Map<string, PendingChangeStatus>();
    for (const item of body.data) {
      if (
        isRecord(item) &&
        typeof item.id === "string" &&
        (item.status === "waiting" || item.status === "accepted")
      ) {
        statuses.set(item.id.toLowerCase(), item.status);
      }
    }
    return statuses;
  } catch {
    return null;
  }
}

/**
 * Asks the server about `account`'s entries under `looIds` (null in the list: the new-toilet
 * key; leave `looIds` out for every key), the oldest {@link MAX_PENDING_STATUS_IDS} at a time,
 * and updates them: waiting ones stay, accepted ones are marked (a new toilet's is dropped: it
 * has no page to say so on), and those left out of the answer are dropped. Returns how many
 * were newly found accepted; for a signed-in account that also sets the "Contributions" dot,
 * unless `markDot` is false. Sends nothing when there is nothing to ask about.
 */
export async function reconcilePendingChanges(
  account: string | null,
  {
    looIds,
    markDot = true,
    now = new Date(),
  }: { looIds?: (string | null)[]; markDot?: boolean; now?: Date } = {},
): Promise<number> {
  const store = storage();
  if (!store) return 0;
  const keys = looIds ? looIds.map(keyFor) : allPendingKeys(store);
  const asked = new Set(
    idsToAsk(store, keys, account, now)
      .map((id) => id.toLowerCase())
      .slice(0, MAX_PENDING_STATUS_IDS),
  );
  if (asked.size === 0) return 0;
  const statuses = await fetchPendingStatuses([...asked]);
  if (!statuses) return 0;

  let accepted = 0;
  for (const key of keys) {
    // Read again: another tab may have added an entry while the request was out.
    const entries = readEntries(store, key, now).flatMap((entry): StoredEntry[] => {
      const id = entry.pendingId.toLowerCase();
      if (entry.account !== account || entry.accepted || !asked.has(id)) return [entry];
      const status = statuses.get(id);
      if (status === "waiting") return [entry];
      if (status === "accepted") {
        accepted++;
        return key === NEW_TOILET_PENDING_KEY ? [] : [{ ...entry, accepted: true }];
      }
      return [];
    });
    writeEntries(store, key, entries);
  }
  if (accepted > 0 && account && markDot) setDot(store, account, { dot: true });
  return accepted;
}

/**
 * Removes `account`'s changes to `looId` the server said were accepted, and returns how many,
 * for the toilet's "now on the map" line: shown once, then gone.
 */
export function takeAcceptedChanges(
  looId: string,
  account: string | null,
  now: Date = new Date(),
): number {
  const store = storage();
  if (!store) return 0;
  const key = keyFor(looId);
  const entries = readEntries(store, key, now);
  const kept = entries.filter((entry) => !(entry.account === account && entry.accepted));
  if (kept.length !== entries.length) writeEntries(store, key, kept);
  return entries.length - kept.length;
}

// ---------------------------------------------------------------------------
// The "Contributions" link's dot (signed in only)
// ---------------------------------------------------------------------------

interface DotState {
  /** A change of this account's was accepted since it last opened /contributions. */
  dot?: boolean;
  /** When the header last asked the server (ISO). */
  checkedAt?: string;
}

const dotKey = (account: string) => `${CONTRIBUTIONS_DOT_KEY_PREFIX}${account}`;

const readDot = (store: Storage, account: string): DotState => {
  try {
    const value: unknown = JSON.parse(store.getItem(dotKey(account)) ?? "null");
    if (!isRecord(value)) return {};
    return {
      dot: value.dot === true,
      checkedAt: typeof value.checkedAt === "string" ? value.checkedAt : undefined,
    };
  } catch {
    return {};
  }
};

const setDot = (store: Storage, account: string, change: DotState) => {
  try {
    store.setItem(dotKey(account), JSON.stringify({ ...readDot(store, account), ...change }));
  } catch {
    // The dot is a nicety.
  }
};

/** Whether the "Contributions" link shows its dot for `account`. */
export function hasContributionsDot(account: string): boolean {
  const store = storage();
  return store ? readDot(store, account).dot === true : false;
}

/**
 * For the header on any page but /contributions: when `account` has changes waiting in this
 * browser and the server was last asked at least {@link PENDING_STATUS_CHECK_INTERVAL_MS} ago,
 * asks again. Resolves to whether the dot shows.
 */
export async function checkContributionsDot(
  account: string,
  now: Date = new Date(),
): Promise<boolean> {
  const store = storage();
  if (!store) return false;
  const { checkedAt } = readDot(store, account);
  const last = checkedAt ? Date.parse(checkedAt) : Number.NaN;
  const due = !(now.getTime() - last < PENDING_STATUS_CHECK_INTERVAL_MS);
  if (due && idsToAsk(store, allPendingKeys(store), account, now).length > 0) {
    // Recorded first, so a failed request also waits the interval.
    setDot(store, account, { checkedAt: now.toISOString() });
    await reconcilePendingChanges(account, { now });
  }
  return hasContributionsDot(account);
}

/**
 * For the header on /contributions, which lists what was accepted: clears the dot, and marks
 * what the server now says was accepted as seen, so it does not bring the dot back. The
 * toilet's own "now on the map" line still shows once.
 */
export async function clearContributionsDot(
  account: string,
  now: Date = new Date(),
): Promise<void> {
  const store = storage();
  if (!store) return;
  setDot(store, account, { dot: false, checkedAt: now.toISOString() });
  await reconcilePendingChanges(account, { markDot: false, now });
}
