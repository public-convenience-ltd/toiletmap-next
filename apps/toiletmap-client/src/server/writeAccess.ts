/**
 * Whether a visitor may contribute, and whether their toilet writes will go live straight away,
 * for the pages that start or describe a change (the map, the toilet page, add, edit and
 * report). The server's own answer (`GET /api/loos/write-access`), asked straight upstream as
 * `loadLoo` asks, not through the browser's /api proxy: it knows whether contributing needs an
 * account (`contributor_access`), about blocked accounts, an unconfirmed block status and the
 * kill switch's queue mode, which the token alone cannot show.
 *
 * Worker only: it parses with Zod (src/apiContract.test.ts).
 */
import { WriteAccessResponseSchema } from "@toiletmap/api-contract";
import { canWriteDirectlyFromToken } from "../utils/permissions";
import { type CookieReader, hasSignedInFlag } from "../utils/session";
import { untilAborted } from "./loadLoo";
import { type ApiEnv, fetchApiAsVisitor, getUpstreamApiUrl } from "./proxy";

/**
 * `direct`: the visitor's writes go live straight away (still only for the copy: the API
 * decides on every write). `queueMode`: they don't because moderators are checking every
 * change (the kill switch's queue mode), which the pages can say before a save.
 * `largeMovesDirect`: a move of more than 50 m goes live too (the edit form's wording). False
 * whenever the server did not say so: the token cannot show it, and "a moderator checks it" is
 * the cautious wording. `signInRequired`: the visitor is not signed in and an add, edit, report
 * or restore needs an account, so the pages show the sign-in prompt (SignInToContribute)
 * instead of a form. True whenever a signed-out visitor's answer is missing: the safe side.
 */
export interface WriteAccess {
  direct: boolean;
  queueMode: boolean;
  largeMovesDirect: boolean;
  signInRequired: boolean;
}

/**
 * How long a page waits for the answer before falling back to the token: short, because the
 * map page has nothing else to wait for.
 */
const WRITE_ACCESS_TIMEOUT_MS = 1000;

/**
 * How long a worker isolate reuses the server's answer for visitors who are not signed in. It
 * is the same for all of them (it depends only on the server's settings, which the server
 * itself caches for 10 s), so the map page does not ask the server for every signed-out view.
 */
export const SIGNED_OUT_ANSWER_CACHE_MS = 10_000;

/** The answer for signed-out visitors, per upstream API (previews pick theirs per request). */
const signedOutAnswers = new Map<string, { access: WriteAccess; at: number }>();

export const __writeAccessTestUtils = {
  reset: () => signedOutAnswers.clear(),
};

/** Signed out, and the server could not say whether contributing needs an account. */
const SIGNED_OUT_FAIL_CLOSED: WriteAccess = {
  direct: false,
  queueMode: false,
  largeMovesDirect: false,
  signInRequired: true,
};

export interface LoadWriteAccessOptions {
  env: ApiEnv;
  /** The page's URL (picks the matching preview server, see getUpstreamApiUrl). */
  url: URL;
  cookies: CookieReader;
  /** The visitor's IP, forwarded so the API's rate limits see them, not the worker. */
  clientIp?: string | null;
  timeoutMs?: number;
  /** For tests: the clock the signed-out answer's cache reads. */
  now?: () => number;
}

/**
 * The visitor's write access.
 * - Signed in (the flag and an unexpired access token): the server's answer, with the access
 *   token as a bearer token. When the server can't answer (an error, a 401, a timeout or a
 *   body off the contract) it falls back to the token check. `read_only` and
 *   `sign_in_unavailable` fall back too: a save then says why it was refused.
 * - Signed out (or with no unexpired access token): the server's answer without a token, reused
 *   for {@link SIGNED_OUT_ANSWER_CACHE_MS}. `sign_in_required`, no answer, or one that cannot
 *   say (`read_only`, an error, a timeout, a body off the contract) all mean an account is
 *   needed.
 */
export async function loadWriteAccess({
  env,
  url,
  cookies,
  clientIp,
  timeoutMs = WRITE_ACCESS_TIMEOUT_MS,
  now = Date.now,
}: LoadWriteAccessOptions): Promise<WriteAccess> {
  const token = cookies.get("access_token")?.value;
  const signedIn = hasSignedInFlag(cookies) && !!token && canWriteDirectlyFromToken(token);
  if (!signedIn) return signedOutAccess({ env, url, clientIp, timeoutMs, now });

  const fallback: WriteAccess = {
    direct: true,
    queueMode: false,
    largeMovesDirect: false,
    signInRequired: false,
  };
  const answer = await askServer({ env, url, token, clientIp, timeoutMs });
  // A 401 is an access token the API no longer accepts: the token check is as good.
  if (!answer || answer.reason === "read_only" || answer.reason === "sign_in_unavailable") {
    return fallback;
  }
  return {
    direct: answer.direct,
    queueMode: answer.reason === "queue_mode",
    // An older server leaves it out: read as false.
    largeMovesDirect: answer.direct && answer.largeMovesDirect === true,
    signInRequired: false,
  };
}

async function signedOutAccess({
  env,
  url,
  clientIp,
  timeoutMs,
  now,
}: Required<Pick<LoadWriteAccessOptions, "env" | "url" | "timeoutMs" | "now">> &
  Pick<LoadWriteAccessOptions, "clientIp">): Promise<WriteAccess> {
  const upstream = getUpstreamApiUrl(env, url);
  const cached = signedOutAnswers.get(upstream);
  if (cached && now() - cached.at < SIGNED_OUT_ANSWER_CACHE_MS) return cached.access;

  const answer = await askServer({ env, url, token: null, clientIp, timeoutMs });
  // Only an answer that says anonymous changes are allowed (queued, perhaps in queue mode)
  // opens the forms; anything else keeps the sign-in prompt.
  if (!answer || answer.direct || (answer.reason && answer.reason !== "queue_mode")) {
    if (answer?.reason === "sign_in_required") {
      signedOutAnswers.set(upstream, { access: SIGNED_OUT_FAIL_CLOSED, at: now() });
    }
    return SIGNED_OUT_FAIL_CLOSED;
  }
  const access: WriteAccess = {
    direct: false,
    queueMode: answer.reason === "queue_mode",
    largeMovesDirect: false,
    signInRequired: false,
  };
  signedOutAnswers.set(upstream, { access, at: now() });
  return access;
}

/** The server's answer, or null when it gave none that fits the contract in time. */
async function askServer({
  env,
  url,
  token,
  clientIp,
  timeoutMs,
}: {
  env: ApiEnv;
  url: URL;
  token: string | null;
  clientIp?: string | null;
  timeoutMs: number;
}) {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await untilAborted(
      fetchApiAsVisitor(env, url, "/api/loos/write-access", { token, clientIp, signal }),
      signal,
    );
    if (res.status === 401) return null;
    if (!res.ok) {
      console.error(`Write access check failed: HTTP ${res.status}`);
      return null;
    }
    const body = WriteAccessResponseSchema.safeParse(await untilAborted(res.json(), signal));
    if (!body.success) {
      console.error("Write access check failed: unexpected body");
      return null;
    }
    return body.data;
  } catch (error) {
    if (signal.aborted) console.error(`Write access check timed out after ${timeoutMs} ms`);
    else console.error("Write access check failed:", error);
    return null;
  }
}
