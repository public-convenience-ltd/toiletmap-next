/**
 * Server-side loading of one toilet for its pages (/loos/:id, /edit, /remove). The fetch goes
 * straight upstream (service binding or PUBLIC_API_URL, see fetchApi), not through the
 * browser's /api proxy, to the same `GET /api/loos/:id` the details panel uses.
 *
 * Nothing in this module may be imported by browser islands: it parses with Zod.
 */
import { LooResponseSchema } from "@toiletmap/api-contract";
import type { z } from "zod";
import type { LooDetail } from "../api/loos";
import { type ApiEnv, fetchApi } from "../server/proxy";

export type LooLoad =
  | { kind: "found"; loo: LooDetail }
  /** No such toilet, or an id the API rejects (400): the page answers 404. */
  | { kind: "not-found" }
  /** The API failed or could not be reached: the page decides how to degrade. */
  | { kind: "unavailable"; status: number | null };

/**
 * Ids are 24 characters today; anything far outside what the API could accept (empty, very
 * long, or with characters that never appear in an id) is a 404 without a request.
 */
const PLAUSIBLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export function isPlausibleLooId(id: string | null | undefined): id is string {
  return typeof id === "string" && PLAUSIBLE_ID.test(id);
}

export interface LoadLooOptions {
  env: ApiEnv;
  /** The page's URL (picks the matching preview server, see getUpstreamApiUrl). */
  url: URL;
  id: string | null | undefined;
  /** The visitor's IP, forwarded so the API's rate limits see them, not the worker. */
  clientIp?: string | null;
  /** Used in log lines, e.g. "the details page". */
  purpose?: string;
  /**
   * Give up after this many milliseconds (the response and its body) and report the API as
   * unavailable. Unset: wait as long as the platform allows.
   */
  timeoutMs?: number;
}

const fields = LooResponseSchema.shape;

/**
 * How a page reads the toilet: the contract's schema, except that a field that is missing
 * or malformed (from an older or a newer server) reads as unknown instead of costing the
 * page. Only `id` is required. Unknown fields are dropped.
 */
const PageLooSchema = LooResponseSchema.extend({
  name: fields.name.catch(null),
  area: fields.area.catch([]),
  createdAt: fields.createdAt.catch(null),
  updatedAt: fields.updatedAt.catch(null),
  verifiedAt: fields.verifiedAt.catch(null),
  reports: fields.reports.catch([]),
  contributorsCount: fields.contributorsCount.catch(0),
  geohash: fields.geohash.catch(null),
  accessible: fields.accessible.catch(null),
  active: fields.active.catch(null),
  allGender: fields.allGender.catch(null),
  attended: fields.attended.catch(null),
  automatic: fields.automatic.catch(null),
  babyChange: fields.babyChange.catch(null),
  children: fields.children.catch(null),
  men: fields.men.catch(null),
  women: fields.women.catch(null),
  urinalOnly: fields.urinalOnly.catch(null),
  notes: fields.notes.catch(null),
  noPayment: fields.noPayment.catch(null),
  paymentDetails: fields.paymentDetails.catch(null),
  removalReason: fields.removalReason.catch(null),
  removalCategory: fields.removalCategory.catch(null),
  duplicateOf: fields.duplicateOf.catch(null),
  radar: fields.radar.catch(null),
  openingTimes: fields.openingTimes.catch(null),
  location: fields.location.catch(null),
} satisfies Record<Exclude<keyof typeof fields, "id">, z.ZodType>);

/**
 * Reads a `GET /api/loos/:id` body, or null when it has no string `id`. Fields the
 * contract does not match are logged by name and read as unknown.
 */
function readLoo(body: unknown, id: string, purpose: string): LooDetail | null {
  const exact = LooResponseSchema.safeParse(body);
  if (exact.success) return exact.data;
  const page = PageLooSchema.safeParse(body);
  if (!page.success) return null;
  // Field names and issue codes only, never values.
  const offContract = [
    ...new Set(exact.error.issues.map((i) => `${String(i.path[0])} (${i.code})`)),
  ];
  console.warn(`Loo ${id} for ${purpose}: read as unknown: ${offContract.join(", ")}`);
  return page.data;
}

/** How long the /loos/:id map page waits for the toilet before rendering without it. */
export const LOO_PAGE_TIMEOUT_MS = 2500;

class LooLoadTimeout extends Error {
  override name = "TimeoutError";
}

/** `promise`, or a LooLoadTimeout once `signal` aborts (mocked fetches may ignore signals). */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return promise;
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new LooLoadTimeout());
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

export async function loadLoo({
  env,
  url,
  id,
  clientIp,
  purpose = "a page",
  timeoutMs,
}: LoadLooOptions): Promise<LooLoad> {
  if (!isPlausibleLooId(id)) return { kind: "not-found" };
  const signal = timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined;
  try {
    const res = await untilAborted(
      fetchApi(env, url, `/api/loos/${encodeURIComponent(id)}`, {
        headers: {
          accept: "application/json",
          ...(clientIp ? { "cf-connecting-ip": clientIp, "x-forwarded-for": clientIp } : {}),
        },
        signal,
      }),
      signal,
    );
    if (res.status === 404 || res.status === 400) return { kind: "not-found" };
    if (!res.ok) {
      console.error(`Failed to load loo ${id} for ${purpose}: HTTP ${res.status}`);
      return { kind: "unavailable", status: res.status };
    }
    const loo = readLoo(await untilAborted(res.json(), signal), id, purpose);
    if (!loo) {
      console.error(`Failed to load loo ${id} for ${purpose}: unexpected body`);
      return { kind: "unavailable", status: res.status };
    }
    return { kind: "found", loo };
  } catch (error) {
    if (signal?.aborted) {
      console.error(`Failed to load loo ${id} for ${purpose}: timed out after ${timeoutMs} ms`);
    } else {
      console.error(`Failed to load loo ${id} for ${purpose}:`, error);
    }
    return { kind: "unavailable", status: null };
  }
}

/**
 * A body-less 404 for a page to return from its frontmatter: Astro then renders the site's
 * own 404 page (src/pages/404.astro) with that status.
 */
export const notFoundResponse = (): Response =>
  new Response(null, { status: 404, statusText: "Not Found" });
