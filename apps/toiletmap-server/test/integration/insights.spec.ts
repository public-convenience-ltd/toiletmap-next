/**
 * The admin Overview (GET /admin, InsightsService): each number against seeded toilets,
 * audit rows, pending changes and feedback, including the window boundaries, that removed
 * toilets stay out of the health shares, and that no per-person data reaches the page.
 *
 * Counts are compared with a baseline taken first (the database holds seed data), with one
 * fixed `now` for both readings. Toilets are inserted in one statement each, so the only
 * audit rows they add are INSERTs, which the Overview does not count.
 */
import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { areaExplorerHref } from "../../src/admin/pages/insights";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import { createPrismaClient, type PrismaClientInstance } from "../../src/prisma";
import {
  AREAS_NEEDING_ATTENTION,
  type InsightsOverview,
  InsightsService,
} from "../../src/services/insights/insights.service";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { getTestDatabaseUrl } from "./utils/env";
import { sessionHeaders } from "./utils/session";
import { callApi } from "./utils/test-client";

const DAY = 24 * 60 * 60 * 1000;

/** A privileged client: tests write audit rows, which the worker's role may not. */
let admin: PrismaClientInstance;

const seeded = {
  toilets: [] as string[],
  areas: [] as string[],
  audit: [] as bigint[],
};

beforeAll(async () => {
  const url = new URL(getTestDatabaseUrl());
  url.username = "postgres";
  url.password = "postgres";
  admin = createPrismaClient(url.toString());
  await admin.$connect();
});

afterEach(async () => {
  const toilets = seeded.toilets.splice(0);
  const areas = seeded.areas.splice(0);
  const audit = seeded.audit.splice(0);
  if (audit.length > 0) {
    await admin.$executeRaw`DELETE FROM audit.record_version WHERE id = ANY(${audit}::bigint[])`;
  }
  if (toilets.length > 0) {
    await admin.toilets.deleteMany({ where: { id: { in: toilets } } });
    await admin.$executeRaw`
      DELETE FROM audit.record_version
      WHERE table_name = 'toilets'
        AND (record ->> 'id' = ANY(${toilets}) OR old_record ->> 'id' = ANY(${toilets}))
    `;
  }
  if (areas.length > 0) await admin.areas.deleteMany({ where: { id: { in: areas } } });
  await cleanupManager.cleanup(admin);
});

afterAll(async () => {
  await admin.$disconnect();
});

const tag = () => randomBytes(4).toString("hex");
const hexId = () => randomBytes(12).toString("hex");

/** A square area around (lat, lng), far from every other fixture. */
const createArea = async (lat: number, lng: number) => {
  const id = hexId();
  const name = `Insights area ${tag()}`;
  const polygon = `POLYGON((${lng - 0.1} ${lat - 0.1}, ${lng + 0.1} ${lat - 0.1}, ${lng + 0.1} ${lat + 0.1}, ${lng - 0.1} ${lat + 0.1}, ${lng - 0.1} ${lat - 0.1}))`;
  await admin.$executeRaw`
    INSERT INTO areas (id, name, type, priority, dataset_id, version, geometry)
    VALUES (${id}, ${name}, 'borough', 1, 1, 1, ST_GeogFromText(${polygon}))
  `;
  seeded.areas.push(id);
  return { id, name, lat, lng };
};

const WEEK_OF_HOURS = Array.from({ length: 7 }, () => ["09:00", "17:00"]);
const WEEK_UNKNOWN = Array.from({ length: 7 }, () => []);

type ToiletSeed = {
  at: { lat: number; lng: number };
  active?: boolean | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
  verifiedAt?: Date | null;
  accessible?: boolean;
  radar?: boolean;
  noPayment?: boolean;
  babyChange?: boolean;
  openingTimes?: unknown;
  contributors?: string[];
  removalReason?: string | null;
};

/** One toilet, in one INSERT (the area trigger sets area_id from the location). */
const insertToilet = async (seed: ToiletSeed) => {
  const id = hexId();
  const hours = seed.openingTimes === undefined ? null : JSON.stringify(seed.openingTimes);
  await admin.$executeRaw`
    INSERT INTO toilets (
      id, name, active, created_at, updated_at, verified_at, accessible, radar, no_payment,
      baby_change, opening_times, contributors, removal_reason, geography
    ) VALUES (
      ${id}, ${`Insights loo ${id.slice(0, 6)}`}, ${seed.active === undefined ? true : seed.active}, ${seed.createdAt ?? null},
      ${seed.updatedAt ?? null}, ${seed.verifiedAt ?? null}, ${seed.accessible ?? false},
      ${seed.radar ?? false}, ${seed.noPayment ?? false}, ${seed.babyChange ?? false},
      ${hours}::jsonb, ${seed.contributors ?? []}::text[], ${seed.removalReason ?? null},
      ST_SetSRID(ST_MakePoint(${seed.at.lng}, ${seed.at.lat}), 4326)::geography
    )
  `;
  seeded.toilets.push(id);
  return id;
};

