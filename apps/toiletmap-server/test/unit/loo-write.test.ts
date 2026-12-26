/**
 * Branches of the write pipeline and approval (src/services/loo-write) that the HTTP
 * specs do not exercise. Most need a concurrent edit to land mid-request: a PUT whose
 * guarded update keeps losing, and an approval whose write conflicts or finds the toilet
 * gone inside the review transaction. An approved edit without a toilet id only needs a
 * seeded row, but no spec seeds one. Fake services, no database.
 */
import { describe, expect, it, vi } from "vitest";
import type { Prisma, PrismaClientInstance } from "../../src/prisma";
import { type LooMutationBase, LooService } from "../../src/services/loo/loo.service";
import { approveChosenFields, approvePendingChange } from "../../src/services/loo-write/approval";
import {
  contributorRefusal,
  decideWrite,
  updateLoo,
  verifyLoo,
  type WriteRequest,
  writeAccess,
} from "../../src/services/loo-write/write-pipeline";
import type { PendingChange } from "../../src/services/pending-change/payloads";
import type { PendingChangeService } from "../../src/services/pending-change/pending-change.service";
import type { RequestUser } from "../../src/types";
import { pendingChange } from "../helpers/pending-change";

const LOO_ID = "0123456789abcdef01234567";

const base = (updatedAt: string): LooMutationBase =>
  ({
    id: LOO_ID,
    name: "Old name",
    updatedAt,
    active: true,
    location: { lat: 51.5, lng: -0.1 },
    areaId: null,
    removalCategory: null,
    removalReason: null,
    duplicateOf: null,
  }) as unknown as LooMutationBase;

const writeRequest = (looService: Partial<LooService>): WriteRequest => ({
  user: { sub: "auth0|writer", nickname: "writer" } as RequestUser,
  writeMode: "open",
  unverifiedCredentials: undefined,
  env: {} as WriteRequest["env"],
  looService: looService as LooService,
  pendingChangeService: {} as PendingChangeService,
  canWriteDirectly: async () => true,
  isConfirmedAdmin: async () => false,
  queuedWriteLimited: async () => false,
  alerts: { queued: vi.fn(), dailyCap: vi.fn(), removal: vi.fn(), accountChange: vi.fn() },
});

const signedIn = {
  user: { sub: "auth0|writer" } as RequestUser,
  unverifiedCredentials: undefined,
} as const;

describe("contributorRefusal", () => {
  // Every caller with no user is refused; the refusal says why there is none.
  it.each([
    [undefined, "sign_in_required"],
    ["session_ended", "session_expired"],
    ["keys_unavailable", "sign_in_unavailable"],
  ] as const)("no user, credentials %s: %s", (unverifiedCredentials, expected) => {
    expect(contributorRefusal({ user: undefined, unverifiedCredentials })).toBe(expected);
    expect(contributorRefusal({ user: null, unverifiedCredentials })).toBe(expected);
  });

  it("never refuses a signed-in caller", () => {
    expect(contributorRefusal(signedIn)).toBeNull();
  });
});

