import { createMiddleware } from "hono/factory";
import { ContributionsService } from "../services/contributions.service";
import { FeedbackService } from "../services/feedback/feedback.service";
import { InsightsService } from "../services/insights/insights.service";
import { LooService } from "../services/loo";
import { PendingChangeService } from "../services/pending-change/pending-change.service";
import { PendingChangeStatusService } from "../services/pending-change/status.service";
import type { AppEnv } from "../types";
import { prismaClientFor } from "../with-prisma";

export const services = createMiddleware<AppEnv>(async (c, next) => {
  // One client for the request, never disconnected here (see createPrismaClient).
  const prisma = prismaClientFor(c.env, "the request's services");
  c.set("looService", new LooService(prisma));
  c.set("pendingChangeService", new PendingChangeService(prisma));
  c.set("feedbackService", new FeedbackService(prisma));
  c.set("insightsService", new InsightsService(prisma));
  c.set("contributionsService", new ContributionsService(prisma));
  c.set("pendingChangeStatusService", new PendingChangeStatusService(prisma));
  await next();
});