type Snapshot = Record<string, unknown>;

/** One audit UPDATE of a toilet at `ts`, from `before` to `after`. */
const insertAuditUpdate = async (ts: Date, before: Snapshot, after: Snapshot) => {
  const id = hexId();
  const [row] = await admin.$queryRaw<Array<{ id: bigint }>>`
    INSERT INTO audit.record_version
      (record_id, old_record_id, op, ts, table_oid, table_schema, table_name, record, old_record)
    VALUES (
      gen_random_uuid(), gen_random_uuid(), 'UPDATE', ${ts},
      'public.toilets'::regclass::oid, 'public', 'toilets',
      ${JSON.stringify({ id, ...after })}::jsonb, ${JSON.stringify({ id, ...before })}::jsonb
    )
    RETURNING id
  `;
  seeded.audit.push(row.id);
};

const insertPending = async (data: {
  status: "pending" | "approved" | "rejected";
  submittedAt: Date;
  reviewedAt?: Date;
  ip?: string;
  submittedBy?: string;
  submitterSub?: string;
  payload?: Record<string, string>;
}) => {
  const row = await admin.pending_change.create({
    data: {
      type: "update",
      loo_id: hexId(),
      payload: data.payload ?? { notes: "x" },
      ip: data.ip ?? null,
      submitted_at: data.submittedAt,
      status: data.status,
      reviewed_at: data.reviewedAt ?? null,
      reviewed_by: data.reviewedAt ? "moderator" : null,
      submitted_by: data.submittedBy ?? null,
      submitter_sub: data.submitterSub ?? null,
    },
  });
  cleanupManager.trackPendingChange(row.id);
  return row;
};

const insertFeedback = async (createdAt: Date, extra: { email?: string; text?: string } = {}) => {
  const row = await admin.feedback.create({
    data: {
      feedback_text: extra.text ?? `Insights feedback ${tag()}`,
      email: extra.email ?? null,
      route: "/",
      created_at: createdAt,
    },
  });
  cleanupManager.trackFeedback(row.id);
};

const overview = (now: Date, areaLimit?: number) =>
  new InsightsService(getPrismaClient()).getOverview(now, { areaLimit });

/** after minus before, for every number in a group. */
const delta = <T extends Record<string, number>>(after: T, before: T) =>
  Object.fromEntries(Object.keys(after).map((key) => [key, after[key] - before[key]]));

const activityDelta = (after: InsightsOverview, before: InsightsOverview) =>
  Object.fromEntries(
    Object.entries(after.activity).map(([key, value]) => {
      const was = before.activity[key as keyof InsightsOverview["activity"]];
      return [key, [value.current - was.current, value.previous - was.previous]];
    }),
  );

describe("InsightsService: to do", () => {
  it("counts the changes waiting, the oldest one, and feedback from the last 30 days", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const before = await overview(now);

    await insertPending({ status: "pending", submittedAt: ago(3) });
    // Older than anything in the seed data: it becomes the oldest waiting change.
    const oldest = new Date("2001-02-03T04:05:06.000Z");
    await insertPending({ status: "pending", submittedAt: oldest });
    // Reviewed changes are not waiting.
    await insertPending({ status: "approved", submittedAt: ago(1), reviewedAt: ago(1) });
    await insertPending({ status: "rejected", submittedAt: new Date("2000-01-01T00:00:00Z") });

    await insertFeedback(ago(29.9));
    await insertFeedback(ago(1));
    await insertFeedback(ago(30.1)); // before the window
    await insertFeedback(new Date(now.getTime() + DAY)); // after `now`

    const after = await overview(now);
    expect(after.todo.waiting - before.todo.waiting).toBe(2);
    expect(after.todo.oldestWaitingAt).toBe(oldest.toISOString());
    expect(after.todo.feedback - before.todo.feedback).toBe(2);
  });
});