describe("decideWrite", () => {
  // Every input it reads for a signed-in caller. In queue mode only a confirmed admin writes
  // directly, and the trust rule is not asked; otherwise the trust rule decides, whatever
  // admin status is. (A read-only write never gets here: writeModeGate answers 503 first.)
  it.each([
    [undefined, true, false, { direct: true }],
    [undefined, true, true, { direct: true }],
    [undefined, false, false, { direct: false }],
    [undefined, false, true, { direct: false }],
    ["open", true, false, { direct: true }],
    ["open", true, true, { direct: true }],
    ["open", false, false, { direct: false }],
    ["open", false, true, { direct: false }],
    ["read-only", true, false, { direct: true }],
    ["read-only", true, true, { direct: true }],
    ["read-only", false, false, { direct: false }],
    ["read-only", false, true, { direct: false }],
    ["queue", true, true, { direct: true }],
    ["queue", false, true, { direct: true }],
    ["queue", true, false, { direct: false, reason: "queue_mode" }],
    ["queue", false, false, { direct: false, reason: "queue_mode" }],
  ] as const)(
    "write mode %s, may write directly %s, confirmed admin %s: %j",
    async (writeMode, trusted, admin, expected) => {
      const canWriteDirectly = vi.fn(async () => trusted);

      expect(await decideWrite({ ...signedIn, writeMode, canWriteDirectly }, admin)).toEqual(
        expected,
      );
      expect(canWriteDirectly).toHaveBeenCalledTimes(writeMode === "queue" ? 0 : 1);
    },
  );

  it.each([undefined, "open", "queue"] as const)(
    "refuses a caller who is not signed in first, in write mode %s, asking nothing",
    async (writeMode) => {
      const canWriteDirectly = vi.fn(async () => false);
      const anonymous = { user: undefined, unverifiedCredentials: undefined };
      expect(await decideWrite({ ...anonymous, writeMode, canWriteDirectly }, false)).toEqual({
        direct: false,
        refused: "sign_in_required",
      });
      expect(canWriteDirectly).not.toHaveBeenCalled();
    },
  );
});

describe("writeAccess", () => {
  // decideWrite with the admin check a write makes, plus read-only, where nothing is asked.
  // A large move is direct only for an admin who writes directly, as updateLoo decides it.
  it.each([
    // Signed-in non-admin.
    ["open", true, false, { direct: true, largeMovesDirect: false }],
    // Admin.
    ["open", true, true, { direct: true, largeMovesDirect: true }],
    // Blocked, or block status unknown: the trust rule says no.
    ["open", false, false, { direct: false, largeMovesDirect: false }],
    ["open", false, true, { direct: false, largeMovesDirect: false }],
    // Queue mode: only an admin writes directly, big moves included.
    ["queue", false, true, { direct: true, largeMovesDirect: true }],
    ["queue", true, false, { direct: false, reason: "queue_mode", largeMovesDirect: false }],
    ["read-only", true, true, { direct: false, reason: "read_only", largeMovesDirect: false }],
  ] as const)(
    "write mode %s, may write directly %s, confirmed admin %s: %j",
    async (writeMode, trusted, admin, expected) => {
      const canWriteDirectly = vi.fn(async () => trusted);
      const isConfirmedAdmin = vi.fn(async () => admin);

      expect(
        await writeAccess({ ...signedIn, writeMode, canWriteDirectly, isConfirmedAdmin }),
      ).toEqual(expected);
      expect(isConfirmedAdmin).toHaveBeenCalledTimes(writeMode === "read-only" ? 0 : 1);
    },
  );

  // Not signed in: refused for want of an account. Read-only still answers first.
  it.each([
    ["open", undefined, { reason: "sign_in_required" }],
    ["queue", undefined, { reason: "sign_in_required" }],
    ["open", "session_ended", { reason: "sign_in_required" }],
    ["open", "keys_unavailable", { reason: "sign_in_unavailable" }],
    ["read-only", undefined, { reason: "read_only" }],
  ] as const)(
    "not signed in, write mode %s, credentials %s: %j",
    async (writeMode, unverifiedCredentials, expected) => {
      const answer = await writeAccess({
        user: undefined,
        unverifiedCredentials,
        writeMode,
        canWriteDirectly: async () => false,
        isConfirmedAdmin: async () => false,
      });
      expect(answer).toEqual({ direct: false, ...expected, largeMovesDirect: false });
    },
  );
});

