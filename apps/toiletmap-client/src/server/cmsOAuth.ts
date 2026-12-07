/**
 * GitHub sign-in for the CMS (/cms, Sveltia CMS): the OAuth "authorization code" flow behind
 * /api/cms-oauth/auth and /api/cms-oauth/callback (see docs/cms.md).
 *
 * 1. The CMS opens a popup at /api/cms-oauth/auth?provider=github&scope=public_repo,user.
 * 2. We set a random `state` in a short-lived httpOnly cookie and redirect to GitHub, always
 *    asking for `public_repo` only (CMS_OAUTH_SCOPE), whatever the popup URL asked for.
 * 3. GitHub sends the editor back to /api/cms-oauth/callback?code=...&state=...; we check the
 *    state against the cookie, swap the code for a token (with the client secret, which never
 *    leaves the worker) and answer with a tiny page that hands the token to the CMS window.
 * 4. That page speaks the Netlify/Decap/Sveltia popup protocol: it posts
 *    "authorizing:github" to its opener, waits for the opener to echo it back, then posts
 *    "authorization:github:success:{token}" (or ":error:{...}"). Every postMessage is pinned
 *    to our own origin, and the echo is only accepted from the opener at our own origin, so
 *    the token can only ever reach a /cms page on this site (the legacy site posted to "*").
 *
 * Until GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET are set, both endpoints answer
 * 503 "CMS sign-in isn't configured yet".
 *
 * Every /api/cms-oauth/* request counts against a per-IP limit (CMS_OAUTH_RATE_LIMIT), and
 * every failed sign-in logs one "[cms-oauth] …" line with its error code. Logs never hold a
 * token, a code, a state or an IP.
 */
import { serializeJsonLd } from "../utils/seo";

export const CMS_OAUTH_PROVIDER = "github";
export const CMS_OAUTH_BASE_PATH = "/api/cms-oauth";
export const CMS_OAUTH_AUTH_PATH = `${CMS_OAUTH_BASE_PATH}/auth`;
export const CMS_OAUTH_CALLBACK_PATH = `${CMS_OAUTH_BASE_PATH}/callback`;
export const CMS_OAUTH_STATE_COOKIE = "cms_oauth_state";
/** Long enough to sign in to GitHub (and pass two-factor), short enough not to linger. */
export const CMS_OAUTH_STATE_MAX_AGE = 600;

export const GITHUB_AUTHORIZE_URL = "https://github.com/login/oauth/authorize";
export const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";

/**
 * The only scope we ever ask GitHub for. The repository is public, so `public_repo` is enough
 * to commit and open pull requests. Sveltia asks for `public_repo,user` (its `auth_scope` plus
 * `user`), but reading the editor's public profile needs no scope, so whatever the popup URL
 * asks for is ignored. A `repo` token would reach every private repository the editor can
 * see, which a public-repo CMS never needs.
 */
export const CMS_OAUTH_SCOPE = "public_repo";

export const CMS_NOT_CONFIGURED_TITLE = "CMS sign-in isn't configured yet";

/** The shape of a Cloudflare rate-limit binding (wrangler.jsonc `ratelimits`). */
export interface CmsOAuthRateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface CmsOAuthEnv {
  GITHUB_OAUTH_CLIENT_ID?: string;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  /** Per-IP limit for /api/cms-oauth/* (production and preview only: absent in dev). */
  CMS_OAUTH_RATE_LIMIT?: CmsOAuthRateLimiter;
}

export interface CmsOAuthConfig {
  clientId: string;
  clientSecret: string;
}

