/**
 * Whether a visitor's toilet writes will go live straight away, for the pages that say so
 * before a save (the map, the toilet page, add, edit and report). The server's own answer
 * (`GET /api/loos/write-access`), asked straight upstream as `loadLoo` asks, not through the
 * browser's /api proxy: it knows about blocked accounts, an unconfirmed block status and the
 * kill switch's queue mode, which the token alone cannot show.
 *
 * Worker only: it parses with Zod (src/apiContract.test.ts).
 */
import { WriteAccessResponseSchema } from "@toiletmap/api-contract";
import { canWriteDirectlyFromToken } from "../utils/permissions";
import { type CookieReader, hasSignedInFlag } from "../utils/session";
import { untilAborted } from "./loadLoo";
import { type ApiEnv, fetchApiAsVisitor } from "./proxy";

/**
 * `direct`: the visitor's writes go live straight away (still only for the copy: the API
 * decides on every write). `queueMode`: they don't because moderators are checking every
 * change (the kill switch's queue mode), which the pages can say before a save.
 * `largeMovesDirect`: a move of more than 50 m goes live too (the edit form's wording). False
 * whenever the server did not say so: the token cannot show it, and "a moderator checks it" is
 * the cautious wording.
 */
export interface WriteAccess {
  direct: boolean;
  queueMode: boolean;
  largeMovesDirect: boolean;
}

/**
 * How long a page waits for the answer before falling back to the token: short, because the
 * map page has nothing else to wait for.
 */
const WRITE_ACCESS_TIMEOUT_MS = 1000;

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
 * The visitor's write access. Signed out (or with no unexpired access token): not direct,
 * without asking. Signed in: the server's answer, with the access token as a bearer token.
 * When the server can't answer (an error, a 401, a timeout or a body off the contract) it falls
 * back to the token check. `read_only` falls back too: a save then says editing is paused.
 */
export async function loadWriteAccess({
  env,
  url,
  cookies,
  clientIp,
  timeoutMs = WRITE_ACCESS_TIMEOUT_MS,
}: LoadWriteAccessOptions): Promise<WriteAccess> {
  const token = cookies.get("access_token")?.value;
  const fallback: WriteAccess = {
    direct: canWriteDirectlyFromToken(token),
    queueMode: false,
    largeMovesDirect: false,
  };
  if (!hasSignedInFlag(cookies) || !token || !fallback.direct) {
    return { direct: false, queueMode: false, largeMovesDirect: false };
  }
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await untilAborted(
      fetchApiAsVisitor(env, url, "/api/loos/write-access", { token, clientIp, signal }),
      signal,
    );
    // A 401 is an access token the API no longer accepts: the token check is as good.
    if (res.status === 401) return fallback;
    if (!res.ok) {
      console.error(`Write access check failed: HTTP ${res.status}`);
      return fallback;
    }
    const body = WriteAccessResponseSchema.safeParse(await untilAborted(res.json(), signal));
    if (!body.success) {
      console.error("Write access check failed: unexpected body");
      return fallback;
    }
    if (body.data.reason === "read_only") return fallback;
    return {
      direct: body.data.direct,
      queueMode: body.data.reason === "queue_mode",
      // An older server leaves it out: read as false.
      largeMovesDirect: body.data.direct && body.data.largeMovesDirect === true,
    };
  } catch (error) {
    if (signal.aborted) console.error(`Write access check timed out after ${timeoutMs} ms`);
    else console.error("Write access check failed:", error);
    return fallback;
  }
}
