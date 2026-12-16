/**
 * The Wrangler environment `astro dev` should use when nothing chose one: "development"
 * (env.development in wrangler.jsonc: the local server and the mock Auth0), so no way of
 * starting the dev server reaches the production API or Auth0. `undefined` (leave it alone)
 * for every other command (`astro build` keeps the top-level config), when CLOUDFLARE_ENV is
 * already set, and when CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH names another config
 * (Playwright's e2e/wrangler.e2e.jsonc, which has no environments).
 */
export function devCloudflareEnv(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string | undefined {
  if (env.CLOUDFLARE_ENV || env.CLOUDFLARE_VITE_WRANGLER_CONFIG_PATH) return undefined;
  // argv: node, the astro binary, then the command and its flags.
  const command = argv.slice(2).find((arg) => !arg.startsWith("-"));
  return command === "dev" ? "development" : undefined;
}
