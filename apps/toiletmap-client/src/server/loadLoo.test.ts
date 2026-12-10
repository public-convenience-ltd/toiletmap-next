// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { blankLoo } from "../api/loos.testutil";
import { jsonResponse } from "../test/stubs.testutil";
import { EDIT_PAGE_EXACT, loadLoo, REPORT_PAGE_EXACT } from "./loadLoo";

const ID = "0123456789abcdef01234567";
const LOO = { ...blankLoo(ID), name: "Victoria Park", active: true };
const PAGE_URL = new URL(`https://www.toiletmap.org.uk/loos/${ID}`);

/** An env whose service binding answers with `respond` and records each request. */
const envWith = (respond: (request: Request) => Response | Promise<Response>) => {
  const requests: Request[] = [];
  const env = {
    PUBLIC_API_URL: "https://api.example.test",
    API: {
      fetch: (request: Request) => {
        requests.push(request);
        return Promise.resolve().then(() => respond(request));
      },
    },
  };
  return { env, requests };
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("loadLoo", () => {
  it("fetches GET /api/loos/:id upstream, forwarding the visitor's IP", async () => {
    const { env, requests } = envWith(() => jsonResponse(200, LOO));
    const result = await loadLoo({ env, url: PAGE_URL, id: ID, clientIp: "203.0.113.7" });
    expect(result).toEqual({ kind: "found", loo: LOO, degraded: [] });
    expect(requests).toHaveLength(1);
    expect(requests[0].method).toBe("GET");
    expect(new URL(requests[0].url).pathname).toBe(`/api/loos/${ID}`);
    expect(requests[0].headers.get("cf-connecting-ip")).toBe("203.0.113.7");
    expect(requests[0].headers.get("x-forwarded-for")).toBe("203.0.113.7");
    // Never the browser's cookies.
    expect(requests[0].headers.get("cookie")).toBeNull();
  });

  it("ignores fields it does not know", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { env } = envWith(() => jsonResponse(200, { ...LOO, somethingNew: { a: 1 } }));
    expect(await loadLoo({ env, url: PAGE_URL, id: ID })).toEqual({
      kind: "found",
      loo: LOO,
      degraded: [],
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it("accepts any body with a string id, reading missing or malformed fields as unknown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { env } = envWith(() =>
      jsonResponse(200, {
        id: ID,
        name: "Victoria Park",
        active: true,
        openingTimes: "secret value",
      }),
    );
    const result = await loadLoo({ env, url: PAGE_URL, id: ID, purpose: "the details page" });
    expect(result).toMatchObject({ kind: "found", loo: LOO });
    expect(result.kind === "found" && [...result.degraded].sort()).toContain("openingTimes");
    expect(result.kind === "found" && result.degraded).toContain("updatedAt");
    // The fields are named, their values never logged.
    const message = String(warn.mock.calls[0]?.[0]);
    expect(message).toContain("the details page");
    expect(message).toContain("openingTimes (invalid_type)");
    expect(message).toContain("area (invalid_type)");
    expect(message).not.toContain("secret value");

    const { env: idOnly } = envWith(() => jsonResponse(200, { id: ID }));
    expect(await loadLoo({ env: idOnly, url: PAGE_URL, id: ID })).toMatchObject({
      kind: "found",
      loo: blankLoo(ID),
    });
  });

  it("is not-found for an unknown id (404) or one the API rejects (400)", async () => {
    for (const status of [404, 400]) {
      const { env } = envWith(() => jsonResponse(status, { message: "nope" }));
      expect(await loadLoo({ env, url: PAGE_URL, id: ID }), String(status)).toEqual({
        kind: "not-found",
      });
    }
  });

  it("does not ask the API about ids that can't exist", async () => {
    const { env, requests } = envWith(() => jsonResponse(200, {}));
    for (const id of [undefined, "", "a".repeat(65), "../admin", "abc def", "x%2Fy"]) {
      expect(await loadLoo({ env, url: PAGE_URL, id }), String(id)).toEqual({ kind: "not-found" });
    }
    expect(requests).toHaveLength(0);
  });

  it("is unavailable (not a 404) when the API fails or can't be reached", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const failing = envWith(() => jsonResponse(503, { message: "down" }));
    expect(await loadLoo({ env: failing.env, url: PAGE_URL, id: ID })).toEqual({
      kind: "unavailable",
      status: 503,
    });

    const throwing = envWith(() => {
      throw new Error("network");
    });
    expect(await loadLoo({ env: throwing.env, url: PAGE_URL, id: ID })).toEqual({
      kind: "unavailable",
      status: null,
    });

    const garbage = envWith(() => jsonResponse(200, ["not", "a", "loo"]));
    expect((await loadLoo({ env: garbage.env, url: PAGE_URL, id: ID })).kind).toBe("unavailable");
    const noId = envWith(() => jsonResponse(200, { ...LOO, id: 7 }));
    expect((await loadLoo({ env: noId.env, url: PAGE_URL, id: ID })).kind).toBe("unavailable");
  });

  it("gives up after timeoutMs, as unavailable, when the API hangs", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const hung = envWith(() => new Promise<Response>(() => undefined));
    const started = Date.now();
    expect(await loadLoo({ env: hung.env, url: PAGE_URL, id: ID, timeoutMs: 30 })).toEqual({
      kind: "unavailable",
      status: null,
    });
    expect(Date.now() - started).toBeLessThan(2000);
    // The request carried the signal too, so a real fetch is cancelled, not left running.
    expect(hung.requests[0].signal.aborted).toBe(true);
    expect(String(error.mock.calls[0]?.[0])).toContain("timed out after 30 ms");
  });

  it("times out a body that never finishes, too", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const stalled = envWith(
      () =>
        new Response(new ReadableStream({ start: () => undefined }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
    );
    expect(await loadLoo({ env: stalled.env, url: PAGE_URL, id: ID, timeoutMs: 30 })).toEqual({
      kind: "unavailable",
      status: null,
    });
  });

  it("leaves a quick answer alone when there is a timeout", async () => {
    const { env } = envWith(() => jsonResponse(200, LOO));
    expect(await loadLoo({ env, url: PAGE_URL, id: ID, timeoutMs: 1000 })).toEqual({
      kind: "found",
      loo: LOO,
      degraded: [],
    });
  });

  describe("pages that build on the toilet", () => {
    const degradedNotes = { ...LOO, notes: 42 };
    const degradedUpdatedAt = { ...LOO, updatedAt: 7 };

    it("the edit page needs every field: any off-contract field is unavailable", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
      for (const body of [degradedNotes, degradedUpdatedAt, { id: ID }]) {
        const { env } = envWith(() => jsonResponse(200, body));
        expect(
          await loadLoo({ env, url: PAGE_URL, id: ID, purpose: "editing", exact: EDIT_PAGE_EXACT }),
        ).toEqual({ kind: "unavailable", status: 200 });
      }
      expect(String(error.mock.calls[0]?.[0])).toContain("needs notes");
      const { env } = envWith(() => jsonResponse(200, LOO));
      expect(await loadLoo({ env, url: PAGE_URL, id: ID, exact: EDIT_PAGE_EXACT })).toEqual({
        kind: "found",
        loo: LOO,
        degraded: [],
      });
    });

    it("the report page needs updatedAt and active, and reads anything else as unknown", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      for (const body of [degradedUpdatedAt, { ...LOO, active: "yes" }]) {
        const { env } = envWith(() => jsonResponse(200, body));
        expect(await loadLoo({ env, url: PAGE_URL, id: ID, exact: REPORT_PAGE_EXACT })).toEqual({
          kind: "unavailable",
          status: 200,
        });
      }
      const { env } = envWith(() => jsonResponse(200, degradedNotes));
      expect(await loadLoo({ env, url: PAGE_URL, id: ID, exact: REPORT_PAGE_EXACT })).toEqual({
        kind: "found",
        loo: LOO,
        degraded: ["notes"],
      });
    });

    it("the toilet and feedback pages (no exact fields) take any field as unknown", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const { env } = envWith(() => jsonResponse(200, degradedUpdatedAt));
      expect(await loadLoo({ env, url: PAGE_URL, id: ID })).toEqual({
        kind: "found",
        loo: LOO,
        degraded: ["updatedAt"],
      });
    });
  });
});
