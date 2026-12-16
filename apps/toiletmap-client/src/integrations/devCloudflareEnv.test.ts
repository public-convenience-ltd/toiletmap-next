import { describe, expect, it } from "vitest";
import { devCloudflareEnv } from "./devCloudflareEnv";

const astro = (...args: string[]) => [
  "/usr/bin/node",
  "/repo/node_modules/astro/astro.js",
  ...args,
];

describe("devCloudflareEnv", () => {
  it("picks env.development for astro dev, however it was started", () => {
    expect(devCloudflareEnv(astro("dev"), {})).toBe("development");
    expect(devCloudflareEnv(astro("dev", "--port", "4321"), {})).toBe("development");
    expect(devCloudflareEnv(astro("--verbose", "dev"), {})).toBe("development");
  });

  it("leaves builds and other commands on the top-level config", () => {
    expect(devCloudflareEnv(astro("build"), {})).toBeUndefined();
    expect(devCloudflareEnv(astro("check"), {})).toBeUndefined();
    expect(devCloudflareEnv(astro("preview"), {})).toBeUndefined();
    expect(
      devCloudflareEnv(["/usr/bin/node", "/repo/node_modules/vitest/vitest.mjs", "run"], {}),
    ).toBeUndefined();
  });

  it("never overrides a chosen environment or Playwright's own config", () => {
    expect(devCloudflareEnv(astro("dev"), { CLOUDFLARE_ENV: "production" })).toBeUndefined();
    expect(
      devCloudflareEnv(astro("dev"), {
        CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH: "e2e/wrangler.e2e.jsonc",
      }),
    ).toBeUndefined();
  });
});
