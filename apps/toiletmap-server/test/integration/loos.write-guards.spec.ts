/**
 * Write guards for non-admin POST/PUT /api/loos (see
 * src/routes/loos/write-guards.ts):
 * - `active`, `removalReason` and `location: null` are 400s (report/restore
 *   instead), whether the write would go live or be queued;
 * - a new or changed location may be anywhere in the world (the map is
 *   worldwide) except exactly 0,0 ("Null Island"), a 400 `location_invalid`;
 * - a move of more than 50 m is queued even for a trusted contributor;
 * - only admins choose ids (POST) or create with PUT (unknown id: 404);
 * - ids everywhere are 24 hex characters.
 * Admins may still do each of these. A new toilet needs a location, whoever
 * creates it (a 400 from validation, not a guard).
 *
 * Without the Auth0 Management API (local dev) an `access:admin` claim is
 * enough to count as an admin; the last block checks a revoked admin against
 * the stubbed Management API.
 */
import { randomBytes } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { generateLooId } from "../../src/services/loo";
import type { LooResponse } from "../../src/services/loo/types";
import { getPrismaClient } from "./setup";
import { REVOKED_ADMIN_SUB, useAuth0ManagementStub } from "./utils/auth0-management";
import { cleanupManager } from "./utils/cleanup";
import { createFixtureFactory } from "./utils/fixtures";
import type { QueuedBody, SavedLooBody } from "./utils/response-types";
import { bearer } from "./utils/session";
import { callApi, jsonRequest, readJson } from "./utils/test-client";

const fixtures = createFixtureFactory();

type Headers = Record<string, string>;

const TRUSTED_SUB = "auth0|write-guards-contributor";
/** Signed in, no permissions: writes directly. */
const trusted = () => bearer({ sub: TRUSTED_SUB });
const admin = () => bearer({ sub: "auth0|write-guards-admin", permissions: ["access:admin"] });
const anonymous: Headers = {};

type RefusalBody = {
  error: string;
  message: string;
  issues: Record<string, { _errors: string[] }>;
};

const put = (id: string, body: unknown, headers: Headers) =>
  callApi(`/api/loos/${id}`, jsonRequest("PUT", body, headers));
const post = (body: unknown, headers: Headers) =>
  callApi("/api/loos", jsonRequest("POST", body, headers));

const LONDON = { lat: 51.5072, lng: -0.1276 };
const PARIS = { lat: 48.8566, lng: 2.3522 };
const SYDNEY = { lat: -33.8688, lng: 151.2093 };
const NULL_ISLAND = { lat: 0, lng: 0 };

/** `metres` due north of `from` (one degree of latitude is about 111.2 km). */
const north = (from: { lat: number; lng: number }, metres: number) => ({
  lat: from.lat + metres / 111_195,
  lng: from.lng,
});

const expectRefused = async (response: Response, error: string, field?: string) => {
  expect(response.status).toBe(400);
  const body = await readJson<RefusalBody>(response);
  expect(body.error).toBe(error);
  if (field) expect(body.issues[field]?._errors.length).toBeGreaterThan(0);
  return body;
};

const pendingCount = (looId: string) =>
  getPrismaClient().pending_change.count({ where: { loo_id: looId } });

const savedAndTracked = async (response: Response, status: number) => {
  expect(response.status).toBe(status);
  const body = await readJson<SavedLooBody>(response);
  cleanupManager.trackLoo(body.id);
  return body;
};