describe("InsightsService: map health", () => {
  it("counts active toilets only, with the 12-month and 2-year boundaries", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const area = await createArea(3.5, -33.5);
    let step = 0;
    const at = () => ({ lat: area.lat + ++step * 0.001, lng: area.lng });
    const before = await overview(now);

    // Confirmed 10 days ago, every feature, hours known.
    await insertToilet({
      at: at(),
      verifiedAt: ago(10),
      updatedAt: ago(10),
      accessible: true,
      radar: true,
      noPayment: true,
      babyChange: true,
      openingTimes: WEEK_OF_HOURS,
    });
    // Confirmed 364 days ago (inside 12 months); a week of empty days is not "known".
    await insertToilet({ at: at(), verifiedAt: ago(364), openingTimes: WEEK_UNKNOWN });
    // Confirmed 366 days ago: outside 12 months, but not out of date; one open day is known.
    await insertToilet({
      at: at(),
      verifiedAt: ago(366),
      openingTimes: [["00:00", "00:00"], [], [], [], [], [], []],
    });
    // Out of date: neither verified nor updated in 2 years.
    await insertToilet({ at: at(), verifiedAt: ago(731), updatedAt: ago(800) });
    // Out of date: never verified or updated.
    await insertToilet({ at: at() });
    // Updated 729 days ago, never verified: not out of date.
    await insertToilet({ at: at(), updatedAt: ago(729) });
    // Removed: counted as removed and in nothing else, though it has everything.
    await insertToilet({
      at: at(),
      active: false,
      verifiedAt: ago(1),
      accessible: true,
      radar: true,
      noPayment: true,
      babyChange: true,
      openingTimes: WEEK_OF_HOURS,
    });
    await insertToilet({ at: at(), active: false });
    // Active unknown (null) is neither on the map nor removed.
    await insertToilet({ at: at(), active: null, accessible: true });

    const after = await overview(now);
    expect(delta(after.health, before.health)).toEqual({
      active: 6,
      removed: 2,
      confirmedRecently: 2,
      mayBeOutOfDate: 2,
      openingHours: 2,
      accessible: 1,
      radar: 1,
      noPayment: 1,
      babyChange: 1,
    });
  });
});

describe("InsightsService: activity", () => {
  it("compares the last 30 days with the 30 before", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const area = await createArea(4.5, -34.5);
    let step = 0;
    const at = () => ({ lat: area.lat + ++step * 0.001, lng: area.lng });
    const before = await overview(now);

    // Toilets added: 2 in the last 30 days, 2 in the 30 before, 1 older, 1 with no date.
    for (const days of [0.5, 29.9, 30.1, 59.9, 60.1]) {
      await insertToilet({ at: at(), createdAt: ago(days) });
    }
    await insertToilet({ at: at(), createdAt: null });

    const base = {
      active: true,
      updated_at: "2026-01-01T00:00:00+00:00",
      verified_at: null,
      contributors: ["Someone"],
    };
    const edited = { ...base, updated_at: "2026-02-01T00:00:00+00:00" };
    // Edits: updated_at changes and active stays.
    await insertAuditUpdate(ago(1), base, edited);
    await insertAuditUpdate(ago(29.9), base, edited);
    await insertAuditUpdate(ago(45), base, edited);
    await insertAuditUpdate(ago(61), base, edited); // too old
    // Removals and restores: active flips (and updated_at changes: still not an edit).
    await insertAuditUpdate(ago(2), base, { ...edited, active: false });
    await insertAuditUpdate(ago(31), base, { ...edited, active: false });
    await insertAuditUpdate(ago(40), { ...base, active: false }, edited);
    // "Still here": verified_at set, updated_at untouched; not an edit.
    await insertAuditUpdate(ago(5), base, { ...base, verified_at: ago(5).toISOString() });
    await insertAuditUpdate(
      ago(35),
      { ...base, verified_at: ago(400).toISOString() },
      { ...base, verified_at: ago(35).toISOString() },
    );
    // A rewrite that changes neither (the erase runbook): counts as nothing.
    await insertAuditUpdate(ago(3), base, { ...base, contributors: ["erased-1234"] });

    // Reviews, by reviewed_at.
    await insertPending({ status: "approved", submittedAt: ago(50), reviewedAt: ago(3) });
    await insertPending({ status: "approved", submittedAt: ago(50), reviewedAt: ago(33) });
    await insertPending({ status: "approved", submittedAt: ago(50), reviewedAt: ago(34) });
    await insertPending({ status: "rejected", submittedAt: ago(2), reviewedAt: ago(1) });
    await insertPending({ status: "rejected", submittedAt: ago(90), reviewedAt: ago(65) });
    await insertPending({ status: "pending", submittedAt: ago(1) });

    const after = await overview(now);
    expect(activityDelta(after, before)).toEqual({
      added: [2, 2],
      edits: [2, 1],
      removals: [1, 1],
      restores: [0, 1],
      confirmations: [1, 1],
      approved: [1, 2],
      rejected: [1, 0],
    });
  });
});

