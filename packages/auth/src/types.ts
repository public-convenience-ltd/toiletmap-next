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
};

export interface AuthEnv {
  AUTH0_AUDIENCE: string;
  AUTH0_ISSUER_BASE_URL: string;
}
