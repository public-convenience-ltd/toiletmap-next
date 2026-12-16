/**
 * Server-side loading of one toilet for its pages (/loos/:id, /edit, /remove, /feedback). The
 * fetch goes straight upstream (service binding or PUBLIC_API_URL, see fetchApi), not through
 * the browser's /api proxy, to the same `GET /api/loos/:id` the details panel uses.
 *
 * Worker only: it parses with Zod, which must never reach the browser (src/apiContract.test.ts).
 */
import { LooResponseSchema } from "@toiletmap/api-contract";
import type { z } from "zod";
import type { LooDetail } from "../api/loos";
import { isPlausibleLooId } from "../utils/looPage";
import { type ApiEnv, fetchApi } from "./proxy";

type LooField = Exclude<keyof LooDetail, "id">;

export type LooLoad =
  /** `degraded`: fields off the contract, read as unknown (none when it matched). */
  | { kind: "found"; loo: LooDetail; degraded: readonly LooField[] }
  /** No such toilet, or an id the API rejects (400): the page answers 404. */
  | { kind: "not-found" }
  /** The API failed or could not be reached: the page decides how to degrade. */
  | { kind: "unavailable"; status: number | null };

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
  /**
   * Fields the page builds on, so cannot take as unknown when they are off the contract:
   * then the load is `unavailable`. "all" for every field. Default: none.
   */
  exact?: "all" | readonly LooField[];
}

/**
 * The edit form is a baseline the user edits: an unknown value it shows blank would be
 * overwritten, and an unknown `updatedAt` skips the server's stale-edit check.
 */
export const EDIT_PAGE_EXACT = "all";
/** The report page sends `updatedAt` as its base, and offers report or restore by `active`. */
export const REPORT_PAGE_EXACT = ["updatedAt", "active"] as const satisfies readonly LooField[];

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

const isLooField = (key: PropertyKey): key is LooField => Object.hasOwn(fields, key);

/**
 * Reads a `GET /api/loos/:id` body, or null when it has no string `id`. Fields the
 * contract does not match are read as unknown, listed in `degraded`, and logged by
 * name and issue code (never their values).
 */
function readLoo(
  body: unknown,
  id: string,
  purpose: string,
): { loo: LooDetail; degraded: LooField[] } | null {
  const exact = LooResponseSchema.safeParse(body);
  if (exact.success) return { loo: exact.data, degraded: [] };
  const page = PageLooSchema.safeParse(body);
  if (!page.success) return null;
  const issues = exact.error.issues.map((issue) => ({ field: issue.path[0], code: issue.code }));
  const degraded = [...new Set(issues.map((issue) => issue.field).filter(isLooField))];
  const described = [...new Set(issues.map((issue) => `${String(issue.field)} (${issue.code})`))];
  console.warn(`Loo ${id} for ${purpose}: read as unknown: ${described.join(", ")}`);
  return { loo: page.data, degraded };
}

class LooLoadTimeout extends Error {
  override name = "TimeoutError";
}

/** `promise`, or a LooLoadTimeout once `signal` aborts (mocked fetches may ignore signals). */
export function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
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
  exact = [],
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
    const read = readLoo(await untilAborted(res.json(), signal), id, purpose);
    if (!read) {
      console.error(`Failed to load loo ${id} for ${purpose}: unexpected body`);
      return { kind: "unavailable", status: res.status };
    }
    const needed = read.degraded.filter((field) => exact === "all" || exact.includes(field));
    if (needed.length > 0) {
      console.error(`Failed to load loo ${id} for ${purpose}: needs ${needed.join(", ")}`);
      return { kind: "unavailable", status: res.status };
    }
    return { kind: "found", loo: read.loo, degraded: read.degraded };
  } catch (error) {
    if (signal?.aborted) {
      console.error(`Failed to load loo ${id} for ${purpose}: timed out after ${timeoutMs} ms`);
    } else {
      console.error(`Failed to load loo ${id} for ${purpose}:`, error);
    }
    return { kind: "unavailable", status: null };
  }
}
