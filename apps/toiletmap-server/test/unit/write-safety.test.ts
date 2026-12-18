import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "../../src/prisma";
import {
  __contributorAccessTestUtils,
  CONTRIBUTOR_ACCESS_CACHE_MS,
  getContributorAccess,
  parseContributorAccess,
} from "../../src/services/contributor-access";
import { LooService } from "../../src/services/loo/loo.service";
import {
  DEFAULT_ACCOUNT_DAILY_CAP,
  parseAccountDailyCap,
  writeUnderDailyCap,
} from "../../src/services/loo-write/daily-cap";
import { isMove } from "../../src/services/loo-write/write-guards";
import { dailyCapAlertText, removalAlertText } from "../../src/services/moderation-alert";
import {
  __writeModeTestUtils,
  getWriteMode,
  parseWriteMode,
  WRITE_MODE_CACHE_MS,
} from "../../src/services/write-mode";
import type { RequestUser } from "../../src/types";
import { logger } from "../../src/utils/logger";

const store = (value: string | null) => {
  const get = vi.fn(async () => value);
  return { get, binding: { get } as unknown as KVNamespace };
};

describe("parseWriteMode", () => {
  it.each([
    [null, "open"],
    [undefined, "open"],
    ["", "open"],
    ["  ", "open"],
    ["open", "open"],
    ["OPEN", "open"],
    ["queue", "queue"],
    ["read-only", "read-only"],
    ["readonly", "read-only"],
    ["read_only", "read-only"],
    [" Read-Only\n", "read-only"],
  ])("%j is %s", (value, mode) => {
    expect(parseWriteMode(value)).toBe(mode);
  });

  it("fails closed to read-only on an unknown value", () => {
    expect(parseWriteMode("lockdown")).toBe("read-only");
    expect(parseWriteMode("opne")).toBe("read-only");
  });
});

describe("getWriteMode", () => {
  beforeEach(() => __writeModeTestUtils.reset());

  it("is open without a SETTINGS binding", async () => {
    expect(await getWriteMode({})).toBe("open");
  });

  it(`caches the value per binding for ${WRITE_MODE_CACHE_MS / 1000}s`, async () => {
    const { get, binding } = store("queue");
    let now = 1_000_000;
    expect(await getWriteMode({ SETTINGS: binding }, () => now)).toBe("queue");
    now += WRITE_MODE_CACHE_MS - 1;
    expect(await getWriteMode({ SETTINGS: binding }, () => now)).toBe("queue");
    expect(get).toHaveBeenCalledTimes(1);
    now += 1;
    await getWriteMode({ SETTINGS: binding }, () => now);
    expect(get).toHaveBeenCalledTimes(2);
    expect(get).toHaveBeenCalledWith("write_mode");
  });

  it("reads a different binding afresh", async () => {
    expect(await getWriteMode({ SETTINGS: store("queue").binding })).toBe("queue");
    expect(await getWriteMode({ SETTINGS: store("read-only").binding })).toBe("read-only");
  });

  it("keeps the last value when KV fails, and is open with none", async () => {
    const get = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce("read-only");
    get.mockRejectedValue(new Error("KV down"));
    const binding = { get } as unknown as KVNamespace;
    let now = 0;
    expect(await getWriteMode({ SETTINGS: binding }, () => now)).toBe("read-only");
    now += WRITE_MODE_CACHE_MS;
    expect(await getWriteMode({ SETTINGS: binding }, () => now)).toBe("read-only");

    __writeModeTestUtils.reset();
    expect(await getWriteMode({ SETTINGS: binding }, () => now)).toBe("open");
  });
});

describe("parseContributorAccess", () => {
  it.each([
    [null, "account"],
    [undefined, "account"],
    ["", "account"],
    ["  ", "account"],
    ["account", "account"],
    [" Account\n", "account"],
    ["anonymous", "anonymous"],
    ["ANONYMOUS", "anonymous"],
  ])("%j is %s", (value, access) => {
    expect(parseContributorAccess(value)).toBe(access);
  });

  it("fails closed to account on an unknown value, and logs it", () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      expect(parseContributorAccess("anon")).toBe("account");
      expect(parseContributorAccess("open")).toBe("account");
      expect(error).toHaveBeenCalledWith(
        "Unrecognised contributor_access in SETTINGS; treating it as account",
        { value: "anon" },
      );
    } finally {
      error.mockRestore();
    }
  });
});

