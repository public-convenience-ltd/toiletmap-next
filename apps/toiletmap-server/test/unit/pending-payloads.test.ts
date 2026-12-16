import { describe, expect, it } from "vitest";
import {
  createMutationSchema,
  reportPayloadSchema,
  reportSchema,
  restoreSchema,
  updateMutationSchema,
} from "../../src/routes/loos/schemas";
import { clearRemovalOnReactivate, diffMutation } from "../../src/services/loo/diff";
import type { LooResponse } from "../../src/services/loo/types";
import type { PendingChange } from "../../src/services/pending-change/payloads";
import type { PendingChangeType } from "../../src/services/pending-change/pending-change.service";
import { pendingChange } from "../helpers/pending-change";

/** What the queue stores: the value as JSONB gives it back (undefined keys gone). */
const stored = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

/** A stored change of `type` holding `payload`, read. */
const read = <T extends PendingChangeType>(type: T, payload: unknown) =>
  pendingChange({ type, payload }) as Extract<PendingChange, { type: T }>;

/** A read change's fields; fails the test when it cannot be read. */
const readable = <T>(result: { ok: true; fields: T } | { ok: false; issues: unknown }): T => {
  if (!result.ok) throw new Error(`Unreadable: ${JSON.stringify(result.issues)}`);
  return result.fields;
};

/** Where a stored change of `type` fails to read, or null when it reads. */
const issuesOf = (type: PendingChangeType, payload: unknown) => {
  const change = read(type, payload);
  return change.ok ? null : change.issues;
};

const loo = (fields: Partial<LooResponse> = {}): LooResponse =>
  ({
    id: "a".repeat(24),
    name: "Park loo",
    active: true,
    accessible: null,
    radar: false,
    notes: "Old notes",
    openingTimes: null,
    location: { lat: 51.5, lng: -0.1 },
    area: [],
    removalCategory: null,
    removalReason: null,
    duplicateOf: null,
    updatedAt: "2026-12-01T10:00:00.000Z",
    ...fields,
  }) as LooResponse;

const WEEK = [["09:00", "17:00"], ["00:00", "24:00"], [], ["22:00", "06:00"], [], [], []];

