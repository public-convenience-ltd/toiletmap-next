/** The `fetch` options {@link onTheWire} reads; any other one is listed in `otherOptions`. */
const KNOWN_OPTIONS = new Set(["method", "credentials", "headers", "body", "signal"]);

/**
 * What one `fetch(input, init)` call sends: the Fetch defaults filled in (`GET`, `same-origin`
 * credentials) and the headers as the server sees them (names lower-cased). Tests pin a
 * caller's request with it, so a refactor that changes how the request is built, but not what
 * is sent, still passes. `signal` says whether the request can be aborted, and `otherOptions`
 * names any other option set (`cache`, `redirect`, …), so neither can change unnoticed.
 */
export function onTheWire(call: readonly unknown[]) {
  const [input, init = {}] = call as [unknown, RequestInit | undefined];
  return {
    url: String(input),
    method: (init.method ?? "GET").toUpperCase(),
    credentials: init.credentials ?? "same-origin",
    // Header names are case-insensitive, and HTTP/2 sends them lower-cased (happy-dom keeps the case).
    headers: Object.fromEntries(
      [...new Headers(init.headers)].map(([name, value]) => [name.toLowerCase(), value]),
    ),
    body: init.body ?? null,
    signal: init.signal instanceof AbortSignal,
    otherOptions: Object.keys(init)
      .filter((key) => !KNOWN_OPTIONS.has(key))
      .sort(),
  };
}