/** The GitHub OAuth app's credentials, or null while either is unset or blank. */
export function cmsOAuthConfig(env: CmsOAuthEnv | null | undefined): CmsOAuthConfig | null {
  const clientId =
    typeof env?.GITHUB_OAUTH_CLIENT_ID === "string" ? env.GITHUB_OAUTH_CLIENT_ID.trim() : "";
  const clientSecret =
    typeof env?.GITHUB_OAUTH_CLIENT_SECRET === "string"
      ? env.GITHUB_OAUTH_CLIENT_SECRET.trim()
      : "";
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

/** Which endpoint a log line or limit is about. */
export type CmsOAuthStep = "auth" | "callback" | "status";

/**
 * The `error` values GitHub documents for its OAuth callback
 * (docs.github.com, "Troubleshooting authorization request errors").
 */
const GITHUB_CALLBACK_ERRORS = new Set([
  "access_denied",
  "application_suspended",
  "redirect_uri_mismatch",
]);

/**
 * What to log for the callback's `error` query parameter. Anyone can call the callback with
 * any `error`, so only GitHub's documented codes are logged as they are; anything else is
 * "other". That keeps the log lines (and the repeat counter below) to a fixed list.
 */
export function cmsOAuthCallbackErrorDetail(value: string): string {
  return GITHUB_CALLBACK_ERRORS.has(value) ? value : "other";
}

const LOG_REPEAT_MS = 60_000;
/** A backstop: the map is cleared if it ever holds more lines than this. */
const LOG_REPEAT_MAX_LINES = 100;
const lastLogged = new Map<string, { at: number; repeats: number }>();

/**
 * One line in the worker's logs for a failed or refused sign-in step. Only fixed words go
 * in: the step, our error code and an optional short detail (a GitHub error code or HTTP
 * status), never a token, code, state, cookie or IP. Each line is logged at most once a
 * minute per isolate; the next one says how many repeats were left out. The details come
 * from short lists, so there are few distinct lines, and the map that counts repeats is
 * cleared if it ever passes LOG_REPEAT_MAX_LINES, so it can't grow without bound.
 */
export function logCmsOAuthFailure(
  step: CmsOAuthStep,
  errorCode: string,
  detail?: string,
  now: number = Date.now(),
): void {
  const line = `[cms-oauth] ${step} failed: ${errorCode}${detail ? ` (${detail})` : ""}`;
  const last = lastLogged.get(line);
  if (last && now - last.at < LOG_REPEAT_MS) {
    last.repeats += 1;
    return;
  }
  if (!last && lastLogged.size >= LOG_REPEAT_MAX_LINES) lastLogged.clear();
  lastLogged.set(line, { at: now, repeats: 0 });
  console.warn(last?.repeats ? `${line} [${last.repeats} more in the minute before]` : line);
}

/** Forgets which lines were logged (tests only). */
export function resetCmsOAuthLogRepeats(): void {
  lastLogged.clear();
}

let missingLimiterLogged = false;

/**
 * Whether this request is over the per-IP limit (CMS_OAUTH_RATE_LIMIT: 20 requests a minute
 * across /api/cms-oauth/*, keyed by cf-connecting-ip, which Cloudflare sets and the browser
 * can't). Fails open, like toiletmap-server's limiters: without the binding (local dev,
 * tests) or if it errors, the request goes through, and that is logged (once per isolate
 * for a missing binding).
 */
export async function cmsOAuthRateLimited(
  env: CmsOAuthEnv | null | undefined,
  request: Request,
  step: CmsOAuthStep,
): Promise<boolean> {
  const limiter = env?.CMS_OAUTH_RATE_LIMIT;
  if (!limiter) {
    if (!missingLimiterLogged) {
      missingLimiterLogged = true;
      console.warn("[cms-oauth] no CMS_OAUTH_RATE_LIMIT binding: sign-in is not rate limited");
    }
    return false;
  }
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  try {
    const { success } = await limiter.limit({ key: `cms-oauth:${ip}` });
    if (success) return false;
  } catch {
    console.warn(`[cms-oauth] ${step}: the rate limiter failed, so the request went through`);
    return false;
  }
  logCmsOAuthFailure(step, "RATE_LIMITED");
  return true;
}

/** Seconds to wait after a 429: the limit's period. */
export const CMS_OAUTH_RETRY_AFTER = 60;

export const CMS_OAUTH_RATE_LIMITED_RESULT = {
  error: "Too many sign-in attempts. Please wait a minute and try again.",
  errorCode: "RATE_LIMITED",
} as const;

/** 32 random bytes as hex: the OAuth `state`, also used for script nonces. */
export function randomToken(bytes = 32): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Compares two strings in time that does not depend on where they first differ. */
export function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Where GitHub sends the editor back to: always this site's own callback. */
export function cmsOAuthRedirectUri(origin: string): string {
  return `${origin}${CMS_OAUTH_CALLBACK_PATH}`;
}

export function githubAuthorizeUrl({
  clientId,
  redirectUri,
  state,
}: {
  clientId: string;
  redirectUri: string;
  state: string;
}): string {
  const url = new URL(GITHUB_AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("scope", CMS_OAUTH_SCOPE);
  url.searchParams.set("state", state);
  url.searchParams.set("allow_signup", "false");
  return url.toString();
}

export type TokenExchangeResult =
  | { ok: true; token: string }
  | {
      ok: false;
      error: string;
      errorCode: string;
      /** For the logs only: GitHub's HTTP status or its error code (never shown to the editor). */
      detail?: string;
    };

/** GitHub's `error` field is a fixed code such as `bad_verification_code`; anything else is dropped. */
const githubErrorCode = (value: unknown): string | undefined =>
  typeof value === "string" && /^[a-z_]{1,64}$/.test(value) ? value : undefined;

/**
 * Swaps the code for an access token. GitHub answers 200 even for a bad code, with an
 * `error` field, so both are checked. Its error text is not passed on (it is generic anyway).
 */
export async function exchangeGitHubCode({
  config,
  code,
  redirectUri,
  fetchImpl = fetch,
}: {
  config: CmsOAuthConfig;
  code: string;
  redirectUri: string;
  fetchImpl?: typeof fetch;
}): Promise<TokenExchangeResult> {
  let response: Response;
  try {
    response = await fetchImpl(GITHUB_TOKEN_URL, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "User-Agent": "toiletmap-cms-oauth",
      },
      body: JSON.stringify({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: redirectUri,
      }),
    });
  } catch {
    return {
      ok: false,
      error: "Couldn't reach GitHub. Please try again.",
      errorCode: "TOKEN_REQUEST_FAILED",
      detail: "network error",
    };
  }
  if (!response.ok) {
    return {
      ok: false,
      error: "GitHub didn't accept the sign-in. Please try again.",
      errorCode: "TOKEN_REQUEST_FAILED",
      detail: `HTTP ${response.status}`,
    };
  }
  let data: { access_token?: unknown; error?: unknown };
  try {
    data = (await response.json()) as typeof data;
  } catch {
    return {
      ok: false,
      error: "GitHub sent an unexpected answer. Please try again.",
      errorCode: "MALFORMED_RESPONSE",
    };
  }
  if (typeof data.access_token === "string" && data.access_token) {
    return { ok: true, token: data.access_token };
  }
  return {
    ok: false,
    error: "GitHub didn't accept the sign-in. Please try again.",
    errorCode: "TOKEN_REQUEST_FAILED",
    detail: githubErrorCode(data.error),
  };
}

