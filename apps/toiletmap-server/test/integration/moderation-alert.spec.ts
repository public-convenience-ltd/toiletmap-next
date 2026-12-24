/**
 * The Slack alerts' database side: the queue's size, kinds and oldest wait
 * (`PendingChangeService.queueSummary`), and the cron's daily summary read
 * from a real database. The messages themselves are covered in
 * test/unit/moderation-alert.test.ts, the cron's paths in
 * test/unit/scheduled.test.ts and the summary's activity counts in
 * insights.spec.ts.
 */
import { describe, expect, it, vi } from "vitest";
import type { PrismaClientInstance } from "../../src/prisma";
import { DATASET_EXPORT_CRON, handleScheduled } from "../../src/services/export";
import {
  PendingChangeService,
  type PendingChangeType,
} from "../../src/services/pending-change/pending-change.service";
import { getPrismaClient } from "./setup";
import { buildTestEnv } from "./utils/env";
import { createFixtureFactory } from "./utils/fixtures";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
/** Room for the time between seeding a row and reading its age. */
const SLACK_SECONDS = 60;

const fixtures = createFixtureFactory();

/**
 * Queues a change that was submitted `ageSeconds` ago by the database's
 * clock, the one `queueSummary` measures against.
 */
const seedChange = async (
  ageSeconds: number,
  status: "pending" | "rejected" = "pending",
  type: PendingChangeType = "create",
) => {
  const prisma = getPrismaClient();
  const record = await fixtures.pendingChanges.create({
    type,
    loo_id: null,
    payload: {},
    ip: null,
    status,
  });
  await prisma.$executeRaw`
    UPDATE pending_change
    SET submitted_at = now() - make_interval(secs => ${ageSeconds}::int)
    WHERE id = ${record.id}::uuid
  `;
  return record.id;
};

const summary = () => new PendingChangeService(getPrismaClient()).queueSummary();

describe("PendingChangeService.queueSummary", () => {
  it("counts the pending changes, like countPending", async () => {
    const before = await summary();
    await seedChange(HOUR);
    await seedChange(2 * HOUR);

    const after = await summary();
    expect(after.count).toBe(before.count + 2);
    expect(after.count).toBe(await new PendingChangeService(getPrismaClient()).countPending());
  });

  it("counts each kind of pending change", async () => {
    const { byType: before } = await summary();
    await seedChange(HOUR, "pending", "create");
    await seedChange(HOUR, "pending", "update");
    await seedChange(HOUR, "pending", "update");
    await seedChange(HOUR, "pending", "remove");
    await seedChange(HOUR, "pending", "restore");
    await seedChange(HOUR, "rejected", "remove");

    expect((await summary()).byType).toEqual({
      create: before.create + 1,
      update: before.update + 2,
      remove: before.remove + 1,
      restore: before.restore + 1,
    });
  });

  it("gives the age of the oldest pending change, by the database's clock", async () => {
    // Older than anything another test leaves in the queue.
    const age = 5000 * DAY;
    await seedChange(3 * DAY);
    await seedChange(age);
    await seedChange(HOUR);

    const { oldestAgeSeconds } = await summary();
    expect(Number.isInteger(oldestAgeSeconds)).toBe(true);
    expect(oldestAgeSeconds).toBeGreaterThanOrEqual(age);
    expect(oldestAgeSeconds).toBeLessThan(age + SLACK_SECONDS);
  });

  it("ignores reviewed changes, however old", async () => {
    const age = 5000 * DAY;
    await seedChange(age);
    await seedChange(2 * age, "rejected");

    const { oldestAgeSeconds } = await summary();
    expect(oldestAgeSeconds).toBeLessThan(age + SLACK_SECONDS);
  });

  it("has no age when nothing is waiting", async () => {
    const rollback = new Error("roll back");
    let empty: Awaited<ReturnType<typeof summary>> | undefined;
    // Emptying the queue would break other tests' rows, so it is rolled back.
    await getPrismaClient()
      .$transaction(async (tx) => {
        await tx.pending_change.deleteMany({ where: { status: "pending" } });
        empty = await new PendingChangeService(tx as PrismaClientInstance).queueSummary();
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
    expect(empty).toEqual({
      count: 0,
      byType: { create: 0, update: 0, remove: 0, restore: 0 },
      oldestAgeSeconds: null,
    });
  });
});

describe("scheduled(): the daily summary", () => {
  const WEBHOOK = "https://hooks.slack.test/services/T000/B000/SUMMARY";
  const controller = { cron: DATASET_EXPORT_CRON, scheduledTime: Date.now() };
  const run = async (env: Parameters<typeof buildTestEnv>[0]) => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => new Response("ok"));
    // No EXPORTS bucket here, so the export is skipped.
    const outcome = await handleScheduled(controller, buildTestEnv(env), { fetchImpl });
    expect(outcome).toMatchObject({ status: "skipped", reason: "not-configured" });
    return fetchImpl;
  };

  it("reads the queue and the day's activity with its own client, and posts counts only", async () => {
    await seedChange(5000 * DAY);
    const fetchImpl = await run({
      MODERATION_SLACK_WEBHOOK: WEBHOOK,
      AUTH0_REDIRECT_URI: "https://integration.test/admin/callback",
    });

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(WEBHOOK);
    const { text } = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body)) as { text: string };
    const lines = text.split("\n");
    expect(lines[0]).toBe("*Toilet Map: the last 24 hours*");
    expect(lines[1]).toMatch(
      /^• \*To review:\* .*\d+ new toilets?.* \((oldest )?has waited 5000 days\) · <https:\/\/integration\.test\/admin\/pending\|Review (it|them)>$/,
    );
    expect(lines.at(-2)).toBe("• *Dataset:* skipped");
    expect(lines.at(-1)).toBe("<https://integration.test/admin|Open the admin>");
    // Every line is fixed words and numbers, then at most one admin link.
    for (const line of lines.slice(1, -1)) {
      expect(line).toMatch(
        /^• \*[A-Za-z ]+:\* [A-Za-z0-9 ,()]+( · <https:\/\/integration\.test\/admin\/[a-z]+\|[A-Za-z ]+>)?$/,
      );
    }
  });
});
