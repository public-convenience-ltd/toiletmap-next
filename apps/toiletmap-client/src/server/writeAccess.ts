/**
 * Whether a visitor may contribute, and whether their toilet writes will go live straight away,
 * for the pages that start or describe a change (the map, the toilet page, add, edit and
 * report). An add, edit, report or restore needs an account, so a visitor who is not signed in
 * gets the sign-in prompt without asking anything. For a signed-in visitor it is the server's
 * own answer (`GET /api/loos/write-access`), asked straight upstream as `loadLoo` asks, not
 * through the browser's /api proxy: it knows about blocked accounts, an unconfirmed block status
 * and the kill switch's queue mode, which the token alone cannot show.
 *
 * Worker only: it parses with Zod (src/apiContract.test.ts).
 */
import { WriteAccessResponseSchema } from "@toiletmap/api-contract";
import { canWriteDirectlyFromToken } from "../utils/permissions";
import { ACCESS_TOKEN_COOKIE, type CookieReader, hasSignedInFlag } from "../utils/session";
import { untilAborted } from "./loadLoo";
import { type ApiEnv, fetchApiAsVisitor } from "./proxy";

/**
 * `direct`: the visitor's writes go live straight away (still only for the copy: the API
 * decides on every write). `queueMode`: they don't because moderators are checking every
 * change (the kill switch's queue mode), which the pages can say before a save.
 * `largeMovesDirect`: a move of more than 50 m goes live too (the edit form's wording). False
 * whenever the server did not say so: the token cannot show it, and "a moderator checks it" is
 * the cautious wording. `signInRequired`: the visitor is not signed in (no signed-in flag, or no
 * unexpired access token), so the pages show the sign-in prompt (SignInToContribute) instead of
 * a form.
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

/** Not signed in: every add, edit, report and restore would be refused. */
const SIGN_IN_REQUIRED: WriteAccess = {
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
}

/**
 * The visitor's write access.
 * - Signed out (or with no unexpired access token): the sign-in prompt, without asking.
 * - Signed in: the server's answer, with the access token as a bearer token. When the server
 *   can't answer (an error, a 401, a timeout or a body off the contract) it falls back to the
 *   token check. `read_only` and `sign_in_unavailable` fall back too: a save then says why it
 *   was refused.
 */
export async function loadWriteAccess({
  env,
  url,
  cookies,
  clientIp,
  timeoutMs = WRITE_ACCESS_TIMEOUT_MS,
}: LoadWriteAccessOptions): Promise<WriteAccess> {
  const token = cookies.get(ACCESS_TOKEN_COOKIE)?.value;
  if (!hasSignedInFlag(cookies) || !token || !canWriteDirectlyFromToken(token)) {
    return SIGN_IN_REQUIRED;
  }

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
  token: string;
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
