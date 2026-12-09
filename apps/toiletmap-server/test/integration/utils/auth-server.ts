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
import {
  type AuthorizeParams,
  type CustomizationFormState,
  normalizePermissions,
  renderLoginPage,
} from "./auth-login-page";

export type IssueTokenFn = (claims?: Record<string, unknown>) => string;

export type AuthServer = {
  issuer: string;
  issueToken: IssueTokenFn;
  stop: () => Promise<void>;
};

type StartAuthServerOptions = {
  audience: string;
  port?: number; // Optional fixed port (default: random)
  /**
   * RSA private key to sign with (default: a new one each start). `pnpm auth:server`
   * passes the same key every time, so sessions survive a restart.
   */
  privateKey?: KeyObject;
};

type AuthCodeMetadata = {
  nonce: string;
  audience: string;
  scope: string;
  profile: UserProfile;
};

const signJwt = (
  payload: Record<string, unknown>,
  privateKey: string,
  options: {
    kid: string;
    audience?: string | string[];
    issuer?: string;
    expiresIn?: number;
  },
) => {
  const header = {
    alg: "RS256",
    typ: "JWT",
    kid: options.kid,
  };

  const now = Math.floor(Date.now() / 1000);
  const exp = options.expiresIn ? now + options.expiresIn : now + 24 * 60 * 60;

  const fullPayload = {
    ...payload,
    aud: options.audience,
    iss: options.issuer,
    iat: now,
    exp,
  };

  const encodedHeader = Buffer.from(JSON.stringify(header)).toString("base64url");
  const encodedPayload = Buffer.from(JSON.stringify(fullPayload)).toString("base64url");

  const data = `${encodedHeader}.${encodedPayload}`;
  const signature = createSign("RSA-SHA256").update(data).sign(privateKey, "base64url");

  return `${data}.${signature}`;
};

type UserProfile = {
  sub: string;
  name: string;
  email: string;
  nickname: string;
  picture?: string;
  permissions: string[];
  contributorName?: string;
  customClaims: Record<string, unknown>;
};

type ApprovalCustomization = {
  scope: string;
  profile: UserProfile;
};

type CustomizationParseResult =
  | { success: true; customization: ApprovalCustomization; formState: CustomizationFormState }
  | { success: false; errors: string[]; formState: CustomizationFormState };

const DEFAULT_PERMISSIONS = ["access:admin"];

const buildDefaultFormState = (params: AuthorizeParams): CustomizationFormState => ({
  name: "Test User",
  email: "test@localhost",
  nickname: "testuser",
  sub: "auth0|test-user",
  picture: "",
  contributorName: "Test User",
  scope: params.scope,
  permissions: [...DEFAULT_PERMISSIONS],
  extraPermissions: "",
  customClaims: "",
});

const buildDefaultCustomization = (params: AuthorizeParams): ApprovalCustomization => ({
  scope: params.scope,
  profile: {
    sub: "auth0|test-user",
    name: "Test User",
    email: "test@localhost",
    nickname: "testuser",
    permissions: [...DEFAULT_PERMISSIONS],
    contributorName: "Test User",
    customClaims: {},
  },
});

const parseCustomizationForm = (
  form: URLSearchParams,
  params: AuthorizeParams,
): CustomizationParseResult => {
  const defaults = buildDefaultFormState(params);

  const formState: CustomizationFormState = {
    name: form.get("user_name")?.trim() || defaults.name,
    email: form.get("user_email")?.trim() || defaults.email,
    nickname: form.get("user_nickname")?.trim() || defaults.nickname,
    sub: form.get("user_sub")?.trim() || defaults.sub,
    picture: form.get("user_picture")?.trim() || "",
    contributorName: form.get("contributor_name")?.trim() || "",
    scope: form.get("scope")?.trim() || defaults.scope,
    permissions: normalizePermissions(form.getAll("permissions")),
    extraPermissions: form.get("extra_permissions") ?? "",
    customClaims: form.get("custom_claims") ?? "",
  };

  const errors: string[] = [];

  const extraPermissions = normalizePermissions(
    formState.extraPermissions.split(/[\n,]+/u).map((value) => value.trim()),
  );

  const permissions = normalizePermissions([...formState.permissions, ...extraPermissions]);

  let customClaims: Record<string, unknown> = {};
  if (formState.customClaims.trim().length > 0) {
    try {
      const parsed = JSON.parse(formState.customClaims);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        errors.push("Custom claim overrides must be a valid JSON object.");
      } else {
        customClaims = parsed as Record<string, unknown>;
      }
    } catch (_error) {
      errors.push("Custom claim overrides must be valid JSON.");
    }
  }

  if (errors.length > 0) {
    return {
      success: false,
      errors,
      formState: { ...formState, permissions: formState.permissions },
    };
  }

  return {
    success: true,
    customization: {
      scope: formState.scope,
      profile: {
        sub: formState.sub,
        name: formState.name,
        email: formState.email,
        nickname: formState.nickname,
        picture: formState.picture || undefined,
        permissions: permissions.length > 0 ? permissions : [],
        contributorName: formState.contributorName || undefined,
        customClaims,
      },
    },
    formState,
  };
};

