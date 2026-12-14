/**
 * A read-only client for the Auth0 Management API. The server makes two calls,
 * both through `request()` with a cached client-credentials token:
 *
 * - `GET /api/v2/users/{id}`: only the user's `blocked` field (`isUserBlocked`,
 *   used by `canWriteDirectly` and the admin gate).
 * - `GET /api/v2/users/{id}/permissions`: the user's current permissions (the
 *   live `access:admin` check in `src/auth/access.ts`).
 *
 * So the machine-to-machine application behind `AUTH0_MANAGEMENT_CLIENT_ID`
 * needs only the `read:users` scope. Admin access (`access:admin`) is granted
 * and revoked in the Auth0 dashboard, never from this server.
 */
import { Auth0TimeoutError, fetchWithTimeout } from "@toiletmap/auth/fetch-timeout";
import { z } from "zod";
import type { Env } from "../../types";

type Auth0ManagementClientConfig = {
  issuerBaseUrl: string;
  clientId: string;
  clientSecret: string;
  audience?: string;
  fetchImpl?: typeof fetch;
};

type TokenCacheEntry = {
  token: string;
  expiresAt: number;
};

const tokenCache = new Map<string, TokenCacheEntry>();

/** A client-credentials token; without a numeric `expires_in`, it is kept for a minute. */
const managementTokenSchema = z.object({
  access_token: z.string().min(1),
  expires_in: z.number().catch(60),
});

/**
 * The one field of an Auth0 user this server reads: `blocked`, set by Auth0's "Block user"
 * and absent when the user has never been blocked.
 */
const managementUserSchema = z.object({ blocked: z.boolean().optional() });

/** One of a user's permissions: only its name is read. */
const permissionSchema = z.object({ permission_name: z.string() });

/** A user's permissions: a list, every entry named. `[]` means none. */
const permissionListSchema = z.array(permissionSchema);

type Auth0Permission = z.infer<typeof permissionSchema>;

export class Auth0ManagementError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = "Auth0ManagementError";
  }
}

const defaultFetch: typeof fetch = (input, init) => fetch(input, init);

