import { PrismaPg } from "@prisma/adapter-pg";
import type { PrismaClient as PrismaClientType } from "./generated/prisma/client";
// The `Prisma` namespace (Prisma.sql, Prisma.join, the input types), from the
// Workers client in every environment: the Node client used in tests accepts
// its values too.
import { Prisma } from "./generated/prisma/client";
import type { Env } from "./types";

export { Prisma };

// Vitest runs on Node: there, use the Node client (the `client_sidecar` generator in
// prisma/schema.prisma). The worker uses the `runtime = "cloudflare"` client.
const isTestEnv = process.env.NODE_ENV === "test" || process.env.VITEST === "true";
const clientModule = isTestEnv
  ? await import("../test/integration/generated/client/client")
  : await import("./generated/prisma/client");

const { PrismaClient } = clientModule as {
  PrismaClient: typeof PrismaClientType;
};

/**
 * How long, in ms, an idle connection stays open in Node tests. With node-postgres's default
 * (10 s), every request's client keeps its connection that long, and a spec file makes more
 * requests than CI's database has connection slots. Workers closes a request's sockets itself,
 * so production keeps the default. Never 0: node-postgres reads 0 as "never close".
 */
export const TEST_IDLE_TIMEOUT_MS = 100;

/** The `PrismaPg` options: the connection string, plus {@link TEST_IDLE_TIMEOUT_MS} in tests. */
export const adapterOptions = (databaseUrl: string, testEnv: boolean) =>
  testEnv
    ? { connectionString: databaseUrl, idleTimeoutMillis: TEST_IDLE_TIMEOUT_MS }
    : { connectionString: databaseUrl };

/**
 * Create a Prisma client with connection pooling. Each invocation returns a
 * fresh client so Cloudflare Workers do not keep open TCP connections when an
 * isolate is suspended.
 */
export const createPrismaClient = (databaseUrl: string): PrismaClientType => {
  const adapter = new PrismaPg(adapterOptions(databaseUrl, isTestEnv));

  const prisma = new PrismaClient({
    adapter,
    log: isTestEnv ? [] : ["info"], // Reduce log noise in tests
  });

  return prisma;
};

/**
 * The database connection string: the HYPERDRIVE binding, else
 * TEST_HYPERDRIVE (tests, and local dev if the binding fails). `undefined`
 * when neither is set; each caller decides what that means.
 */
export const getDatabaseUrl = (env: Env): string | undefined =>
  env.HYPERDRIVE?.connectionString ?? env.TEST_HYPERDRIVE?.connectionString;

export type PrismaClientInstance = ReturnType<typeof createPrismaClient>;

export type { areas, toilets } from "./generated/prisma/client";
