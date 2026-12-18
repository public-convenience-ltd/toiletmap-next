import { execFile } from "node:child_process";
import { closeSync, openSync, readFileSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { CLIENT_URL, SERVER_PORT, SERVER_URL } from "./ports";

/**
 * The server's `contributor_access` setting (SETTINGS KV; docs/write-safety.md), for the specs
 * that depend on it. The suite runs in the default, `account`: people who are not signed in
 * get the sign-in prompt in place of the add, edit and report forms. A describe that needs one
 * value says so with `test.use({ contributorAccess: "anonymous" })` (or `"account"`), and the
 * fixture in fixtures.ts runs each of its tests under {@link withContributorAccess}.
 *
 * The value lives in the local server's KV store, which every worker shares, so a test that
 * needs one holds a lock across Playwright's worker processes for as long as it runs. Tests
 * that don't ask are unaffected by either value (they sign in to reach a form, or never open
 * one). The global setup and teardown delete the key, back to the default.
 */
export type ContributorAccess = "account" | "anonymous";

const SERVER_DIR = fileURLToPath(new URL("../../../toiletmap-server", import.meta.url));
const KEY = "contributor_access";
const run = promisify(execFile);

/** Puts (or with null deletes) the key in the local server's store, as the runbook does. */
export async function writeContributorAccess(value: ContributorAccess | null): Promise<void> {
  const args = ["exec", "wrangler", "kv", "key", value ? "put" : "delete"];
  args.push("--env", "development", "--binding", "SETTINGS", "--local", KEY);
  if (value) args.push(value);
  try {
    await run("pnpm", args, { cwd: SERVER_DIR });
  } catch (error) {
    // Deleting a key that is not there is not a failure.
    if (value) throw error;
  }
}

/** What a signed-out visitor sees now: from the server, then from the site (its own cache). */
async function current(): Promise<{ server: string | null; site: ContributorAccess | null }> {
  const res = await fetch(`${SERVER_URL}/api/loos/write-access`).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { reason?: string } | null;
  const page = await fetch(`${CLIENT_URL}/loos/add`)
    .then((r) => r.text())
    .catch(() => "");
  const site = page.includes("Want to contribute toilet data?")
    ? "account"
    : page.includes("Add a toilet")
      ? "anonymous"
      : null;
  return { server: body ? (body.reason ?? "anonymous") : null, site };
}

/**
 * Sets the value and waits until both the server (`CONTRIBUTOR_ACCESS_CACHE_MS`) and the site
 * (`SIGNED_OUT_ANSWER_CACHE_MS`) answer with it: up to about 20 seconds after a change.
 */
async function setContributorAccess(value: ContributorAccess, timeoutMs = 60_000): Promise<void> {
  const want = { server: value === "account" ? "sign_in_required" : "anonymous", site: value };
  let now = await current();
  if (now.server === want.server && now.site === want.site) return;
  await writeContributorAccess(value);
  const deadline = Date.now() + timeoutMs;
  while (now.server !== want.server || now.site !== want.site) {
    if (Date.now() > deadline) {
      throw new Error(
        `contributor_access did not become ${value} in ${timeoutMs} ms (server ${now.server}, site ${now.site})`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
    now = await current();
  }
}

/** One lock per server port, so two stacks side by side (README) don't wait on each other. */
const LOCK = join(tmpdir(), `toiletmap-e2e-contributor-access-${SERVER_PORT}.lock`);

const holderAlive = (): boolean => {
  try {
    const pid = Number(readFileSync(LOCK, "utf8"));
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function acquireLock(timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(LOCK, "wx");
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return;
    } catch {
      // Held: wait, unless its holder has gone (an aborted run).
      if (!holderAlive()) rmSync(LOCK, { force: true });
      else if (Date.now() > deadline) throw new Error(`Waited ${timeoutMs} ms for ${LOCK}`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
}

/** Runs `body` with `contributor_access` set to `value`, and no other test changing it. */
export async function withContributorAccess(
  value: ContributorAccess,
  body: () => Promise<void>,
  lockTimeoutMs: number,
): Promise<void> {
  await acquireLock(lockTimeoutMs);
  try {
    await setContributorAccess(value);
    await body();
  } finally {
    rmSync(LOCK, { force: true });
  }
}
