/**
 * Per-account daily caps (src/services/loo-write/daily-cap.ts): an
 * account's removals (trusted reports), restores and moves (any location change of a
 * toilet that had one), counted together from the audit trail by Auth0 sub
 * over the last 24 hours. At the cap, the next one is queued (202, `reason:
 * "daily_cap"`) instead of applied; other edits still apply. Confirmed admins
 * are exempt. Also the Slack alerts: one on every direct removal, one when an
 * account reaches its cap and one when it makes many changes, with counts and
 * links only.
 *
 * Each test uses a fresh sub, because the audit history it counts outlives
 * the test's cleanup. Without the Auth0 Management API (local dev) nobody is
 * blocked and an `access:admin` claim is enough to count as an admin.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __adminRoleTestUtils } from "../../src/auth/auth0-lookups";
import { InsightsService } from "../../src/services/insights/insights.service";
import { LooService } from "../../src/services/loo";
import { DEFAULT_ACCOUNT_DAILY_CAP } from "../../src/services/loo-write/daily-cap";
import {
  __moderationAlertTestUtils,
  ACCOUNT_CHANGES_ALERT_FROM,
  accountChangesAlertText,
  dailyCapAlertText,
} from "../../src/services/moderation-alert";
import type { Env } from "../../src/types";
import { createCapturingExecutionContext } from "../helpers/worker";
import { getPrismaClient } from "./setup";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory, uniqueLocation } from "./utils/fixtures";
import type { QueuedBody } from "./utils/response-types";
import { bearer, sessionHeaders } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

const freshSub = () => `auth0|daily-cap-${randomBytes(6).toString("hex")}`;
const bearerFor = (sub: string, permissions: string[] = []) => bearer({ sub, permissions });

/** `metres` due north (one degree of latitude is about 111.2 km). */
const north = (from: { lat: number; lng: number }, metres: number) => ({
  lat: from.lat + metres / 111_195,
  lng: from.lng,
});

type Options = { env?: Partial<Env>; ctx?: ExecutionContext };
const CAP_2: Partial<Env> = { ACCOUNT_DAILY_CAP: "2" };

const report = async (headers: Record<string, string>, options: Options = { env: CAP_2 }) => {
  const loo = await fixtures.loos.create();
  const response = await callApi(
    `/api/loos/${loo.id}/report`,
    jsonRequest("POST", { reason: "other", details: "Secret removal details" }, headers),
    options,
  );
  return { loo, response };
};

const move = async (headers: Record<string, string>, options: Options = { env: CAP_2 }) => {
  const location = uniqueLocation();
  const loo = await fixtures.loos.create({ location });
  const response = await callApi(
    `/api/loos/${loo.id}`,
    jsonRequest("PUT", { location: north(location, 10) }, headers),
    options,
  );
  return { loo, response };
};

const restore = async (headers: Record<string, string>, options: Options = { env: CAP_2 }) => {
  const loo = await fixtures.loos.create({ active: false });
  const response = await callApi(
    `/api/loos/${loo.id}/restore`,
    jsonRequest("POST", {}, headers),
    options,
  );
  return { loo, response };
};

const expectCapped = async (response: Response, type: string) => {
  expect(response.status).toBe(202);
  const body = await readJson<QueuedBody & { reason?: string }>(response);
  cleanupManager.trackPendingChange(body.id);
  expect(body.reason).toBe("daily_cap");
  const row = await getPrismaClient().pending_change.findUnique({ where: { id: body.id } });
  expect(row?.type).toBe(type);
  return row;
};

