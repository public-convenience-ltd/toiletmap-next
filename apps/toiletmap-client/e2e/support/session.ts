import type { BrowserContext } from "@playwright/test";
import { issueAccessToken, type MockUser } from "./api";
import { CLIENT_URL } from "./env";

export type StorageState = Awaited<ReturnType<BrowserContext["storageState"]>>;

/**
 * The cookies /auth/callback would set (src/pages/auth/callback.ts), built from
 * a token issued by the mock Auth0 server (for `user`, or the default trusted
 * "Test User"), minus the `Secure` flag.
 * `id_token` is omitted: nothing in the client reads it after sign-in.
 */
export async function injectedSessionState(user?: MockUser): Promise<StorageState> {
  const accessToken = await issueAccessToken(user);
  const { hostname } = new URL(CLIENT_URL);
  const expires = Math.floor(Date.now() / 1000) + 86_400;
  const cookie = { domain: hostname, path: "/", expires, secure: false, sameSite: "Lax" as const };
  return {
    cookies: [
      { ...cookie, name: "access_token", value: accessToken, httpOnly: true },
      { ...cookie, name: "signed_in", value: "1", httpOnly: false },
      // The default "Test User" has access:admin; a MockUser has no permissions.
      ...(user ? [] : [{ ...cookie, name: "admin_link", value: "1", httpOnly: false }]),
    ],
    origins: [],
  };
}
