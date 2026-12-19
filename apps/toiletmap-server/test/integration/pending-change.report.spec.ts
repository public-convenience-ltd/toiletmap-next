/**
 * Moderation of queued `remove` / `restore` changes, queue pagination and the
 * nav count badge.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Prisma } from "../../src/prisma";
import { PendingChangeService } from "../../src/services/pending-change/pending-change.service";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import type { LooResponse } from "./utils/response-types";
import { adminSessionHeaders, bearer, queuedBearer } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

const adminHeaders = () => adminSessionHeaders();

/**
 * Seeds a pending change straight into the queue. Without `submittedBy` it has no submitter,
 * only an IP: as changes queued before an account was needed do.
 */
const seedPending = async (
  type: "remove" | "restore" | "update" | "create",
  looId: string | null,
  payload: Record<string, unknown>,
  extra: { submittedBy?: string; submittedAt?: Date } = {},
) => {
  const record = await fixtures.pendingChanges.create({
    type,
    loo_id: looId,
    payload: payload as Prisma.InputJsonValue,
    ip: "127.0.0.1",
    submitted_by: extra.submittedBy ?? null,
    ...(extra.submittedAt ? { submitted_at: extra.submittedAt } : {}),
  });
  return record;
};

const pendingPage = async (query = "") => {
  const response = await callApi(`/admin/pending${query}`, { headers: adminHeaders() });
  expect(response.status).toBe(200);
  return response.text();
};

/** The reviewed-version token rendered into a change's approve form. */
const renderedReviewedVersion = async (changeId: string) => {
  const html = await pendingPage();
  const match = new RegExp(
    `action="/admin/pending/${changeId}/approve">[\\s\\S]*?name="reviewedUpdatedAt"[\\s\\S]*?value="([^"]*)"`,
  ).exec(html);
  if (!match) throw new Error(`No reviewed version rendered for change ${changeId}`);
  return match[1] ?? "";
};