describe("stored create and edit payloads", () => {
  const messy = {
    name: "  Park loo  ",
    notes: "   ",
    paymentDetails: " 20p ",
    areaId: " ABCDEFABCDEFABCDEFABCDEF ",
    accessible: true,
    radar: false,
    babyChange: null,
    openingTimes: WEEK,
    location: { lat: 51.5, lng: -0.12 },
  };
  const cleared = { name: "Cleared", areaId: null, openingTimes: null, location: null };

  // What src/services/loo-write/write-pipeline.ts queues, built from the same schemas and
  // helpers. The writer's types (PendingPayloads) stop it storing anything the reader refuses;
  // this checks values.
  it("reads back what the API queues, unchanged and idempotently", () => {
    const creates: unknown[] = [];
    const payloads: unknown[] = [];
    for (const body of [messy, cleared]) {
      // POST /api/loos: the schema's output without `id`. A new toilet always has a location.
      const { id: _id, ...create } = createMutationSchema.parse({
        ...body,
        location: messy.location,
      });
      // PUT /api/loos/:id: the diff of the output (without `baseUpdatedAt`) against the toilet.
      const { baseUpdatedAt: _base, ...update } = updateMutationSchema.parse({
        ...body,
        baseUpdatedAt: "2026-12-01T10:00:00.000Z",
      });
      const edit = diffMutation(update, loo({ openingTimes: WEEK as LooResponse["openingTimes"] }));
      expect(Object.keys(edit).length).toBeGreaterThan(0);
      creates.push(create);
      payloads.push(create, edit);
    }
    // POST by an admin whose write was queued: admin-only fields included.
    const { id: _adminId, ...adminCreate } = createMutationSchema.parse({
      ...messy,
      active: false,
      removalReason: " Closed ",
    });
    // PUT by a queued admin that puts a removed toilet back.
    const reactivate = diffMutation(
      updateMutationSchema.parse({ active: true, removalReason: null }),
      loo({ active: false, removalReason: "Gone" }),
    );
    creates.push(adminCreate);
    payloads.push(adminCreate, reactivate);

    for (const payload of payloads) {
      const row = stored(payload);
      const fields = readable(read("update", row));
      expect(fields).toEqual(row);
      expect(readable(read("update", stored(fields)))).toEqual(fields);
    }
    for (const create of creates) {
      const row = stored(create);
      expect(readable(read("create", row))).toEqual(row);
    }
    expect(readable(read("update", stored(payloads[0]))).areaId).toBe("abcdefabcdefabcdefabcdef");
    expect(readable(read("update", stored(payloads[2])))).toMatchObject({
      areaId: null,
      openingTimes: null,
    });
  });

  it("would not read the removal fields clearRemovalOnReactivate adds, so they are never queued", () => {
    const changes = clearRemovalOnReactivate(
      { active: true },
      loo({ active: false, removalCategory: "other", duplicateOf: null }),
    );
    expect(changes).toEqual({ active: true, removalCategory: null });
    expect(read("update", stored(changes)).ok).toBe(false);
  });

  it("does not read a create without a location, which POST no longer accepts", () => {
    for (const payload of [{}, { name: "Nowhere" }, { name: "Nowhere", location: null }]) {
      expect(issuesOf("create", payload)).toEqual([{ path: "location", code: "invalid_type" }]);
      // An edit may leave it out (null is for admins, checked when it is sent).
      expect(issuesOf("update", payload)).toBeNull();
    }
    // The queue still names it.
    expect(read("create", { name: " Nowhere ", location: null })).toMatchObject({
      ok: false,
      name: "Nowhere",
    });
    expect(read("create", { name: "Nowhere", notes: 5 })).toMatchObject({ ok: false, name: null });
    expect(readable(read("create", { location: { lat: 51.5, lng: -0.1 }, active: null }))).toEqual({
      location: { lat: 51.5, lng: -0.1 },
    });
  });

  it("drops a legacy active: null, which would hide the toilet without a decision", () => {
    expect(readable(read("update", { name: "Old", active: null }))).toEqual({ name: "Old" });
    expect(readable(read("update", { active: false }))).toEqual({ active: false });
  });

  // From 538c6e4 to 2bda7f2 the write schema took any 24-character areaId and any finite
  // location. Such rows are unreadable on purpose: they stay queued and are rejected by hand.
  it("does not read the looser shapes older writers could store", () => {
    expect(issuesOf("update", { areaId: "z".repeat(24) })).toEqual([
      { path: "areaId", code: "invalid_format" },
    ]);
    expect(issuesOf("update", { location: { lat: 91, lng: 0 } })).toEqual([
      { path: "location.lat", code: "too_big" },
    ]);
    // Upper-case hex was accepted then too; it reads, lowercased.
    expect(readable(read("update", { areaId: "ABCDEF".repeat(4) })).areaId).toBe(
      "abcdef".repeat(4),
    );
  });

  it("does not read a key no writer stores", () => {
    for (const extra of [
      { id: "a".repeat(24) },
      { baseUpdatedAt: "2026-12-01T10:00:00.000Z" },
      { removalCategory: "other" },
      { duplicateOf: "a".repeat(24) },
      { somethingNew: true },
    ]) {
      expect(read("update", { notes: "x", ...extra }).ok).toBe(false);
    }
  });

  it("does not read a payload that is not an object or no longer fits", () => {
    for (const payload of [
      "nonsense",
      ["not", "an", "object"],
      null,
      { notes: 5 },
      { name: "x".repeat(201) },
      { areaId: "../x" },
      { active: "yes" },
      { openingTimes: [["09:00", "17:00"]] },
    ]) {
      expect(read("update", payload).ok).toBe(false);
    }
  });

  it("says where a payload failed without repeating what it holds", () => {
    const secret = "my-secret-note";
    const result = read("update", { notes: 5, [secret]: secret, name: secret.repeat(50) });
    if (result.ok) throw new Error("expected unreadable");
    expect(result.issues).toEqual(
      expect.arrayContaining([
        { path: "notes", code: "invalid_type" },
        { path: "name", code: "too_big" },
        { path: "", code: "unrecognized_keys" },
      ]),
    );
    expect(JSON.stringify(result.issues)).not.toContain(secret);
  });
});

