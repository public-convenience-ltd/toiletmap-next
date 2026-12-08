/**
 * Whether the worker's ENVIRONMENT var names a non-production deployment: `development`,
 * `preview` or `local` (any case, surrounding space ignored). Anything else, including an
 * unset var, counts as production. Decides both the developer controls
 * (src/utils/developerControls.ts) and whether search engines may index the site
 * (isIndexableEnvironment in src/utils/seo.ts).
 */
export function isNonProductionEnvironment(environment: string | null | undefined): boolean {
  const env = (environment ?? "").trim().toLowerCase();
  return env === "development" || env === "preview" || env === "local";
}
