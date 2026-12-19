import { API_BASE_URL } from "./developerApi";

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

/**
 * Whether a preview's writes are known not to reach the live map: its API is neither
 * production's service binding nor production's address (API_BASE_URL). Preview servers use
 * the staging database (docs/architecture.md, "Database connection"); a client preview
 * deployed by hand without its own server falls back to production's API, and then this is
 * false. An address that cannot be read counts as production.
 */
export function previewChangesStayOffLiveMap(options: {
  /** The upstream API's base URL (getUpstreamApiUrl in src/server/proxy.ts). */
  apiUrl: string;
  /** The worker has the `API` service binding, which only production does. */
  hasApiBinding: boolean;
}): boolean {
  if (options.hasApiBinding) return false;
  try {
    return new URL(options.apiUrl).origin !== new URL(API_BASE_URL).origin;
  } catch {
    return false;
  }
}