describe("verifyLoo", () => {
  it("lets a caller who is not signed in verify, under the queued-write limit", async () => {
    const looService = {
      verify: vi.fn(async () => ({ status: "verified" as const, verifiedAt: "2026-01-01" })),
    };
    const queuedWriteLimited = vi.fn(async () => false);
    const req = {
      ...writeRequest(looService),
      user: undefined,
      queuedWriteLimited,
    };
    expect(await verifyLoo(req, LOO_ID)).toEqual({ status: "verified", verifiedAt: "2026-01-01" });
    expect(queuedWriteLimited).toHaveBeenCalledTimes(1);
    expect(looService.verify).toHaveBeenCalledWith(LOO_ID, null);
  });

  // A verify has no admin-only rule, so it asks whether the caller is an admin only in
  // queue mode, where that decides whether the queued-write limit applies.
  it.each([
    ["open", 0],
    ["queue", 1],
  ] as const)(
    "in %s mode asks whether the caller is an admin %i times",
    async (writeMode, asks) => {
      const isConfirmedAdmin = vi.fn(async () => true);
      const looService = { verify: vi.fn(async () => ({ status: "not_found" as const })) };
      const req = { ...writeRequest(looService), writeMode, isConfirmedAdmin };

      expect(await verifyLoo(req, LOO_ID)).toEqual({ status: "not_found" });
      expect(isConfirmedAdmin).toHaveBeenCalledTimes(asks);
    },
  );
});

describe("updateLoo (direct)", () => {
  it("gives up after three lost updates with a 409 carrying the toilet as it is now", async () => {
    const now = { ...base("2026-01-02T00:00:00.000Z"), name: "Changed elsewhere" };
    const looService = {
      getMutationBase: vi.fn(async () => base("2026-01-01T00:00:00.000Z")),
      updateExisting: vi.fn(async () => ({ status: "conflict" as const })),
      getById: vi.fn(async () => now),
    };
    const result = await updateLoo(writeRequest(looService), LOO_ID, { name: "New name" });

    expect(result).toEqual({ status: "conflict", current: now });
    expect(looService.updateExisting).toHaveBeenCalledTimes(3);
  });

  it("answers not_found, never a 409 without a toilet, when it went away during the retries", async () => {
    const looService = {
      getMutationBase: vi.fn(async () => base("2026-01-01T00:00:00.000Z")),
      updateExisting: vi.fn(async () => ({ status: "conflict" as const })),
      getById: vi.fn(async () => null),
    };
    for (const admin of [false, true]) {
      const req = { ...writeRequest(looService), isConfirmedAdmin: async () => admin };
      expect(await updateLoo(req, LOO_ID, { name: "New name" })).toEqual({ status: "not_found" });
    }
  });

  it("never creates: an admin's PUT to an unknown id is not_found and writes nothing", async () => {
    const looService = {
      getMutationBase: vi.fn(async () => null),
      updateExisting: vi.fn(),
      create: vi.fn(),
    };
    const req = { ...writeRequest(looService), isConfirmedAdmin: async () => true };
    const body = { name: "New", location: { lat: 51.5, lng: -0.1 } };
    expect(await updateLoo(req, LOO_ID, body)).toEqual({ status: "not_found" });
    expect(looService.updateExisting).not.toHaveBeenCalled();
    expect(looService.create).not.toHaveBeenCalled();
  });

  it("answers not_found to an admin whose versioned PUT loses its toilet mid-write", async () => {
    const loaded = "2026-01-01T00:00:00.000Z";
    const looService = {
      // Found on the first read; gone for the conflict re-read and the next attempt.
      getMutationBase: vi.fn().mockResolvedValueOnce(base(loaded)).mockResolvedValue(null),
      updateExisting: vi.fn(async () => ({ status: "not_found" as const })),
      getById: vi.fn(async () => null),
      create: vi.fn(),
    };
    const req = { ...writeRequest(looService), isConfirmedAdmin: async () => true };
    const result = await updateLoo(req, LOO_ID, {
      name: "New name",
      location: { lat: 51.5, lng: -0.1 },
      baseUpdatedAt: loaded,
    });

    expect(result).toEqual({ status: "not_found" });
    expect(looService.updateExisting).toHaveBeenCalledTimes(1);
    expect(looService.create).not.toHaveBeenCalled();
  });

  it("answers a lost update with the toilet re-read when the caller sent a base version", async () => {
    // The re-read has the same version as the one the caller loaded, so only the re-read
    // branch can answer with it: a later attempt would find nothing stale.
    const loaded = "2026-01-01T00:00:00.000Z";
    const reread = { ...base(loaded), name: "Changed elsewhere" } as LooMutationBase;
    const looService = {
      getMutationBase: vi.fn().mockResolvedValueOnce(base(loaded)).mockResolvedValue(reread),
      updateExisting: vi.fn(async () => ({ status: "conflict" as const })),
      getById: vi.fn(async () => null),
    };
    const result = await updateLoo(writeRequest(looService), LOO_ID, {
      name: "New name",
      baseUpdatedAt: loaded,
    });

    expect(result).toMatchObject({
      status: "conflict",
      current: { name: "Changed elsewhere", updatedAt: loaded },
    });
    expect(result.status === "conflict" && result.current).not.toHaveProperty("areaId");
    expect(looService.updateExisting).toHaveBeenCalledTimes(1);
  });
});

