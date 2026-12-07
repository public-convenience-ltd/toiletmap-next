/**
 * Base URL handed to browser islands. Always "" so that every browser request
 * is relative (same-origin) and goes through the `/api/*` proxy
 * (src/server/proxy.ts).
 */
export const BROWSER_API_URL = "";