export class Auth0ManagementClient {
  private readonly issuerBaseUrl: string;
  private readonly apiBaseUrl: string;
  private readonly audience: string;
  private readonly cacheKey: string;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly config: Auth0ManagementClientConfig) {
    if (!config.issuerBaseUrl) {
      throw new Error("Auth0 issuer base URL is required");
    }
    if (!config.clientId || !config.clientSecret) {
      throw new Error("Auth0 management client credentials are required");
    }

    this.issuerBaseUrl = config.issuerBaseUrl.replace(/\/+$/, "");
    this.apiBaseUrl = `${this.issuerBaseUrl}/api/v2/`;
    this.audience = config.audience ?? `${this.issuerBaseUrl}/api/v2/`;
    this.cacheKey = `${this.issuerBaseUrl}|${config.clientId}`;
    this.fetchImpl = config.fetchImpl ?? defaultFetch;
  }

  static fromEnv(env: Env): Auth0ManagementClient | null {
    const clientId = env.AUTH0_MANAGEMENT_CLIENT_ID;
    const clientSecret = env.AUTH0_MANAGEMENT_CLIENT_SECRET;
    if (!clientId || !clientSecret) {
      return null;
    }
    return new Auth0ManagementClient({
      issuerBaseUrl: env.AUTH0_ISSUER_BASE_URL,
      clientId,
      clientSecret,
      audience: env.AUTH0_MANAGEMENT_AUDIENCE,
    });
  }

  private resolveUrl(path: string): string {
    if (/^https?:\/\//i.test(path)) {
      return path;
    }
    const trimmed = path.startsWith("/") ? path.slice(1) : path;
    return new URL(trimmed, this.apiBaseUrl).toString();
  }

  /** One request, given up after AUTH0_TIMEOUT_MS: a timeout fails as an Auth0ManagementError. */
  private async send(url: string, init: RequestInit): Promise<Response> {
    try {
      return await fetchWithTimeout(url, init, { fetchImpl: this.fetchImpl });
    } catch (error) {
      if (error instanceof Auth0TimeoutError) throw new Auth0ManagementError(error.message);
      throw error;
    }
  }

  private async request(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const token = await this.getAccessToken();
    const headers = new Headers(init.headers ?? {});
    if (!headers.has("Authorization")) {
      headers.set("Authorization", `Bearer ${token}`);
    }
    if (!headers.has("Accept")) {
      headers.set("Accept", "application/json");
    }
    const response = await this.send(this.resolveUrl(path), {
      ...init,
      headers,
    });
    if (response.status === 401 && retry) {
      await this.getAccessToken(true);
      return this.request(path, init, false);
    }
    if (!response.ok) {
      let details: unknown;
      try {
        details = await response.clone().json();
      } catch {
        details = await response.text();
      }
      throw new Auth0ManagementError(
        `Auth0 Management API request failed with status ${response.status}`,
        response.status,
        details,
      );
    }
    return response;
  }

  private async getAccessToken(force = false): Promise<string> {
    if (!force) {
      const cached = tokenCache.get(this.cacheKey);
      if (cached && cached.expiresAt > Date.now() + 5000) {
        return cached.token;
      }
    }

    const response = await this.send(`${this.issuerBaseUrl}/oauth/token`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        grant_type: "client_credentials",
        client_id: this.config.clientId,
        client_secret: this.config.clientSecret,
        audience: this.audience,
      }),
    });

    if (!response.ok) {
      let errorDetails: unknown;
      try {
        errorDetails = await response.clone().json();
      } catch {
        errorDetails = await response.text();
      }
      throw new Auth0ManagementError(
        `Failed to obtain Auth0 management token (status ${response.status})`,
        response.status,
        errorDetails,
      );
    }

    const payload = managementTokenSchema.safeParse(await response.json()).data;
    if (!payload) {
      throw new Auth0ManagementError("Auth0 management token response missing access_token");
    }
    tokenCache.set(this.cacheKey, {
      token: payload.access_token,
      expiresAt: Date.now() + Math.max(payload.expires_in - 30, 30) * 1000,
    });
    return payload.access_token;
  }

  /**
   * Whether the user is blocked in Auth0 (the dashboard's "Block user").
   * Fetches only the `blocked` field. Throws when the lookup fails, including
   * for an unknown user or an answer that is not a user object with a boolean
   * or absent `blocked`, so callers can tell "not blocked" from "unknown".
   */
  async isUserBlocked(userId: string): Promise<boolean> {
    if (!userId) {
      throw new Error("Auth0 user ID is required");
    }
    const params = new URLSearchParams({ fields: "blocked", include_fields: "true" });
    const response = await this.request(`users/${encodeURIComponent(userId)}?${params}`, {
      method: "GET",
    });
    // Never the body in the error: it is a user profile.
    const user = managementUserSchema.safeParse(await response.json());
    if (!user.success) {
      throw new Auth0ManagementError("Auth0 Management API user response is malformed");
    }
    return user.data.blocked === true;
  }

  /**
   * The user's permissions. Throws when the lookup fails, including for an
   * answer that is not a list of named permissions (one unreadable entry fails
   * the whole answer), so callers can tell "no permissions" (`[]`) from
   * "unknown".
   */
  async getUserPermissions(userId: string): Promise<Auth0Permission[]> {
    if (!userId) {
      return [];
    }
    const response = await this.request(`users/${encodeURIComponent(userId)}/permissions`, {
      method: "GET",
    });
    const body: unknown = await response.json();
    if (!permissionListSchema.safeParse(body).success) {
      throw new Auth0ManagementError("Auth0 Management API permissions response is malformed");
    }
    return body as Auth0Permission[];
  }
}

export const hasAuth0ManagementConfig = (env: Env): boolean =>
  Boolean(env.AUTH0_MANAGEMENT_CLIENT_ID && env.AUTH0_MANAGEMENT_CLIENT_SECRET);
