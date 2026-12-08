import { fileURLToPath } from "node:url";
import { getViteConfig } from "astro/config";
import { configDefaults, defineConfig } from "vitest/config";

/** Astro component tests (Astro's container API), which need Astro's Vite plugins. */
const ASTRO_TESTS = "src/**/*.astro.test.ts";
/** The built worker (dist/, imported by render.test.ts) and BaseLayout.astro import this. */
const cloudflareWorkers = fileURLToPath(
  new URL("./src/test/cloudflare-workers.stub.ts", import.meta.url),
);

export default defineConfig({
  oxc: {
    jsx: {
      runtime: "automatic",
      importSource: "preact",
    },
  },
  resolve: { alias: { "cloudflare:workers": cloudflareWorkers } },
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "happy-dom",
          // Unit and component tests only. Playwright specs live in e2e/ and run separately.
          include: ["src/**/*.test.{ts,tsx}"],
          exclude: [...configDefaults.exclude, ASTRO_TESTS],
          setupFiles: ["./src/test/setup.ts"],
          css: false,
        },
      },
      // Astro's own config only (no astro.config.ts): no adapter or build integrations.
      getViteConfig(
        {
          resolve: { alias: { "cloudflare:workers": cloudflareWorkers } },
          test: { name: "astro", environment: "node", include: [ASTRO_TESTS] },
        },
        {
          configFile: false,
          root: fileURLToPath(new URL(".", import.meta.url)),
          site: "https://www.toiletmap.org.uk",
        },
      ),
    ],
  },
});
