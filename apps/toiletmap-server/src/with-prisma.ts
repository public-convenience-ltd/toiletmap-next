/**
 * A Prisma client of the caller's own, for code that does not use the request's services:
 * the `services` middleware that builds them, `/api/areas` (`listAreas` takes a client), and
 * the cron steps. Built on `createPrismaClient` and `getDatabaseUrl` (src/prisma.ts): a new
 * client each call, never cached or pooled here.
 * Kept out of prisma.ts so a test's spy on `createPrismaClient` reaches these callers too.
 */
import { createPrismaClient, getDatabaseUrl, type PrismaClientInstance } from "./prisma";
import type { Env } from "./types";

/**
 * A new client. Throws when there is no connection string; `purpose` names the caller in that
 * error. The caller owns the client: it is not disconnected here.
 */
export const prismaClientFor = (env: Env, purpose: string): PrismaClientInstance => {
  const connectionString = getDatabaseUrl(env);
  if (!connectionString) {
    throw new Error(
      `No database connection string available for ${purpose}. Check the HYPERDRIVE or TEST_HYPERDRIVE binding.`,
    );
  }
  return createPrismaClient(connectionString);
};

/** Runs `run` with a new client ({@link prismaClientFor}) and disconnects it afterwards. */
export const withPrisma = async <T>(
  env: Env,
  purpose: string,
  run: (prisma: PrismaClientInstance) => Promise<T>,
): Promise<T> => {
  const prisma = prismaClientFor(env, purpose);
  try {
    return await run(prisma);
  } finally {
    await prisma.$disconnect();
  }
};
