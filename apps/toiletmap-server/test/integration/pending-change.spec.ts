import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mapViewPath } from "../../src/admin/pages/pending/format";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import type { Prisma } from "../../src/prisma";
import { readPendingChange } from "../../src/services/pending-change/payloads";
import {
  PendingChangeService,
  type ReviewPage,
} from "../../src/services/pending-change/pending-change.service";
import { logger } from "../../src/utils/logger";
import { getPrismaClient, getTestContext } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory, uniqueLocation } from "./utils/fixtures";
import type { QueuedBody } from "./utils/response-types";
import { adminSessionHeaders, bearer, queuedBearer } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

// access_token: verified against AUTH0_AUDIENCE, carries the admin permission;
// id_token: verified against AUTH0_CLIENT_ID, supplies only the profile.
const adminHeaders = () => adminSessionHeaders();

// The seeded changes below have no submitter, only an IP, as changes queued before an account
// was needed do: they stay in the queue, reviewable as any other.

const seedPendingCreate = async (payload = {}) => {
  const record = await fixtures.pendingChanges.create({
    type: "create",
    loo_id: null,
    payload: {
      name: "Pending New Loo",
      location: { lat: 51.5, lng: -0.1 },
      ...payload,
    },
    ip: "127.0.0.1",
  });
  return record;
};

const seedPendingUpdate = async (looId: string, payload = {}) => {
  const record = await fixtures.pendingChanges.create({
    type: "update",
    loo_id: looId,
    payload: {
      notes: "Updated via pending change",
      ...payload,
    },
    ip: "127.0.0.1",
  });
  return record;
};

const STALE_WARNING = "This toilet has changed since this was sent. Check before approving.";

/** One change's card in the queue's HTML. */
const cardFor = (html: string, changeId: string): string => {
  const card = new RegExp(
    `<li class="admin-card" id="change-${changeId}">[\\s\\S]*?</li>(?=<li class="admin-card"|</ol>)`,
  ).exec(html)?.[0];
  if (!card) throw new Error(`No card rendered for change ${changeId}`);
  return card;
};

/** The block of every change waiting for one toilet, from the queue's HTML. */
const blockFor = (html: string, looId: string): string => {
  const block = new RegExp(
    `<li class="admin-card" id="toilet-${looId}">[\\s\\S]*?</li>(?=<li class="admin-card"|</ol>)`,
  ).exec(html)?.[0];
  if (!block) throw new Error(`No block rendered for toilet ${looId}`);
  return block;
};

describe("Admin pending-change review", () => {
  describe("GET /admin/pending", () => {
    it("shows the pending list page for an admin", async () => {
      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi("/admin/pending", { headers: adminHeaders() });
      expect(response.status).toBe(200);
      const html = await response.text();
      expect(html).toContain("Pending changes");
    });

    it("redirects unauthenticated requests to login", async () => {
      const response = await callApi("/admin/pending", { method: "GET" });
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toContain("/admin/login");
    });
  });

  describe("POST /admin/pending/:id/approve — create", () => {
    it("creates a loo from a pending create change and redirects", async () => {
      __adminRoleTestUtils.clearPermissionCache();
      const change = await seedPendingCreate({ name: "Approved New Loo" });

      const response = await callApi(`/admin/pending/${change.id}/approve`, {
        method: "POST",
        headers: adminHeaders(),
      });

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=approved");

      const prisma = getPrismaClient();
      const updated = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(updated?.status).toBe("approved");

      // Verify a loo was created with the submitted name
      const newLoo = await prisma.toilets.findFirst({
        where: { name: "Approved New Loo" },
        orderBy: { created_at: "desc" },
      });
      expect(newLoo).not.toBeNull();
      if (newLoo) cleanupManager.trackLoo(newLoo.id);
    });

    // POST refuses these now; one queued before it did can still be in the queue.
    it("never creates a toilet from a queued create without a location", async () => {
      const prisma = getPrismaClient();
      const name = `Nowhere Loo ${randomBytes(3).toString("hex")}`;
      const changes = [
        await seedPendingCreate({ name, location: undefined }),
        await seedPendingCreate({ name, location: null }),
      ];
      const toiletsBefore = await prisma.toilets.count();

      __adminRoleTestUtils.clearPermissionCache();
      const list = await callApi("/admin/pending?order=newest", { headers: adminHeaders() });
      const html = await list.text();
      for (const change of changes) {
        expect(cardFor(html, change.id)).toContain(
          "This new toilet has no location, so it cannot be added.",
        );
      }

      for (const change of changes) {
        __adminRoleTestUtils.clearPermissionCache();
        const response = await callApi(`/admin/pending/${change.id}/approve`, {
          method: "POST",
          headers: adminHeaders(),
        });
        expect(response.headers.get("location")).toBe("/admin/pending?notice=unreadable");
        const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
        expect(row).toMatchObject({ status: "pending", reviewed_by: null, reviewed_at: null });
      }
      expect(await prisma.toilets.findFirst({ where: { name } })).toBeNull();
      expect(await prisma.toilets.count()).toBe(toiletsBefore);

      // The moderator rejects it instead.
      __adminRoleTestUtils.clearPermissionCache();
      const rejected = await callApi(`/admin/pending/${changes[0]?.id}/reject`, {
        method: "POST",
        headers: adminHeaders(),
      });
      expect(rejected.headers.get("location")).toBe("/admin/pending?notice=rejected");
    });
  });

  describe("POST /admin/pending/:id/approve — update", () => {
    it("updates an existing loo from a pending update change and redirects", async () => {
      __adminRoleTestUtils.clearPermissionCache();
      const existingLoo = await fixtures.loos.create({ notes: "Before approval" });
      const change = await seedPendingUpdate(existingLoo.id, { notes: "After approval" });

      const response = await callApi(`/admin/pending/${change.id}/approve`, {
        method: "POST",
        headers: adminHeaders(),
      });

      expect(response.status).toBe(302);

      const prisma = getPrismaClient();
      const updated = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(updated?.status).toBe("approved");

      const updatedLoo = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
      expect(updatedLoo?.notes).toBe("After approval");
    });
  });

  describe("POST /admin/pending/:id/reject", () => {
    it("marks the change as rejected without touching any loos", async () => {
      __adminRoleTestUtils.clearPermissionCache();
      const change = await seedPendingCreate({ name: "Should Not Be Created" });
      const looCountBefore = await getPrismaClient().toilets.count();

      const response = await callApi(`/admin/pending/${change.id}/reject`, {
        method: "POST",
        headers: adminHeaders(),
      });

      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=rejected");

      const prisma = getPrismaClient();
      const updated = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(updated?.status).toBe("rejected");

      const looCountAfter = await prisma.toilets.count();
      expect(looCountAfter).toBe(looCountBefore);
    });
  });
});

