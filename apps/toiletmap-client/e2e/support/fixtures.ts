import { test as base, expect, type Page } from "@playwright/test";
import {
  type ApiLoo,
  CONTRIBUTOR,
  createLooViaApi,
  e2eName,
  issueAccessToken,
  type LooInput,
  randomFixtureLocation,
} from "./api";
import { type ContributorAccess, withContributorAccess } from "./contributorAccess";
import { deleteLoos, deletePendingChanges } from "./db";
import { CLIENT_URL } from "./env";
import { blockRemoteHosts } from "./network";
import { injectedSessionState, type StorageState } from "./session";

/** Creates toilets for one test and deletes them (plus pending changes) afterwards. */
interface LooFactory {
  /** Creates a toilet via the API as the mock "Test User". Name and location are randomised. */
  create(input?: Partial<LooInput>, label?: string): Promise<ApiLoo>;
  /** Registers a toilet created some other way (e.g. through the UI) for clean-up. */
  track(id: string): void;
  /** Registers a pending_change row for clean-up. */
  trackPendingChange(id: string): void;
}

type TestFixtures = {
  loos: LooFactory;
  /**
   * The `contributor_access` a describe needs (`test.use({ contributorAccess: "anonymous" })`),
   * or null for tests that work under either (support/contributorAccess.ts).
   */
  contributorAccess: ContributorAccess | null;
  /** Holds `contributorAccess` for the whole test, when it is set. */
  contributorAccessHeld: undefined;
};

type WorkerFixtures = {
  /** Bearer token for direct API calls (mock Auth0 "Test User"). */
  apiToken: string;
  /** Cookies of a browser session that went through the real /auth/login flow. */
  authState: StorageState;
};

/**
 * Signs in through the client's real flow: /auth/login → mock Auth0 login page
 * → "Continue as Test User" → /auth/callback (sets access_token, id_token, the
 * signed_in flag and, as Test User is an admin, the admin_link flag) → /.
 */
async function signInThroughMockAuth(page: Page): Promise<void> {
  await page.goto("/auth/login");
  await page.getByRole("button", { name: /^Continue as / }).click();
  await page.waitForURL(`${CLIENT_URL}/`);
  const names = (await page.context().cookies(CLIENT_URL)).map((c) => c.name);
  expect(names, "callback should set the session cookies").toEqual(
    expect.arrayContaining(["access_token", "id_token", "signed_in", "admin_link"]),
  );
}

/** How long a test that needs a `contributor_access` may wait for the others that need one. */
const CONTRIBUTOR_ACCESS_WAIT_MS = 300_000;

export const test = base.extend<TestFixtures, WorkerFixtures>({
  contributorAccess: [null, { option: true }],

  contributorAccessHeld: [
    async ({ contributorAccess }, use, testInfo) => {
      if (!contributorAccess) {
        await use(undefined);
        return;
      }
      // Waiting for the lock, and up to ~20 s for a changed value to reach the site.
      testInfo.setTimeout(testInfo.timeout + CONTRIBUTOR_ACCESS_WAIT_MS + 60_000);
      await withContributorAccess(
        contributorAccess,
        () => use(undefined),
        CONTRIBUTOR_ACCESS_WAIT_MS,
      );
    },
    { auto: true },
  ],

  context: async ({ context }, use) => {
    await blockRemoteHosts(context);
    await use(context);
  },

  apiToken: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures must destructure
    async ({}, use) => {
      await use(await issueAccessToken());
    },
    { scope: "worker" },
  ],

  authState: [
    async ({ browser, browserName }, use) => {
      if (browserName === "webkit") {
        // WebKit does not store `Secure` cookies on http://localhost, so the
        // real flow cannot complete there (auth_state is dropped and the
        // callback answers 400). Inject equivalent cookies instead.
        await use(await injectedSessionState());
        return;
      }
      const context = await browser.newContext({ baseURL: CLIENT_URL });
      await blockRemoteHosts(context);
      const page = await context.newPage();
      await signInThroughMockAuth(page);
      const state = await context.storageState();
      await context.close();
      await use(state);
    },
    { scope: "worker" },
  ],

  loos: async ({ apiToken }, use) => {
    const looIds = new Set<string>();
    const pendingIds = new Set<string>();
    await use({
      async create(input = {}, label = "fixture") {
        const loo = await createLooViaApi(apiToken, {
          ...input,
          name: input.name ?? e2eName(label),
          location: input.location ?? randomFixtureLocation(),
        });
        looIds.add(loo.id);
        return loo;
      },
      track: (id) => looIds.add(id),
      trackPendingChange: (id) => pendingIds.add(id),
    });
    await deletePendingChanges([...pendingIds]);
    await deleteLoos([...looIds]);
  },
});

type AuthedTestFixtures = {
  /**
   * A page in a second, separate signed-in browser context (another person
   * editing at the same time). The context is closed after the test, also
   * when it fails.
   */
  secondEditor: Page;
};

/** Like `test`, but every page/context starts signed in. */
export const authedTest = test.extend<AuthedTestFixtures>({
  storageState: async ({ authState }, use) => {
    await use(authState);
  },

  secondEditor: async ({ browser, authState }, use) => {
    const context = await browser.newContext({ baseURL: CLIENT_URL, storageState: authState });
    try {
      await blockRemoteHosts(context);
      await use(await context.newPage());
    } finally {
      await context.close();
    }
  },
});

type ContributorWorkerFixtures = {
  /** Cookies of a signed-in contributor with no Auth0 permissions. */
  contributorState: StorageState;
};

/**
 * Like `test`, but every page starts signed in as CONTRIBUTOR: a signed-in user with no
 * permissions, whose edits, reports and restores still go live straight away.
 */
export const contributorTest = test.extend<object, ContributorWorkerFixtures>({
  contributorState: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright fixtures must destructure
    async ({}, use) => {
      await use(await injectedSessionState(CONTRIBUTOR));
    },
    { scope: "worker" },
  ],
  storageState: async ({ contributorState }, use) => {
    await use(contributorState);
  },
});

export { expect };
