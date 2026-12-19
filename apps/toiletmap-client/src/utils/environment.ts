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

/**
 * Whether this is a branch preview (`preview`, as deploy-preview.yml deploys every pushed
 * branch): the one non-production environment people other than developers are sent links
 * to. The header says so there (src/components/SiteChrome/EnvironmentNotice.astro).
 */
export function isPreviewEnvironment(environment: string | null | undefined): boolean {
  return (environment ?? "").trim().toLowerCase() === "preview";
}