describe("getContributorAccess", () => {
  beforeEach(() => __contributorAccessTestUtils.reset());

  it("is account without a SETTINGS binding", async () => {
    expect(await getContributorAccess({})).toBe("account");
  });

  it("is account without the key", async () => {
    const { get, binding } = store(null);
    expect(await getContributorAccess({ SETTINGS: binding })).toBe("account");
    expect(get).toHaveBeenCalledWith("contributor_access");
  });

  it(`caches the value per binding for ${CONTRIBUTOR_ACCESS_CACHE_MS / 1000}s`, async () => {
    const { get, binding } = store("anonymous");
    let now = 1_000_000;
    expect(await getContributorAccess({ SETTINGS: binding }, () => now)).toBe("anonymous");
    now += CONTRIBUTOR_ACCESS_CACHE_MS - 1;
    expect(await getContributorAccess({ SETTINGS: binding }, () => now)).toBe("anonymous");
    expect(get).toHaveBeenCalledTimes(1);
    now += 1;
    await getContributorAccess({ SETTINGS: binding }, () => now);
    expect(get).toHaveBeenCalledTimes(2);
  });

  it("is account when KV fails, even after reading anonymous, and logs it", async () => {
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    try {
      const get = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce("anonymous");
      get.mockRejectedValue(new Error("KV down"));
      const binding = { get } as unknown as KVNamespace;
      let now = 0;
      expect(await getContributorAccess({ SETTINGS: binding }, () => now)).toBe("anonymous");
      now += CONTRIBUTOR_ACCESS_CACHE_MS;
      expect(await getContributorAccess({ SETTINGS: binding }, () => now)).toBe("account");
      expect(error).toHaveBeenCalledWith(
        "Could not read contributor_access from SETTINGS; treating it as account",
        expect.anything(),
      );
    } finally {
      error.mockRestore();
    }
  });
});

describe("parseAccountDailyCap", () => {
  it.each([
    [undefined, DEFAULT_ACCOUNT_DAILY_CAP],
    ["", DEFAULT_ACCOUNT_DAILY_CAP],
    ["ten", DEFAULT_ACCOUNT_DAILY_CAP],
    ["-1", DEFAULT_ACCOUNT_DAILY_CAP],
    ["2.5", DEFAULT_ACCOUNT_DAILY_CAP],
    ["0", 0],
    [" 25 ", 25],
  ])("%j gives %i", (value, cap) => {
    expect(parseAccountDailyCap(value)).toBe(cap);
  });

  it("defaults to 10", () => {
    expect(DEFAULT_ACCOUNT_DAILY_CAP).toBe(100);
  });
});

describe("isMove", () => {
  const here = { lat: 51.5, lng: -0.12 };
  it("is any change of an existing location", () => {
    expect(isMove(here, { lat: 51.50001, lng: -0.12 })).toBe(true);
    expect(isMove(here, { ...here })).toBe(false);
  });
  it("is not placing a toilet that had no location, or leaving it unchanged", () => {
    expect(isMove(null, here)).toBe(false);
    expect(isMove(here, undefined)).toBe(false);
  });
});

describe("alert texts", () => {
  const origin = "https://api.example";
  const id = "0123456789abcdef01234567";
  it("removal alert: a count and a link", () => {
    expect(removalAlertText(1, origin, id)).toBe(
      `*1 toilet was removed from the map in the last 24 hours.* <${origin}/admin/loos/${id}|See it>`,
    );
    expect(removalAlertText(3, origin, id)).toBe(
      `*3 toilets were removed from the map in the last 24 hours.* <${origin}/admin/loos/${id}|See the latest>`,
    );
  });
  it("daily-cap alert: the cap and links to the toilet and the queue", () => {
    expect(dailyCapAlertText(10, origin, id)).toBe(
      `*An account reached its daily limit of 10 removals, restores and moves.* Its change to <${origin}/admin/loos/${id}|this toilet> was queued. <${origin}/admin/pending|Review the queue>`,
    );
  });
});