describe("non-admins cannot remove, restore or unlocate a toilet with PUT/POST", () => {
  it.each([
    ["active: false", { active: false }, "admin_only_fields", "active"],
    ["active: true", { active: true }, "admin_only_fields", "active"],
    ["removalReason", { removalReason: "Closed" }, "admin_only_fields", "removalReason"],
    ["location: null", { location: null }, "location_required", "location"],
  ] as const)(
    "a trusted PUT with %s is a 400 and changes nothing",
    async (_l, body, error, field) => {
      const loo = await fixtures.loos.create({ location: LONDON });
      const response = await put(loo.id, body, trusted());
      const refusal = await expectRefused(response, error, field);
      expect(refusal.message).toMatch(/report/i);

      const after = await fixtures.loos.getRawById(loo.id);
      expect(after?.active).toBe(true);
      expect(after?.updated_at?.toISOString()).toBe(loo.updatedAt);
    },
  );

  it("an anonymous PUT with active: false is a 400, not queued", async () => {
    const loo = await fixtures.loos.create();
    await expectRefused(await put(loo.id, { active: false }, anonymous), "admin_only_fields");
    expect(await pendingCount(loo.id)).toBe(0);
  });

  // A POST with `location: null` is a 400 for everyone: see "a new toilet needs a location".
  it("a non-admin POST with active or removalReason is a 400", async () => {
    await expectRefused(
      await post({ name: "Inactive", active: false, location: LONDON }, trusted()),
      "admin_only_fields",
      "active",
    );
    await expectRefused(
      await post({ name: "Reasoned", removalReason: "x", location: LONDON }, anonymous),
      "admin_only_fields",
      "removalReason",
    );
  });

  it("nobody may send removalCategory or duplicateOf (report sets them)", async () => {
    const loo = await fixtures.loos.create();
    for (const headers of [trusted(), admin()]) {
      expect((await put(loo.id, { removalCategory: "other" }, headers)).status).toBe(400);
      expect((await put(loo.id, { duplicateOf: generateLooId() }, headers)).status).toBe(400);
    }
  });

  it("admins can still deactivate, give a reason, reactivate and clear the location", async () => {
    const loo = await fixtures.loos.create({ location: LONDON });

    const removed = await put(loo.id, { active: false, removalReason: "Demolished" }, admin());
    expect(removed.status).toBe(200);
    const removedBody = await readJson<SavedLooBody>(removed);
    expect(removedBody.active).toBe(false);
    expect(removedBody.removalReason).toBe("Demolished");

    const restored = await put(loo.id, { active: true }, admin());
    expect(restored.status).toBe(200);
    expect((await readJson<SavedLooBody>(restored)).active).toBe(true);

    const unlocated = await put(loo.id, { location: null }, admin());
    expect(unlocated.status).toBe(200);
    const unlocatedBody = await readJson<SavedLooBody>(unlocated);
    expect(unlocatedBody.location).toBeNull();
    expect(unlocatedBody.compressed).toBeNull();
  });
});

describe("a new toilet needs a location", () => {
  const prisma = () => getPrismaClient();
  const NEEDS_LOCATION = "A new toilet needs a location";

  /** The 400 validate() gives: no write-guard `error` code, `location` named in `issues`. */
  const expectNeedsLocation = async (response: Response, message: string) => {
    expect(response.status).toBe(400);
    const body = await readJson<RefusalBody>(response);
    expect(body.message).toBe(message);
    expect(body.error).toBeUndefined();
    expect(body.issues.location?._errors).toEqual([NEEDS_LOCATION]);
  };

  /**
   * The smallest body the site's add form sends (apps/toiletmap-client, LooForm/payload.ts): it
   * always has a name and a location, and sends every yes/no question, unanswered as null.
   */
  const smallestFormCreate = (name: string) => ({
    name,
    location: north(LONDON, 200),
    accessible: null,
    allGender: null,
    men: null,
    women: null,
    children: null,
    urinalOnly: null,
    babyChange: null,
    radar: null,
    automatic: null,
    noPayment: null,
  });

  it.each([
    ["an anonymous", () => anonymous],
    ["a trusted", trusted],
    ["an admin", admin],
  ] as const)(
    "refuses a create without one from %s caller, and writes and queues nothing",
    async (_caller, headers) => {
      const name = `Nowhere ${randomBytes(4).toString("hex")}`;
      const pendingBefore = await prisma().pending_change.count();
      for (const body of [{}, { name }, { name, location: null }, { name, accessible: true }]) {
        await expectNeedsLocation(await post(body, headers()), "Invalid create request body");
      }
      // No body at all is validated as `{}` (src/common/validator.ts).
      await expectNeedsLocation(
        await callApi("/api/loos", { method: "POST", headers: headers() }),
        "Invalid create request body",
      );
      expect(await prisma().toilets.count({ where: { name } })).toBe(0);
      expect(await prisma().pending_change.count()).toBe(pendingBefore);
    },
  );

  it("refuses an admin's PUT that would create one without a location", async () => {
    const id = generateLooId();
    for (const body of [{}, { name: "Nowhere" }, { name: "Nowhere", location: null }]) {
      await expectNeedsLocation(await put(id, body, admin()), "Invalid upsert request body");
    }
    expect(await fixtures.loos.getRawById(id)).toBeNull();
  });

  it("still takes the smallest create: a location alone, or what the site's form sends", async () => {
    const located = await savedAndTracked(await post({ location: LONDON }, trusted()), 201);
    expect(located.name).toBeNull();
    expect(located.location?.lat).toBeCloseTo(LONDON.lat, 6);

    const name = `Smallest ${randomBytes(4).toString("hex")}`;
    const created = await savedAndTracked(await post(smallestFormCreate(name), trusted()), 201);
    expect(created.name).toBe(name);

    const queued = await post(smallestFormCreate(name), anonymous);
    expect(queued.status).toBe(202);
    const { id } = await readJson<QueuedBody>(queued);
    cleanupManager.trackPendingChange(id);
    const pending = await prisma().pending_change.findUniqueOrThrow({ where: { id } });
    expect(pending.type).toBe("create");
    expect(pending.payload).toMatchObject({ name, location: north(LONDON, 200) });
  });

  it("still takes a partial edit of an existing toilet, direct or queued", async () => {
    const loo = await fixtures.loos.create({ location: LONDON, notes: "Before" });
    const direct = await put(loo.id, { notes: "After" }, trusted());
    expect(direct.status).toBe(200);
    const saved = await readJson<SavedLooBody>(direct);
    expect(saved.notes).toBe("After");
    expect(saved.location?.lat).toBeCloseTo(LONDON.lat, 6);

    const queued = await put(loo.id, { notes: "Later" }, anonymous);
    expect(queued.status).toBe(202);
    cleanupManager.trackPendingChange((await readJson<QueuedBody>(queued)).id);
  });
});

