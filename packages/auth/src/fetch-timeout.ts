/**
 * How long one request to Auth0 may take, reading its body included, before it counts as
 * failed. Auth0 answers in well under a second; without a limit, an Auth0 that accepts the
 * connection and never answers would hold every request that needs it.
 */
export const AUTH0_TIMEOUT_MS = 5_000;

/** A request to Auth0 got no complete answer within its timeout. Names no URL or user. */
export class Auth0TimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Auth0 did not answer within ${timeoutMs} ms`);
    this.name = "Auth0TimeoutError";
  }
}

/** Statuses whose response may not have a body (the Response constructor refuses one). */
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

/**
 * `fetch` for a request to Auth0 that gives up after `timeoutMs` and then rejects with
 * {@link Auth0TimeoutError}, so the caller's handling of a failed request runs. The body is
 * read within the same limit, and the response comes back with it buffered (Auth0's answers
 * are small JSON). An `AbortController` and a cleared timer, not `AbortSignal.timeout`, so
 * tests can drive it with fake timers. `init.signal` is replaced.
 */
export const fetchWithTimeout = async (
  input: string | URL,
  init: RequestInit = {},
  {
    fetchImpl,
    timeoutMs = AUTH0_TIMEOUT_MS,
  }: { fetchImpl?: typeof fetch; timeoutMs?: number } = {},
): Promise<Response> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const requestInit = { ...init, signal: controller.signal };
  try {
    // Called as `fetch(…)`, never a detached reference: Workers' fetch needs its global `this`.
    const response = await (fetchImpl ? fetchImpl(input, requestInit) : fetch(input, requestInit));
    const body = NULL_BODY_STATUSES.has(response.status) ? null : await response.arrayBuffer();
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    if (controller.signal.aborted) throw new Auth0TimeoutError(timeoutMs);
    throw error;
  } finally {
    clearTimeout(timer);
  }
};