describe("writeUnderDailyCap", () => {
  const user = { sub: "auth0|capped" } as RequestUser;

  /** A caller whose LooService is over a fake Prisma whose transaction runs `tx` as given. */
  const callerWith = (tx: Record<string, unknown>, env: Record<string, string> = {}) => {
    const prisma = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
    return { user, env, looService: new LooService(prisma as never) };
  };

  it("queues the change, without writing, when the count cannot be read", async () => {
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(() => Promise.reject(new Error("connection reset"))),
    };
    const write = vi.fn(async () => "written");
    expect(await writeUnderDailyCap(callerWith(tx), false, write)).toEqual({
      overCap: true,
      cap: DEFAULT_ACCOUNT_DAILY_CAP,
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("logs a failed count by the database error's name and code, never the sub it quotes", async () => {
    const failure = new Prisma.PrismaClientKnownRequestError(
      `Query failed for contributor ${user.sub}`,
      { code: "P1001", clientVersion: "test" },
    );
    const tx = {
      $executeRaw: vi.fn(async () => 1),
      $queryRaw: vi.fn(() => Promise.reject(failure)),
    };
    const error = vi.spyOn(logger, "error").mockImplementation(() => undefined);
    expect(await writeUnderDailyCap(callerWith(tx), false, vi.fn())).toEqual({
      overCap: true,
      cap: DEFAULT_ACCOUNT_DAILY_CAP,
    });
    expect(error).toHaveBeenCalledWith(
      "Could not count the account's recent removals and moves; queueing",
      { error: { name: "PrismaClientKnownRequestError", code: "P1001" } },
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain(user.sub);
    error.mockRestore();
  });

  it("queues the change when the lock cannot be taken", async () => {
    const tx = {
      $executeRaw: vi.fn(() => Promise.reject(new Error("lock timeout"))),
      $queryRaw: vi.fn(async () => [{ count: 0 }]),
    };
    const write = vi.fn(async () => "written");
    expect(await writeUnderDailyCap(callerWith(tx), false, write)).toEqual({
      overCap: true,
      cap: DEFAULT_ACCOUNT_DAILY_CAP,
    });
    expect(write).not.toHaveBeenCalled();
  });

  it("locks, counts and writes in the same transaction while under the cap", async () => {
    const tx = { $executeRaw: vi.fn(async () => 1), $queryRaw: vi.fn(async () => [{ count: 1 }]) };
    const write = vi.fn(async (t: unknown) => (t === tx ? "written in tx" : "wrong tx"));
    expect(
      await writeUnderDailyCap(callerWith(tx, { ACCOUNT_DAILY_CAP: "2" }), false, write),
    ).toEqual({ overCap: false, result: "written in tx" });
    expect(tx.$executeRaw).toHaveBeenCalledBefore(tx.$queryRaw);
  });

  it("does not write at the cap", async () => {
    const tx = { $executeRaw: vi.fn(async () => 1), $queryRaw: vi.fn(async () => [{ count: 2 }]) };
    const write = vi.fn(async () => "written");
    expect(
      await writeUnderDailyCap(callerWith(tx, { ACCOUNT_DAILY_CAP: "2" }), false, write),
    ).toEqual({ overCap: true, cap: 2 });
    expect(write).not.toHaveBeenCalled();
  });

  it("runs a confirmed admin's write on its own, without locking or counting", async () => {
    const tx = { $executeRaw: vi.fn(async () => 1), $queryRaw: vi.fn(async () => [{ count: 2 }]) };
    const write = vi.fn(async (t?: unknown) => (t === undefined ? "written" : "in a tx"));
    expect(
      await writeUnderDailyCap(callerWith(tx, { ACCOUNT_DAILY_CAP: "2" }), true, write),
    ).toEqual({ overCap: false, result: "written" });
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.$queryRaw).not.toHaveBeenCalled();
  });

  it("rethrows a failure of the write itself", async () => {
    const tx = { $executeRaw: vi.fn(async () => 1), $queryRaw: vi.fn(async () => [{ count: 0 }]) };
    const write = vi.fn(() => Promise.reject(new Error("write failed")));
    await expect(writeUnderDailyCap(callerWith(tx), false, write)).rejects.toThrow("write failed");
  });
});
