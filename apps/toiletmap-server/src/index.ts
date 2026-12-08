import { createApp } from "./app";
import { handleScheduled } from "./services/export";
import { runRetention } from "./services/retention";
import type { Env } from "./types";
import { configureLogger } from "./utils/logger";

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const app = createApp(env);
    return await app.fetch(request, env, ctx);
  },

  /**
   * Cron Triggers (production only, see wrangler.jsonc). Two independent steps:
   * the daily dataset export to the EXPORTS R2 bucket, and the retention step
   * (services/retention.ts), which clears old IP addresses from queued changes. Each is handed to `waitUntil` and awaited, so the
   * invocation lasts until both finish. Either failing marks the cron run as
   * failed, but never stops the other.
   */
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    configureLogger(env);
    const runs = [
      handleScheduled(controller, env),
      runRetention(env, new Date(controller.scheduledTime)),
    ];
    for (const run of runs) ctx.waitUntil(run);
    const failed = (await Promise.allSettled(runs)).find((result) => result.status === "rejected");
    if (failed) throw failed.reason;
  },
} satisfies ExportedHandler<Env>;
