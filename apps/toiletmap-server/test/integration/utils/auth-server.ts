/**
 * A stand-in for Auth0, for local development and tests. `pnpm auth:server`
 * (scripts/start-auth-server.ts) runs it for `pnpm dev` and Playwright, and the vitest
 * setup starts one per run. It serves only what the two workers and the tests call:
 *
 *   GET  /.well-known/jwks.json  the public key its tokens verify with
 *   GET  /authorize              the login page; with `auto=1`, signs in as Test User at once
 *   POST /authorize              signs in the chosen user: back to redirect_uri with a code
 *   POST /oauth/token            exchanges a code, once, for an access token and an id_token
 *   GET  /userinfo               the profile in a token it signed
 *   GET  /v2/logout              back to returnTo, only on this machine
 *
 * It signs anyone in without a password, so it listens on 127.0.0.1 only.
 */
import {
  createHash,
  createPublicKey,
  createSign,
  createVerify,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
} from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * Where `pnpm auth:server` listens and `pnpm token:issue` asks: 44555 unless AUTH_SERVER_PORT
 * is set. Only the second Playwright stack sets it: both workers' development config expects
 * 44555.
 */
export const DEV_PORT = Number(process.env.AUTH_SERVER_PORT || 44555);
export const DEV_URL = `http://127.0.0.1:${DEV_PORT}`;
/** The workers' development AUTH0_AUDIENCE. */
export const DEV_AUDIENCE = process.env.AUTH0_AUDIENCE || "https://toiletmap.org.uk";

/** How long its tokens last. The sites' sessions last as long as the access token. */
const TOKEN_LIFETIME_SECONDS = 24 * 60 * 60;

type User = { sub: string; name: string; nickname: string; email: string; permissions: string[] };

const TEST_USER: User = {
  sub: "auth0|test-user",
  name: "Test User",
  nickname: "testuser",
  email: "test@localhost",
  permissions: ["access:admin"],
};

/** The login page's one-click users, by the `user` value its buttons post. */
const PRESETS = new Map<string, User>([
  ["test-user", TEST_USER],
  [
    "test-contributor",
    {
      sub: "auth0|test-contributor",
      name: "Test Contributor",
      nickname: "testcontributor",
      email: "contributor@localhost",
      permissions: [],
    },
  ],
]);

/**
 * `issueToken`'s claims unless the caller overrides them. No permissions: any signed-in user
 * writes loo data directly (unless blocked in Auth0). Pass `permissions: ["access:admin"]` for
 * an admin.
 */
const TEST_TOKEN_DEFAULTS = {
  sub: "auth0|integration-test-user",
  nickname: "integration-test-user",
  name: "Integration Tester",
  app_metadata: { nickname: "integration-tester" },
  permissions: [],
};

/** A token with `claims` (`aud` defaults to the server's audience), signed by the server. */
export type IssueTokenFn = (
  claims?: Record<string, unknown> & { aud?: string | string[] },
) => string;

export type AuthServer = {
  /** With a trailing slash, like AUTH0_ISSUER_BASE_URL. */
  issuer: string;
  issueToken: IssueTokenFn;
  stop: () => Promise<void>;
};

type StartAuthServerOptions = {
  /** The access token's audience when /authorize names none (AUTH0_AUDIENCE). */
  audience: string;
  /** Default: any free port. */
  port?: number;
  /** Default: a new key. `pnpm auth:server` passes a kept one, so sessions survive a restart. */
  privateKey?: KeyObject;
};

/** What /authorize was asked for. A code is only exchanged by the same client and redirect_uri. */
type AuthorizeRequest = {
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  audience: string;
};

const authorizeRequest = (
  params: URLSearchParams,
  defaultAudience: string,
): AuthorizeRequest | null => {
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  const state = params.get("state");
  const nonce = params.get("nonce");
  if (!clientId || !redirectUri || !URL.canParse(redirectUri) || !state || !nonce) return null;
  return {
    clientId,
    redirectUri,
    state,
    nonce,
    audience: params.get("audience") ?? defaultAudience,
  };
};

