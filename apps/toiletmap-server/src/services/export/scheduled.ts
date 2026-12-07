import { createPrismaClient, getDatabaseUrl } from "../../prisma";
import type { Env } from "../../types";
import { getEnvironmentName } from "../../utils/environment";
import { createLogger } from "../../utils/logger";
import { InsightsService } from "../insights/insights.service";
import { LooService } from "../loo";
import {
  type DailySummary,
  type FetchLike,
  sendDailySummary,
  sendExportAlert,
} from "../moderation-alert";
import { PendingChangeService } from "../pending-change/pending-change.service";
import { type ExportOutcome, runDatasetExport } from "./export.service";

/** The production cron (wrangler.jsonc `env.production.triggers.crons`). */
export const DATASET_EXPORT_CRON = "17 0 * * *";

type Logger = ReturnType<typeof createLogger>;

/** What a scheduled run reaches outside the isolate. Tests replace these. */
type ScheduledOverrides = {
  exportDataset?: (env: Env, logger: Logger) => Promise<ExportOutcome>;
  loadSummary?: (env: Env) => Promise<Omit<DailySummary, "dataset">>;
  fetchImpl?: FetchLike;
};

/**
 * Runs the dataset export from the worker's `scheduled()` handler, with its
 * own database client (there is no request to hang the services on).
 *
 * Every cron runs the export. The retention step runs beside it, as its own
 * step (src/index.ts).
 *
 * Throws when the export failed or refused to publish, so the run shows as
 * an error in the Cron Events log. Skips (no bucket, already published
 * today) return normally.
 *
 * Before it throws, it posts the export alert to Slack (when the webhook is
 * set; services/moderation-alert.ts). The admin's "Regenerate dataset now"
 * button does not come through here, so it never posts.
 *
 * Whatever the export did, the run ends by posting the daily summary to
 * Slack. That reads the database with its own client, only when the webhook
 * is set, and cannot change the result or the error of the run.
 */
export const handleScheduled = async (
  controller: Pick<ScheduledController, "cron" | "scheduledTime">,
  env: Env,
  {
    exportDataset = exportToBucket,
    loadSummary = summaryFromDatabase,
    fetchImpl,
  }: ScheduledOverrides = {},
): Promise<ExportOutcome> => {
  const logger = createLogger(getEnvironmentName(env));
  logger.info("Scheduled run started", { cron: controller.cron });

  // The summary's export line, unless the export gets as far as an outcome.
  let dataset: DailySummary["dataset"] = { status: "failed" };
  try {
    let outcome: ExportOutcome;
    try {
      outcome = await exportDataset(env, logger);
    } catch (error) {
      await sendExportAlert(env, "failed", fetchImpl);
      throw error;
    }
    dataset =
      outcome.status === "published"
        ? { status: "published", rowCount: outcome.manifest.rowCount }
        : { status: outcome.status };
    if (outcome.status === "failed" || outcome.status === "refused") {
      await sendExportAlert(env, outcome.status, fetchImpl);
      throw new Error(`Dataset export ${outcome.status}: ${outcome.message}`);
    }
    return outcome;
  } finally {
    await sendDailySummary(env, dataset, () => loadSummary(env), fetchImpl);
  }
};

/** The daily summary's numbers, read with a database client of its own. */
const summaryFromDatabase = async (env: Env): Promise<Omit<DailySummary, "dataset">> => {
  const connectionString = getDatabaseUrl(env);
  if (!connectionString) {
    throw new Error("No database connection string available for the daily summary.");
  }
  const prisma = createPrismaClient(connectionString);
  try {
    const queue = await new PendingChangeService(prisma).queueSummary();
    const activity = await new InsightsService(prisma).getDailyActivity();
    return { queue, activity };
  } finally {
    await prisma.$disconnect();
  }
};

/** The export itself. Throws only when it cannot start or cannot disconnect. */
const exportToBucket = async (env: Env, logger: Logger): Promise<ExportOutcome> => {
  if (!env.EXPORTS) {
    // Checked before connecting, so environments without the bucket do no work.
    return runDatasetExport({
      bucket: undefined,
      loadRows: async () => [],
      trigger: "scheduled",
      logger,
    });
  }
  const connectionString = getDatabaseUrl(env);
  if (!connectionString) {
    throw new Error("No database connection string available for the dataset export.");
  }
  const prisma = createPrismaClient(connectionString);
  try {
    const looService = new LooService(prisma);
    return await runDatasetExport({
      bucket: env.EXPORTS,
      loadRows: () => looService.getAllForExport(),
      trigger: "scheduled",
      logger,
    });
  } finally {
    await prisma.$disconnect();
  }
};