describe("InsightsService: daily activity", () => {
  const HOUR = DAY / 24;
  const daily = (now?: Date) => new InsightsService(getPrismaClient()).getDailyActivity({ now });

  it("counts the 24 hours before a fixed time, by the Overview's definitions", async () => {
    const now = new Date("2031-05-06T00:17:00.000Z");
    const ago = (hours: number) => new Date(now.getTime() - hours * HOUR);
    const area = await createArea(7.5, -37.5);
    let step = 0;
    const at = () => ({ lat: area.lat + ++step * 0.001, lng: area.lng });
    const before = await daily(now);

    // Toilets added: 2 in the window, 1 before it, 1 after `now`, 1 with no date.
    for (const hours of [1, 23.9, 24.1, -1]) {
      await insertToilet({ at: at(), createdAt: ago(hours) });
    }
    await insertToilet({ at: at(), createdAt: null });

    const base = {
      active: true,
      updated_at: "2031-01-01T00:00:00+00:00",
      verified_at: null,
      contributors: ["Someone"],
    };
    const edited = { ...base, updated_at: "2031-02-01T00:00:00+00:00" };
    await insertAuditUpdate(ago(2), base, edited);
    await insertAuditUpdate(ago(23.9), base, edited);
    await insertAuditUpdate(ago(24.1), base, edited); // too old
    await insertAuditUpdate(ago(-1), base, edited); // after `now`
    await insertAuditUpdate(ago(3), base, { ...edited, active: false });
    await insertAuditUpdate(ago(4), { ...base, active: false }, edited);
    await insertAuditUpdate(ago(30), base, { ...edited, active: false }); // too old
    await insertAuditUpdate(ago(5), base, { ...base, verified_at: ago(5).toISOString() });
    await insertAuditUpdate(ago(6), base, { ...base, verified_at: ago(6).toISOString() });
    await insertAuditUpdate(ago(7), base, { ...base, verified_at: ago(7).toISOString() });
    // A rewrite that changes neither (the erase runbook): counts as nothing.
    await insertAuditUpdate(ago(8), base, { ...base, contributors: ["erased-1234"] });

    // Reviews, by reviewed_at. Changes still waiting are not activity.
    await insertPending({ status: "approved", submittedAt: ago(50), reviewedAt: ago(1) });
    await insertPending({ status: "approved", submittedAt: ago(50), reviewedAt: ago(30) });
    await insertPending({ status: "rejected", submittedAt: ago(9), reviewedAt: ago(2) });
    await insertPending({ status: "rejected", submittedAt: ago(9), reviewedAt: ago(3) });
    await insertPending({ status: "pending", submittedAt: ago(1) });

    await insertFeedback(ago(1));
    await insertFeedback(ago(23.9));
    await insertFeedback(ago(24.1));

    expect(delta(await daily(now), before)).toEqual({
      added: 2,
      edits: 2,
      removals: 1,
      restores: 1,
      confirmations: 3,
      approved: 1,
      rejected: 2,
      feedback: 2,
    });
  });

  it("ends the window at the database's clock by default", async () => {
    const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
    const before = await daily();

    await insertPending({ status: "approved", submittedAt: ago(40), reviewedAt: ago(1) });
    await insertPending({ status: "approved", submittedAt: ago(40), reviewedAt: ago(25) });
    await insertFeedback(ago(2));
    await insertFeedback(ago(26));
    await insertFeedback(ago(-2)); // after the database's now()

    const after = await daily();
    expect(after.approved - before.approved).toBe(1);
    expect(after.feedback - before.feedback).toBe(1);
  });
});