const approve = (id: string, reviewedUpdatedAt?: string) =>
  callApi(`/admin/pending/${id}/approve`, {
    method: "POST",
    headers: { ...adminHeaders(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(
      reviewedUpdatedAt === undefined ? {} : { reviewedUpdatedAt },
    ).toString(),
  });

const noticeOf = (response: Response) => response.headers.get("location");

const statusOf = async (id: string) =>
  (await getPrismaClient().pending_change.findUnique({ where: { id } }))?.status;

const looRow = (id: string) => getPrismaClient().toilets.findUnique({ where: { id } });

const removeLoo = async (loo: LooResponse, details?: string) => {
  const response = await callApi(
    `/api/loos/${loo.id}/report`,
    jsonRequest(
      "POST",
      { reason: "permanently_closed", ...(details ? { details } : {}) },
      bearer(),
    ),
  );
  expect(response.status).toBe(200);
};

describe("moderating removal requests", () => {
  it("labels a removal request with its reason and details", async () => {
    const loo = await fixtures.loos.create({ name: "Labelled Loo" });
    await seedPending("remove", loo.id, { reason: "permanently_closed", details: "Boarded up" });

    const html = await pendingPage();
    expect(html).toContain('<span class="tag">Removal</span>');
    expect(html).toContain(`href="/admin/loos/${loo.id}">Labelled Loo</a>`);
    expect(html).toContain("<dt>Reason</dt><dd>Permanently closed</dd>");
    expect(html).toContain("Boarded up");
  });

  it("approves a removal, crediting the signed-in submitter", async () => {
    const loo = await fixtures.loos.create();
    const change = await seedPending(
      "remove",
      loo.id,
      { reason: "not_public", details: "Staff only now" },
      { submittedBy: "keen-volunteer" },
    );
    const reviewed = await renderedReviewedVersion(change.id);

    const response = await approve(change.id, reviewed);
    expect(noticeOf(response)).toBe("/admin/pending?notice=approved");
    expect(await statusOf(change.id)).toBe("approved");

    const row = await looRow(loo.id);
    expect(row?.active).toBe(false);
    expect(row?.removal_category).toBe("not_public");
    expect(row?.removal_reason).toBe("Staff only now");
    expect(row?.contributors.at(-1)).toBe("keen-volunteer");
  });

  it("credits an anonymous removal to Anonymous, not the moderator, and links duplicates", async () => {
    const survivor = await fixtures.loos.create();
    const loo = await fixtures.loos.create();
    // No submitter: queued before an account was needed.
    const change = await seedPending("remove", loo.id, {
      reason: "duplicate",
      duplicateOf: survivor.id,
    });

    const html = await pendingPage();
    expect(html).toContain("<dt>Duplicate of</dt>");
    expect(html).toContain(`href="/admin/loos/${survivor.id}"`);

    const response = await approve(change.id);
    expect(noticeOf(response)).toBe("/admin/pending?notice=approved");
    const row = await looRow(loo.id);
    expect(row?.duplicate_of).toBe(survivor.id);
    expect(row?.contributors.at(-1)).toBe("Anonymous");
    expect(row?.contributors).not.toContain("Test Admin");
  });

  it("applies a double-submitted removal approval exactly once", async () => {
    const loo = await fixtures.loos.create();
    const change = await seedPending("remove", loo.id, { reason: "permanently_closed" });

    const [first, second] = await Promise.all([approve(change.id), approve(change.id)]);
    expect([noticeOf(first), noticeOf(second)].sort()).toEqual([
      "/admin/pending?notice=already-reviewed",
      "/admin/pending?notice=approved",
    ]);
    const row = await looRow(loo.id);
    expect(row?.active).toBe(false);
    // The fixture contributed once; the approval added exactly one more.
    expect(row?.contributors).toHaveLength(2);
  });

  it("keeps the request pending when the toilet changed after review", async () => {
    const loo = await fixtures.loos.create({ notes: "Before" });
    const change = await seedPending("remove", loo.id, { reason: "permanently_closed" });
    const reviewed = await renderedReviewedVersion(change.id);

    const edit = await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest("PUT", { notes: "Edited meanwhile" }, bearer()),
    );
    expect(edit.status).toBe(200);

    const response = await approve(change.id, reviewed);
    expect(noticeOf(response)).toBe("/admin/pending?notice=conflict");
    expect(await statusOf(change.id)).toBe("pending");
    expect((await looRow(loo.id))?.active).toBe(true);
  });

  it("approves as a no-op when the toilet is already removed", async () => {
    const loo = await fixtures.loos.create();
    const change = await seedPending("remove", loo.id, { reason: "does_not_exist" });
    await removeLoo(loo);
    const before = await looRow(loo.id);

    const html = await pendingPage();
    expect(html).toContain("Already removed");

    const response = await approve(change.id);
    expect(noticeOf(response)).toBe("/admin/pending?notice=approved-noop");
    const after = await looRow(loo.id);
    expect(after?.updated_at?.getTime()).toBe(before?.updated_at?.getTime());
    expect(after?.removal_category).toBe("permanently_closed");
  });

  it("keeps the request pending when the duplicate target was removed meanwhile", async () => {
    const survivor = await fixtures.loos.create();
    const loo = await fixtures.loos.create();
    const change = await seedPending("remove", loo.id, {
      reason: "duplicate",
      duplicateOf: survivor.id,
    });
    await removeLoo(survivor);

    const response = await approve(change.id);
    expect(noticeOf(response)).toBe("/admin/pending?notice=duplicate-invalid");
    expect(await statusOf(change.id)).toBe("pending");
    expect((await looRow(loo.id))?.active).toBe(true);
  });

  it("leaves a removal request it cannot read pending, with nothing applied", async () => {
    const loo = await fixtures.loos.create();
    const change = await seedPending("remove", loo.id, { reason: "because" });

    const html = await pendingPage();
    expect(html).toContain("This change could not be read, so it cannot be applied.");
    expect(html).toContain("Where it failed: reason (invalid_value)");

    const response = await approve(change.id);
    expect(noticeOf(response)).toBe("/admin/pending?notice=unreadable");
    expect(await statusOf(change.id)).toBe("pending");
    expect((await looRow(loo.id))?.active).toBe(true);
  });

  it("rejects a removal for a toilet that no longer exists", async () => {
    const missing = randomBytes(12).toString("hex");
    const change = await seedPending("remove", missing, { reason: "permanently_closed" });
    const response = await approve(change.id);
    expect(noticeOf(response)).toBe("/admin/pending?notice=loo-missing");
    expect(await statusOf(change.id)).toBe("rejected");
  });

  it("processes an end-to-end queued report through approval, crediting the submitter", async () => {
    const loo = await fixtures.loos.create();
    const queued = await callApi(
      `/api/loos/${loo.id}/report`,
      jsonRequest(
        "POST",
        { reason: "permanently_closed", details: "Gone" },
        queuedBearer("report-moderation@clients", {
          app_metadata: { nickname: "queued-reporter" },
        }),
      ),
    );
    expect(queued.status).toBe(202);
    const { id } = await readJson<{ id: string }>(queued);
    cleanupManager.trackPendingChange(id);

    const response = await approve(id, await renderedReviewedVersion(id));
    expect(noticeOf(response)).toBe("/admin/pending?notice=approved");
    const detail = await readJson<LooResponse>(await callApi(`/api/loos/${loo.id}`));
    expect(detail.active).toBe(false);
    expect(detail.removalCategory).toBe("permanently_closed");
    expect(detail.removalReason).toBe("Gone");
    expect((await looRow(loo.id))?.contributors.at(-1)).toBe("queued-reporter");
  });
});

describe("moderating restore requests", () => {
  it("labels and approves a restore request", async () => {
    const loo = await fixtures.loos.create();
    await removeLoo(loo, "Demolished in 2024");
    const change = await seedPending("restore", loo.id, { details: "Reopened in May" });

    const html = await pendingPage();
    expect(html).toContain('<span class="tag">Restore</span>');
    expect(html).toContain("Reopened in May");
    expect(html).toContain("Removed (Permanently closed)");
    // Why it was removed, which approving clears.
    expect(html).toContain(
      '<dt>Removal reason</dt><dd><span class="admin-pre">Demolished in 2024</span></dd>',
    );

    const response = await approve(change.id, await renderedReviewedVersion(change.id));
    expect(noticeOf(response)).toBe("/admin/pending?notice=approved");
    const row = await looRow(loo.id);
    expect(row?.active).toBe(true);
    expect(row?.removal_category).toBeNull();
  });

  it("applies a double-submitted restore approval once", async () => {
    const loo = await fixtures.loos.create();
    await removeLoo(loo);
    const change = await seedPending("restore", loo.id, {});
    const contributorsBefore = (await looRow(loo.id))?.contributors.length ?? 0;

    const results = await Promise.all([approve(change.id), approve(change.id)]);
    expect(results.map(noticeOf).sort()).toEqual([
      "/admin/pending?notice=already-reviewed",
      "/admin/pending?notice=approved",
    ]);
    expect((await looRow(loo.id))?.contributors).toHaveLength(contributorsBefore + 1);
  });

  it("keeps a restore pending on conflict and approves as a no-op when already active", async () => {
    const loo = await fixtures.loos.create();
    await removeLoo(loo);
    const change = await seedPending("restore", loo.id, {});
    const reviewed = await renderedReviewedVersion(change.id);

    // Someone restores it directly between review and approval.
    const restored = await callApi(
      `/api/loos/${loo.id}/restore`,
      jsonRequest("POST", {}, bearer()),
    );
    expect(restored.status).toBe(200);

    const conflict = await approve(change.id, reviewed);
    expect(noticeOf(conflict)).toBe("/admin/pending?notice=conflict");
    expect(await statusOf(change.id)).toBe("pending");

    const noop = await approve(change.id);
    expect(noticeOf(noop)).toBe("/admin/pending?notice=approved-noop");
    expect(await statusOf(change.id)).toBe("approved");
  });

  it("leaves a restore request it cannot read pending, and a moderator can reject it", async () => {
    const loo = await fixtures.loos.create();
    await removeLoo(loo);
    const change = await seedPending("restore", loo.id, { details: 5 });

    const html = await pendingPage();
    expect(html).toContain("This change could not be read, so it cannot be applied.");
    expect(html).toContain("Where it failed: details (invalid_type)");

    const response = await approve(change.id);
    expect(noticeOf(response)).toBe("/admin/pending?notice=unreadable");
    expect(await statusOf(change.id)).toBe("pending");
    expect((await looRow(loo.id))?.active).toBe(false);

    const rejected = await callApi(`/admin/pending/${change.id}/reject`, {
      method: "POST",
      headers: adminHeaders(),
    });
    expect(noticeOf(rejected)).toBe("/admin/pending?notice=rejected");
    expect(await statusOf(change.id)).toBe("rejected");
    expect((await looRow(loo.id))?.active).toBe(false);
  });
});

describe("pending queue pagination and count", () => {
  // Each on a toilet of its own: changes to one toilet are one entry of the queue.
  const seedMany = async (count: number) => {
    // Recent but in the past, so other tests' rows are never pushed off page 1.
    const base = Date.now() - (count + 1) * 1000;
    const rows = [];
    for (let i = 0; i < count; i++) {
      const loo = await fixtures.loos.create();
      rows.push(
        await seedPending(
          "update",
          loo.id,
          { notes: `Paged note ${i}` },
          { submittedAt: new Date(base + i * 1000) },
        ),
      );
    }
    return rows;
  };

  /** Entries on a page: a card, or a block of changes to one toilet. */
  const entriesOnPage = (html: string) => (html.match(/<li class="admin-card"/g) ?? []).length;

  it("pages the queue 25 entries at a time, oldest first by default", async () => {
    const seeded = await seedMany(30);
    const newest = seeded.at(-1);
    const service = new PendingChangeService(getPrismaClient());
    const total = await service.countPending();
    const { pageCount } = await service.listForReview();
    expect(pageCount).toBeGreaterThan(1);

    const first = await pendingPage();
    expect(entriesOnPage(first)).toBe(25);
    expect(first).toContain(`${total} pending changes · Page 1 of ${pageCount}`);
    expect(first).not.toContain(`/admin/pending/${newest?.id}/reject`);
    expect(first).toContain('rel="next" href="/admin/pending?page=2"');

    const newestFirst = await pendingPage("?order=newest");
    expect(newestFirst).toContain(`/admin/pending/${newest?.id}/reject`);
    expect(newestFirst).toContain('rel="next" href="/admin/pending?page=2&amp;order=newest"');
    // A decision on this page comes back to it.
    expect(newestFirst).toContain('<input type="hidden" name="order" value="newest"/>');

    const second = await pendingPage("?page=2");
    expect(second).toContain(`Page 2 of ${pageCount}`);
    expect(second).toContain('rel="prev" href="/admin/pending"');
    expect(second).toContain('<input type="hidden" name="page" value="2"/>');

    // Past the end clamps to the last page.
    const beyond = await pendingPage("?page=9999");
    expect(beyond).toContain(`Page ${pageCount} of ${pageCount}`);
  });

  it("shows page 1, oldest first, for a junk page or order", async () => {
    await seedMany(1);
    for (const query of ["?page=abc&order=random", "?page=0&order=NEWEST", "?page=-4&order="]) {
      const html = await pendingPage(query);
      expect(html, query).toMatch(/pending changes? · Page 1 of/);
      expect(html, query).not.toContain('name="order" value="newest"');
    }
  });

  it("lists pages through the service with stable ordering", async () => {
    await seedMany(3);
    const service = new PendingChangeService(getPrismaClient());
    const page = await service.listForReview({ pageSize: 2, order: "newest" });
    expect(page.entries).toHaveLength(2);
    expect(page.pageSize).toBe(2);
    expect(page.total).toBe(await service.countPending());
    const [a, b] = page.entries.map(([item]) => item?.change);
    expect(a && b && a.submitted_at.getTime() >= b.submitted_at.getTime()).toBe(true);
  });

  it("shows the pending count as a nav badge on admin pages", async () => {
    await seedMany(1);
    const count = await new PendingChangeService(getPrismaClient()).countPending();
    const response = await callApi("/admin/loos", { headers: adminHeaders() });
    const html = await response.text();
    expect(html).toMatch(
      /<span class="badge badge--warning" aria-hidden="true" data-nav-count="">/,
    );
    expect(html).toContain(`${count} ${count === 1 ? "change" : "changes"} awaiting review`);
  });
});