describe("Admin pending-change integrity", () => {
  const approve = (id: string) => {
    __adminRoleTestUtils.clearPermissionCache();
    return callApi(`/admin/pending/${id}/approve`, { method: "POST", headers: adminHeaders() });
  };

  const reject = (id: string) => {
    __adminRoleTestUtils.clearPermissionCache();
    return callApi(`/admin/pending/${id}/reject`, { method: "POST", headers: adminHeaders() });
  };

  it("applies a double-submitted approval exactly once", async () => {
    const existingLoo = await fixtures.loos.create({ notes: "Before approval" });
    const change = await seedPendingUpdate(existingLoo.id, { notes: "Approved once" });
    const prisma = getPrismaClient();

    const [first, second] = await Promise.all([approve(change.id), approve(change.id)]);
    const locations = [first, second].map((r) => r.headers.get("location"));
    expect(locations).toContain("/admin/pending?notice=approved");
    expect(locations).toContain("/admin/pending?notice=already-reviewed");

    const third = await approve(change.id);
    expect(third.headers.get("location")).toBe("/admin/pending?notice=already-reviewed");

    const after = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
    expect(after?.notes).toBe("Approved once");
    // The fixture contributed once; the approval should add exactly one more entry.
    expect(after?.contributors).toHaveLength(2);
  });

  it("applies a double-submitted create approval exactly once", async () => {
    const name = `Pending Once ${Date.now()}`;
    const change = await seedPendingCreate({ name });
    const prisma = getPrismaClient();

    await Promise.all([approve(change.id), approve(change.id)]);

    const created = await prisma.toilets.findMany({ where: { name } });
    for (const loo of created) cleanupManager.trackLoo(loo.id);
    expect(created).toHaveLength(1);
  });

  it("does not approve a change that was already rejected", async () => {
    const existingLoo = await fixtures.loos.create({ notes: "Keep me" });
    const change = await seedPendingUpdate(existingLoo.id, { notes: "Rejected edit" });

    const rejected = await reject(change.id);
    expect(rejected.headers.get("location")).toBe("/admin/pending?notice=rejected");

    const approved = await approve(change.id);
    expect(approved.headers.get("location")).toBe("/admin/pending?notice=already-reviewed");

    const prisma = getPrismaClient();
    const loo = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
    expect(loo?.notes).toBe("Keep me");
    const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
    expect(row?.status).toBe("rejected");
  });

  it("does not reject a change twice", async () => {
    const change = await seedPendingCreate({ name: "Reject twice" });
    await reject(change.id);
    const second = await reject(change.id);
    expect(second.headers.get("location")).toBe("/admin/pending?notice=already-reviewed");
  });

  it("only applies the stored diff when the toilet was edited after submission", async () => {
    const existingLoo = await fixtures.loos.create({
      notes: "Original notes",
      radar: false,
      babyChange: false,
    });
    const change = await seedPendingUpdate(existingLoo.id, { notes: "Anonymous notes" });

    // An authenticated editor changes other fields in the meantime.
    const { issueToken } = getTestContext();
    const edit = await callApi(
      `/api/loos/${existingLoo.id}`,
      jsonRequest(
        "PUT",
        { radar: true, babyChange: true },
        { Authorization: `Bearer ${issueToken()}` },
      ),
    );
    expect(edit.status).toBe(200);

    const response = await approve(change.id);
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved");

    const prisma = getPrismaClient();
    const after = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
    expect(after?.notes).toBe("Anonymous notes");
    // The intervening edit survives: approval did not reset fields outside the diff.
    expect(after?.radar).toBe(true);
    expect(after?.baby_change).toBe(true);
  });

  it("skips stored fields that already match the current record", async () => {
    const existingLoo = await fixtures.loos.create({ notes: "Already there" });
    const change = await seedPendingUpdate(existingLoo.id, { notes: "Already there" });
    const prisma = getPrismaClient();
    const before = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });

    const response = await approve(change.id);
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved-noop");

    const after = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
    expect(after?.updated_at?.getTime()).toBe(before?.updated_at?.getTime());
    const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
    expect(row?.status).toBe("approved");
  });

  it("does not insert a toilet when approving an update for a missing loo", async () => {
    const missingId = randomBytes(12).toString("hex");
    const change = await seedPendingUpdate(missingId, { notes: "Ghost edit" });

    const response = await approve(change.id);
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("/admin/pending?notice=loo-missing");

    const prisma = getPrismaClient();
    const loo = await prisma.toilets.findUnique({ where: { id: missingId } });
    expect(loo).toBeNull();
    const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
    expect(row?.status).toBe("rejected");
  });

  describe("approval is bound to the version the moderator reviewed", () => {
    /**
     * Reads the reviewed-version token rendered into a change's approve form: an edit's
     * approve-fields form, or another change's approve form.
     */
    const renderedReviewedVersion = async (changeId: string): Promise<string> => {
      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi("/admin/pending", { headers: adminHeaders() });
      const html = await response.text();
      const form = new RegExp(
        `(?:action="/admin/pending/${changeId}/approve"|id="approve-fields-${changeId}")>[\\s\\S]*?name="reviewedUpdatedAt"[\\s\\S]*?value="([^"]*)"`,
      ).exec(html);
      if (!form) throw new Error(`No reviewed version rendered for change ${changeId}`);
      return form[1] ?? "";
    };

    const approveReviewed = (id: string, reviewedUpdatedAt: string) => {
      __adminRoleTestUtils.clearPermissionCache();
      return callApi(`/admin/pending/${id}/approve`, {
        method: "POST",
        headers: { ...adminHeaders(), "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ reviewedUpdatedAt }).toString(),
      });
    };

    it("renders the previewed record's updatedAt into the approve form", async () => {
      const existingLoo = await fixtures.loos.create({ notes: "Rendered version" });
      const change = await seedPendingUpdate(existingLoo.id, { notes: "Proposed" });

      const reviewed = await renderedReviewedVersion(change.id);
      expect(Date.parse(reviewed)).toBe(Date.parse(existingLoo.updatedAt ?? ""));
    });

    it("refuses to approve when the toilet was edited after the moderator reviewed it", async () => {
      const existingLoo = await fixtures.loos.create({ notes: "Reviewed notes", radar: false });
      const change = await seedPendingUpdate(existingLoo.id, { notes: "Anonymous notes" });
      const reviewed = await renderedReviewedVersion(change.id);

      // Someone edits the toilet between rendering and clicking approve.
      const { issueToken } = getTestContext();
      const edit = await callApi(
        `/api/loos/${existingLoo.id}`,
        jsonRequest("PUT", { radar: true }, { Authorization: `Bearer ${issueToken()}` }),
      );
      expect(edit.status).toBe(200);

      const prisma = getPrismaClient();
      const beforeApprove = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });

      const response = await approveReviewed(change.id, reviewed);
      expect(response.status).toBe(302);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=conflict");

      // The claim was rolled back: the change is still pending for re-review.
      const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(row?.status).toBe("pending");
      expect(row?.reviewed_by).toBeNull();
      expect(row?.reviewed_at).toBeNull();

      // And the toilet was not touched by the approval.
      const after = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
      expect(after).toEqual(beforeApprove);
      expect(after?.notes).toBe("Reviewed notes");
      expect(after?.radar).toBe(true);
    });

    it("approves when the reviewed version is still current", async () => {
      const existingLoo = await fixtures.loos.create({ notes: "Unchanged since review" });
      const change = await seedPendingUpdate(existingLoo.id, { notes: "Approved after review" });
      const reviewed = await renderedReviewedVersion(change.id);

      const response = await approveReviewed(change.id, reviewed);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=approved");

      const prisma = getPrismaClient();
      const after = await prisma.toilets.findUnique({ where: { id: existingLoo.id } });
      expect(after?.notes).toBe("Approved after review");
      const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(row?.status).toBe("approved");
    });
  });

  it("reports an unknown change id without throwing", async () => {
    const response = await approve("not-a-uuid");
    expect(response.headers.get("location")).toBe("/admin/pending?notice=not-found");
  });

  describe("GET /admin/pending moderator view", () => {
    it("shows only the changed fields, as Now and Proposed", async () => {
      const existingLoo = await fixtures.loos.create({
        name: "Diff Preview Loo",
        notes: "Old notes",
        radar: false,
      });
      const change = await seedPendingUpdate(existingLoo.id, {
        notes: "New notes",
        radar: false,
        name: "Diff Preview Loo",
      });

      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi("/admin/pending", { headers: adminHeaders() });
      const card = cardFor(await response.text(), change.id);
      expect(card).toContain("Old notes");
      expect(card).toContain("New notes");
      expect(card).toContain("<dt>Now</dt>");
      expect(card).toContain("<dt>Proposed</dt>");
      expect(card).toMatch(
        /<dt class="admin-field__name"><label class="admin-take"><input [^>]*name="take-notes"[^>]*\/> Notes<span class="visually-hidden">: approve this field<\/span><\/label><\/dt>/,
      );
      // The unchanged name and RADAR key are one line, not fields of their own.
      expect(card).not.toContain('name="take-name"');
      expect(card).not.toContain('name="take-radar"');
      expect(card).toContain("2 fields unchanged");
      expect(card).toContain(`href="/admin/loos/${existingLoo.id}">Diff Preview Loo</a>`);
    });

    it("labels deactivation as a removal request", async () => {
      const existingLoo = await fixtures.loos.create();
      await seedPendingUpdate(existingLoo.id, { active: false, removalReason: "Demolished" });

      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi("/admin/pending", { headers: adminHeaders() });
      const html = await response.text();
      expect(html).toContain('<span class="tag">Removal</span>');
      expect(html).toContain("Demolished");
    });

    it("warns when the toilet changed since the change was sent", async () => {
      const existingLoo = await fixtures.loos.create({ notes: "Stale base" });
      const record = await fixtures.pendingChanges.create({
        type: "update",
        loo_id: existingLoo.id,
        payload: { notes: "Based on an old version" },
        ip: "127.0.0.1",
        base_updated_at: new Date(Date.parse(existingLoo.updatedAt ?? "") - 60_000),
      });

      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi("/admin/pending", { headers: adminHeaders() });
      const html = await response.text();
      expect(cardFor(html, record.id)).toContain(STALE_WARNING);
    });

    it("does not warn when the toilet is unchanged since the change was sent", async () => {
      const existingLoo = await fixtures.loos.create({ notes: "Current base" });
      const record = await fixtures.pendingChanges.create({
        type: "update",
        loo_id: existingLoo.id,
        payload: { notes: "Based on the current version" },
        ip: "127.0.0.1",
        base_updated_at: new Date(existingLoo.updatedAt ?? ""),
      });

      __adminRoleTestUtils.clearPermissionCache();
      const html = await (await callApi("/admin/pending", { headers: adminHeaders() })).text();
      const card = cardFor(html, record.id);
      expect(card).toContain("Based on the current version");
      expect(card).not.toContain(STALE_WARNING);
    });

    it("names a proposed area and skips an unchanged one", async () => {
      const area = await fixtures.areas.create({ name: `Queue Area ${Date.now()}` });
      const existingLoo = await fixtures.loos.create({ notes: "Area check" });
      const { area_id: currentAreaId } = await getPrismaClient().toilets.findUniqueOrThrow({
        where: { id: existingLoo.id },
        select: { area_id: true },
      });
      const same = await seedPendingUpdate(existingLoo.id, {
        notes: "Area check",
        areaId: currentAreaId,
      });
      // Another toilet's, so each is a card of its own rather than one block.
      const otherLoo = await fixtures.loos.create({ notes: "Area check" });
      const moved = await seedPendingUpdate(otherLoo.id, {
        notes: "Area check",
        areaId: area.id,
      });

      __adminRoleTestUtils.clearPermissionCache();
      const html = await (await callApi("/admin/pending", { headers: adminHeaders() })).text();
      expect(cardFor(html, same.id)).toContain("Every field already matches the toilet.");
      const card = cardFor(html, moved.id);
      expect(card).toContain(`<span class="admin-pre">${area.name}</span>`);
      expect(card).not.toContain(area.id);
    });

    it("lists the oldest change first by default, with a Newest first toggle", async () => {
      const older = await seedPendingCreate({ name: "Queue Oldest Loo" });
      const newer = await seedPendingCreate({ name: "Queue Newest Loo" });
      const prisma = getPrismaClient();
      const now = Date.now();
      await prisma.pending_change.update({
        where: { id: older.id },
        data: { submitted_at: new Date(now - 3 * 3_600_000) },
      });
      await prisma.pending_change.update({
        where: { id: newer.id },
        data: { submitted_at: new Date(now - 60_000) },
      });

      __adminRoleTestUtils.clearPermissionCache();
      const html = await (await callApi("/admin/pending", { headers: adminHeaders() })).text();
      expect(html.indexOf("Queue Oldest Loo")).toBeGreaterThan(-1);
      expect(html.indexOf("Queue Oldest Loo")).toBeLessThan(html.indexOf("Queue Newest Loo"));
      expect(html).toContain('href="/admin/pending?order=newest">Newest first</a>');
      // The submitted time reads as words, with the full date beside it.
      expect(html).toMatch(/<time datetime="[^"]+" title="[^"]+">3 hours ago<\/time>/);
      expect(html).toContain('<span class="tag">New toilet</span>');

      __adminRoleTestUtils.clearPermissionCache();
      const newest = await (
        await callApi("/admin/pending?order=newest", { headers: adminHeaders() })
      ).text();
      expect(newest.indexOf("Queue Newest Loo")).toBeLessThan(newest.indexOf("Queue Oldest Loo"));
      expect(newest).toContain('href="/admin/pending">Oldest first</a>');
    });

    it("never shows the submitter's IP address or Auth0 sub", async () => {
      const existingLoo = await fixtures.loos.create({ notes: "Private source" });
      await fixtures.pendingChanges.create({
        type: "update",
        loo_id: existingLoo.id,
        payload: { notes: "Sent from a known address" },
        ip: "203.0.113.77",
        submitted_by: "visible-contributor",
        submitter_sub: "auth0|private-submitter-sub",
      });
      // A signed-in user with no name is recorded under their sub.
      await fixtures.pendingChanges.create({
        type: "update",
        loo_id: existingLoo.id,
        payload: { notes: "Sent without a name" },
        submitted_by: "auth0|unnamed-submitter-sub",
        submitter_sub: "auth0|unnamed-submitter-sub",
      });
      // Not signed in: sent before an account was needed.
      const anonymous = await seedPendingUpdate(existingLoo.id, { notes: "Sent anonymously" });

      __adminRoleTestUtils.clearPermissionCache();
      const html = await (await callApi("/admin/pending", { headers: adminHeaders() })).text();
      // What is shown, in this toilet's block; what is never shown, nowhere on the page.
      const block = blockFor(html, existingLoo.id);
      expect(block).toContain("visible-contributor");
      expect(block).toContain("Not signed in");
      expect(block).toContain("Signed-in user (no name)");
      expect(html).not.toContain("203.0.113.77");
      expect(html).not.toContain("127.0.0.1");
      expect(html).not.toContain("private-submitter-sub");
      expect(html).not.toContain("unnamed-submitter-sub");
      expect(html).not.toContain(">IP<");
      // The moderator's own sub is not shown either.
      expect(html).not.toContain("auth0|test-admin");
      expect(anonymous.ip).toBe("127.0.0.1");
    });

    it("returns to the same page and order after a decision", async () => {
      const change = await seedPendingCreate({ name: "Return To Page" });
      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi(`/admin/pending/${change.id}/reject`, {
        method: "POST",
        headers: { ...adminHeaders(), "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ page: "2", order: "newest" }).toString(),
      });
      expect(response.headers.get("location")).toBe(
        "/admin/pending?page=2&order=newest&notice=rejected",
      );

      __adminRoleTestUtils.clearPermissionCache();
      const notice = await callApi("/admin/pending?notice=rejected", { headers: adminHeaders() });
      expect(await notice.text()).toContain("Rejected.");
    });

    it("shows the notice for a completed review", async () => {
      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi("/admin/pending?notice=already-reviewed", {
        headers: adminHeaders(),
      });
      const html = await response.text();
      expect(html).toContain("already been reviewed");
    });
  });
});