export type CmsAuthResult = { token: string } | { error: string; errorCode: string };

/** The message the CMS window waits for: `authorization:github:<success|error>:<json>`. */
export function cmsAuthMessage(result: CmsAuthResult): string {
  const provider = CMS_OAUTH_PROVIDER;
  if ("token" in result) {
    return `authorization:${provider}:success:${JSON.stringify({ provider, token: result.token })}`;
  }
  return `authorization:${provider}:error:${JSON.stringify({
    provider,
    error: result.error,
    errorCode: result.errorCode,
  })}`;
}

const escapeHtml = (value: string) =>
  value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

/** Headers for every OAuth response: never cached, never indexed, never leaks a referrer. */
export function cmsOAuthHeaders(nonce?: string): Headers {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Robots-Tag": "noindex, nofollow",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    // Only this page's own inline script (if any) may run; nothing else loads.
    "Content-Security-Policy": [
      "default-src 'none'",
      nonce ? `script-src 'nonce-${nonce}'` : "script-src 'none'",
      "style-src 'unsafe-inline'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join("; "),
  });
  return headers;
}

const pageShell = ({
  title,
  body,
  script,
  nonce,
}: {
  title: string;
  body: string;
  script?: string;
  nonce?: string;
}) => `<!doctype html>
<html lang="en-GB">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} – Toilet Map</title>
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:2rem auto;padding:0 1rem;line-height:1.5;color:#0a165e}code{font-size:.95em}</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
${body}
${script && nonce ? `<script nonce="${nonce}">${script}</script>` : ""}
</body>
</html>
`;

