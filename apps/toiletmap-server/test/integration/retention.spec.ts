/**
 * The retention purge (src/services/retention.ts), run by scheduled() beside the
 * dataset export: queued-change IPs cleared after 30 days, rejected changes
 * deleted 180 days after rejection, feedback deleted after 12 months. Runs as
 * the worker's database role, so the grant and policy in
 * 20261207000000_pending_change_retention_delete.sql are tested too.
 *
 * Fixed timestamps around a fixed "now" in the past, so rows other tests write
 * (dated today) are never old enough to be touched.
 */
import { afterAll, describe, expect, it } from "vitest";
import worker from "../../src/index";
import { createPrismaClient } from "../../src/prisma";
import { DATASET_EXPORT_CRON } from "../../src/services/export";
import { purgeExpiredData } from "../../src/services/retention";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { buildTestEnv, getTestDatabaseUrl } from "./utils/env";
import { FakeR2Bucket } from "./utils/r2-fake";
import { createCapturingExecutionContext } from "./utils/test-client";

const NOW = new Date("2026-06-01T00:17:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const daysBefore = (days: number) => new Date(NOW.getTime() - days * DAY);

const web = (() => {
  const url = new URL(getTestDatabaseUrl());
  url.username = "toiletmap_web";
  url.password = "toiletmap_web";
  return createPrismaClient(url.toString());
})();

afterAll(async () => {
  await web.$disconnect();
});

const seedChange = async (data: {
  ip?: string | null;
  submittedAt: Date;
  status?: "pending" | "approved" | "rejected";
  reviewedAt?: Date | null;
}) => {
  const row = await getPrismaClient().pending_change.create({
    data: {
      type: "create",
      payload: { name: "Retention test" },
      ip: data.ip ?? "203.0.113.7",
      submitted_at: data.submittedAt,
      status: data.status ?? "pending",
      reviewed_at: data.reviewedAt ?? null,
    },
  });
  cleanupManager.trackPendingChange(row.id);
  return row.id;
};

const seedFeedback = async (createdAt: Date) => {
  const row = await getPrismaClient().feedback.create({
    data: { feedback_text: "Retention test", route: "/", created_at: createdAt },
  });
  cleanupManager.trackFeedback(row.id);
  return row.id;
};

const change = (id: string) => getPrismaClient().pending_change.findUnique({ where: { id } });
const feedback = (id: number) => getPrismaClient().feedback.findUnique({ where: { id } });

const controller = (scheduledTime: number): ScheduledController => ({
  cron: DATASET_EXPORT_CRON,
  scheduledTime,
  noRetry: () => undefined,
});

describe("Retention purge", () => {
  it("clears IPs after 30 days and keeps newer ones", async () => {
    const old = await seedChange({ submittedAt: daysBefore(31) });
    const recent = await seedChange({ submittedAt: daysBefore(29) });

    const counts = await purgeExpiredData(web, NOW);

    expect(counts.ipsCleared).toBeGreaterThanOrEqual(1);
    expect(await change(old)).toMatchObject({ ip: null, status: "pending" });
    expect((await change(recent))?.ip).toBe("203.0.113.7");
  });

  it("deletes rejected changes 180 days after rejection, and nothing else", async () => {
    const expired = await seedChange({
      submittedAt: daysBefore(200),
      status: "rejected",
      reviewedAt: daysBefore(181),
    });
    const recentlyRejected = await seedChange({
      submittedAt: daysBefore(200),
      status: "rejected",
      reviewedAt: daysBefore(179),
    });
    const approved = await seedChange({
      submittedAt: daysBefore(400),
      status: "approved",
      reviewedAt: daysBefore(400),
    });
    const pending = await seedChange({ submittedAt: daysBefore(400) });

    const counts = await purgeExpiredData(web, NOW);

    expect(counts.rejectedChangesDeleted).toBeGreaterThanOrEqual(1);
    expect(await change(expired)).toBeNull();
    // Kept, with the IP cleared.
    expect(await change(recentlyRejected)).toMatchObject({ status: "rejected", ip: null });
    expect(await change(approved)).toMatchObject({ status: "approved", ip: null });
    expect(await change(pending)).toMatchObject({ status: "pending", ip: null });
  });

  it("deletes feedback after 12 months", async () => {
    const expired = await seedFeedback(new Date("2025-05-31T00:00:00.000Z"));
    const kept = await seedFeedback(new Date("2025-06-02T00:00:00.000Z"));

    const counts = await purgeExpiredData(web, NOW);

    expect(counts.feedbackDeleted).toBeGreaterThanOrEqual(1);
    expect(await feedback(expired)).toBeNull();
    expect(await feedback(kept)).not.toBeNull();
  });

  it("lets the worker's role delete only rejected changes", async () => {
    const approved = await seedChange({ submittedAt: NOW, status: "approved", reviewedAt: NOW });
    const { count } = await web.pending_change.deleteMany({ where: { id: approved } });
    expect(count).toBe(0);
    expect(await change(approved)).not.toBeNull();
  });

  describe("scheduled()", () => {
    it("runs beside the export, even when the export refuses to publish", async () => {
      const old = await seedChange({ submittedAt: daysBefore(31) });
      const bucket = new FakeR2Bucket();
      bucket.seed(
        "latest/manifest.json",
        JSON.stringify({
          schemaVersion: 1,
          generatedAt: "2000-01-01T00:17:00.000Z",
          date: "2000-01-01",
          rowCount: 100_000_000,
          licence: "CC-BY-4.0",
          files: [],
          archives: ["2000-01-01"],
        }),
      );
      const { ctx, settle } = createCapturingExecutionContext();

      await expect(
        worker.scheduled(
          controller(NOW.getTime()),
          buildTestEnv({ EXPORTS: bucket.asBinding() }),
          ctx,
        ),
      ).rejects.toThrow(/refused/);

      const [exported, purged] = await settle();
      expect(exported?.status).toBe("rejected");
      expect(purged?.status).toBe("fulfilled");
      expect((await change(old))?.ip).toBeNull();
    });

    it("fails the run when the purge fails, without stopping the export", async () => {
      const { ctx, settle } = createCapturingExecutionContext();
      // No database: the export has no bucket so it skips; the purge cannot connect.
      const env = buildTestEnv({ HYPERDRIVE: undefined, TEST_HYPERDRIVE: undefined });

      await expect(worker.scheduled(controller(NOW.getTime()), env, ctx)).rejects.toThrow(
        /retention purge/,
      );

      const [exported, purged] = await settle();
      expect(exported).toMatchObject({ status: "fulfilled", value: { status: "skipped" } });
      expect(purged?.status).toBe("rejected");
    });
  });
});
