// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { builtWorker, hasBuild } from "./test/builtWorker.testutil";
import { env as workerEnv } from "./test/cloudflare-workers.stub";
import { API_BASE_URL } from "./utils/developerApi";

/**
 * The header's "Test version" notice against the built worker: only a branch preview
 * (ENVIRONMENT=preview) shows it. Needs dist/ from `astro build`, like render.test.ts:
 * skipped without it locally, failing in CI (src/test/builtWorker.testutil.ts).
 */
const built = hasBuild({ routes: ["/"] });

const NOTICE = "environment-notice";
const ctx = { waitUntil: () => undefined };

const OWN_SERVER = "https://toiletmap-server.example.dev";
const STAYS_HERE = "Changes you make here will not affect the live map.";

async function html(
  path: string,
  environment: string | undefined,
  apiUrl = OWN_SERVER,
): Promise<string> {
  const bindings = {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    PUBLIC_API_URL: apiUrl,
    ENVIRONMENT: environment,
  };
  Object.assign(workerEnv, bindings);
  const response = await (await builtWorker()).fetch(
    new Request(`http://localhost:4321${path}`),
    bindings,
    ctx,
  );
  return response.text();
}

afterEach(() => {
  Object.assign(workerEnv, { ENVIRONMENT: undefined });
});

describe("the test-version notice in the built worker (needs dist/)", () => {
  it.skipIf(!built)("ENVIRONMENT=preview: the page says it is a test version", async () => {
    const page = await html("/", "preview");
    expect(page).toContain(NOTICE);
    expect(page).toContain("This is not the live Toilet Map.");
    expect(page).toContain(STAYS_HERE);
    // Directly under the header, before the page's <main>.
    expect(page.indexOf(NOTICE)).toBeGreaterThan(page.indexOf("<header"));
    expect(page.indexOf(`class="${NOTICE}`)).toBeLessThan(page.indexOf("<main"));
  });

  it.skipIf(!built)(
    "a preview using production's API does not say changes stay off the live map",
    async () => {
      const page = await html("/", "preview", API_BASE_URL);
      expect(page).toContain("This is not the live Toilet Map.");
      expect(page).not.toContain(STAYS_HERE);
    },
  );

  it.skipIf(!built).each(["production", undefined, "development", "local", "staging"])(
    "ENVIRONMENT=%s: no notice",
    async (environment) => {
      const page = await html("/", environment);
      expect(page).not.toContain(`class="${NOTICE}`);
      expect(page).not.toContain("This is not the live Toilet Map.");
    },
  );
});