/**
 * Several changes to one toilet waiting at once are one entry of the queue, where the oldest of
 * them sits, in the order they were sent: a row per change, then their fields (listForReview,
 * blockRows in src/admin/pages/pending/format.ts).
 */
describe("Admin pending-change: changes to one toilet, together", () => {
  const seeded: string[] = [];

  // Deleted after each test, so later tests' cards stay on the queue's first page.
  afterEach(async () => {
    await getPrismaClient().pending_change.deleteMany({ where: { id: { in: seeded.splice(0) } } });
  });

  /** A change sent `minute` minutes into 2000, so it comes first in the oldest-first queue. */
  const seed = async (
    type: "create" | "update" | "remove" | "restore",
    looId: string | null,
    payload: Prisma.InputJsonObject,
    minute: number,
    sender: { ip?: string | null; submitter_sub?: string; submitted_by?: string } = {},
  ) => {
    const record = await fixtures.pendingChanges.create({
      type,
      loo_id: looId,
      payload,
      ip: "127.0.0.1",
      ...sender,
      submitted_at: new Date(Date.UTC(2000, 0, 1, 0, minute)),
    });
    seeded.push(record.id);
    return record;
  };

  const listForReview = (
    options: { page?: number; pageSize?: number; order?: "oldest" | "newest" } = {},
  ) =>
    new PendingChangeService(getPrismaClient()).listForReview({
      order: "oldest",
      pageSize: 200,
      ...options,
    });

  /** The page's entries as change ids, keeping only the changes this test seeded. */
  const ownEntries = (page: ReviewPage) =>
    page.entries
      .map((entry) => entry.map(({ change }) => change.id).filter((id) => seeded.includes(id)))
      .filter((entry) => entry.length > 0);

  /** A toilet's block in the queue's HTML. */
  const queuePage = async () => {
    __adminRoleTestUtils.clearPermissionCache();
    return (await callApi("/admin/pending", { headers: adminHeaders() })).text();
  };

  describe("listForReview", () => {
    it("puts every change to a toilet where its oldest sits, in sent order, never a new toilet", async () => {
      const loo = await fixtures.loos.create();
      const other = await fixtures.loos.create();
      const first = await seed("update", loo.id, { notes: "First" }, 0);
      const create = await seed("create", null, { name: "New", location: uniqueLocation() }, 1);
      const alone = await seed("update", other.id, { notes: "Alone" }, 2);
      const second = await seed("update", loo.id, { notes: "Second" }, 3);
      const sameCreate = await seed("create", null, { name: "New", location: uniqueLocation() }, 4);
      const removal = await seed("remove", loo.id, { reason: "does_not_exist" }, 5);

      const together = [first.id, second.id, removal.id];
      expect(ownEntries(await listForReview())).toEqual([
        together,
        [create.id],
        [alone.id],
        [sameCreate.id],
      ]);
      // Newest first places the block by its oldest change too, and keeps it in sent order.
      expect(ownEntries(await listForReview({ order: "newest" }))).toEqual([
        [sameCreate.id],
        [alone.id],
        [create.id],
        together,
      ]);
    });

    it("counts entries for paging, so a toilet's changes are never split across pages", async () => {
      const loo = await fixtures.loos.create();
      const first = await seed("update", loo.id, { notes: "First" }, 0);
      const create = await seed("create", null, { name: "New", location: uniqueLocation() }, 1);
      const second = await seed("update", loo.id, { notes: "Second" }, 2);
      const third = await seed("update", loo.id, { notes: "Third" }, 3);
      const lastCreate = await seed(
        "create",
        null,
        { name: "Later", location: uniqueLocation() },
        4,
      );
      const service = new PendingChangeService(getPrismaClient());

      const one = await listForReview({ page: 1, pageSize: 1 });
      expect(one.entries.map((entry) => entry.map(({ change }) => change.id))).toEqual([
        [first.id, second.id, third.id],
      ]);
      expect((await listForReview({ page: 2, pageSize: 1 })).entries).toEqual([
        [expect.objectContaining({ change: expect.objectContaining({ id: create.id }) })],
      ]);
      expect(
        (await listForReview({ page: 3, pageSize: 1 })).entries.map((entry) =>
          entry.map(({ change }) => change.id),
        ),
      ).toEqual([[lastCreate.id]]);

      // The count says changes; the pages count entries.
      const total = await service.countPending();
      expect(one.total).toBe(total);
      const twoPerPage = await listForReview({ page: 1, pageSize: 2 });
      expect(twoPerPage.entries).toHaveLength(2);
      expect(twoPerPage.pageCount).toBe(Math.ceil(one.pageCount / 2));
      expect(one.pageCount).toBeLessThan(total);
    });

    it("says which changes come from the same sender, as a position only", async () => {
      const loo = await fixtures.loos.create();
      const account = { submitter_sub: "auth0|same-sender", submitted_by: "same-sender" };
      const address = { ip: "203.0.113.5" };
      await seed("update", loo.id, { notes: "1" }, 0, account);
      await seed("update", loo.id, { notes: "2" }, 1, address);
      await seed("update", loo.id, { notes: "3" }, 2, account);
      await seed("update", loo.id, { notes: "4" }, 3, address);
      // 2 and 4 (and 5 and 6) were sent without an account, before one was needed.
      // Not signed in and no IP: never the same as anyone.
      await seed("update", loo.id, { notes: "5" }, 4, { ip: null });
      await seed("update", loo.id, { notes: "6" }, 5, { ip: null });
      // Signed in from the same IP as 2 is not 2's sender.
      await seed("update", loo.id, { notes: "7" }, 6, { ...address, submitter_sub: "auth0|other" });

      const entry = (await listForReview()).entries.find((items) =>
        items.some(({ change }) => change.loo_id === loo.id),
      );
      expect(entry?.map(({ sameSenderAs }) => sameSenderAs)).toEqual([
        undefined,
        undefined,
        { position: 1, by: "account" },
        { position: 2, by: "address" },
        undefined,
        undefined,
        undefined,
      ]);

      // The page states one account as fact and one address only as a possibility.
      const block = blockFor(await queuePage(), loo.id);
      expect(block).toContain("<span>Same account as change 1</span>");
      expect(block).toContain("<span>Possibly the same sender as change 2</span>");
      expect(block).not.toContain("203.0.113.5");
    });
  });

  describe("GET /admin/pending", () => {
    it("shows one block per toilet: each change's row, then the fields, conflicts and each decision", async () => {
      const loo = await fixtures.loos.create({ name: "Block Loo", notes: "Now notes" });
      const older = await seed(
        "update",
        loo.id,
        { name: "Older name", notes: "Older notes", radar: true },
        0,
        { submitter_sub: "auth0|block-sender", submitted_by: "block-sender" },
      );
      const removal = await seed("remove", loo.id, { reason: "does_not_exist" }, 1);
      const newer = await seed("update", loo.id, { notes: "Newer notes", name: "Older name" }, 2, {
        submitter_sub: "auth0|block-sender",
        submitted_by: "block-sender",
      });
      const alone = await seed("update", (await fixtures.loos.create()).id, { notes: "Alone" }, 3);

      const html = await queuePage();
      const block = blockFor(html, loo.id);
      expect(block).toContain('<span class="tag">3 changes</span>');
      expect(block).toContain(`href="/admin/loos/${loo.id}">Block Loo</a>`);
      expect(block).toContain('<h3 class="admin-block__title">Change 2 · Removal</h3>');
      expect(block).toContain("Does not exist");
      expect(block).toContain("<dt>Change 1</dt>");
      expect(block).toContain("<dt>Change 3</dt>");
      expect(block).toContain("<span>Same account as change 1</span>");
      // The changes' rows come before the fields.
      expect(block.indexOf('<ul class="admin-block-list">')).toBeLessThan(
        block.indexOf('<dl class="admin-fields">'),
      );
      expect(block).toContain('<dt class="admin-field__name">RADAR key</dt>');
      // Both set the notes, differently, which the field says once; both set the same name.
      expect(block).toMatch(
        /<dt class="admin-field__name">Notes<span class="admin-field__note">[\s\S]*?<strong>Changes 1 and 3 differ\. Choose one\.<\/strong>/,
      );
      expect(block.match(/differ\. Choose one\./g)).toHaveLength(1);
      expect(block).toContain('<dt class="admin-field__name">Name</dt>');
      expect(block).not.toContain("ends as");
      // Edits in the fields are approved through the block's one form; each keeps Reject.
      expect(block).toContain(`id="approve-fields-toilet-${loo.id}"`);
      expect(block).toContain("Approve selected");
      expect(block).toContain(`action="/admin/pending/${removal.id}/approve"`);
      for (const change of [older, newer]) {
        expect(block).not.toContain(`action="/admin/pending/${change.id}/approve"`);
      }
      for (const change of [older, removal, newer]) {
        expect(block).toContain(`action="/admin/pending/${change.id}/reject"`);
      }
      expect(block).not.toContain("block-sender-sub");
      expect(block).not.toContain("auth0|");
      expect(block).not.toContain("127.0.0.1");
      expect(html).not.toContain(`id="change-${older.id}"`);
      expect(cardFor(html, alone.id)).toContain("Alone");
    });

    it("lists an unreadable change in a block with where it failed, outside the fields", async () => {
      const loo = await fixtures.loos.create({ notes: "Now" });
      await seed("update", loo.id, { notes: "Readable" }, 0);
      const unreadable = await seed("update", loo.id, { notes: "Hidden", notAField: true }, 1);

      const block = blockFor(await queuePage(), loo.id);
      expect(block).toContain('<h3 class="admin-block__title">Change 2 · Edit</h3>');
      expect(block).toContain("This change could not be read, so it cannot be applied.");
      expect(block).toContain("Where it failed: the change (unrecognized_keys)");
      expect(block).not.toContain("Hidden");
      expect(block).not.toContain("<dt>Change 2</dt>");
      expect(block).toContain(`action="/admin/pending/${unreadable.id}/approve"`);
    });
  });
});

