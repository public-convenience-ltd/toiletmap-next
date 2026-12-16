import { type Mock, vi } from "vitest";

/** A JSON response as the API sends one. `undefined` sends no body. */
export const jsonResponse = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

type FetchImpl = (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>;

/**
 * Replaces the global `fetch` with a mock, so a test makes no network call. Undo it with
 * `vi.unstubAllGlobals()`.
 */
export const stubFetch = (impl?: FetchImpl): Mock<typeof fetch> => {
  const fetchMock = vi.fn<typeof fetch>(impl as typeof fetch | undefined);
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
};

/** An empty in-memory `Storage`. */
export const memoryStorage = (): Storage => {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => {
      items.delete(key);
    },
    setItem: (key, value) => {
      items.set(key, String(value));
    },
  };
};

/**
 * Replaces `localStorage` with an empty in-memory one: Node's own (non-functional)
 * localStorage shadows happy-dom's in these tests. Undo it with `vi.unstubAllGlobals()`.
 */
export const stubLocalStorage = (): Storage => {
  const storage = memoryStorage();
  vi.stubGlobal("localStorage", storage);
  return storage;
};

/**
 * Sets or clears the `signed_in` flag cookie as page JavaScript sees it: there while a session
 * lasts, gone once it has expired (it expires with the access token).
 */
export const setSignedInCookie = (present: boolean) => {
  // biome-ignore lint/suspicious/noDocumentCookie: the forms read document.cookie; tests set it
  document.cookie = present
    ? "signed_in=1; path=/"
    : "signed_in=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
};
