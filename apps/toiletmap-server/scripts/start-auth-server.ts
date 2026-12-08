#!/usr/bin/env tsx
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { startAuthServer } from "../test/integration/utils/auth-server";

/**
 * The mock Auth0 for local development (`pnpm auth:server`; every `dev` script
 * starts it). Its routes and login page are in test/integration/utils/auth-server.ts.
 *
 * Only one runs at a time: when a mock already answers on the port, this says so
 * and exits 0, and everything uses the running one.
 *
 * 44555 unless AUTH_SERVER_PORT is set. Only the second Playwright stack sets it:
 * it moves this server alone, and both workers' development config still expects
 * 44555, so leave it unset for `pnpm dev`.
 */
const PORT = Number(process.env.AUTH_SERVER_PORT || 44555);

/**
 * The signing key, kept between starts so that restarting `pnpm dev` keeps
 * everyone signed in. Under node_modules/.cache, so never committed; delete it
 * to sign everyone out.
 */
const KEY_FILE = fileURLToPath(
  new URL("../node_modules/.cache/mock-auth/signing-key.pem", import.meta.url),
);

function loadSigningKey(): KeyObject {
  try {
    return createPrivateKey(readFileSync(KEY_FILE, "utf8"));
  } catch {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    mkdirSync(dirname(KEY_FILE), { recursive: true });
    writeFileSync(KEY_FILE, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    return privateKey;
  }
}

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

  const audience = process.env.AUTH0_AUDIENCE || "https://toiletmap.org.uk";

  let authServer: Awaited<ReturnType<typeof startAuthServer>>;
  try {
    authServer = await startAuthServer({ audience, port: PORT, privateKey: loadSigningKey() });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    if (await isMockAuthRunning()) {
      console.log(`Mock Auth0 already running on http://127.0.0.1:${PORT}/: using that one.`);
      process.exit(0);
    }
    console.error(
      `Port ${PORT} is in use by something that is not the mock Auth0, so sign-in will not ` +
        `work. Find it with \`lsof -nP -iTCP:${PORT} -sTCP:LISTEN\`, stop it and restart.`,
    );
    process.exit(1);
  }

  console.log(`Mock Auth0 on ${authServer.issuer} (local development only)
  Site:   http://localhost:4321/auth/login
  Admin:  http://localhost:8787/admin
  Users:  "Continue as Test User" is an admin (access:admin); "Sign in as Test
          Contributor" has no permissions; or edit the form for anyone else.
  Token:  pnpm -s --filter toiletmap-server token:issue  (Test User, for curl)
Sessions survive restarts: the signing key is kept in
apps/toiletmap-server/node_modules/.cache/mock-auth/ (delete it to sign everyone out).`);

  process.on("SIGINT", async () => {
    await authServer.stop();
    process.exit(0);
  });

  await new Promise(() => {
    // Never resolves: keeps the server running until it is stopped.
  });
}

main().catch((error) => {
  console.error("Failed to start the mock Auth0:", error);
  process.exit(1);
});
