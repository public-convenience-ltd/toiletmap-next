import { defineConfig } from "vitest/config";

// Two projects:
// - unit (test/unit): no database, Docker or mock Auth0; files run in parallel.
//   test/unit/setup.ts makes a real `fetch` fail the test (test/network-guard.ts).
//   `pnpm test:unit`.
// - integration (test/integration, test/admin): needs a migrated database (local
//   Supabase on :54322, or CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_TEST_HYPERDRIVE).
//   test/integration/setup.ts starts the mock Auth0 and checks the database
//   before any test, and lets `fetch` reach only the mock Auth0.
//   One file at a time: tests share the database.
//   `pnpm test:integration`.
// `pnpm test` runs both: unit first, then integration.
export default defineConfig({
  assetsInclude: ["**/*.wasm", "**/*.wasm?*"],
  test: {
    globals: true,
    environment: "node",
    env: {
      NODE_ENV: "test",
    },
    exclude: ["dist/**", "node_modules/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["test/unit/**/*.spec.ts", "test/unit/**/*.test.ts"],
          setupFiles: ["./test/unit/setup.ts"],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: [
            "test/integration/**/*.spec.ts",
            "test/integration/**/*.test.ts",
            "test/admin/**/*.spec.ts",
            "test/admin/**/*.test.ts",
          ],
          setupFiles: ["./test/integration/setup.ts"],
          maxWorkers: 1,
          sequence: { concurrent: false, groupOrder: 1 },
        },
      },
    ],
  },
});
