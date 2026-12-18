import { describe, expect, it } from "vitest";
import { queuedExplanation, readWriteResponse, unexpectedStatus } from "./writes";

const loo = { id: "abc123", name: "High Street", updatedAt: "2026-01-01T00:00:00.000Z" };

describe("readWriteResponse", () => {
  it("202 → queued, carrying the pending change id when the body has a non-blank one", () => {
    expect(readWriteResponse(202, { queued: true, id: "pending-1" })).toStrictEqual({
      kind: "queued",
      pendingId: "pending-1",
      reason: null,
    });
    expect(readWriteResponse(202, null)).toStrictEqual({
      kind: "queued",
      pendingId: null,
      reason: null,
    });
    expect(readWriteResponse(202, { queued: true, id: "  " })).toStrictEqual({
      kind: "queued",
      pendingId: null,
      reason: null,
    });
  });

  it("202 → queued with the server's reason when it is one we know, else null", () => {
    for (const reason of ["large_move", "daily_cap", "queue_mode"] as const) {
      expect(readWriteResponse(202, { queued: true, id: "p", reason })).toStrictEqual({
        kind: "queued",
        pendingId: "p",
        reason,
      });
    }
    for (const reason of [undefined, null, "", "blocked", "toString", 42, { large_move: 1 }]) {
      expect(readWriteResponse(202, { queued: true, id: "p", reason })).toMatchObject({
        reason: null,
      });
    }
  });

  it("200 or 201 with a record → applied, with its id and body", () => {
    expect(readWriteResponse(200, loo)).toEqual({ kind: "applied", id: "abc123", body: loo });
    expect(readWriteResponse(201, loo)).toEqual({ kind: "applied", id: "abc123", body: loo });
  });

  it("2xx without a usable id → applied with no id, for the caller to refuse", () => {
    for (const body of [null, {}, { id: "" }, { id: "   " }, { id: 42 }, [loo]]) {
      expect(readWriteResponse(200, body)).toEqual({ kind: "applied", id: null, body });
    }
  });

  it("200 { queued: false, unchanged: true } → unchanged", () => {
    expect(readWriteResponse(200, { queued: false, unchanged: true })).toEqual({
      kind: "unchanged",
    });
  });

  it("409 → conflict with its code, and the current record of a `conflict`", () => {
    const body = { message: "changed", error: "conflict", current: loo };
    expect(readWriteResponse(409, body)).toEqual({
      kind: "conflict",
      code: "conflict",
      current: loo,
    });
    expect(readWriteResponse(409, { error: "conflict" })).toEqual({
      kind: "conflict",
      code: "conflict",
      current: null,
    });
    expect(readWriteResponse(409, { error: "conflict", current: {} })).toEqual({
      kind: "conflict",
      code: "conflict",
      current: null,
    });
    expect(readWriteResponse(409, { error: "already_removed" })).toEqual({
      kind: "conflict",
      code: "already_removed",
      current: null,
    });
    expect(readWriteResponse(409, { message: "Loo with id abc123 already exists" })).toEqual({
      kind: "conflict",
      code: null,
      current: null,
    });
  });

  it("400 → invalid, with flattened issue details and the raw issues", () => {
    const body = {
      message: "Invalid upsert request body",
      issues: { _errors: [], name: { _errors: ["Too long"] } },
    };
    expect(readWriteResponse(400, body)).toEqual({
      kind: "invalid",
      message: "Invalid upsert request body",
      details: ["name: Too long"],
      issues: body.issues,
    });
    expect(readWriteResponse(400, {})).toEqual({
      kind: "invalid",
      message: "Some of the details aren't valid.",
      details: [],
      issues: undefined,
    });
  });

  it("401 → auth, 404 → notFound, 429 → rateLimited", () => {
    expect(readWriteResponse(401, { message: "Unauthorized" })).toEqual({
      kind: "auth",
      signInRequired: false,
    });
    expect(readWriteResponse(401, { error: "session_expired" })).toEqual({
      kind: "auth",
      signInRequired: false,
    });
    expect(readWriteResponse(401, { error: "sign_in_required" })).toEqual({
      kind: "auth",
      signInRequired: true,
    });
    expect(readWriteResponse(404, { message: "Loo not found" })).toEqual({ kind: "notFound" });
    expect(readWriteResponse(429, { message: "Too many requests" })).toEqual({
      kind: "rateLimited",
    });
  });

  it("5xx → error, falling back to a friendly message", () => {
    expect(readWriteResponse(500, null)).toEqual({
      kind: "error",
      message: "Something went wrong on our side (error 500). Please try again.",
    });
    expect(readWriteResponse(503, { message: "Service unavailable" })).toEqual({
      kind: "error",
      message: "Service unavailable",
    });
  });

  it("503 read_only → paused (the server's write kill switch)", () => {
    const body = { error: "read_only", message: "Editing the Toilet Map is paused." };
    expect(readWriteResponse(503, body)).toEqual({ kind: "paused" });
  });

  it("any other status → error with the server message, or ours", () => {
    expect(readWriteResponse(418, { message: "I'm a teapot" })).toEqual({
      kind: "error",
      message: "I'm a teapot",
    });
    expect(readWriteResponse(418, {})).toEqual({
      kind: "error",
      message: "Error 418. Please try again.",
    });
  });
});

describe("unexpectedStatus", () => {
  it("is the server's message, else ours", () => {
    expect(unexpectedStatus(409, { message: "Already exists" })).toEqual({
      kind: "error",
      message: "Already exists",
    });
    expect(unexpectedStatus(409, null)).toEqual({
      kind: "error",
      message: "Error 409. Please try again.",
    });
  });
});

describe("queuedExplanation", () => {
  it("says why for each reason, fitting the write", () => {
    expect(queuedExplanation("large_move", "edit")).toBe(
      "Because the toilet moved more than 50 m, your change will appear on the map if a moderator approves it.",
    );
    expect(queuedExplanation("daily_cap", "report")).toBe(
      "You've removed, restored or moved a lot of toilets recently, so the toilet will come off the map if a moderator approves your report.",
    );
    expect(queuedExplanation("queue_mode", "add")).toBe(
      "Moderators are checking every change at the moment, so the new toilet will appear on the map if a moderator approves it.",
    );
    expect(queuedExplanation(null, "restore")).toBe(
      "We couldn't confirm your account just now, so the toilet will go back on the map if a moderator approves your request.",
    );
  });
});