/**
 * Approving chosen fields (POST /admin/pending/approve-fields, approveChosenFields): only the
 * ticked fields are written, each as its change's submitter, in one transaction.
 */
describe("Admin pending-change: approving chosen fields", () => {
  const seeded: string[] = [];

  afterEach(async () => {
    await getPrismaClient().pending_change.deleteMany({ where: { id: { in: seeded.splice(0) } } });
  });

  const seed = async (
    type: "create" | "update" | "remove",
    looId: string | null,
    payload: Prisma.InputJsonObject,
    minute: number,
    sender: { submitter_sub?: string; submitted_by?: string } = {},
  ) => {
    const record = await fixtures.pendingChanges.create({
      type,
      loo_id: looId,
      payload,
      ip: "127.0.0.1",
      ...sender,
      submitted_at: new Date(Date.UTC(2000, 0, 1, 0, minute)),
    });
    seeded.push(record.id);
    return record;
  };

  const postFields = (fields: Record<string, string | string[]>) => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) {
      for (const one of [value].flat()) body.append(key, one);
    }
    __adminRoleTestUtils.clearPermissionCache();
    return callApi("/admin/pending/approve-fields", {
      method: "POST",
      headers: { ...adminHeaders(), "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
    });
  };

  const statusOf = async (id: string) =>
    (await getPrismaClient().pending_change.findUniqueOrThrow({ where: { id } })).status;

  /** The toilet's columns a test compares, as stored. */
  const stored = async (id: string) => {
    const row = await getPrismaClient().toilets.findUniqueOrThrow({ where: { id } });
    return {
      name: row.name,
      notes: row.notes,
      radar: row.radar,
      accessible: row.accessible,
      contributors: row.contributors,
      updated_at: row.updated_at?.toISOString(),
    };
  };

  /** Who each audit snapshot of a toilet credits, oldest first: the sub and the last contributor. */
  const snapshots = async (id: string) =>
    getPrismaClient().$queryRaw<Array<{ sub: string | null; contributor: string | null }>>`
      SELECT record ->> 'updated_by_sub' AS sub, record -> 'contributors' ->> -1 AS contributor
      FROM audit.record_version
      WHERE record ->> 'id' = ${id}
      ORDER BY ts, id
    `;

  it("writes only the ticked fields of an edit, as its submitter, and closes it", async () => {
    const loo = await fixtures.loos.create({ name: "Picked", notes: "Kept notes", radar: false });
    const change = await seed(
      "update",
      loo.id,
      { name: "Renamed", notes: "Unticked notes", radar: true },
      0,
      { submitter_sub: "auth0|field-picker", submitted_by: "field-picker" },
    );
    const before = await snapshots(loo.id);

    // The card offers a ticked box per field, and the toilet's version, on one form.
    __adminRoleTestUtils.clearPermissionCache();
    const card = cardFor(
      await (await callApi("/admin/pending", { headers: adminHeaders() })).text(),
      change.id,
    );
    const form = `form="approve-fields-${change.id}"`;
    for (const field of ["name", "notes", "radar"]) {
      expect(card).toContain(
        `<input type="checkbox" ${form} name="take-${field}" value="${change.id}" checked=""/>`,
      );
    }
    const reviewed = /name="reviewedUpdatedAt" value="([^"]*)"/.exec(card)?.[1] ?? "";
    expect(Date.parse(reviewed)).toBe(Date.parse(loo.updatedAt ?? ""));

    const response = await postFields({
      reviewedUpdatedAt: reviewed,
      "take-name": change.id,
      "take-radar": change.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved-fields");
    expect(await stored(loo.id)).toMatchObject({
      name: "Renamed",
      radar: true,
      notes: "Kept notes",
    });
    expect(await statusOf(change.id)).toBe("approved");
    const after = await snapshots(loo.id);
    expect(after.slice(before.length)).toEqual([
      { sub: "auth0|field-picker", contributor: "field-picker" },
    ]);
  });

  it("with every field ticked, writes what approving the whole change writes", async () => {
    const make = async () => {
      const loo = await fixtures.loos.create({ name: "Same", notes: "Same notes", radar: false });
      const change = await seed(
        "update",
        loo.id,
        { name: "Both ways", notes: "Same notes", radar: true },
        seeded.length,
        { submitter_sub: "auth0|whole-or-fields", submitted_by: "whole-or-fields" },
      );
      return { loo, change };
    };
    const whole = await make();
    const fields = await make();

    __adminRoleTestUtils.clearPermissionCache();
    const wholeResponse = await callApi(`/admin/pending/${whole.change.id}/approve`, {
      method: "POST",
      headers: { ...adminHeaders(), "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ reviewedUpdatedAt: whole.loo.updatedAt ?? "" }).toString(),
    });
    const fieldsResponse = await postFields({
      reviewedUpdatedAt: fields.loo.updatedAt ?? "",
      "take-name": fields.change.id,
      "take-notes": fields.change.id,
      "take-radar": fields.change.id,
    });
    expect(wholeResponse.headers.get("location")).toBe("/admin/pending?notice=approved");
    expect(fieldsResponse.headers.get("location")).toBe("/admin/pending?notice=approved-fields");
    const { updated_at: _a, ...wholeRow } = await stored(whole.loo.id);
    const { updated_at: _b, ...fieldsRow } = await stored(fields.loo.id);
    expect(fieldsRow).toEqual(wholeRow);
    expect(await statusOf(fields.change.id)).toBe(await statusOf(whole.change.id));
    expect((await snapshots(fields.loo.id)).at(-1)).toEqual((await snapshots(whole.loo.id)).at(-1));
  });

  it("applies nothing and says so when no field is ticked", async () => {
    const loo = await fixtures.loos.create({ notes: "Untouched" });
    const change = await seed("update", loo.id, { notes: "Not taken" }, 0);
    const before = await stored(loo.id);

    for (const fields of <Record<string, string>[]>[
      { reviewedUpdatedAt: loo.updatedAt ?? "" },
      { reviewedUpdatedAt: loo.updatedAt ?? "", "take-notes": "" },
    ]) {
      const response = await postFields(fields);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=nothing-chosen");
    }
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(change.id)).toBe("pending");

    __adminRoleTestUtils.clearPermissionCache();
    const notice = await callApi("/admin/pending?notice=nothing-chosen", {
      headers: adminHeaders(),
    });
    expect(await notice.text()).toContain(
      "Nothing was applied. Tick at least one field, or reject.",
    );
  });

  it("refuses a field the change does not set, or a change that is not an edit", async () => {
    const loo = await fixtures.loos.create({ notes: "Untouched", accessible: false });
    const change = await seed("update", loo.id, { notes: "Proposed" }, 0);
    const removal = await seed("remove", loo.id, { reason: "does_not_exist" }, 1);
    const create = await seed(
      "create",
      null,
      { name: "Whole or nothing", location: uniqueLocation() },
      2,
    );
    const before = await stored(loo.id);
    const reviewedUpdatedAt = loo.updatedAt ?? "";

    for (const fields of <Record<string, string>[]>[
      // The stored change does not set it, whatever else is chosen with it.
      { reviewedUpdatedAt, "take-notes": change.id, "take-accessible": change.id },
      // A removal, or a new toilet, is approved whole: none of its fields can be chosen.
      { reviewedUpdatedAt, "take-notes": removal.id },
      { reviewedUpdatedAt, "take-name": create.id },
    ]) {
      const response = await postFields(fields);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=choice-refused");
    }
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(change.id)).toBe("pending");
    expect(await statusOf(removal.id)).toBe("pending");
    expect(await statusOf(create.id)).toBe("pending");
  });

  it("refuses an unknown field, two changes for one field, or a bad id, with a 400", async () => {
    const loo = await fixtures.loos.create({ notes: "Untouched" });
    const change = await seed("update", loo.id, { notes: "Proposed" }, 0);
    const other = await seed("update", loo.id, { notes: "Other" }, 1);
    const before = await stored(loo.id);
    const reviewedUpdatedAt = loo.updatedAt ?? "";

    for (const fields of <Record<string, string | string[]>[]>[
      { reviewedUpdatedAt, "take-notes": change.id, "take-contributors": change.id },
      { reviewedUpdatedAt, "take-notes": [change.id, other.id] },
      { reviewedUpdatedAt, "take-notes": "not-a-change" },
      // No reviewed version: never applied unchecked.
      { "take-notes": change.id },
    ]) {
      const response = await postFields(fields);
      expect(response.status).toBe(400);
    }
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(change.id)).toBe("pending");
    expect(await statusOf(other.id)).toBe("pending");
  });

  it("takes fields from several changes oldest first, each as its submitter; leaves the unpicked one waiting", async () => {
    const loo = await fixtures.loos.create({ name: "Block", notes: "Now", radar: false });
    const first = await seed("update", loo.id, { name: "From first", notes: "First notes" }, 0, {
      submitter_sub: "auth0|first-sender",
      submitted_by: "first-sender",
    });
    const second = await seed("update", loo.id, { notes: "Second notes", radar: true }, 1, {
      submitter_sub: "auth0|second-sender",
      submitted_by: "second-sender",
    });
    const third = await seed("update", loo.id, { name: "From third" }, 2);
    const before = await snapshots(loo.id);

    // The block's form: name and notes are set by two changes each, so they are radio buttons.
    __adminRoleTestUtils.clearPermissionCache();
    const html = await (await callApi("/admin/pending", { headers: adminHeaders() })).text();
    const form = `form="approve-fields-toilet-${loo.id}"`;
    expect(html).toContain(
      `<input type="radio" ${form} name="take-name" value="${third.id}" checked=""/>`,
    );
    expect(html).toContain(`<input type="radio" ${form} name="take-name" value="${first.id}"/>`);
    expect(html).toContain(
      `<input type="radio" ${form} name="take-notes" value="${second.id}" checked=""/>`,
    );
    expect(html).toContain(
      `<input type="checkbox" ${form} name="take-radar" value="${second.id}" checked=""/>`,
    );

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      "take-name": first.id,
      "take-notes": second.id,
      "take-radar": "",
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved-fields");
    __adminRoleTestUtils.clearPermissionCache();
    const notice = await callApi("/admin/pending?notice=approved-fields", {
      headers: adminHeaders(),
    });
    expect(await notice.text()).toContain("Approved. The ticked fields are live.");
    expect(await stored(loo.id)).toMatchObject({
      name: "From first",
      notes: "Second notes",
      radar: false,
    });
    expect(await statusOf(first.id)).toBe("approved");
    expect(await statusOf(second.id)).toBe("approved");
    expect(await statusOf(third.id)).toBe("pending");
    expect((await snapshots(loo.id)).slice(before.length)).toEqual([
      { sub: "auth0|first-sender", contributor: "first-sender" },
      { sub: "auth0|second-sender", contributor: "second-sender" },
    ]);
  });

  it("applies nothing when the toilet changed since the page was shown", async () => {
    const loo = await fixtures.loos.create({ notes: "Reviewed", radar: false });
    const first = await seed("update", loo.id, { notes: "First" }, 0);
    const second = await seed("update", loo.id, { radar: true }, 1);
    await fixtures.loos.update(loo.id, { name: "Edited meanwhile" }, "someone");
    const before = await stored(loo.id);

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      "take-notes": first.id,
      "take-radar": second.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=conflict");
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(first.id)).toBe("pending");
    expect(await statusOf(second.id)).toBe("pending");
  });

  it("applies nothing when the toilet changed since the page was shown, even after a no-op edit", async () => {
    const loo = await fixtures.loos.create({ name: "Same name", notes: "Reviewed" });
    // The first chosen edit sets the name the toilet already has: it writes nothing.
    const noop = await seed("update", loo.id, { name: "Same name" }, 0);
    const edit = await seed("update", loo.id, { notes: "Edit" }, 1);
    await fixtures.loos.update(loo.id, { radar: true }, "someone");
    const before = await stored(loo.id);

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      "take-name": noop.id,
      "take-notes": edit.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=conflict");
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(noop.id)).toBe("pending");
    expect(await statusOf(edit.id)).toBe("pending");
  });

  it("posts what the block ticks by default, and writes each ticked value", async () => {
    const loo = await fixtures.loos.create({ name: "Default Loo", notes: "Now", radar: false });
    // Both set the notes: the later is chosen, so nothing of the first is ticked.
    const first = await seed("update", loo.id, { notes: "First" }, 0);
    const second = await seed("update", loo.id, { notes: "Second", radar: true }, 1);
    const third = await seed("update", loo.id, { name: "Renamed" }, 2);
    const changes = [first, second, third];

    // Exactly what the browser sends: the form's hidden fields, and every checked box and
    // radio button that names the form.
    __adminRoleTestUtils.clearPermissionCache();
    const block = blockFor(
      await (await callApi("/admin/pending", { headers: adminHeaders() })).text(),
      loo.id,
    );
    const formId = `approve-fields-toilet-${loo.id}`;
    const form = new RegExp(`<form [^>]*id="${formId}">([\\s\\S]*?)</form>`).exec(block)?.[1] ?? "";
    const attribute = (input: string, name: string) =>
      new RegExp(`${name}="([^"]*)"`).exec(input)?.[1] ?? "";
    const body: Record<string, string | string[]> = {};
    const add = (input: string) => {
      const name = attribute(input, "name");
      const value = attribute(input, "value");
      const had = body[name];
      body[name] = had === undefined ? value : [had, value].flat();
    };
    for (const [input] of form.matchAll(/<input [^>]*type="hidden"[^>]*>/g)) add(input);
    for (const [input] of block.matchAll(/<input [^>]*>/g)) {
      if (input.includes(`form="${formId}"`) && input.includes('checked=""')) add(input);
    }
    expect(body).toEqual({
      reviewedUpdatedAt: expect.any(String),
      // Every edit in the fields, so the one with nothing ticked is decided too.
      edit: [first.id, second.id, third.id],
      "take-name": third.id,
      "take-notes": second.id,
      "take-radar": second.id,
    });

    const response = await postFields(body);
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved-fields");
    const after = await stored(loo.id);
    for (const [key, changeId] of Object.entries(body)) {
      if (!key.startsWith("take-") || typeof changeId !== "string") continue;
      const field = key.slice("take-".length) as "name" | "notes" | "radar";
      const change = changes.find(({ id }) => id === changeId);
      if (!change) throw new Error(`No change ${changeId} in the block`);
      expect(after[field], field).toEqual((change.payload as Record<string, unknown>)[field]);
    }
    // The first lost the notes to the second and had nothing else: the block rejects it.
    expect(await statusOf(first.id)).toBe("rejected");
    expect(await statusOf(second.id)).toBe("approved");
    expect(await statusOf(third.id)).toBe("approved");
  });

  it("rejects every edit a block decides when nothing is taken, and writes nothing", async () => {
    const from = uniqueLocation();
    const loo = await fixtures.loos.create({ location: from });
    // Two edits moving the toilet to different places; "Keep as it is" posts no take-location.
    const one = await seed(
      "update",
      loo.id,
      { location: { lat: from.lat + 0.001, lng: from.lng } },
      0,
    );
    const two = await seed(
      "update",
      loo.id,
      { location: { lat: from.lat, lng: from.lng + 0.001 } },
      1,
    );
    const before = await stored(loo.id);
    const location = async () =>
      (await getPrismaClient().toilets.findUniqueOrThrow({ where: { id: loo.id } })).location;
    const whereBefore = await location();

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      edit: [one.id, two.id],
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=rejected");
    expect(await stored(loo.id)).toEqual(before);
    expect(await location()).toEqual(whereBefore);
    for (const change of [one, two]) {
      // As the change's own Reject records it.
      expect(
        await getPrismaClient().pending_change.findUniqueOrThrow({ where: { id: change.id } }),
      ).toMatchObject({
        status: "rejected",
        reviewed_by: "auth0|test-admin",
        reviewed_at: expect.any(Date),
      });
    }
  });

  it("refuses a listed change that is another toilet's or not an edit, or a taken one not listed", async () => {
    const loo = await fixtures.loos.create({ notes: "Untouched" });
    const other = await fixtures.loos.create({ notes: "Other" });
    const edit = await seed("update", loo.id, { notes: "Proposed" }, 0);
    const elsewhere = await seed("update", other.id, { notes: "Elsewhere" }, 1);
    const removal = await seed("remove", loo.id, { reason: "does_not_exist" }, 2);
    const unlisted = await seed("update", loo.id, { radar: true }, 3);
    const before = await stored(loo.id);
    const reviewedUpdatedAt = loo.updatedAt ?? "";

    for (const fields of [
      { reviewedUpdatedAt, edit: [edit.id, elsewhere.id] },
      { reviewedUpdatedAt, edit: [edit.id, removal.id] },
    ]) {
      const response = await postFields(fields);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=choice-refused");
    }
    // A taken change must be one the form lists.
    const response = await postFields({
      reviewedUpdatedAt,
      edit: [edit.id],
      "take-radar": unlisted.id,
    });
    expect(response.status).toBe(400);
    expect(await stored(loo.id)).toEqual(before);
    for (const change of [edit, elsewhere, removal, unlisted]) {
      expect(await statusOf(change.id)).toBe("pending");
    }
  });

  it("rejects nothing when the toilet changed since the page was shown", async () => {
    const loo = await fixtures.loos.create({ notes: "Reviewed" });
    const one = await seed("update", loo.id, { notes: "One" }, 0);
    const two = await seed("update", loo.id, { notes: "Two" }, 1);
    await fixtures.loos.update(loo.id, { name: "Edited meanwhile" }, "someone");
    const before = await stored(loo.id);

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      edit: [one.id, two.id],
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=conflict");
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(one.id)).toBe("pending");
    expect(await statusOf(two.id)).toBe("pending");
  });

  it("decides nothing when a listed edit was already reviewed, as with a taken one", async () => {
    const loo = await fixtures.loos.create({ notes: "Now" });
    const one = await seed("update", loo.id, { notes: "One" }, 0);
    const two = await seed("update", loo.id, { notes: "Two" }, 1);
    __adminRoleTestUtils.clearPermissionCache();
    await callApi(`/admin/pending/${one.id}/reject`, { method: "POST", headers: adminHeaders() });
    const before = await stored(loo.id);

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      edit: [one.id, two.id],
      "take-notes": two.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=already-reviewed");
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(two.id)).toBe("pending");
  });

  it("returns to the same page and order after approving fields", async () => {
    const loo = await fixtures.loos.create({ notes: "Now" });
    const change = await seed("update", loo.id, { notes: "Later" }, 0);
    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      "take-notes": change.id,
      page: "2",
      order: "newest",
    });
    expect(response.headers.get("location")).toBe(
      "/admin/pending?page=2&order=newest&notice=approved-fields",
    );
  });

  it("rejects a chosen edit whose toilet no longer exists", async () => {
    const change = await seed("update", randomBytes(12).toString("hex"), { notes: "Nowhere" }, 0);
    const response = await postFields({ reviewedUpdatedAt: "", "take-notes": change.id });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=loo-missing");
    expect(await statusOf(change.id)).toBe("rejected");
  });

  it("applies nothing when a chosen change cannot be read", async () => {
    const loo = await fixtures.loos.create({ notes: "Now" });
    const readable = await seed("update", loo.id, { notes: "Readable" }, 0);
    const unreadable = await seed("update", loo.id, { notes: 5 }, 1);
    const before = await stored(loo.id);
    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      "take-notes": readable.id,
      "take-radar": unreadable.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=unreadable");
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(readable.id)).toBe("pending");
    expect(await statusOf(unreadable.id)).toBe("pending");
  });

  it("applies nothing when one of the chosen changes was already reviewed", async () => {
    const loo = await fixtures.loos.create({ notes: "Now", radar: false });
    const first = await seed("update", loo.id, { notes: "First" }, 0);
    const second = await seed("update", loo.id, { radar: true }, 1);
    __adminRoleTestUtils.clearPermissionCache();
    await callApi(`/admin/pending/${second.id}/reject`, {
      method: "POST",
      headers: adminHeaders(),
    });
    const before = await stored(loo.id);

    const response = await postFields({
      reviewedUpdatedAt: loo.updatedAt ?? "",
      "take-notes": first.id,
      "take-radar": second.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=already-reviewed");
    expect(await stored(loo.id)).toEqual(before);
    expect(await statusOf(first.id)).toBe("pending");
  });

  it("refuses changes to different toilets in one approval", async () => {
    const one = await fixtures.loos.create({ notes: "One" });
    const two = await fixtures.loos.create({ notes: "Two" });
    const first = await seed("update", one.id, { notes: "First" }, 0);
    const second = await seed("update", two.id, { radar: true }, 1);
    const before = [await stored(one.id), await stored(two.id)];

    const response = await postFields({
      reviewedUpdatedAt: one.updatedAt ?? "",
      "take-notes": first.id,
      "take-radar": second.id,
    });
    expect(response.headers.get("location")).toBe("/admin/pending?notice=choice-refused");
    expect([await stored(one.id), await stored(two.id)]).toEqual(before);
    expect(await statusOf(first.id)).toBe("pending");
    expect(await statusOf(second.id)).toBe("pending");
  });
});

