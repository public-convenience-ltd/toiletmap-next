#!/usr/bin/env tsx
import { createPrivateKey, generateKeyPairSync, type KeyObject } from "node:crypto";
/**
 * `pnpm auth:server`: the mock Auth0 for local development and Playwright (every `dev`
 * script starts it). Its routes and login page are in test/integration/utils/auth-server.ts.
 * Only one runs at a time: when a mock already answers on the port, this says so and exits 0,
 * and everything uses the running one.
 */
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEV_AUDIENCE,
  DEV_PORT,
  DEV_URL,
  startAuthServer,
} from "../test/integration/utils/auth-server";

/**
 * The signing key, kept between starts so that restarting `pnpm dev` keeps everyone signed
 * in. Under node_modules/.cache, so never committed; delete it and restart to sign everyone out.
 */
const KEY_FILE = fileURLToPath(
  new URL("../node_modules/.cache/mock-auth/signing-key.pem", import.meta.url),
);
/** KEY_FILE as messages show it: relative, so no home directory in the output. */
const KEY_LABEL = "apps/toiletmap-server/node_modules/.cache/mock-auth/signing-key.pem";

/** The kept RSA key, or `null` when there is none or it cannot be used. */
function keptKey(): KeyObject | null {
  try {
    const key = createPrivateKey(readFileSync(KEY_FILE, "utf8"));
    if (key.asymmetricKeyType !== "rsa") return null;
    chmodSync(KEY_FILE, 0o600);
    return key;
  } catch {
    return null;
  }
}

/** True when something on the port answers like the mock (a JWKS). */
async function isMockAuthRunning(): Promise<boolean> {
  try {
    const response = await fetch(`${DEV_URL}/.well-known/jwks.json`, {
      signal: AbortSignal.timeout(2000),
    });
    return response.ok && Array.isArray(((await response.json()) as { keys?: unknown }).keys);
  } catch {
    return false;
  }
}

async function main() {
  const kept = keptKey();
  const privateKey = kept ?? generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  try {
    await startAuthServer({ audience: DEV_AUDIENCE, port: DEV_PORT, privateKey });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    if (await isMockAuthRunning()) {
      console.log(`Mock Auth0 already running on ${DEV_URL}/: using that one.`);
      process.exit(0);
    }
    console.error(
      `Port ${DEV_PORT} is in use by something that is not the mock Auth0, so sign-in will not ` +
        `work. Find it with \`lsof -nP -iTCP:${DEV_PORT} -sTCP:LISTEN\`, stop it and restart.`,
    );
    process.exit(1);
  }

  // Only once listening, so a start that found the port taken never replaces the key the
  // running mock signs with.
  if (!kept) {
    try {
      mkdirSync(dirname(KEY_FILE), { recursive: true });
      writeFileSync(KEY_FILE, privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600 });
    } catch {
      console.warn(`Cannot write ${KEY_LABEL}; restarting will sign everyone out.`);
    }
  }

  console.log(`Mock Auth0 on ${DEV_URL}/ (local development only)
  Site:   http://localhost:4321/auth/login
  Admin:  http://localhost:8787/admin
  Users:  "Test User" is an admin (access:admin), "Test Contributor" has no
          permissions, and "Someone else" signs in any name and email.
  Token:  pnpm -s --filter toiletmap-server token:issue  (Test User, for curl)
Sessions survive restarts: the signing key is kept in
${KEY_LABEL} (delete it and restart to sign everyone out).`);

  process.on("SIGINT", () => process.exit(0));
}

main().catch((error) => {
  console.error("Failed to start the mock Auth0:", error);
  process.exit(1);
});