const createBaseClaims = (profile: UserProfile): Record<string, unknown> => {
  const claims: Record<string, unknown> = {
    sub: profile.sub,
    name: profile.name,
    nickname: profile.nickname,
    email: profile.email,
  };
  if (profile.picture) {
    claims.picture = profile.picture;
  }
  return claims;
};

const applyContributorName = (claims: Record<string, unknown>, contributorName?: string) => {
  if (!contributorName) {
    return;
  }
  const existing = claims.app_metadata;
  if (existing && typeof existing === "object" && !Array.isArray(existing)) {
    claims.app_metadata = {
      ...(existing as Record<string, unknown>),
      contributor_name: contributorName,
    };
  } else {
    claims.app_metadata = { contributor_name: contributorName };
  }
};

const buildAccessTokenPayload = (profile: UserProfile): Record<string, unknown> => {
  const claims: Record<string, unknown> = {
    ...(profile.customClaims ?? {}),
    ...createBaseClaims(profile),
    permissions: profile.permissions,
  };
  applyContributorName(claims, profile.contributorName);
  return claims;
};

const buildIdTokenPayload = (profile: UserProfile, nonce: string): Record<string, unknown> => {
  const claims: Record<string, unknown> = {
    ...(profile.customClaims ?? {}),
    ...createBaseClaims(profile),
  };
  applyContributorName(claims, profile.contributorName);
  claims.nonce = nonce;
  return claims;
};

const buildUserInfoPayload = (profile: UserProfile): Record<string, unknown> => {
  const claims: Record<string, unknown> = {
    ...(profile.customClaims ?? {}),
    ...createBaseClaims(profile),
  };
  if (profile.permissions.length > 0) {
    claims.permissions = profile.permissions;
  }
  applyContributorName(claims, profile.contributorName);
  return claims;
};

const parseAuthorizeParams = (
  params: URLSearchParams,
  defaultAudience: string,
): AuthorizeParams | null => {
  const clientId = params.get("client_id");
  const redirectUri = params.get("redirect_uri");
  const state = params.get("state");
  const nonce = params.get("nonce");
  const scope = params.get("scope") ?? "openid profile email";
  const audience = params.get("audience") ?? defaultAudience;

  if (!clientId || !redirectUri || !state || !nonce) {
    return null;
  }

  return {
    clientId,
    redirectUri,
    state,
    nonce,
    scope,
    audience,
  };
};

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * `returnTo` for /v2/logout, normalised, when it is an http(s) URL on this machine with no
 * credentials; `null` otherwise. The mock never sends a browser anywhere else.
 */
const localReturnTo = (value: string): string | null => {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const local =
    (url.protocol === "http:" || url.protocol === "https:") &&
    LOOPBACK_HOSTS.has(url.hostname) &&
    url.username === "" &&
    url.password === "";
  return local ? url.href : null;
};

const approveAuthorization = (
  authCodes: Map<string, AuthCodeMetadata>,
  res: ServerResponse,
  params: AuthorizeParams,
  customization?: ApprovalCustomization,
) => {
  const effectiveCustomization = customization ?? buildDefaultCustomization(params);
  const code = randomUUID();
  authCodes.set(code, {
    nonce: params.nonce,
    audience: params.audience,
    scope: effectiveCustomization.scope,
    profile: effectiveCustomization.profile,
  });

  try {
    const callbackUrl = new URL(params.redirectUri);
    callbackUrl.searchParams.set("code", code);
    callbackUrl.searchParams.set("state", params.state);
    res.writeHead(302, { Location: callbackUrl.toString() });
    res.end();
  } catch (_error) {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "invalid_redirect_uri" }));
  }
};

