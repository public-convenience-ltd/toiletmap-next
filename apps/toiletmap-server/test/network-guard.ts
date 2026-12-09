/**
 * Tests make no network calls (AGENTS.md). Each Vitest project's setup file calls
 * `blockNetwork()`: the real `fetch` then refuses every origin but a mock Auth0 started for
 * the test file (`allowOrigin`). A refused call rejects, as a network error would, and also
 * fails the test it ran in, so code that catches fetch errors cannot hide it. Tests that stub
 * `fetch` themselves are unaffected: their stub replaces this one until it is restored.
 * The database is reached over a socket, not `fetch`.
 */
import { afterEach } from "vitest";

const allowed = new Set<string>();

/** Lets `fetch` reach `origin` (a mock Auth0 this test file started) for the rest of the file. */
export const allowOrigin = (origin: string) => {
  allowed.add(origin);
};

const requestUrl = (input: RequestInfo | URL): URL =>
  new URL(input instanceof Request ? input.url : input.toString());

/** Replaces `globalThis.fetch` for this test file. */
export const blockNetwork = () => {
  const realFetch = globalThis.fetch;
  const refused: string[] = [];

  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const { origin } = requestUrl(input);
    if (allowed.has(origin)) return realFetch(input, init);
    // The origin only: a path or query string can hold what a test typed.
    refused.push(origin);
    return Promise.reject(new TypeError(`Tests make no network calls (fetch to ${origin}).`));
  };

  afterEach(() => {
    const origins = refused.splice(0);
    if (origins.length > 0) {
      throw new Error(
        `This test called the real fetch for ${[...new Set(origins)].join(", ")}. ` +
          "Tests make no network calls: stub fetch (vi.stubGlobal or vi.spyOn) in the test.",
      );
    }
  });
};