/** What a card says about its change beyond the fields: a move, the toilets near a new one, who sent it, and what changed on the toilet since. */
describe("Admin pending-change: what a card says", () => {
  const seeded: string[] = [];
  const SITE = "http://localhost:4321";

  // Deleted after each test, so later tests' cards stay on the queue's first page.
  afterEach(async () => {
    await getPrismaClient().pending_change.deleteMany({ where: { id: { in: seeded.splice(0) } } });
  });

  /** A change sent `minute` minutes into 2000, so it comes first in the oldest-first queue. */
  const seed = async (
    data: Omit<Prisma.pending_changeUncheckedCreateInput, "payload"> & {
      payload: Prisma.InputJsonObject;
    },
    minute: number,
  ) => {
    const record = await fixtures.pendingChanges.create({
      ip: "127.0.0.1",
      ...data,
      submitted_at: new Date(Date.UTC(2000, 0, 1, 0, minute)),
    });
    seeded.push(record.id);
    return record;
  };

  const queuePage = async (env: { PUBLIC_SITE_URL?: string } = { PUBLIC_SITE_URL: SITE }) => {
    __adminRoleTestUtils.clearPermissionCache();
    return (await callApi("/admin/pending", { headers: adminHeaders() }, { env })).text();
  };

  /** The site map link as it appears in an attribute. */
  const mapHref = (point: { lat: number; lng: number }) =>
    `href="${SITE}${mapViewPath(point).replaceAll("&", "&amp;")}"`;

  /** A point `metres` north of `from`. */
  const north = (from: { lat: number; lng: number }, metres: number) => ({
    lat: from.lat + metres / 111_195,
    lng: from.lng,
  });

  it("says what the queue holds, with why a change is queued collapsed under it", async () => {
    const html = await queuePage();
    expect(html).toContain(
      '<p class="admin-page-header__description">Changes waiting for a moderator. Approve one to put it live.</p>',
    );
    for (const text of [
      "<summary>Why a change is queued</summary>",
      "<li>The sender is blocked, or their account could not be checked.</li>",
      "<li>It was sent without an account, before one was needed (&quot;Not signed in&quot;).</li>",
      "<li>It moves a toilet more than 50 m and the sender is not an admin.</li>",
      "<li>It is a removal, restore or move past the account&#39;s daily limit.</li>",
      "<li>Every change is queued while write_mode is queue.</li>",
    ]) {
      expect(html).toContain(text);
    }
    expect(html).toContain('<details class="admin-box admin-details">');
    expect(html).not.toContain('<details class="admin-box admin-details" open');
  });

  it("says how far and which way a move goes, and never guesses why it was queued", async () => {
    const make = async () => {
      const from = uniqueLocation();
      return { from, loo: await fixtures.loos.create({ location: from }) };
    };
    const [a, b, c] = [await make(), await make(), await make()];
    const signedIn = await seed(
      {
        type: "update",
        loo_id: a.loo.id,
        payload: { location: north(a.from, 111.195) },
        submitted_by: "far-mover",
        submitter_sub: "auth0|far-mover",
      },
      0,
    );
    // No submitter: sent before an account was needed.
    const anonymous = await seed(
      { type: "update", loo_id: b.loo.id, payload: { location: north(b.from, 111.195) } },
      1,
    );
    const small = await seed(
      {
        type: "update",
        loo_id: c.loo.id,
        payload: { location: north(c.from, 22) },
        submitted_by: "near-mover",
        submitter_sub: "auth0|near-mover",
      },
      2,
    );

    const html = await queuePage();
    const signedInCard = cardFor(html, signedIn.id);
    expect(signedInCard).toContain("Moved 111 m north (more than 50 m)");
    // Why it was queued is not stored: the distance is a fact of the change, not a reason.
    expect(signedInCard).not.toContain("Queued as");
    expect(signedInCard).toContain(mapHref(north(a.from, 111.195)));
    expect(signedInCard).toContain("Open on the map");

    const anonymousCard = cardFor(html, anonymous.id);
    expect(anonymousCard).toContain("Moved 111 m north (more than 50 m)");
    expect(anonymousCard).toContain("<strong>Not signed in</strong>");
    expect(anonymousCard).not.toContain("Queued as");

    const smallCard = cardFor(html, small.id);
    expect(smallCard).toContain("Moved 22 m north");
    expect(smallCard).not.toContain("more than 50 m");
    expect(smallCard).not.toContain("Queued as");

    // Without the site's URL there is no map link, and the rest still reads.
    const siteless = cardFor(await queuePage({}), signedIn.id);
    expect(siteless).toContain("Moved 111 m north (more than 50 m)");
    expect(siteless).not.toContain("Open on the map");
  });

  it("lists the toilets on the map near a new one, nearest first, with a map link", async () => {
    const spot = uniqueLocation();
    const closest = await fixtures.loos.create({ name: "Closest Loo", location: north(spot, 10) });
    const second = await fixtures.loos.create({ name: "Second Loo", location: north(spot, 25) });
    await fixtures.loos.create({ name: "Too Far Loo", location: north(spot, 100) });
    await fixtures.loos.create({ name: "Removed Loo", location: north(spot, 5), active: false });
    const create = await seed(
      { type: "create", loo_id: null, payload: { name: "Proposed Loo", location: spot } },
      0,
    );
    const lonely = await seed(
      { type: "create", loo_id: null, payload: { name: "Lonely Loo", location: uniqueLocation() } },
      1,
    );

    const html = await queuePage();
    const card = cardFor(html, create.id);
    expect(card).toContain("2 toilets on the map within 30 m:");
    expect(card).toContain(`<a href="/admin/loos/${closest.id}">Closest Loo</a>, 10 m away`);
    expect(card).toContain(`<a href="/admin/loos/${second.id}">Second Loo</a>, 25 m away`);
    expect(card.indexOf("Closest Loo")).toBeLessThan(card.indexOf("Second Loo"));
    expect(card).not.toContain("Too Far Loo");
    expect(card).not.toContain("Removed Loo");
    expect(card).toContain(mapHref(spot));
    expect(cardFor(html, lonely.id)).toContain("No toilets on the map within 30 m.");
  });

  it("lists the nearest five toilets and counts the rest", async () => {
    const spot = uniqueLocation();
    for (const metres of [2, 4, 6, 8, 10, 12]) {
      await fixtures.loos.create({ name: `Crowded ${metres}`, location: north(spot, metres) });
    }
    const create = await seed(
      { type: "create", loo_id: null, payload: { name: "Crowded Loo", location: spot } },
      0,
    );

    const card = cardFor(await queuePage(), create.id);
    expect(card).toContain("6 toilets on the map within 30 m:");
    expect(card).toContain("Crowded 10</a>");
    expect(card).not.toContain("Crowded 12</a>");
    expect(card).toContain("<li>and 1 more</li>");
  });

  it("names the fields that changed on the toilet since a change was sent", async () => {
    const loo = await fixtures.loos.create({ name: "Before Name", notes: "Before notes" });
    const base = new Date(loo.updatedAt ?? "");
    await fixtures.loos.update(loo.id, { name: "Renamed", notes: "Edited notes" }, "editor");
    const change = await seed(
      {
        type: "update",
        loo_id: loo.id,
        payload: { name: "Proposed Name", radar: true },
        base_updated_at: base,
      },
      0,
    );

    // Saved again since, but put back as it was.
    const reverted = await fixtures.loos.create({ notes: "Kept notes" });
    const revertedBase = new Date(reverted.updatedAt ?? "");
    await fixtures.loos.update(reverted.id, { notes: "Briefly different" }, "editor");
    await fixtures.loos.update(reverted.id, { notes: "Kept notes" }, "editor");
    const unchanged = await seed(
      {
        type: "update",
        loo_id: reverted.id,
        payload: { notes: "Proposed notes" },
        base_updated_at: revertedBase,
      },
      1,
    );

    const html = await queuePage();
    expect(cardFor(html, change.id)).toContain(
      "Changed on the toilet since this was sent: Name (this change sets it too), Notes. Check before approving.",
    );
    expect(cardFor(html, unchanged.id)).toContain(
      "This toilet was saved again since this was sent, but its details are as they were then.",
    );
  });
});