describe("per-account daily cap on removals, restores and moves", () => {
  it("queues an account's removal once it has made its allowance", async () => {
    const headers = bearerFor(freshSub());
    expect((await report(headers)).response.status).toBe(200);
    expect((await report(headers)).response.status).toBe(200);

    const third = await report(headers);
    await expectCapped(third.response, "remove");
    const row = await getPrismaClient().toilets.findUnique({ where: { id: third.loo.id } });
    expect(row?.active).toBe(true);
  });

  it("counts moves and removals together, and queues the move past the cap", async () => {
    const headers = bearerFor(freshSub());
    expect((await report(headers)).response.status).toBe(200);
    expect((await move(headers)).response.status).toBe(200);

    const third = await move(headers);
    await expectCapped(third.response, "update");
    const stored = await callApi(`/api/loos/${third.loo.id}`);
    expect((await readJson<{ location: unknown }>(stored)).location).toEqual(third.loo.location);
  });

  it("counts restores with removals, and queues the restore past the cap", async () => {
    const headers = bearerFor(freshSub());
    expect((await restore(headers)).response.status).toBe(200);
    expect((await report(headers)).response.status).toBe(200);

    const third = await restore(headers);
    await expectCapped(third.response, "restore");
    const row = await getPrismaClient().toilets.findUnique({ where: { id: third.loo.id } });
    expect(row?.active).toBe(false);
    // The restore that went through counts toward the next removal too.
    await expectCapped((await report(headers)).response, "remove");
  });

  it("holds against parallel restores from one account", async () => {
    const headers = bearerFor(freshSub());
    const results = await Promise.all(Array.from({ length: 4 }, () => restore(headers)));
    const statuses = results.map(({ response }) => response.status).sort();
    expect(statuses).toEqual([200, 200, 202, 202]);
    for (const { response } of results) {
      if (response.status === 202) await expectCapped(response, "restore");
    }
  });

  it("counts a restore from active unknown (null), as the Overview and daily summary do", async () => {
    // restore() accepts a toilet whose `active` is null: it is off the map either way.
    const headers = bearerFor(freshSub());
    const options = { env: { ACCOUNT_DAILY_CAP: "1" } };
    const loo = await fixtures.loos.create();
    await getPrismaClient().toilets.update({ where: { id: loo.id }, data: { active: null } });

    const insights = new InsightsService(getPrismaClient());
    // A minute ahead, so both readings cover the restore whatever the clocks' skew.
    const now = new Date(Date.now() + 60_000);
    const overview = () => insights.getOverview(now);
    const daily = () => insights.getDailyActivity({ now });
    const before = { overview: await overview(), daily: await daily() };

    const response = await callApi(
      `/api/loos/${loo.id}/restore`,
      jsonRequest("POST", {}, headers),
      options,
    );
    expect(response.status).toBe(200);

    const after = { overview: await overview(), daily: await daily() };
    const { restores, edits } = after.overview.activity;
    expect(restores.current - before.overview.activity.restores.current).toBe(1);
    expect(edits.current - before.overview.activity.edits.current).toBe(0);
    expect(after.daily.restores - before.daily.restores).toBe(1);
    expect(after.daily.edits - before.daily.edits).toBe(0);
    // The cap counted it too: at a cap of 1 the account's next removal is queued.
    await expectCapped((await report(headers, options)).response, "remove");
  });

  it("still applies edits that neither remove nor move a toilet", async () => {
    const headers = bearerFor(freshSub());
    await report(headers);
    await report(headers);

    const loo = await fixtures.loos.create({ notes: "Before" });
    const response = await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest("PUT", { notes: "After" }, headers),
      { env: CAP_2 },
    );
    expect(response.status).toBe(200);
  });

  it("does not count other accounts' changes", async () => {
    await report(bearerFor(freshSub()));
    await report(bearerFor(freshSub()));
    expect((await report(bearerFor(freshSub()))).response.status).toBe(200);
  });

  it("queues every removal and move when the cap is 0", async () => {
    const headers = bearerFor(freshSub());
    const options = { env: { ACCOUNT_DAILY_CAP: "0" } };
    await expectCapped((await report(headers, options)).response, "remove");
    await expectCapped((await move(headers, options)).response, "update");
    await expectCapped((await restore(headers, options)).response, "restore");
  });

  it("exempts admins", async () => {
    const headers = bearerFor(freshSub(), ["access:admin"]);
    const options = { env: { ACCOUNT_DAILY_CAP: "0" } };
    expect((await report(headers, options)).response.status).toBe(200);
    expect((await move(headers, options)).response.status).toBe(200);
    expect((await restore(headers, options)).response.status).toBe(200);
  });

  it("holds against parallel requests from one account", async () => {
    // Count and write share a transaction under a per-account lock, so five
    // reports sent at once at cap 2 apply exactly two.
    const headers = bearerFor(freshSub());
    const results = await Promise.all(Array.from({ length: 5 }, () => report(headers)));
    const statuses = results.map(({ response }) => response.status).sort();
    expect(statuses).toEqual([200, 200, 202, 202, 202]);
    for (const { response } of results) {
      if (response.status === 202) await expectCapped(response, "remove");
    }
    const ids = results.map(({ loo }) => loo.id);
    const removed = await getPrismaClient().toilets.count({
      where: { id: { in: ids }, active: false },
    });
    expect(removed).toBe(2);
  });

  it("holds against parallel moves and reports together", async () => {
    const headers = bearerFor(freshSub());
    const results = await Promise.all([
      move(headers),
      report(headers),
      move(headers),
      report(headers),
    ]);
    const statuses = results.map(({ response }) => response.status).sort();
    expect(statuses).toEqual([200, 200, 202, 202]);
    for (const { response } of results) {
      if (response.status === 202) {
        const body = await readJson<QueuedBody & { reason?: string }>(response);
        cleanupManager.trackPendingChange(body.id);
        expect(body.reason).toBe("daily_cap");
      }
    }
  });

  it("counts the account's queued changes once a moderator approves them", async () => {
    const headers = bearerFor(freshSub());
    const queued = await move(headers, { env: { ACCOUNT_DAILY_CAP: "0" } });
    const row = await expectCapped(queued.response, "update");
    __adminRoleTestUtils.clearPermissionCache();
    const approval = await callApi(`/admin/pending/${row?.id}/approve`, {
      method: "POST",
      headers: sessionHeaders({
        sub: "auth0|test-admin",
        permissions: ["access:admin"],
        profile: { email: "admin@example.com", name: "Test Admin" },
      }),
    });
    expect(approval.headers.get("location")).toBe("/admin/pending?notice=approved");

    // The approved move is credited to the submitter, so at cap 1 their next removal is queued.
    await expectCapped(
      (await report(headers, { env: { ACCOUNT_DAILY_CAP: "1" } })).response,
      "remove",
    );
  });

  it("allows DEFAULT_ACCOUNT_DAILY_CAP (100) a day when ACCOUNT_DAILY_CAP is unset", async () => {
    // Invalid values also fall back to the default: see test/unit/write-safety.test.ts.
    // Seed all but one of the account's removals straight into the database
    // (with the account's sub as the actor, as the server writes them), rather
    // than sending ~100 requests: each test request opens its own Prisma pool,
    // and that many in a few seconds exhausts the local Postgres connections.
    expect(DEFAULT_ACCOUNT_DAILY_CAP).toBe(100);
    const sub = freshSub();
    const seeded = await Promise.all(
      Array.from({ length: DEFAULT_ACCOUNT_DAILY_CAP - 1 }, () => fixtures.loos.create()),
    );
    const ids = seeded.map((loo) => loo.id);
    await getPrismaClient().$transaction([
      getPrismaClient().$executeRaw`SELECT set_config('toiletmap.actor_sub', ${sub}, true)`,
      getPrismaClient()
        .$executeRaw`UPDATE public.toilets SET active = false WHERE id = ANY(${ids}::text[])`,
    ]);

    const headers = bearerFor(sub);
    const options = { env: { ACCOUNT_DAILY_CAP: undefined } };
    expect((await report(headers, options)).response.status).toBe(200);
    await expectCapped((await report(headers, options)).response, "remove");
  });
});