describe("approvePendingChange", () => {
  const row = (fields: Parameters<typeof pendingChange>[0]): PendingChange =>
    pendingChange({ loo_id: LOO_ID, payload: { notes: "Edited" }, ...fields });

  /** A review that claims `change` and runs `apply` on it, as the real one does in its transaction. */
  const reviewing = (change: PendingChange, tx: unknown) =>
    ({
      review: async (
        _id: string,
        _decision: string,
        _by: string,
        apply: (tx: unknown, row: PendingChange) => Promise<{ status: string; detail: unknown }>,
      ) => {
        const outcome = await apply(tx, change);
        return { status: outcome.status, detail: outcome.detail };
      },
    }) as unknown as PendingChangeService;

  const approve = (
    change: PendingChange,
    looService: Partial<LooService>,
    tx: unknown = { $queryRaw: async () => [] },
    reviewedUpdatedAt?: string,
  ) =>
    approvePendingChange(
      { looService: looService as LooService, pendingChangeService: reviewing(change, tx) },
      change.id,
      "auth0|moderator",
      reviewedUpdatedAt,
    );

  it("rejects an edit that has no toilet id", async () => {
    expect(await approve(row({ loo_id: null }), {})).toEqual({
      status: "rejected",
      detail: "loo-missing",
    });
  });

  it("leaves an edit pending when the toilet changes inside the transaction", async () => {
    const looService = {
      getMutationBase: vi.fn(async () => base("2026-01-01T00:00:00.000Z")),
      updateExisting: vi.fn(async () => ({ status: "conflict" as const })),
    };
    expect(await approve(row({}), looService)).toEqual({ status: "conflict" });
  });

  it("rejects an edit whose toilet is gone by the time it is written", async () => {
    const looService = {
      getMutationBase: vi.fn(async () => base("2026-01-01T00:00:00.000Z")),
      updateExisting: vi.fn(async () => ({ status: "not_found" as const })),
    };
    expect(await approve(row({}), looService)).toEqual({
      status: "rejected",
      detail: "loo-missing",
    });
  });

  it("leaves a removal pending when the report conflicts inside the transaction", async () => {
    const current = base("2026-01-01T00:00:00.000Z");
    const looService = {
      getMutationBase: vi.fn(async () => current),
      report: vi.fn(async () => ({ status: "conflict" as const, current })),
    };
    const change = row({ type: "remove", payload: { reason: "not_public" } });
    expect(await approve(change, looService)).toEqual({ status: "conflict" });
  });

  // The real report and restore, over a fake transaction and faked reads and writes.
  const stateChanges = (read: () => LooMutationBase) => {
    const looService = new LooService({} as PrismaClientInstance);
    vi.spyOn(looService, "getMutationBase").mockImplementation(async () => read());
    const write = vi
      .spyOn(looService, "updateExisting")
      .mockResolvedValue({ status: "updated", loo: null });
    return { looService, write };
  };

  it.each([
    ["remove", true, { reason: "not_public" }],
    ["restore", false, {}],
  ] as const)(
    "leaves a %s pending when an edit lands while it waits for the toilet's lock",
    async (type, active, payload) => {
      const reviewed = "2026-01-01T00:00:00.000Z";
      let version = reviewed;
      const tx = {
        $queryRaw: () => {
          version = "2026-01-02T00:00:00.000Z";
          return Promise.resolve([]);
        },
      };
      const { looService, write } = stateChanges(() => ({ ...base(version), active }));

      expect(await approve(row({ type, payload }), looService, tx, reviewed)).toEqual({
        status: "conflict",
      });
      expect(write).not.toHaveBeenCalled();
    },
  );

  it("locks a removal's toilet and its duplicate target, in ascending id order, before reading", async () => {
    const duplicateOf = "0".repeat(24);
    const calls: unknown[] = [];
    const tx = {
      $queryRaw: (sql: Prisma.Sql) => {
        calls.push(sql.values[0]);
        return Promise.resolve([]);
      },
      toilets: { findUnique: async () => ({ active: true }) },
    };
    const { looService } = stateChanges(() => {
      calls.push("read");
      return base("2026-01-01T00:00:00.000Z");
    });
    const change = row({ type: "remove", payload: { reason: "duplicate", duplicateOf } });

    expect(await approve(change, looService, tx)).toEqual({
      status: "approved",
      detail: "approved",
    });
    expect(calls.slice(0, 3)).toEqual([duplicateOf, LOO_ID, "read"]);
  });

  it("leaves a create without a location pending and creates nothing", async () => {
    const looService = { createInTransaction: vi.fn() };
    for (const payload of [{}, { name: "Nowhere" }, { name: "Nowhere", location: null }]) {
      const change = row({ type: "create", loo_id: null, payload });
      expect(await approve(change, looService)).toEqual({ status: "unreadable" });
    }
    expect(looService.createInTransaction).not.toHaveBeenCalled();
  });

  it("rethrows anything else, so the review rolls back and the error surfaces", async () => {
    const looService = {
      getMutationBase: vi.fn(() => Promise.reject(new Error("database unavailable"))),
    };
    await expect(approve(row({}), looService)).rejects.toThrow("database unavailable");
  });
});