describe("stored removal and restore payloads", () => {
  it("reads back what the API queues", () => {
    const { baseUpdatedAt: _a, ...report } = reportSchema.parse({
      reason: "duplicate",
      details: "  Same place  ",
      duplicateOf: " CCCCCCCCCCCCCCCCCCCCCCCC ",
      baseUpdatedAt: "2026-12-01T10:00:00.000Z",
    });
    // The route keeps only the fields that are set.
    const removal = stored({
      reason: report.reason,
      ...(report.details ? { details: report.details } : {}),
      ...(report.duplicateOf ? { duplicateOf: report.duplicateOf } : {}),
    });
    expect(removal).toEqual({
      reason: "duplicate",
      details: "Same place",
      duplicateOf: "c".repeat(24),
    });
    expect(readable(read("remove", removal))).toEqual(removal);
    expect(readable(read("remove", { reason: "permanently_closed" }))).toEqual({
      reason: "permanently_closed",
    });

    const { details } = restoreSchema.parse({ details: " Reopened " });
    expect(readable(read("restore", stored(details ? { details } : {})))).toEqual({
      details: "Reopened",
    });
    expect(readable(read("restore", {}))).toEqual({});
  });

  it("reads with the report's rules and refuses keys no writer stores", () => {
    for (const payload of [
      { reason: "because" },
      { reason: "duplicate", duplicateOf: "../x" },
      // The report's own rules: details for `other`, duplicateOf for `duplicate` only.
      { reason: "other" },
      { reason: "duplicate" },
      { reason: "not_public", duplicateOf: "c".repeat(24) },
      { reason: "not_public", baseUpdatedAt: "2026-12-01T10:00:00.000Z" },
      { reason: "not_public", details: "x".repeat(2001) },
    ]) {
      expect(read("remove", payload).ok).toBe(false);
    }
    expect(reportPayloadSchema.safeParse({ reason: "other", details: "Shop now" }).success).toBe(
      true,
    );
    for (const payload of ["nonsense", { details: 5 }, { details: "x", extra: true }]) {
      expect(read("restore", payload).ok).toBe(false);
    }
  });

  it("finds the issues for any change type", () => {
    expect(issuesOf("remove", { reason: "other" })).toEqual([{ path: "details", code: "custom" }]);
    expect(issuesOf("restore", {})).toBeNull();
    expect(issuesOf("create", "x")).toEqual([{ path: "", code: "invalid_type" }]);
    expect(issuesOf("update", { notes: "x" })).toBeNull();
  });

  it("reads each type with its own schema and keeps the row's other columns", () => {
    // An edit's fields are not a valid removal, nor the other way round.
    expect(read("remove", { notes: "x" }).ok).toBe(false);
    expect(read("update", { reason: "other", details: "Shop now" }).ok).toBe(false);
    expect(read("restore", { reason: "other", details: "Shop now" }).ok).toBe(false);
    expect(read("update", { notes: "x" })).toMatchObject({
      type: "update",
      ok: true,
      fields: { notes: "x" },
      payload: { notes: "x" },
      status: "pending",
    });
  });

  it("refuses a type the column's constraint does not allow", () => {
    expect(() => read("other" as PendingChangeType, {})).toThrow("Unknown pending change type");
  });
});