/**
 * What the queue stores is read back with the schemas that accepted it (format.ts). Every kind
 * of change the API queues must read back unchanged and still approve; a create or edit that
 * no longer fits cannot be approved, and the queue still shows it.
 */
describe("Admin pending-change stored payloads", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const WEEK = [["09:00", "17:00"], ["00:00", "24:00"], [], ["22:00", "06:00"], [], [], []];
  const UNREADABLE =
    "This change could not be read, so it cannot be applied. Approving leaves it in the queue; you can reject it.";

  /** A signed-in caller whose writes are queued for moderation (see queuedBearer). */
  const queued = (method: string, body: unknown) =>
    jsonRequest(method, body, queuedBearer("stored-payloads@clients"));

  /** The pending row a 202 from the API queued. */
  const queuedRow = async (response: Response) => {
    expect(response.status).toBe(202);
    const { id } = await readJson<QueuedBody>(response);
    cleanupManager.trackPendingChange(id);
    return getPrismaClient().pending_change.findUniqueOrThrow({ where: { id } });
  };

  const approve = (id: string) => {
    __adminRoleTestUtils.clearPermissionCache();
    return callApi(`/admin/pending/${id}/approve`, { method: "POST", headers: adminHeaders() });
  };

  /** A stored row's fields as the reader gives them back, or null when it cannot read them. */
  const fieldsOf = (row: Parameters<typeof readPendingChange>[0]) => {
    const change = readPendingChange(row);
    return change.ok ? change.fields : null;
  };

  const expectApproved = async (id: string) => {
    const response = await approve(id);
    expect(response.headers.get("location")).toBe("/admin/pending?notice=approved");
    const row = await getPrismaClient().pending_change.findUnique({ where: { id } });
    expect(row?.status).toBe("approved");
  };

  it("reads back and approves a create, an edit and a large move as the API stored them", async () => {
    const prisma = getPrismaClient();
    const area = await fixtures.areas.create({ id: randomBytes(12).toString("hex") });
    const name = `Round Trip Loo ${randomBytes(3).toString("hex")}`;

    // Queued create: trimmed, empty text to null, the area id lowercased.
    const create = await queuedRow(
      await callApi(
        "/api/loos",
        queued("POST", {
          name: `  ${name}  `,
          notes: "  Round the back  ",
          paymentDetails: "   ",
          openingTimes: WEEK,
          location: { lat: 51.52, lng: -0.11 },
          accessible: true,
          babyChange: null,
          areaId: ` ${area.id.toUpperCase()} `,
        }),
      ),
    );
    expect(create.payload).toEqual({
      name,
      notes: "Round the back",
      paymentDetails: null,
      openingTimes: WEEK,
      location: { lat: 51.52, lng: -0.11 },
      accessible: true,
      babyChange: null,
      areaId: area.id,
    });

    // Queued edit: the diff against the toilet, without baseUpdatedAt.
    const edited = await fixtures.loos.create({ name: "Before edit", notes: "Before" });
    const edit = await queuedRow(
      await callApi(
        `/api/loos/${edited.id}`,
        queued("PUT", {
          name: "  After edit  ",
          notes: "Before",
          openingTimes: WEEK,
          radar: true,
          baseUpdatedAt: edited.updatedAt,
        }),
      ),
    );
    expect(edit.payload).toEqual({ name: "After edit", openingTimes: WEEK, radar: true });

    // Trusted move of more than 50 m: queued with its reason.
    const moved = await fixtures.loos.create({ location: { lat: 51.5, lng: -0.1 } });
    const target = { lat: 51.5 + 100 / 111_195, lng: -0.1 };
    const move = await queuedRow(
      await callApi(
        `/api/loos/${moved.id}`,
        jsonRequest("PUT", { location: target, notes: " Moved " }, bearer({ sub: "auth0|mover" })),
      ),
    );
    expect(move.payload).toEqual({ location: target, notes: "Moved" });

    // Cleared fields: a create with no area or hours, an edit that clears the hours.
    const blankName = `Round Trip Blank ${randomBytes(3).toString("hex")}`;
    const blank = await queuedRow(
      await callApi(
        "/api/loos",
        queued("POST", {
          name: blankName,
          areaId: null,
          openingTimes: null,
          location: { lat: 51.53, lng: -0.12 },
        }),
      ),
    );
    expect(blank.payload).toEqual({
      name: blankName,
      areaId: null,
      openingTimes: null,
      location: { lat: 51.53, lng: -0.12 },
    });
    const hours = await fixtures.loos.create({ openingTimes: WEEK as never });
    const clear = await queuedRow(
      await callApi(`/api/loos/${hours.id}`, queued("PUT", { openingTimes: null })),
    );
    expect(clear.payload).toEqual({ openingTimes: null });

    for (const row of [create, edit, move, blank, clear]) {
      expect(fieldsOf(row)).toEqual(row.payload);
      await expectApproved(row.id);
    }

    const created = await prisma.toilets.findFirstOrThrow({ where: { name } });
    cleanupManager.trackLoo(created.id);
    expect(created).toMatchObject({
      notes: "Round the back",
      payment_details: null,
      opening_times: WEEK,
    });
    expect(await prisma.toilets.findUnique({ where: { id: edited.id } })).toMatchObject({
      name: "After edit",
      notes: "Before",
      radar: true,
      opening_times: WEEK,
    });
    const afterMove = await readJson<{ notes: string; location: { lat: number } }>(
      await callApi(`/api/loos/${moved.id}`),
    );
    expect(afterMove.notes).toBe("Moved");
    expect(afterMove.location.lat).toBeCloseTo(target.lat, 6);
    const createdBlank = await prisma.toilets.findFirstOrThrow({ where: { name: blankName } });
    cleanupManager.trackLoo(createdBlank.id);
    expect(createdBlank.opening_times).toBeNull();
    expect(
      (await prisma.toilets.findUnique({ where: { id: hours.id } }))?.opening_times,
    ).toBeNull();
  });

  it("reads back and approves a removal and a restore as the API stored them", async () => {
    const prisma = getPrismaClient();
    const survivor = await fixtures.loos.create();
    const duplicate = await fixtures.loos.create();
    const removal = await queuedRow(
      await callApi(
        `/api/loos/${duplicate.id}/report`,
        queued("POST", {
          reason: "duplicate",
          details: "  Same place  ",
          duplicateOf: survivor.id.toUpperCase(),
        }),
      ),
    );
    expect(removal.payload).toEqual({
      reason: "duplicate",
      details: "Same place",
      duplicateOf: survivor.id,
    });
    expect(fieldsOf(removal)).toEqual(removal.payload);

    const removed = await fixtures.loos.create();
    const report = await callApi(
      `/api/loos/${removed.id}/report`,
      jsonRequest("POST", { reason: "permanently_closed" }, bearer()),
    );
    expect(report.status).toBe(200);
    const restore = await queuedRow(
      await callApi(
        `/api/loos/${removed.id}/restore`,
        queued("POST", { details: "  Still there  " }),
      ),
    );
    expect(restore.payload).toEqual({ details: "Still there" });
    expect(fieldsOf(restore)).toEqual(restore.payload);

    await expectApproved(removal.id);
    await expectApproved(restore.id);
    expect(await prisma.toilets.findUnique({ where: { id: duplicate.id } })).toMatchObject({
      active: false,
      duplicate_of: survivor.id,
      removal_reason: "Same place",
    });
    expect((await prisma.toilets.findUnique({ where: { id: removed.id } }))?.active).toBe(true);
  });

  it("lists a create or edit it cannot read; approving leaves it pending and writes nothing", async () => {
    const prisma = getPrismaClient();
    const name = `Unreadable Loo ${randomBytes(3).toString("hex")}`;
    const loo = await fixtures.loos.create({ notes: "Untouched" });
    const otherLoo = await fixtures.loos.create({ notes: "Untouched" });
    const before = await prisma.toilets.findUniqueOrThrow({ where: { id: loo.id } });
    const auditRows = () =>
      prisma.record_version.count({
        where: {
          OR: [
            { record: { path: ["id"], equals: loo.id } },
            { record: { path: ["name"], equals: name } },
          ],
        },
      });
    const auditBefore = await auditRows();
    const toiletsBefore = await prisma.toilets.count();
    const warn = vi.spyOn(logger, "warn");

    const changes = [
      // An `id` is stripped before queueing, so a stored one is not what was sent.
      await seedPendingCreate({ name, id: randomBytes(12).toString("hex") }),
      await fixtures.pendingChanges.create({
        type: "create",
        loo_id: null,
        payload: "not an object",
        ip: null,
      }),
      await seedPendingUpdate(loo.id, { notes: "Should not apply", somethingNew: true }),
      // Another toilet's, so each is a card of its own rather than one block.
      await seedPendingUpdate(otherLoo.id, { notes: 5 }),
    ];

    __adminRoleTestUtils.clearPermissionCache();
    const list = await callApi("/admin/pending?order=newest", { headers: adminHeaders() });
    expect(list.status).toBe(200);
    const html = await list.text();
    for (const change of changes) {
      expect(cardFor(html, change.id)).toContain(UNREADABLE);
    }
    expect(html).not.toContain("Should not apply");

    // Field paths and codes, never the stored key names or values.
    const issuesShown = /Where it failed: ([^<]*)</.exec(cardFor(html, changes[0]?.id ?? ""))?.[1];
    expect(issuesShown).toBe("the change (unrecognized_keys)");
    expect(cardFor(html, changes[3]?.id ?? "")).toContain("Where it failed: notes (invalid_type)");
    expect(cardFor(html, changes[2]?.id ?? "")).not.toContain("somethingNew");

    for (const change of changes) {
      const response = await approve(change.id);
      expect(response.headers.get("location")).toBe("/admin/pending?notice=unreadable");
      const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(row).toMatchObject({ status: "pending", reviewed_by: null, reviewed_at: null });
    }
    expect(await prisma.toilets.findFirst({ where: { name } })).toBeNull();
    expect(await prisma.toilets.count()).toBe(toiletsBefore);
    expect(warn).toHaveBeenCalledWith(
      "Left a queued change pending: its payload could not be read",
      {
        changeId: changes[3]?.id,
        type: "update",
        issues: [{ path: "notes", code: "invalid_type" }],
      },
    );
    const after = await prisma.toilets.findUniqueOrThrow({ where: { id: loo.id } });
    expect(after.notes).toBe("Untouched");
    expect(after.contributors).toEqual(before.contributors);
    expect(after.updated_at?.getTime()).toBe(before.updated_at?.getTime());
    expect(await auditRows()).toBe(auditBefore);

    __adminRoleTestUtils.clearPermissionCache();
    const notice = await callApi("/admin/pending?notice=unreadable", { headers: adminHeaders() });
    expect(await notice.text()).toContain(
      "The change could not be read, so nothing was applied. It has been left in the queue.",
    );

    // A moderator can still close it by hand.
    for (const change of changes) {
      __adminRoleTestUtils.clearPermissionCache();
      const response = await callApi(`/admin/pending/${change.id}/reject`, {
        method: "POST",
        headers: adminHeaders(),
      });
      expect(response.headers.get("location")).toBe("/admin/pending?notice=rejected");
      const row = await prisma.pending_change.findUnique({ where: { id: change.id } });
      expect(row?.status).toBe("rejected");
    }
    expect(await prisma.toilets.findFirst({ where: { name } })).toBeNull();
    expect(await prisma.toilets.count()).toBe(toiletsBefore);
    expect(await auditRows()).toBe(auditBefore);
    expect(warn).toHaveBeenCalledWith("Rejected a queued change whose payload could not be read", {
      changeId: changes[1]?.id,
      type: "create",
      issues: [{ path: "", code: "invalid_type" }],
    });
    // One line per unreadable approve and reject, holding no stored text.
    const lines = warn.mock.calls.filter(([message]) => message.includes("could not be read"));
    expect(lines).toHaveLength(changes.length * 2);
    for (const [, details] of lines) {
      expect(Object.keys(details ?? {}).sort()).toEqual(["changeId", "issues", "type"]);
      expect(JSON.stringify(details)).not.toMatch(/somethingNew|Unreadable Loo|not an object/);
    }
  });
});
