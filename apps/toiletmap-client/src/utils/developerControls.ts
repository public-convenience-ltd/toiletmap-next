/**
 * The one gate for everything that is only for developers: the map's "Developer tools" button
 * and panel (src/components/DeveloperTools), its Shift+D shortcut, the page data they get
 * (developerInfo) and developer-only pages such as /dev/components (developerPageResponse).
 *
 * Shown in local development builds, and on deployed `development`, `preview` and `local`
 * environments (the worker's ENVIRONMENT var, passed in by the page). Production, and
 * anything unknown, gets none of it: no button, no shortcut, no panel code fetched, and a 404
 * for /dev/*.
 */
export function showDeveloperControls(
  environment: string | null | undefined,
  isDevBuild: boolean,
): boolean {
  if (isDevBuild) return true;
  const env = (environment ?? "").trim().toLowerCase();
  return env === "development" || env === "preview" || env === "local";
}

/**
 * For pages that only exist for developers (e.g. /dev/components): `null` where the developer
 * controls show, otherwise a body-less 404 that the page returns from its frontmatter, so
 * Astro serves the site's 404 instead.
 */
export function developerPageResponse(
  environment: string | null | undefined,
  isDevBuild: boolean,
): Response | null {
  if (showDeveloperControls(environment, isDevBuild)) return null;
  return new Response(null, { status: 404, statusText: "Not Found" });
}

/**
 * What the server-rendered page knows that the developer tools show. Never tokens, emails or
 * anything else about the person: only whether they are signed in.
 */
export interface DeveloperInfo {
  /** The worker's ENVIRONMENT var, or "" when it isn't set. */
  environment: string;
  /** toiletmap-server's base URL: where /api/docs and /admin are. */
  serverUrl: string;
  /** The signed-in flag cookie is set (see src/utils/session.ts). */
  signedIn: boolean;
}

/**
 * The developer tools' page data, or null wherever they don't show, so a production page
 * never carries it.
 */
export function developerInfo(options: {
  environment: string | null | undefined;
  isDevBuild: boolean;
  serverUrl: string;
  signedIn: boolean;
}): DeveloperInfo | null {
  if (!showDeveloperControls(options.environment, options.isDevBuild)) return null;
  return {
    environment: (options.environment ?? "").trim(),
    serverUrl: options.serverUrl,
    signedIn: options.signedIn,
  };
}