describe("approveChosenFields", () => {
  const REVIEWED = "2026-01-01T00:00:00.000Z";

  it("locks the toilet before the first edit reads it, so a no-op first edit still guards the rest", async () => {
    const calls: string[] = [];
    // The transaction: records the lock, and the reads and writes in order.
    const tx = {
      $queryRaw: vi.fn((strings: TemplateStringsArray) => {
        calls.push(strings.join("?").replace(/\s+/g, " ").trim());
        return Promise.resolve([]);
      }),
    };
    const first = pendingChange({
      id: "00000000-0000-4000-8000-000000000001",
      loo_id: LOO_ID,
      payload: { name: "Old name" },
    });
    const second = pendingChange({
      id: "00000000-0000-4000-8000-000000000002",
      loo_id: LOO_ID,
      payload: { notes: "Edited" },
    });
    const pendingChangeService = {
      approveAll: async (
        _ids: string[],
        _by: string,
        apply: (
          tx: unknown,
          row: PendingChange,
        ) => Promise<{ status: "approved"; detail: unknown }>,
      ) => {
        const results = [];
        for (const row of [first, second]) results.push({ id: row.id, ...(await apply(tx, row)) });
        return { status: "reviewed", results };
      },
    } as unknown as PendingChangeService;
    const looService = {
      getMutationBase: vi.fn(() => {
        calls.push("read");
        return Promise.resolve(base(REVIEWED));
      }),
      updateExisting: vi.fn(() => {
        calls.push("write");
        return Promise.resolve({ status: "updated" as const, loo: null });
      }),
    };

    const result = await approveChosenFields(
      { looService: looService as unknown as LooService, pendingChangeService },
      [
        { changeId: first.id, field: "name" },
        { changeId: second.id, field: "notes" },
      ],
      "auth0|moderator",
      REVIEWED,
    );

    expect(result).toEqual({ status: "approved", detail: "approved" });
    // The first edit sets the name the toilet already has: no write, yet the row is locked
    // before anything is read, for the whole transaction.
    expect(calls).toEqual([
      "SELECT id FROM toilets WHERE id = ? FOR UPDATE",
      "read",
      "read",
      "write",
    ]);
  });
});