/**
 * The user a login-page POST chose: a preset (`user`), or "Someone else" (`name`, `email`,
 * `admin`). Someone else's subject and nickname come from the email, so the same email is
 * always the same user.
 */
const chosenUser = (form: URLSearchParams): User | null => {
  const preset = form.get("user");
  if (preset !== null) return PRESETS.get(preset) ?? null;
  const name = form.get("name")?.trim();
  const email = form.get("email")?.trim();
  if (!name || !email) return null;
  return {
    sub: `auth0|mock-${email.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    name,
    nickname: email.split("@")[0] || name,
    email,
    permissions: form.get("admin") ? ["access:admin"] : [],
  };
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The login page: plain forms, no script, nothing from another host. */
const loginPage = (request: AuthorizeRequest) => {
  const oauthFields = Object.entries({
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    state: request.state,
    nonce: request.nonce,
    audience: request.audience,
  })
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join("\n      ");
  // Playwright clicks the one button named /^Continue as /: keep it the only one.
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Mock sign-in · Toilet Map local development</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 30rem; margin: 2rem auto; padding: 0 1rem; }
    button, label { display: block; margin: 0.75rem 0; }
  </style>
</head>
<body>
  <main>
    <h1>Mock sign-in</h1>
    <p>This is the local stand-in for Auth0, not the real sign-in: it signs anyone in without a password.</p>
    <form method="post" action="/authorize">
      ${oauthFields}
      <button type="submit" name="user" value="test-user">Continue as Test User (admin)</button>
      <button type="submit" name="user" value="test-contributor">Sign in as Test Contributor (no permissions)</button>
    </form>
    <h2>Someone else</h2>
    <form method="post" action="/authorize">
      ${oauthFields}
      <label>Name <input name="name" required></label>
      <label>Email <input name="email" type="email" required></label>
      <label><input type="checkbox" name="admin" value="1"> Admin (access:admin)</label>
      <button type="submit">Sign in</button>
    </form>
  </main>
</body>
</html>`;
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** `returnTo`, normalised, when it is an http(s) URL on this machine with no credentials. */
const localReturnTo = (value: string | null): string | null => {
  if (value === null || !URL.canParse(value)) return null;
  const url = new URL(value);
  const local =
    (url.protocol === "http:" || url.protocol === "https:") &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    url.username === "" &&
    url.password === "";
  return local ? url.href : null;
};

const send = (res: ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

const readBody = async (req: IncomingMessage) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  return body;
};

export const startAuthServer = async (options: StartAuthServerOptions): Promise<AuthServer> => {
  const privateKey =
    options.privateKey ?? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: "jwk" });
  // Derived from the key, so a kept key keeps its kid.
  const kid = createHash("sha256")
    .update(jwk.n ?? "")
    .digest("base64url")
    .slice(0, 16);
  const jwks = { keys: [{ ...jwk, kid, alg: "RS256", use: "sig" }] };

  // Per server, so a stopped or other server never answers for this one's codes.
  const codes = new Map<string, { request: AuthorizeRequest; user: User }>();
  let issuer = ""; // Set once listening.

  const sign = (claims: Record<string, unknown>, audience: string | string[]) => {
    const now = Math.floor(Date.now() / 1000);
    const header = { alg: "RS256", typ: "JWT", kid };
    const payload = {
      ...claims,
      aud: audience,
      iss: issuer,
      iat: now,
      exp: now + TOKEN_LIFETIME_SECONDS,
    };
    const data = [header, payload]
      .map((part) => Buffer.from(JSON.stringify(part)).toString("base64url"))
      .join(".");
    return `${data}.${createSign("RSA-SHA256").update(data).sign(privateKey, "base64url")}`;
  };

  /** The claims of an unexpired token this server's key signed, minus the JWT ones. */
  const verifiedProfile = (token: string): Record<string, unknown> | null => {
    const [header, payload, signature] = token.split(".");
    if (!header || !payload || !signature) return null;
    const signed = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url");
    if (!signed) return null;
    const { aud, iss, iat, exp, nbf, ...claims } = JSON.parse(
      Buffer.from(payload, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    if (typeof exp !== "number" || exp * 1000 <= Date.now()) return null;
    return typeof claims.sub === "string" ? claims : null;
  };

  /** Signs `user` in: back to the redirect_uri with a single-use code and the state. */
  const approve = (res: ServerResponse, request: AuthorizeRequest, user: User) => {
    const code = randomUUID();
    codes.set(code, { request, user });
    const callback = new URL(request.redirectUri);
    callback.searchParams.set("code", code);
    callback.searchParams.set("state", request.state);
    res.writeHead(302, { location: callback.href });
    res.end();
  };

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const route = `${req.method} ${url.pathname}`;

    if (route === "GET /.well-known/jwks.json") return send(res, 200, jwks);

    if (route === "GET /authorize" || route === "POST /authorize") {
      const params =
        req.method === "POST" ? new URLSearchParams(await readBody(req)) : url.searchParams;
      const request = authorizeRequest(params, options.audience);
      if (!request) return send(res, 400, { error: "invalid_request" });
      if (req.method === "POST") {
        const user = chosenUser(params);
        return user ? approve(res, request, user) : send(res, 400, { error: "invalid_request" });
      }
      if (url.searchParams.get("auto") === "1") {
        return approve(res, request, TEST_USER);
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      return res.end(loginPage(request));
    }

    if (route === "POST /oauth/token") {
      const { grant_type, code, client_id, redirect_uri } = JSON.parse(await readBody(req));
      if (grant_type !== "authorization_code") {
        return send(res, 400, { error: "unsupported_grant_type" });
      }
      const grant = codes.get(code);
      codes.delete(code); // Single use, even when the rest of the request is wrong.
      // Like Auth0: only the client that asked for the code, with the same redirect_uri.
      if (
        !grant ||
        client_id !== grant.request.clientId ||
        redirect_uri !== grant.request.redirectUri
      ) {
        return send(res, 400, { error: "invalid_grant" });
      }
      const { sub, name, nickname, email, permissions } = grant.user;
      return send(res, 200, {
        access_token: sign({ sub, name, nickname, email, permissions }, grant.request.audience),
        // The id_token's audience is the client; the workers check its nonce.
        id_token: sign({ sub, name, nickname, email, nonce: grant.request.nonce }, client_id),
        token_type: "Bearer",
        expires_in: TOKEN_LIFETIME_SECONDS,
      });
    }

    // The profile of a token this server's key signed: from the code exchange, from
    // `issueToken`, or from before a restart with the same key.
    if (route === "GET /userinfo") {
      const authorization = req.headers.authorization ?? "";
      const profile = authorization.startsWith("Bearer ")
        ? verifiedProfile(authorization.slice("Bearer ".length))
        : null;
      return profile ? send(res, 200, profile) : send(res, 401, { error: "invalid_token" });
    }

    // Where the site's /auth/logout sends the browser. There is no session here to end.
    if (route === "GET /v2/logout") {
      const returnTo = localReturnTo(url.searchParams.get("returnTo"));
      if (returnTo) {
        res.writeHead(302, { location: returnTo });
        return res.end();
      }
      res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
      return res.end("returnTo must be an http(s) URL on localhost, without credentials.");
    }

    send(res, 404, { error: "not_found" });
  };

  // A request that throws (a body that is not JSON, say) gets a 500, never a crash.
  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: "server_error" });
      else res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    // Rejects (EADDRINUSE, say) instead of crashing the process.
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;

  return {
    issuer,
    issueToken: ({ aud = options.audience, ...claims } = {}) =>
      sign({ ...TEST_TOKEN_DEFAULTS, ...claims }, aud),
    stop: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
};
