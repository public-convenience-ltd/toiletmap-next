type Auth0UserProfile = {
  sub?: string | null;
  nickname?: string | null;
  name?: string | null;
  email?: string | null;
  [key: string]: unknown;
};

export type Auth0User = {
  sub?: string;
  name?: string;
  nickname?: string;
  email?: string;
  permissions?: string[];
  [key: string]: unknown;
};

export type RequestUser = Auth0User & {
  sub: string;
  profile?: Auth0UserProfile;
};

/**
 * Cloudflare Workers environment bindings
 * Defines all environment variables and bindings available to the worker
 */
export interface Env {
  // Required environment variables
  TEST_HYPERDRIVE: Hyperdrive;
  HYPERDRIVE: Hyperdrive;
  AUTH0_ISSUER_BASE_URL: string;
  AUTH0_AUDIENCE: string;

  // Auth0 OAuth configuration (Regular Web App)
  AUTH0_CLIENT_ID: string;
  AUTH0_CLIENT_SECRET: string;
  AUTH0_SCOPE: string;
  AUTH0_REDIRECT_URI: string;

  // Optional environment variables
  AUTH0_PROFILE_KEY?: string;
  AUTH0_MANAGEMENT_CLIENT_ID?: string;
  AUTH0_MANAGEMENT_CLIENT_SECRET?: string;
  AUTH0_MANAGEMENT_AUDIENCE?: string;

  // Environment configuration
  ENVIRONMENT?: "production" | "preview" | "development";
  ALLOWED_ORIGINS?: string; // Comma-separated list of allowed CORS origins

  /**
   * Origin of the public website, such as "https://www.toiletmap.org.uk". The
   * admin links to its add, edit, remove and restore pages, which is where
   * admins change toilets. Unset or invalid hides those links.
   */
  PUBLIC_SITE_URL?: string;

  /**
   * Optional Slack incoming-webhook URL (a secret). When set, the server posts
   * the alerts listed in docs/write-safety.md ("Alerts"): counts and admin
   * links only. Unset (the default) posts nothing.
   */
  MODERATION_SLACK_WEBHOOK?: string;

  /**
   * Optional sunset date for the legacy GraphQL endpoint (`/api/graphql`), as
   * an HTTP-date such as "Sat, 01 Jan 2028 00:00:00 GMT". When set (and
   * valid), responses carry a `Sunset` header. Unset until a date is announced.
   */
  GRAPHQL_SUNSET?: string;

  /**
   * Workers Analytics Engine dataset (`toiletmap_legacy_graphql`) that counts
   * legacy GraphQL requests (src/routes/legacy-graphql/usage-counter.ts).
   * Bound in `env.production` only; elsewhere nothing is counted.
   */
  LEGACY_GRAPHQL_USAGE?: AnalyticsEngineDataset;

  /**
   * R2 bucket (`toiletmap-exports`) the daily dataset export writes to.
   * Bound in `env.production` only; absent in local dev, tests and preview
   * workers, where the export skips and the admin page says so.
   */
  EXPORTS?: R2Bucket;

  /**
   * Optional Cloudflare Turnstile secret. When set, `POST /api/feedback`
   * requires a valid Turnstile token. Unset (the default) disables the check.
   * Turning it on rejects the legacy Flutter app, which cannot send a token,
   * and the website's /feedback form, which has no Turnstile widget yet (it
   * would need one, with a public site key, before this is set).
   */
  TURNSTILE_SECRET_KEY?: string;

  /**
   * Optional secret shared with the site's worker, which sends it on the place
   * searches its proxy forwards. When set, `GET /api/geocode` answers only those
   * (src/middleware/require-site-proxy.ts). Unset leaves place search open to
   * any caller. A worker secret in production and previews, never a var there.
   */
  SITE_PROXY_SECRET?: string;

  /**
   * KV namespace for operational settings that must survive deploys. Key
   * `write_mode` is the write kill switch: `open` | `queue` | `read-only`
   * (src/services/write-mode.ts); absent means `open`. Key `contributor_access`
   * says who may suggest changes: `account` | `anonymous`
   * (src/services/contributor-access.ts); absent, unreadable or unknown means
   * `account`. See docs/runbooks/kill-switch.md. Bound in production and
   * development; previews have none.
   */
  SETTINGS?: KVNamespace;

  /**
   * Per-account limit on direct removals, restores and moves in any 24 hours (default
   * 100; a non-negative integer, `0` queues every one). Past it, the write is
   * queued (202, `reason: "daily_cap"`). Confirmed admins are exempt. See
   * src/services/loo-write/daily-cap.ts.
   */
  ACCOUNT_DAILY_CAP?: string;

  // Cloudflare Rate Limiting API bindings
  RATE_LIMIT_READ: RateLimiter;
  RATE_LIMIT_WRITE: RateLimiter;
  RATE_LIMIT_ADMIN: RateLimiter;
  RATE_LIMIT_AUTH: RateLimiter;
  RATE_LIMIT_ANON_WRITE: RateLimiter;
}

// Cloudflare Rate Limiting API type
interface RateLimiter {
  limit(options: { key: string }): Promise<{
    success: boolean;
  }>;
}

import type { Context } from "hono";
import type { ContributionsService } from "./services/contributions.service";
import type { ContributorAccess } from "./services/contributor-access";
import type { FeedbackService } from "./services/feedback/feedback.service";
import type { InsightsService } from "./services/insights/insights.service";
import type { LooService } from "./services/loo";
import type { PendingChangeService } from "./services/pending-change/pending-change.service";
import type { WriteMode } from "./services/write-mode";

/** Which credential authenticated the request (see `src/auth/auth-context.ts`). */
export type AuthSource = "authorization-header" | "session-access-token";

/**
 * Why a request that sent credentials carries on with no `user` (`optionalAuth` only):
 * - `session_ended`: a cookie session whose access token failed to verify, so it was cleared;
 * - `keys_unavailable`: Auth0's signing keys could not be fetched to check the credentials.
 * Absent when no credentials were sent, or when they verified.
 */
export type UnverifiedCredentials = "session_ended" | "keys_unavailable";

export type AppVariables = {
  user?: RequestUser;
  /** Set with `user`. */
  authSource?: AuthSource;
  looService: LooService;
  pendingChangeService: PendingChangeService;
  feedbackService: FeedbackService;
  insightsService: InsightsService;
  contributionsService: ContributionsService;
  resultCount?: number;
  /** Admin pages only: pending-change count for the nav badge. */
  pendingCount?: number;
  /** State-changing requests behind `writeModeGate` only: the write kill switch's mode. */
  writeMode?: WriteMode;
  /** State-changing loo requests only (`readContributorAccess`): who may suggest changes. */
  contributorAccess?: ContributorAccess;
  /** Set without `user`: why the credentials the request sent did not count. */
  unverifiedCredentials?: UnverifiedCredentials;
};

/** The Hono env of the app's routes and middleware: bindings and request variables. */
export type AppEnv = { Bindings: Env; Variables: AppVariables };

/** The request context of the app's routes and middleware. */
export type AppContext = Context<AppEnv>;

/** The `fetch` a service calls out with; tests pass a stub. */
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