describe("removal, daily-cap and account-changes alerts", () => {
  const WEBHOOK = "https://hooks.slack.test/services/T000/B000/REMOVALS";
  const realFetch = globalThis.fetch;

  beforeEach(() => __moderationAlertTestUtils.reset());
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const interceptWebhook = () => {
    const texts: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url === WEBHOOK) {
        texts.push((JSON.parse(String(init?.body ?? "{}")) as { text: string }).text);
        return Promise.resolve(new Response("ok", { status: 200 }));
      }
      return realFetch(input, init);
    }) as typeof fetch;
    return texts;
  };

  it("posts the count and the toilet's admin link on a direct removal, nothing else", async () => {
    const texts = interceptWebhook();
    const sub = freshSub();
    const { ctx, settle } = createCapturingExecutionContext();

    const { loo, response } = await report(bearerFor(sub), {
      env: { ...CAP_2, MODERATION_SLACK_WEBHOOK: WEBHOOK },
      ctx,
    });
    expect(response.status).toBe(200);
    await settle();

    expect(texts).toHaveLength(1);
    expect(texts[0]).toMatch(
      new RegExp(
        `^\\*\\d+ toilets? (was|were) removed from the map in the last 24 hours\\.\\*\\n<https://integration\\.test/admin/loos/${loo.id}\\|See (it|the latest)> · <https://integration\\.test/admin/loos\\?status=inactive\\|See all removed toilets>$`,
      ),
    );
    expect(texts[0]).not.toContain("Secret removal details");
    expect(texts[0]).not.toContain(sub);
  });

  it("posts when an account reaches its cap, without naming the account", async () => {
    const sub = freshSub();
    const headers = bearerFor(sub);
    await report(headers);
    await report(headers);

    const texts = interceptWebhook();
    const { ctx, settle } = createCapturingExecutionContext();
    const capped = await report(headers, {
      env: { ...CAP_2, MODERATION_SLACK_WEBHOOK: WEBHOOK },
      ctx,
    });
    await expectCapped(capped.response, "remove");
    await settle();

    const capAlert = texts.find((text) => text.includes("daily limit"));
    expect(capAlert).toBe(dailyCapAlertText(2, "https://integration.test", capped.loo.id));
    // The queue alert is the usual counts-only one; no removal alert (nothing was removed).
    expect(texts.filter((text) => !text.includes("daily limit"))).toEqual([
      expect.stringMatching(/^\*\d+ [a-z ]+ (is|are) waiting for review[.:]\* /),
    ]);
    for (const text of texts) expect(text).not.toContain(sub);
  });

  it("posts the same alert when an account reaches its cap through restores", async () => {
    const sub = freshSub();
    const headers = bearerFor(sub);
    await restore(headers);
    await restore(headers);

    const texts = interceptWebhook();
    const { ctx, settle } = createCapturingExecutionContext();
    const capped = await restore(headers, {
      env: { ...CAP_2, MODERATION_SLACK_WEBHOOK: WEBHOOK },
      ctx,
    });
    await expectCapped(capped.response, "restore");
    await settle();

    expect(texts.find((text) => text.includes("daily limit"))).toBe(
      dailyCapAlertText(2, "https://integration.test", capped.loo.id),
    );
    for (const text of texts) expect(text).not.toContain(sub);
  });

  /** `count` past edits by `sub` in the audit trail, copied from one toilet's. */
  const seedChanges = async (sub: string, count: number) => {
    const loo = await fixtures.loos.create();
    await getPrismaClient().$executeRaw`
      INSERT INTO audit.record_version
        (record_id, old_record_id, op, ts, table_oid, table_schema, table_name, record, old_record)
      SELECT rv.record_id, rv.record_id, 'UPDATE', now() - interval '1 hour',
        rv.table_oid, rv.table_schema, rv.table_name,
        rv.record || jsonb_build_object('updated_by_sub', ${sub}::text, 'updated_at', now()), rv.record
      FROM audit.record_version rv, generate_series(1, ${count}::int)
      WHERE rv.record ->> 'id' = ${loo.id}
    `;
  };

  const edit = async (headers: Record<string, string>) => {
    const loo = await fixtures.loos.create();
    const { ctx, settle } = createCapturingExecutionContext();
    const response = await callApi(
      `/api/loos/${loo.id}`,
      jsonRequest("PUT", { notes: "Secret notes" }, headers),
      { env: { MODERATION_SLACK_WEBHOOK: WEBHOOK }, ctx },
    );
    expect(response.status).toBe(200);
    await settle();
    return loo;
  };

  it("counts an account's additions, edits, removals and restores, not its confirmations", async () => {
    const sub = freshSub();
    const headers = bearerFor(sub);
    const count = () => new LooService(getPrismaClient()).countRecentChangesByAccount(sub, 24);

    const created = await callApi(
      "/api/loos",
      jsonRequest("POST", { name: "Counted", location: uniqueLocation() }, headers),
    );
    expect(created.status).toBe(201);
    const { id } = await readJson<{ id: string }>(created);
    cleanupManager.trackLoo(id);
    expect(await count()).toBe(1);

    const act = async (path: string, method: string, body: object) => {
      const response = await callApi(`/api/loos/${id}${path}`, jsonRequest(method, body, headers));
      expect(response.status).toBe(200);
    };
    await act("", "PUT", { notes: "Edited" });
    await act("/report", "POST", { reason: "not_public" });
    await act("/restore", "POST", {});
    expect(await count()).toBe(4);
    await act("/verify", "POST", {});
    expect(await count()).toBe(4);
    expect(
      await new LooService(getPrismaClient()).countRecentChangesByAccount(freshSub(), 24),
    ).toBe(0);
  });

  it("posts when an account's changes reach the first step, without naming it", async () => {
    const texts = interceptWebhook();
    const sub = freshSub();
    await seedChanges(sub, ACCOUNT_CHANGES_ALERT_FROM - 2);

    await edit(bearerFor(sub));
    expect(texts).toEqual([]);
    const loo = await edit(bearerFor(sub));
    expect(texts).toEqual([
      accountChangesAlertText(ACCOUNT_CHANGES_ALERT_FROM, "https://integration.test", loo.id),
    ]);
    expect(texts[0]).not.toContain(sub);
    expect(texts[0]).not.toContain("Secret notes");
  });

  it("posts nothing for a confirmed admin's changes", async () => {
    const texts = interceptWebhook();
    const sub = freshSub();
    await seedChanges(sub, ACCOUNT_CHANGES_ALERT_FROM - 1);
    await edit(bearerFor(sub, ["access:admin"]));
    expect(texts).toEqual([]);
  });
});
