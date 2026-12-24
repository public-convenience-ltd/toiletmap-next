/**
 * The signed-in visitor's own contributions, for the private /contributions page: the server's
 * `GET /api/contributions`, asked straight upstream with the session's access token as
 * `loadWriteAccess` asks, not through the browser's /api proxy.
 *
 * Worker only: it parses with Zod (src/apiContract.test.ts).
 */
import { type ContributionsResponse, ContributionsResponseSchema } from "@toiletmap/api-contract";
import { jwtExpiry } from "../utils/returnTo";
import { ACCESS_TOKEN_COOKIE, type CookieReader, hasSignedInFlag } from "../utils/session";
import { untilAborted } from "./loadLoo";
import { type ApiEnv, fetchApiAsVisitor } from "./proxy";

/** A `nextBefore` the server could have sent (a record_version id); anything else is ignored. */
const BEFORE_PATTERN = /^[1-9][0-9]{0,17}$/;

/**
 * How long the page waits for the server before saying it is unavailable. Longer than
 * `loadWriteAccess`'s 1 s: the visitor asked for this page and it has nothing else to show.
 */
const CONTRIBUTIONS_TIMEOUT_MS = 5000;

export type ContributionsLoad =
  /** Signed out, or a session the server no longer accepts (401): the page asks to sign in. */
  | { kind: "sign-in" }
  /** The server failed or could not be reached: the page answers as the edit page does. */
  | { kind: "unavailable" }
  /** `paged`: a later page, asked for with a valid `?before=`. */
  | { kind: "found"; contributions: ContributionsResponse; paged: boolean };

export interface LoadContributionsOptions {
  env: ApiEnv;
  /** The page's URL: picks the matching preview server, and carries `?before=`. */
  url: URL;
  cookies: CookieReader;
  /** The visitor's IP, forwarded so the API's rate limits see them, not the worker. */
  clientIp?: string | null;
  timeoutMs?: number;
}

export async function loadContributions({
  env,
  url,
  cookies,
  clientIp,
  timeoutMs = CONTRIBUTIONS_TIMEOUT_MS,
}: LoadContributionsOptions): Promise<ContributionsLoad> {
  const token = cookies.get(ACCESS_TOKEN_COOKIE)?.value;
  const exp = jwtExpiry(token);
  if (!hasSignedInFlag(cookies) || !token || exp === null || exp * 1000 <= Date.now()) {
    return { kind: "sign-in" };
  }
  const before = url.searchParams.get("before");
  const paged = before !== null && BEFORE_PATTERN.test(before);
  const path = paged ? `/api/contributions?before=${before}` : "/api/contributions";
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await untilAborted(
      fetchApiAsVisitor(env, url, path, { token, clientIp, signal }),
      signal,
    );
    if (res.status === 401) return { kind: "sign-in" };
    if (!res.ok) {
      console.error(`Failed to load contributions: HTTP ${res.status}`);
      return { kind: "unavailable" };
    }
    const body = ContributionsResponseSchema.safeParse(await untilAborted(res.json(), signal));
    if (!body.success) {
      console.error("Failed to load contributions: unexpected body");
      return { kind: "unavailable" };
    }
    return { kind: "found", contributions: body.data, paged };
  } catch (error) {
    if (signal.aborted)
      console.error(`Failed to load contributions: timed out after ${timeoutMs} ms`);
    else console.error("Failed to load contributions:", error);
    return { kind: "unavailable" };
  }
}
