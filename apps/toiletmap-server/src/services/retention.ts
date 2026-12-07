import { createPrismaClient, type PrismaClientInstance } from "../prisma";
import type { Env } from "../types";
import { getEnvironmentName } from "../utils/environment";
import { createLogger } from "../utils/logger";

/**
 * How long personal data is kept (the privacy policy states the same periods):
 * - the IP address of a queued change: 30 days after it was sent;
 * - a rejected queued change: 180 days after it was rejected;
 * - a feedback message: 12 months after it was sent.
 * Edit history (audit.record_version) is kept.
 */
export const PENDING_CHANGE_IP_DAYS = 30;
export const REJECTED_CHANGE_DAYS = 180;
export const FEEDBACK_MONTHS = 12;

const DAY_MS = 24 * 60 * 60 * 1000;

export type RetentionCounts = {
  ipsCleared: number;
  rejectedChangesDeleted: number;
  feedbackDeleted: number;
};

/** Clears and deletes everything past its retention period, as of `now`. */
export const purgeExpiredData = async (
  prisma: PrismaClientInstance,
  now: Date,
): Promise<RetentionCounts> => {
  const ipCutoff = new Date(now.getTime() - PENDING_CHANGE_IP_DAYS * DAY_MS);
  const rejectedCutoff = new Date(now.getTime() - REJECTED_CHANGE_DAYS * DAY_MS);
  const feedbackCutoff = new Date(now);
  feedbackCutoff.setUTCMonth(feedbackCutoff.getUTCMonth() - FEEDBACK_MONTHS);

  const ips = await prisma.pending_change.updateMany({
    where: { ip: { not: null }, submitted_at: { lt: ipCutoff } },
    data: { ip: null },
  });
  const rejected = await prisma.pending_change.deleteMany({
    where: {
      status: "rejected",
      OR: [
        { reviewed_at: { lt: rejectedCutoff } },
        // Rejected rows always have reviewed_at; fall back to when it was sent.
        { reviewed_at: null, submitted_at: { lt: rejectedCutoff } },
      ],
    },
  });
  const feedback = await prisma.feedback.deleteMany({
    where: { created_at: { lt: feedbackCutoff } },
  });

  return {
    ipsCleared: ips.count,
    rejectedChangesDeleted: rejected.count,
    feedbackDeleted: feedback.count,
  };
};

/**
 * The retention purge as a step of the worker's `scheduled()` handler, with its
 * own database client. Logs the counts only. Throws on failure, after logging,
 * so the cron run shows as failed; the dataset export runs regardless.
 */
export const runRetentionPurge = async (env: Env, now: Date): Promise<RetentionCounts> => {
  const logger = createLogger(getEnvironmentName(env));
  const connectionString =
    env.HYPERDRIVE?.connectionString ?? env.TEST_HYPERDRIVE?.connectionString;
  try {
    if (!connectionString) {
      throw new Error("No database connection string available for the retention purge.");
    }
    const prisma = createPrismaClient(connectionString);
    try {
      const counts = await purgeExpiredData(prisma, now);
      logger.info("Retention purge finished", counts);
      return counts;
    } finally {
      await prisma.$disconnect();
    }
  } catch (error) {
    logger.error("Retention purge failed", {
      errorMessage: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
};
