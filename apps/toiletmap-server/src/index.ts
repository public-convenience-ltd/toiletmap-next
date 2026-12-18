import { createApp } from "./app";
import { handleScheduled } from "./services/export";
import { runRetention } from "./services/retention";
import { runStatisticsSnapshot } from "./services/statistics-snapshot";
import type { Env } from "./types";
import { configureLogger } from "./utils/logger";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const app = createApp(env);
    return await app.fetch(request, env, ctx);
  },

  /**
   * Cron Triggers (production only, see wrangler.jsonc). Three independent steps,
   * started together: the daily dataset export to the EXPORTS R2 bucket, the
   * retention step (services/retention.ts), which clears old IP addresses from
   * queued changes, and the statistics snapshot (services/statistics-snapshot.ts),
   * which records the day's headline counts. Each is handed to `waitUntil` and
   * awaited, so the invocation lasts until all finish. Any failing marks the cron
   * run as failed, but never stops the others.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    configureLogger(env);
    const now = new Date(controller.scheduledTime);
    const runs = [
      handleScheduled(controller, env),
      runRetention(env, now),
      runStatisticsSnapshot(env, now),
    ];
    for (const run of runs) ctx.waitUntil(run);
    const failed = (await Promise.allSettled(runs)).find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  },
} satisfies ExportedHandler<Env>;