describe("locations may be anywhere in the world except 0,0", () => {
  it("lets a trusted contributor create toilets outside the UK directly", async () => {
    for (const location of [PARIS, SYDNEY, { lat: 60.8, lng: -0.88 } /* Unst */]) {
      const created = await savedAndTracked(
        await post({ name: "Worldwide loo", location }, trusted()),
        201,
      );
      expect(created.location?.lat).toBeCloseTo(location.lat, 5);
      expect(created.location?.lng).toBeCloseTo(location.lng, 5);
    }
  });

  it("queues an anonymous create outside the UK, as anywhere else", async () => {
    const response = await post({ name: "Sydney loo", location: SYDNEY }, anonymous);
    expect(response.status).toBe(202);
    const body = await readJson<QueuedBody>(response);
    cleanupManager.trackPendingChange(body.id);
    const pending = await getPrismaClient().pending_change.findUnique({ where: { id: body.id } });
    expect(pending?.type).toBe("create");
  });

  it("applies a trusted small move of a toilet in Paris or Sydney directly", async () => {
    for (const origin of [PARIS, SYDNEY]) {
      const loo = await fixtures.loos.create({ location: origin });
      const target = north(origin, 30);
      const response = await put(loo.id, { location: target }, trusted());
      expect(response.status).toBe(200);
      expect((await readJson<SavedLooBody>(response)).location?.lat).toBeCloseTo(target.lat, 6);
    }
  });

  it("queues a trusted move from London to Paris as a large move", async () => {
    const loo = await fixtures.loos.create({ location: LONDON });
    const response = await put(loo.id, { location: PARIS }, trusted());
    expect(response.status).toBe(202);
    const body = await readJson<QueuedBody & { reason?: string }>(response);
    cleanupManager.trackPendingChange(body.id);
    expect(body.reason).toBe("large_move");
  });

  it("refuses a trusted or anonymous create at 0,0, and queues nothing", async () => {
    await expectRefused(
      await post({ name: "Null Island loo", location: NULL_ISLAND }, trusted()),
      "location_invalid",
      "location",
    );
    const before = await getPrismaClient().pending_change.count();
    await expectRefused(
      await post({ name: "Null Island loo", location: NULL_ISLAND }, anonymous),
      "location_invalid",
      "location",
    );
    expect(await getPrismaClient().pending_change.count()).toBe(before);
  });

  it("refuses a trusted or anonymous PUT that moves a toilet to 0,0", async () => {
    const loo = await fixtures.loos.create({ location: LONDON });
    await expectRefused(
      await put(loo.id, { location: NULL_ISLAND }, trusted()),
      "location_invalid",
    );
    await expectRefused(
      await put(loo.id, { location: NULL_ISLAND }, anonymous),
      "location_invalid",
    );
    expect(await pendingCount(loo.id)).toBe(0);
    const after = await fixtures.loos.getRawById(loo.id);
    expect(after?.updated_at?.toISOString()).toBe(loo.updatedAt);
  });

  it("does not spend the queued-write limit on a refused PUT, so the fix can be sent at once", async () => {
    // One queued change a minute: the 0,0 attempt and an unchanged edit must
    // not use it up.
    let calls = 0;
    const limiter = { limit: vi.fn(async () => ({ success: ++calls <= 1 })) };
    const options = { env: { RATE_LIMIT_ANON_WRITE: limiter } };
    const loo = await fixtures.loos.create({ location: LONDON, notes: "Same" });
    const send = (body: unknown) =>
      callApi(`/api/loos/${loo.id}`, jsonRequest("PUT", body, anonymous), options);

    await expectRefused(await send({ location: NULL_ISLAND }), "location_invalid", "location");
    expect((await send({ notes: "Same" })).status).toBe(200);
    const fixed = await send({ location: north(LONDON, 20) });
    expect(fixed.status).toBe(202);
    cleanupManager.trackPendingChange((await readJson<QueuedBody>(fixed)).id);
    expect(limiter.limit).toHaveBeenCalledTimes(1);
  });

  it("does not block other edits to a toilet already at 0,0", async () => {
    const loo = await fixtures.loos.create({ location: NULL_ISLAND, notes: "Before" });
    const response = await put(loo.id, { notes: "After", location: NULL_ISLAND }, trusted());
    expect(response.status).toBe(200);
    expect((await readJson<SavedLooBody>(response)).notes).toBe("After");
  });

  it("refuses out-of-range or non-finite coordinates from everyone", async () => {
    const loo = await fixtures.loos.create();
    for (const headers of [trusted(), admin()]) {
      expect((await put(loo.id, { location: { lat: 91, lng: 0 } }, headers)).status).toBe(400);
      expect((await put(loo.id, { location: { lat: 51, lng: 181 } }, headers)).status).toBe(400);
      // JSON.parse turns 1e999 into Infinity.
      const infinite = await callApi(`/api/loos/${loo.id}`, {
        method: "PUT",
        headers: { "content-type": "application/json", ...headers },
        body: '{"location":{"lat":1e999,"lng":0}}',
      });
      expect(infinite.status).toBe(400);
    }
  });

  it("lets an admin create at, and move a toilet to, 0,0 and anywhere else", async () => {
    const created = await savedAndTracked(
      await post({ name: "Admin at 0,0", location: NULL_ISLAND }, admin()),
      201,
    );
    expect(created.location).toEqual(NULL_ISLAND);

    const loo = await fixtures.loos.create({ location: LONDON });
    expect((await put(loo.id, { location: SYDNEY }, admin())).status).toBe(200);
    expect((await put(loo.id, { location: NULL_ISLAND }, admin())).status).toBe(200);
  });
});

