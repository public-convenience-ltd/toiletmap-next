/**
 * A Prisma client of the caller's own (src/with-prisma.ts): the connection string
 * `getDatabaseUrl` picks, a new client each call, and a disconnect only from `withPrisma`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import * as prismaModule from "../../src/prisma";
import type { Env } from "../../src/types";
import { prismaClientFor, withPrisma } from "../../src/with-prisma";

const env = (urls: { HYPERDRIVE?: string; TEST_HYPERDRIVE?: string }) =>
  ({
    HYPERDRIVE: urls.HYPERDRIVE ? { connectionString: urls.HYPERDRIVE } : undefined,
    TEST_HYPERDRIVE: urls.TEST_HYPERDRIVE ? { connectionString: urls.TEST_HYPERDRIVE } : undefined,
  }) as unknown as Env;

/** Stands in for `createPrismaClient`: a fresh fake client per call, with a disconnect spy. */
const stubClients = () => {
  const clients: Array<{ $disconnect: ReturnType<typeof vi.fn> }> = [];
  const create = vi.spyOn(prismaModule, "createPrismaClient").mockImplementation(() => {
    const client = { $disconnect: vi.fn().mockResolvedValue(undefined) };
    clients.push(client);
    return client as unknown as prismaModule.PrismaClientInstance;
  });
  return { create, clients };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("prismaClientFor", () => {
  it("connects to HYPERDRIVE, else TEST_HYPERDRIVE, with a new client each call", () => {
    const { create, clients } = stubClients();
    prismaClientFor(env({ HYPERDRIVE: "postgres://h", TEST_HYPERDRIVE: "postgres://t" }), "x");
    prismaClientFor(env({ TEST_HYPERDRIVE: "postgres://t" }), "x");
    expect(create.mock.calls).toEqual([["postgres://h"], ["postgres://t"]]);
    expect(clients).toHaveLength(2);
    expect(clients[0]?.$disconnect).not.toHaveBeenCalled();
  });

  it("throws, naming the caller, when there is no connection string", () => {
    const { create } = stubClients();
    expect(() => prismaClientFor(env({}), "the areas list")).toThrow(
      "No database connection string available for the areas list.",
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe("withPrisma", () => {
  it("returns the result and disconnects", async () => {
    const { clients } = stubClients();
    await expect(withPrisma(env({ HYPERDRIVE: "postgres://h" }), "x", async () => 7)).resolves.toBe(
      7,
    );
    expect(clients[0]?.$disconnect).toHaveBeenCalledOnce();
  });

  it("disconnects when the work fails, and passes the failure on", async () => {
    const { clients } = stubClients();
    const failure = new Error("query failed");
    await expect(
      withPrisma(env({ HYPERDRIVE: "postgres://h" }), "x", () => Promise.reject(failure)),
    ).rejects.toBe(failure);
    expect(clients[0]?.$disconnect).toHaveBeenCalledOnce();
  });

  it("rejects without a client when there is no connection string", async () => {
    const { create } = stubClients();
    await expect(withPrisma(env({}), "the retention step", async () => 1)).rejects.toThrow(
      "No database connection string available for the retention step.",
    );
    expect(create).not.toHaveBeenCalled();
  });
});
