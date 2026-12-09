#!/usr/bin/env tsx
/**
 * `pnpm token:issue`: prints an access token for the mock "Test User" (`access:admin`), for curl
 * (`-s` keeps pnpm's banner out of the variable):
 *
 *   TOKEN=$(pnpm -s token:issue)
 *   curl -H "Authorization: Bearer $TOKEN" http://localhost:8787/admin
 *
 * It signs in the way a site does (/authorize with `auto=1`, then /oauth/token), so the mock
 * must be running: `pnpm dev` or `pnpm auth:server`.
 */
import { DEV_AUDIENCE, DEV_URL } from "../test/integration/utils/auth-server";

/** The client the token is for. The callback is never visited: the code is read off the redirect. */
const client = { client_id: "test_client_id", redirect_uri: "http://localhost:9999/callback" };

async function main() {
  const authorize = new URL("/authorize", DEV_URL);
  authorize.search = new URLSearchParams({
    ...client,
    response_type: "code",
    scope: "openid profile email",
    audience: DEV_AUDIENCE,
    state: "cli",
    nonce: `cli-${Date.now()}`,
    auto: "1",
  }).toString();
  const approved = await fetch(authorize, { redirect: "manual" });
  const code = new URL(approved.headers.get("location") ?? "", DEV_URL).searchParams.get("code");
  if (!code) throw new Error(`/authorize answered HTTP ${approved.status}`);

  const response = await fetch(new URL("/oauth/token", DEV_URL), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ grant_type: "authorization_code", code, ...client }),
  });
  if (!response.ok) throw new Error(`/oauth/token answered HTTP ${response.status}`);
  console.log(((await response.json()) as { access_token: string }).access_token);
}

main().catch((error) => {
  console.error(
    `No token from the mock Auth0 at ${DEV_URL}/. Is it running (\`pnpm dev\` or \`pnpm auth:server\`)?`,
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