describe("moves of more than 50 m by non-admins are queued", () => {
  it("applies a trusted move of 30 m directly", async () => {
    const loo = await fixtures.loos.create({ location: LONDON });
    const target = north(LONDON, 30);
    const response = await put(loo.id, { location: target }, trusted());
    expect(response.status).toBe(200);
    expect((await readJson<SavedLooBody>(response)).location?.lat).toBeCloseTo(target.lat, 6);
  });

  it("queues a trusted move of 100 m (202, large_move) and leaves the toilet where it was", async () => {
    const loo = await fixtures.loos.create({ location: LONDON, notes: "Before" });
    const target = north(LONDON, 100);

    const response = await put(loo.id, { location: target, notes: "Moved" }, trusted());
    expect(response.status).toBe(202);
    const body = await readJson<QueuedBody & { reason?: string }>(response);
    cleanupManager.trackPendingChange(body.id);
    expect(body).toEqual({ queued: true, id: body.id, reason: "large_move" });

    const after = await readJson<LooResponse>(await callApi(`/api/loos/${loo.id}`));
    expect(after.location?.lat).toBeCloseTo(LONDON.lat, 6);
    expect(after.notes).toBe("Before");

    const pending = await getPrismaClient().pending_change.findUnique({ where: { id: body.id } });
    expect(pending?.type).toBe("update");
    expect(pending?.loo_id).toBe(loo.id);
    expect(pending?.payload).toEqual({ location: target, notes: "Moved" });
    expect(pending?.base_updated_at?.toISOString()).toBe(loo.updatedAt);
    expect(pending?.submitted_by).toBe("integration-tester");
    expect(pending?.submitter_sub).toBe(TRUSTED_SUB);
  });

  it("lets an admin move a toilet 5 km directly", async () => {
    const loo = await fixtures.loos.create({ location: LONDON });
    const target = north(LONDON, 5000);
    const response = await put(loo.id, { location: target }, admin());
    expect(response.status).toBe(200);
    expect((await readJson<SavedLooBody>(response)).location?.lat).toBeCloseTo(target.lat, 6);
  });

  it("lets a trusted contributor place a toilet that had no location", async () => {
    const loo = await fixtures.loos.create({ location: null });
    const response = await put(loo.id, { location: LONDON }, trusted());
    expect(response.status).toBe(200);
  });
});

