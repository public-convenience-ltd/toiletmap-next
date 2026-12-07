import { createPrismaClient, getDatabaseUrl, type PrismaClientInstance } from "../prisma";
import type { Env } from "../types";
import { getEnvironmentName } from "../utils/environment";
import { createLogger } from "../utils/logger";

/**
 * How long the IP address of a queued change is kept after it was sent. It is
 * only there to help moderators spot abuse while the change is fresh.
 *
 * Nothing else expires: feedback, rejected changes and edit history
 * (audit.record_version) are kept, and this step never deletes a row.
 */
export const PENDING_CHANGE_IP_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

/** Clears the IP of every queued change older than the limit, as of `now`. Returns how many. */
export const clearExpiredIps = async (prisma: PrismaClientInstance, now: Date): Promise<number> => {
  const cutoff = new Date(now.getTime() - PENDING_CHANGE_IP_DAYS * DAY_MS);
  const { count } = await prisma.pending_change.updateMany({
    where: { ip: { not: null }, submitted_at: { lt: cutoff } },
    data: { ip: null },
  });
  return count;
};

/**
 * The retention step of the worker's `scheduled()` handler, with its own
 * database client. Logs the count only. Throws on failure, after logging, so
 * the cron run shows as failed; the dataset export runs regardless.
 */
export const runRetention = async (env: Env, now: Date): Promise<number> => {
  const logger = createLogger(getEnvironmentName(env));
  const connectionString = getDatabaseUrl(env);
  try {
    if (!connectionString) {
      throw new Error("No database connection string available for the retention step.");
    }
    const prisma = createPrismaClient(connectionString);
    try {
      const ipsCleared = await clearExpiredIps(prisma, now);
      logger.info("Retention finished", { ipsCleared });
      return ipsCleared;
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    logger.error("Retention failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};