/**
 * Starts a tiny JWKS + OAuth2 server so integration tests and local development
 * can exercise the Auth0 middleware end-to-end, including admin UI login.
 */
export const startAuthServer = async (options: StartAuthServerOptions): Promise<AuthServer> => {
  const privateKey =
    options.privateKey ?? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const publicKey = createPublicKey(privateKey);
  const jwk = publicKey.export({ format: "jwk" }) as Record<string, string>;
  // Derived from the key, so a reused key keeps its kid.
  const kid = createHash("sha256")
    .update(jwk.n ?? "")
    .digest("base64url")
    .slice(0, 16);
  const publicJwk = {
    ...jwk,
    kid,
    alg: "RS256",
    use: "sig",
  };

  // Per server, so a stopped or other server never answers for this one's codes and tokens.
  const authCodes = new Map<string, AuthCodeMetadata>();
  const accessTokenProfiles = new Map<string, UserProfile>();

  const handleRequest = (req: IncomingMessage, res: ServerResponse) => {
    const reqUrl = req.url ? new URL(req.url, `http://${req.headers.host}`) : null;

    // JWKS endpoint for JWT verification
    if (req.method === "GET" && reqUrl?.pathname === "/.well-known/jwks.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }

    // OAuth2 authorization endpoint (interactive + auto-approve)
    if (reqUrl?.pathname === "/authorize") {
      if (req.method === "GET") {
        const params = parseAuthorizeParams(reqUrl.searchParams, options.audience);
        if (!params) {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              error: "invalid_request",
              error_description: "Missing required parameters",
            }),
          );
          return;
        }

        if (reqUrl.searchParams.get("auto") === "1") {
          approveAuthorization(authCodes, res, params);
          return;
        }

        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(renderLoginPage(params, buildDefaultFormState(params)));
        return;
      }

      if (req.method === "POST") {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString();
        });
        req.on("end", () => {
          const form = new URLSearchParams(body);
          const params = parseAuthorizeParams(form, options.audience);
          if (!params) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                error: "invalid_request",
                error_description: "Missing required parameters",
              }),
            );
            return;
          }
          const customizationResult = parseCustomizationForm(form, params);
          if (!customizationResult.success) {
            res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
            res.end(
              renderLoginPage(params, customizationResult.formState, customizationResult.errors),
            );
            return;
          }
          approveAuthorization(authCodes, res, params, customizationResult.customization);
        });
        return;
      }
    }

    // OAuth2 token endpoint
    if (req.method === "POST" && req.url === "/oauth/token") {
      let body = "";
      req.on("data", (chunk) => {
        body += chunk.toString();
      });

      req.on("end", () => {
        try {
          const params = JSON.parse(body);
          const { grant_type, code, client_id } = params;

          if (grant_type !== "authorization_code") {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(JSON.stringify({ error: "unsupported_grant_type" }));
            return;
          }

          const codeMetadata = authCodes.get(code);
          if (!codeMetadata) {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "Invalid authorization code",
              }),
            );
            return;
          }

          authCodes.delete(code); // One-time use

          const nonce = codeMetadata.nonce;
          const requestedAudience = codeMetadata.audience || options.audience;
          const grantedScope = codeMetadata.scope || "openid profile email";
          const profile = codeMetadata.profile;

          const privateKeyPem = privateKey.export({ format: "pem", type: "pkcs1" }) as string;
          const address = server.address() as AddressInfo;
          const issuer = `http://127.0.0.1:${address.port}/`;

          // Generate access token
          const accessTokenPayload = buildAccessTokenPayload(profile);
          const accessToken = signJwt(accessTokenPayload, privateKeyPem, {
            kid,
            audience: requestedAudience,
            issuer,
            expiresIn: 86400, // 24h in seconds
          });
          accessTokenProfiles.set(accessToken, profile);

          // Generate ID token with nonce
          const idTokenPayload = buildIdTokenPayload(profile, nonce);
          const idToken = signJwt(idTokenPayload, privateKeyPem, {
            kid,
            audience: client_id, // ID token audience is the client_id
            issuer,
            expiresIn: 86400, // 24h in seconds
          });

          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              access_token: accessToken,
              id_token: idToken,
              token_type: "Bearer",
              scope: grantedScope,
              expires_in: 86400,
            }),
          );
        } catch (_error) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "server_error" }));
        }
      });
      return;
    }

    // Auth0's logout endpoint, where the site's /auth/logout sends the browser.
    // There is no Auth0 session here to end: it only goes back to returnTo.
    if (req.method === "GET" && reqUrl?.pathname === "/v2/logout") {
      const returnTo = reqUrl.searchParams.get("returnTo");
      if (returnTo === null) {
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8" });
        res.end("Signed out.");
        return;
      }
      const target = localReturnTo(returnTo);
      if (target) {
        res.writeHead(302, { Location: target });
        res.end();
      } else {
        res.writeHead(400, { "content-type": "text/plain; charset=utf-8" });
        res.end("returnTo must be an http(s) URL on localhost, without credentials.");
      }
      return;
    }

    // Userinfo endpoint: the profile of a token this server signed (from the code
    // exchange, or from the token's own claims, e.g. after a restart with the same key).
    if (req.method === "GET" && req.url === "/userinfo") {
      const authHeader = req.headers.authorization;
      const token =
        typeof authHeader === "string" && authHeader.startsWith("Bearer ")
          ? authHeader.slice("Bearer ".length)
          : "";
      const profile = accessTokenProfiles.get(token);
      const payload = profile ? buildUserInfoPayload(profile) : userInfoFromClaims(token);

      if (!payload) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_token" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(payload));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ message: "Not Found" }));
  };

  /** The claims of an unexpired token signed with this server's key, minus the JWT ones. */
  const userInfoFromClaims = (token: string): Record<string, unknown> | null => {
    const [header, payload, signature] = token.split(".");
    if (!header || !payload || !signature) return null;
    const signed = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, signature, "base64url");
    if (!signed) return null;
    try {
      const { aud, iss, iat, exp, nbf, ...claims } = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf8"),
      ) as Record<string, unknown>;
      if (typeof exp !== "number" || exp * 1000 <= Date.now()) return null;
      return typeof claims.sub === "string" ? claims : null;
    } catch {
      return null;
    }
  };

  // A request that throws (a malformed Host header, say) gets a 500, never a crash.
  const server = createServer((req, res) => {
    try {
      handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "server_error" }));
    }
  });

  await new Promise<void>((resolve, reject) => {
    const port = options.port ?? 0; // Use provided port or random (0)
    // Rejects (e.g. EADDRINUSE) instead of crashing the process.
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;
  const issuer = `http://127.0.0.1:${address.port}`;
  const privateKeyPem = privateKey.export({ format: "pem", type: "pkcs1" }) as string;

  const issueToken: IssueTokenFn = (claims = {}) => {
    // Default tokens carry no permissions: any signed-in user writes loo data
    // directly (unless blocked in Auth0). Pass `permissions: ["access:admin"]`
    // for an admin.
    const defaults = {
      sub: "auth0|integration-test-user",
      nickname: "integration-test-user",
      name: "Integration Tester",
      app_metadata: {
        nickname: "integration-tester",
      },
      permissions: [],
    } satisfies Record<string, unknown>;

    const { aud, ...restClaims } = claims;
    const payload = { ...defaults, ...restClaims };

    let audienceOverride: string | string[] | undefined;
    if (typeof aud === "string") {
      audienceOverride = aud;
    } else if (Array.isArray(aud)) {
      const stringAudiences = aud.filter(
        (value): value is string => typeof value === "string" && value.length > 0,
      );
      audienceOverride = stringAudiences.length > 0 ? stringAudiences : undefined;
    }

    return signJwt(payload, privateKeyPem, {
      kid,
      audience: audienceOverride ?? options.audience,
      issuer: `${issuer}/`,
    });
  };

  return {
    issuer: `${issuer}/`,
    issueToken,
    stop: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          if (err) {
            reject(err);
          } else {
            resolve();
          }
        });
      }),
  };
};
