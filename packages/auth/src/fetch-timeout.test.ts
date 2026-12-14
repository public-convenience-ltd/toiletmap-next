import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AUTH0_TIMEOUT_MS, Auth0TimeoutError, fetchWithTimeout } from "./fetch-timeout";

/** A `fetch` that never answers: it rejects only when its signal aborts, as a real one does. */
const hangingFetch = vi.fn(
  (_input: string | URL | Request, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new DOMException("aborted", "AbortError")),
      );
    }),
);

describe("fetchWithTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    hangingFetch.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns the response with its body, and clears its timer", async () => {
    const fetchImpl = vi.fn(async () => Response.json({ ok: 1 }, { status: 201 }));
    const response = await fetchWithTimeout("https://tenant.example/x", {}, { fetchImpl });
    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: 1 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("gives up after AUTH0_TIMEOUT_MS with Auth0TimeoutError", async () => {
    const result = fetchWithTimeout("https://tenant.example/x", {}, { fetchImpl: hangingFetch });
    const settled = vi.fn();
    result.then(settled, settled);

    await vi.advanceTimersByTimeAsync(AUTH0_TIMEOUT_MS - 1);
    expect(settled).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).rejects.toBeInstanceOf(Auth0TimeoutError);
  });

  it("counts reading the body against the same limit", async () => {
    // Headers arrive, then the body stalls until the signal aborts, as a real fetch's does.
    const fetchImpl = vi.fn(
      async (_input: string | URL | Request, init?: RequestInit) =>
        ({
          status: 200,
          statusText: "OK",
          headers: new Headers(),
          arrayBuffer: () =>
            new Promise<ArrayBuffer>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
            }),
        }) as unknown as Response,
    );
    const result = fetchWithTimeout("https://tenant.example/x", {}, { fetchImpl });
    const rejected = expect(result).rejects.toBeInstanceOf(Auth0TimeoutError);
    await vi.advanceTimersByTimeAsync(AUTH0_TIMEOUT_MS);
    await rejected;
  });

  it("passes other failures on unchanged", async () => {
    const failure = new TypeError("fetch failed");
    const fetchImpl = vi.fn(() => Promise.reject(failure));
    await expect(fetchWithTimeout("https://tenant.example/x", {}, { fetchImpl })).rejects.toBe(
      failure,
    );
    expect(vi.getTimerCount()).toBe(0);
  });
});