describe("only admins choose ids or create with PUT", () => {
  it("refuses a non-admin POST that names an id (trusted or anonymous)", async () => {
    const id = generateLooId();
    await expectRefused(
      await post({ id, name: "Chosen id", location: LONDON }, trusted()),
      "id_not_allowed",
      "id",
    );
    await expectRefused(
      await post({ id, name: "Chosen id", location: LONDON }, anonymous),
      "id_not_allowed",
    );
    expect(await fixtures.loos.getRawById(id)).toBeNull();
  });

  it("lets an admin POST a chosen id, lowercasing it", async () => {
    const id = generateLooId();
    cleanupManager.trackLoo(id);
    const body = await savedAndTracked(
      await post({ id: id.toUpperCase(), name: "Admin id", location: LONDON }, admin()),
      201,
    );
    expect(body.id).toBe(id);
  });

  it("answers a trusted PUT to an unknown id with 404 and creates nothing", async () => {
    const id = generateLooId();
    const response = await put(id, { name: "Ghost", location: LONDON }, trusted());
    expect(response.status).toBe(404);
    expect(await fixtures.loos.getRawById(id)).toBeNull();
  });

  it("still lets an admin create with PUT", async () => {
    const id = generateLooId();
    cleanupManager.trackLoo(id);
    const body = await savedAndTracked(
      await put(id, { name: "Admin upsert", location: LONDON }, admin()),
      201,
    );
    expect(body.id).toBe(id);
  });

  it("refuses ids that are not 24 hex characters on every route", async () => {
    const bad = "zzzzzzzzzzzzzzzzzzzzzzzz";
    expect((await callApi(`/api/loos/${bad}`)).status).toBe(400);
    expect((await callApi(`/api/loos/${bad}/reports`)).status).toBe(400);
    expect((await callApi(`/api/loos?ids=${bad}`)).status).toBe(400);
    expect((await callApi(`/api/loos/proximity?lat=51.5&lng=-0.1&exclude=${bad}`)).status).toBe(
      400,
    );
    expect((await put(bad, { notes: "x" }, admin())).status).toBe(400);
    expect((await post({ id: bad, name: "Bad", location: LONDON }, admin())).status).toBe(400);
    expect((await callApi(`/api/loos/${bad}/verify`, { method: "POST" })).status).toBe(400);
  });

  it("finds a loo by its id in upper case", async () => {
    const loo = await fixtures.loos.create();
    const response = await callApi(`/api/loos/${loo.id.toUpperCase()}`);
    expect(response.status).toBe(200);
    expect((await readJson<LooResponse>(response)).id).toBe(loo.id);
  });
});

describe("a revoked admin is a non-admin", () => {
  useAuth0ManagementStub();

  it("applies the guards when Auth0 no longer grants access:admin", async () => {
    const loo = await fixtures.loos.create();
    const revoked = bearer({ sub: REVOKED_ADMIN_SUB, permissions: ["access:admin"] });
    await expectRefused(await put(loo.id, { active: false }, revoked), "admin_only_fields");

    const confirmed = bearer({ sub: "auth0|still-admin", permissions: ["access:admin"] });
    expect((await put(loo.id, { active: false }, confirmed)).status).toBe(200);
  });
});