/**
 * The script that hands a result to the CMS window (the popup's opener). `origin` is this
 * site's origin: the only place either message can go, and the only origin whose echo of
 * the handshake is answered. The CMS closes the popup once it has the result.
 */
export function cmsAuthHandoffScript({
  origin,
  result,
}: {
  origin: string;
  result: CmsAuthResult;
}): string {
  // JSON string literals, escaped so nothing in them can end the <script> element.
  return `(function () {
  var origin = ${serializeJsonLd(origin)};
  var handshake = ${serializeJsonLd(`authorizing:${CMS_OAUTH_PROVIDER}`)};
  var message = ${serializeJsonLd(cmsAuthMessage(result))};
  var opener = window.opener;
  if (!opener) return;
  window.addEventListener("message", function onMessage(event) {
    if (event.source !== opener || event.origin !== origin || event.data !== handshake) return;
    window.removeEventListener("message", onMessage);
    opener.postMessage(message, origin);
  });
  opener.postMessage(handshake, origin);
})();`;
}

/** The callback's answer: the hand-off script plus a line of text for the popup. */
export function cmsAuthResultPage({
  origin,
  result,
  nonce,
  status = 200,
  retryAfter,
}: {
  origin: string;
  result: CmsAuthResult;
  nonce: string;
  status?: number;
  /** Seconds, for a 429. */
  retryAfter?: number;
}): Response {
  const success = "token" in result;
  const body = success
    ? "<p>Signing you in to the CMS… This window will close by itself.</p>"
    : `<p>${escapeHtml(result.error)}</p><p>You can close this window and try again from <a href="/cms/">the CMS</a>.</p>`;
  const headers = cmsOAuthHeaders(nonce);
  if (retryAfter) headers.set("Retry-After", String(retryAfter));
  return new Response(
    pageShell({
      title: success ? "Signing in" : "Sign-in failed",
      body,
      nonce,
      script: cmsAuthHandoffScript({ origin, result }),
    }),
    { status, headers },
  );
}

/**
 * 503 while the GitHub OAuth app isn't set up. It still tells an open CMS window why, so the
 * CMS shows the reason next to its sign-in button rather than an endless "Authorizing…".
 */
export function cmsNotConfiguredPage({
  origin,
  nonce,
}: {
  origin: string;
  nonce: string;
}): Response {
  const body = `<p>Signing in to the CMS with GitHub needs a GitHub OAuth app, which hasn't been set up for this site yet.</p>
<p>The site owner can set it up by creating the app and setting <code>GITHUB_OAUTH_CLIENT_ID</code> and <code>GITHUB_OAUTH_CLIENT_SECRET</code> on the client worker (see <code>apps/toiletmap-client/docs/cms.md</code>).</p>`;
  const headers = cmsOAuthHeaders(nonce);
  headers.set("Retry-After", "3600");
  return new Response(
    pageShell({
      title: CMS_NOT_CONFIGURED_TITLE,
      body,
      nonce,
      script: cmsAuthHandoffScript({
        origin,
        result: { error: `${CMS_NOT_CONFIGURED_TITLE}.`, errorCode: "NOT_CONFIGURED" },
      }),
    }),
    { status: 503, headers },
  );
}
