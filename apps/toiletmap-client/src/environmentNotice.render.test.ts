// @vitest-environment node
import { afterEach, describe, expect, it } from "vitest";
import { builtWorker, hasBuild } from "./test/builtWorker.testutil";
import { env as workerEnv } from "./test/cloudflare-workers.stub";

/**
 * The header's "Test version" notice against the built worker: only a branch preview
 * (ENVIRONMENT=preview) shows it. Needs dist/ from `astro build`, like render.test.ts:
 * skipped without it locally, failing in CI (src/test/builtWorker.testutil.ts).
 */
const built = hasBuild({ routes: ["/"] });

const NOTICE = "environment-notice";
const ctx = { waitUntil: () => undefined };

async function html(path: string, environment: string | undefined): Promise<string> {
  const bindings = {
    ASSETS: { fetch: async () => new Response("Not found", { status: 404 }) },
    PUBLIC_API_URL: "https://toiletmap-server.example.dev",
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
    // Directly under the header, before the page's <main>.
    expect(page.indexOf(NOTICE)).toBeGreaterThan(page.indexOf("<header"));
    expect(page.indexOf(`class="${NOTICE}`)).toBeLessThan(page.indexOf("<main"));
  });

  it.skipIf(!built).each(["production", undefined, "development", "local", "staging"])(
    "ENVIRONMENT=%s: no notice",
    async (environment) => {
      const page = await html("/", environment);
      expect(page).not.toContain(`class="${NOTICE}`);
      expect(page).not.toContain("This is not the live Toilet Map.");
    },
  );
});
