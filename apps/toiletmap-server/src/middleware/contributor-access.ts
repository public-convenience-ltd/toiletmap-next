import type { MiddlewareHandler } from "hono";
import { SAFE_METHODS } from "../common/constants";
import {
  type ContributorRefusal,
  contributorRefusalBody,
  contributorRefusalStatus,
  getContributorAccess,
  SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS,
} from "../services/contributor-access";
import { contributorRefusal } from "../services/loo-write/write-pipeline";
import type { AppContext, AppVariables, Env } from "../types";

type Middleware = MiddlewareHandler<{ Variables: AppVariables; Bindings: Env }>;

/**
 * Reads the contributor-access setting (services/contributor-access.ts) for a
 * state-changing request into `c.var.contributorAccess`, as writeModeGate does for
 * `write_mode`. Reads never touch KV.
 */
export const readContributorAccess = (): Middleware => async (c, next) => {
  if (SAFE_METHODS.has(c.req.method.toUpperCase())) return next();
  c.set("contributorAccess", await getContributorAccess(c.env));
  return next();
};

/** The response to a write refused for want of an account: 401, or 503 with `Retry-After`. */
export const contributorRefusalResponse = (c: AppContext, refusal: ContributorRefusal) => {
  const status = contributorRefusalStatus[refusal];
  const headers: Record<string, string> =
    status === 503 ? { "Retry-After": String(SIGN_IN_UNAVAILABLE_RETRY_AFTER_SECONDS) } : {};
  return c.json(contributorRefusalBody[refusal], status, headers);
};

/**
 * Refuses an add, edit, report or restore from a caller who may not contribute
 * (`contributorRefusal`, the first step of decideWrite) before the route's rate limiters,
 * body limit and validation run: nothing is read, queued or counted against the
 * queued-write limit. Registered after {@link readContributorAccess}. Not on verify, which
 * needs no account.
 */
export const refuseWithoutAccount = (): Middleware => (c, next) => {
  const refusal = contributorRefusal({
    user: c.get("user"),
    contributorAccess: c.get("contributorAccess"),
    unverifiedCredentials: c.get("unverifiedCredentials"),
  });
  if (refusal) return Promise.resolve(contributorRefusalResponse(c, refusal));
  return next();
};