describe("InsightsService: areas needing attention", () => {
  it("lists areas by active toilets that may be out of date, most first", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const stale = await createArea(5.5, -35.5);
    const fresh = await createArea(6.5, -36.5);
    let step = 0;
    const at = (area: { lat: number; lng: number }) => ({
      lat: area.lat + ++step * 0.001,
      lng: area.lng,
    });

    await insertToilet({ at: at(stale), updatedAt: ago(1000) });
    await insertToilet({ at: at(stale) });
    await insertToilet({ at: at(stale), verifiedAt: ago(1) });
    // Removed toilets are not counted, even out of date.
    await insertToilet({ at: at(stale), active: false });
    await insertToilet({ at: at(fresh), verifiedAt: ago(1) });

    const all = (await overview(now, 1000)).areas;
    expect(all.find((area) => area.name === stale.name)).toEqual({
      name: stale.name,
      active: 3,
      outOfDate: 2,
    });
    // An area with nothing out of date is not listed.
    expect(all.find((area) => area.name === fresh.name)).toBeUndefined();
    const counts = all.map((area) => area.outOfDate);
    expect(counts).toEqual([...counts].sort((a, b) => b - a));

    // The page lists ten at most.
    expect((await overview(now)).areas.length).toBeLessThanOrEqual(AREAS_NEEDING_ATTENTION);
  });
});

describe("InsightsService: database role", () => {
  it("runs as the worker's role (toiletmap_web)", async () => {
    const url = new URL(getTestDatabaseUrl());
    url.username = "toiletmap_web";
    url.password = "toiletmap_web";
    const web = createPrismaClient(url.toString());
    try {
      const result = await new InsightsService(web).getOverview();
      expect(result.health.active).toBeGreaterThanOrEqual(0);
    } finally {
      await web.$disconnect();
    }
  });
});

describe("GET /admin: the Overview page", () => {
  const adminHeaders = () => {
    __adminRoleTestUtils.clearPermissionCache();
    return sessionHeaders({
      sub: "auth0|insights-admin",
      permissions: ["access:admin"],
      profile: { name: "Insights Admin" },
    });
  };

  it("shows no contributor, email, IP, sub, removal reason or pending payload", async () => {
    const now = new Date();
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const t = tag();
    const secrets = {
      contributor: `Contributor ${t}`,
      submitter: `Submitter ${t}`,
      email: `person-${t}@example.com`,
      ip: `203.0.113.${(Number.parseInt(t.slice(0, 2), 16) % 250) + 1}`,
      sub: `auth0|insights-${t}`,
      reason: `Removal reason ${t}`,
      payload: `Pending note ${t}`,
      feedback: `Feedback text ${t}`,
    };
    const area = await createArea(7.5, -37.5);

    // Out of date, so its area is listed (with its name, which is public).
    await insertToilet({
      at: { lat: area.lat, lng: area.lng },
      contributors: [secrets.contributor],
    });
    await insertToilet({
      at: { lat: area.lat + 0.001, lng: area.lng },
      active: false,
      removalReason: secrets.reason,
      contributors: [secrets.contributor],
    });
    await insertAuditUpdate(
      ago(1),
      { active: true, updated_by_sub: null, contributors: [] },
      {
        active: false,
        removal_reason: secrets.reason,
        updated_by_sub: secrets.sub,
        contributors: [secrets.contributor],
      },
    );
    await insertPending({
      status: "pending",
      submittedAt: ago(1),
      ip: secrets.ip,
      submittedBy: secrets.submitter,
      submitterSub: secrets.sub,
      payload: { notes: secrets.payload },
    });
    await insertFeedback(ago(1), { email: secrets.email, text: secrets.feedback });

    const response = await callApi("/admin", { headers: adminHeaders() });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Map health");
    for (const [what, value] of Object.entries(secrets)) {
      expect(html, what).not.toContain(value);
    }
  });

  it("links each listed area to the explorer, filtered to it", async () => {
    // Seed one area with more out-of-date toilets than the tenth listed area, so it is listed.
    const before = (await overview(new Date())).areas;
    const tenth =
      before.length >= AREAS_NEEDING_ATTENTION ? before[before.length - 1].outOfDate : 0;
    const area = await createArea(8.5, -38.5);
    for (let step = 1; step <= tenth + 1; step++) {
      await insertToilet({ at: { lat: area.lat + step * 0.0005, lng: area.lng } });
    }

    const response = await callApi("/admin", { headers: adminHeaders() });
    const html = await response.text();
    const { areas } = await overview(new Date());
    expect(areas.map((listed) => listed.name)).toContain(area.name);
    for (const listed of areas) {
      expect(html).toContain(`href="${areaExplorerHref(listed.name).replace(/&/g, "&amp;")}"`);
    }
    expect(html).toContain(
      `href="/admin/loos?status=active&amp;area=${encodeURIComponent(area.name).replace(/%20/g, "+")}&amp;sortBy=updated_at&amp;sortOrder=asc"`,
    );
  });
});
