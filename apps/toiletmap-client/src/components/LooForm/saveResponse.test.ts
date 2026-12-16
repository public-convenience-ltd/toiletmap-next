import { describe, expect, it } from "vitest";
import { WRITE_MESSAGES } from "../../api/writes";
import { interpretSaveResponse } from "./saveResponse";

const loo = { id: "abc123", name: "High Street", updatedAt: "2026-01-01T00:00:00.000Z" };

// The shared reading of a write is tested in api/writes.test.ts; these are the form's own rules.
describe("interpretSaveResponse", () => {
  it("200 with a record → saved with its id", () => {
    expect(interpretSaveResponse(200, loo, "edit")).toEqual({ kind: "saved", id: "abc123" });
  });

  it("201 with a record → saved", () => {
    expect(interpretSaveResponse(201, loo, "add")).toEqual({ kind: "saved", id: "abc123" });
  });

  it("2xx without a usable id → error, never a redirect", () => {
    for (const body of [null, {}, { id: "" }, { id: "   " }, { id: 42 }, [loo]]) {
      expect(interpretSaveResponse(200, body, "edit")).toEqual({
        kind: "error",
        message: WRITE_MESSAGES.unexpectedResponse,
      });
    }
  });

  it("409 conflict with current record → conflict", () => {
    const body = { message: "changed", error: "conflict", current: loo };
    expect(interpretSaveResponse(409, body, "edit")).toEqual({ kind: "conflict", current: loo });
  });

  it("409 without a conflict payload → error with the server message", () => {
    expect(
      interpretSaveResponse(409, { message: "Loo with id abc123 already exists" }, "add"),
    ).toEqual({ kind: "error", message: "Loo with id abc123 already exists" });
    expect(interpretSaveResponse(409, { error: "conflict", current: {} }, "edit")).toEqual({
      kind: "error",
      message: "Error 409. Please try again.",
    });
  });

  it("404 on edit → notFound; on add → generic error", () => {
    expect(interpretSaveResponse(404, { message: "Loo not found" }, "edit")).toEqual({
      kind: "notFound",
    });
    expect(interpretSaveResponse(404, { message: "Not Found" }, "add")).toEqual({
      kind: "error",
      message: "Not Found",
    });
  });

  it("503 read_only → paused, on add and edit", () => {
    const body = { error: "read_only", message: "Editing the Toilet Map is paused." };
    expect(interpretSaveResponse(503, body, "add")).toEqual({ kind: "paused" });
    expect(interpretSaveResponse(503, body, "edit")).toEqual({ kind: "paused" });
  });

  it("429 → rateLimited, not the server's message", () => {
    expect(interpretSaveResponse(429, { message: "Too many requests" }, "edit")).toEqual({
      kind: "rateLimited",
    });
  });
});
