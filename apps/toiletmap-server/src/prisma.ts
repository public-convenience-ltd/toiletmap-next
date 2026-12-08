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
 * Create a Prisma client with connection pooling. Each invocation returns a
 * fresh client so Cloudflare Workers do not keep open TCP connections when an
 * isolate is suspended.
 */
export const createPrismaClient = (databaseUrl: string): PrismaClientType => {
  const adapter = new PrismaPg({ connectionString: databaseUrl });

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
