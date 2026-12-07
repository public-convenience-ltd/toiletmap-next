/**
 * The Slack alerts' database side: the queue's size and oldest wait
 * (`PendingChangeService.queueSummary`). The messages themselves are covered
 * in test/unit/moderation-alert.test.ts.
 */
import { describe, expect, it } from "vitest";
import type { PrismaClientInstance } from "../../src/prisma";
import { PendingChangeService } from "../../src/services/pending-change/pending-change.service";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;
/** Room for the time between seeding a row and reading its age. */
const SLACK_SECONDS = 60;

/**
 * Queues a change that was submitted `ageSeconds` ago by the database's
 * clock, the one `queueSummary` measures against.
 */
const seedChange = async (ageSeconds: number, status: "pending" | "rejected" = "pending") => {
  const prisma = getPrismaClient();
  const record = await prisma.pending_change.create({
    data: { type: "create", loo_id: null, payload: {}, ip: null, status },
    select: { id: true },
  });
  cleanupManager.trackPendingChange(record.id);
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
    expect(empty).toEqual({ count: 0, oldestAgeSeconds: null });
  });
});
