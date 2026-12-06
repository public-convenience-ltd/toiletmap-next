#!/usr/bin/env tsx
import { startAuthServer } from "../test/integration/utils/auth-server";

/**
 * 44555 unless AUTH_SERVER_PORT is set. Only the second Playwright stack sets it:
 * it moves this server alone, and the server worker (wrangler.jsonc) and the
 * client (.dev.vars) still expect 44555, so leave it unset for `pnpm dev`.
 */
const PORT = Number(process.env.AUTH_SERVER_PORT || 44555);

/**
 * Starts a local test auth server for development.
 * This provides JWKS endpoints, OAuth2 authorization flow, and token issuer for local testing without Auth0.
 *
 * Supports:
 * - JWKS endpoint for JWT validation
 * - OAuth2 /authorize endpoint for admin UI login
 * - OAuth2 /oauth/token endpoint for code exchange
 * - /userinfo endpoint for user profile data
 *
 * Usage:
 *   pnpm auth:server   # Standalone (pnpm dev already starts it automatically)
 *
 * Only one runs at a time: the server's and the client's `dev` both start it, so
 * when a mock auth server already answers on the port this one says so and exits 0,
 * and both workers use the running one.
 *
 * The server will run on http://127.0.0.1:44555/ (or AUTH_SERVER_PORT)
 * You can now use admin UI login at http://localhost:8787/admin
 */
/** True when something on the port answers like the mock auth server (a JWKS). */
async function isMockAuthRunning(): Promise<boolean> {
  try {
    const response = await fetch(`http://127.0.0.1:${PORT}/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(2000),
    });
    const body = (await response.json()) as { keys?: unknown };
    return response.ok && Array.isArray(body.keys);
  } catch {
    return false;
  }
}

async function main() {
  if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65_535) {
    throw new Error(
      `AUTH_SERVER_PORT must be a port number, got "${process.env.AUTH_SERVER_PORT}"`,
    );
  }
  console.log("🔐 Starting test auth server...\n");

  const audience = process.env.AUTH0_AUDIENCE || "https://toiletmap.org.uk";

  let authServer: Awaited<ReturnType<typeof startAuthServer>>;
  try {
    authServer = await startAuthServer({ audience, port: PORT });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EADDRINUSE" && (await isMockAuthRunning())) {
      console.log(
        `✅ A test auth server is already running on http://127.0.0.1:${PORT}/: using that one.`,
      );
      process.exit(0);
    }
    throw error;
  }

  console.log("✅ Test auth server started!\n");
  console.log("📍 Issuer URL:", authServer.issuer);
  console.log("🎯 Audience:", audience);
  console.log("\n🔗 Available endpoints:");
  console.log("  - JWKS:", `${authServer.issuer}.well-known/jwks.json`);
  console.log("  - OAuth2 Authorize:", `${authServer.issuer}authorize`);
  console.log("  - OAuth2 Token:", `${authServer.issuer}oauth/token`);
  console.log("  - Userinfo:", `${authServer.issuer}userinfo`);
  console.log('🖥️  Login portal: visit the /authorize URL and click "Continue as Test User"');
  console.log("\n---\n");

  // Issue a sample token
  const sampleToken = authServer.issueToken({
    name: "Local Developer",
    email: "dev@localhost",
    nickname: "dev",
  });

  console.log("🎫 Sample Token:");
  console.log(sampleToken);
  console.log("\n---\n");

  console.log("💡 Usage:");
  console.log("  Admin UI: http://localhost:8787/admin (login works!)");
  console.log(
    '  API: curl -H "Authorization: Bearer <token>" http://localhost:8787/api/loos/search\n',
  );
  console.log("🔧 Generate tokens:");
  console.log("  pnpm token:issue\n");
  console.log("⚠️  Press Ctrl+C to stop the server\n");

  // Keep the process running
  process.on("SIGINT", async () => {
    console.log("\n\n🛑 Stopping auth server...");
    await authServer.stop();
    console.log("✅ Auth server stopped");
    process.exit(0);
  });

  // Keep alive - wait indefinitely
  await new Promise(() => {
    // Never resolves - keeps server running
  });
}

main().catch((error) => {
  console.error("❌ Failed to start auth server:", error);
  process.exit(1);
});
