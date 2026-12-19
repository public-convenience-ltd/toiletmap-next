import type { MiddlewareHandler } from "hono";
import {
  type ContributorRefusal,
  contributorRefusalBody,
  contributorRefusalStatus,
  SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS,
} from "../services/contributor-access";
import { contributorRefusal } from "../services/loo-write/write-pipeline";
import type { AppContext, AppVariables, Env } from "../types";

type Middleware = MiddlewareHandler<{ Variables: AppVariables; Bindings: Env }>;

/** The response to a write refused for want of an account: 401, or 503 with `Retry-After`. */
export const contributorRefusalResponse = (c: AppContext, refusal: ContributorRefusal) => {
  const status = contributorRefusalStatus[refusal];
  const headers: Record<string, string> =
    status === 503 ? { "Retry-After": String(SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS) } : {};
  return c.json(contributorRefusalBody[refusal], status, headers);
};

/**
 * Refuses an add, edit, report or restore from a caller who is not signed in
 * (`contributorRefusal`, the first step of decideWrite) before the route's rate limiters,
 * body limit and validation run: nothing is read, queued or counted against the
 * queued-write limit. Not on verify, which needs no account.
 */
export const refuseWithoutAccount = (): Middleware => (c, next) => {
  const refusal = contributorRefusal({
    user: c.get("user"),
    unverifiedCredentials: c.get("unverifiedCredentials"),
  });
  if (refusal) return Promise.resolve(contributorRefusalResponse(c, refusal));
  return next();
};
