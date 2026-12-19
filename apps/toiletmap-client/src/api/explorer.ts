/**
 * The explorer page (/explorer): its query (the filters in the page's URL), and its two
 * calls to toiletmap-server, `GET /api/loos/search` (the toilet list) and
 * `GET /api/loos/statistics` (the overview and the area table). Pure and browser-safe:
 * the page uses it on the server for the first render, and the islands in the browser.
 *
 * Everything the API returns goes through an allowlist ({@link toExplorerLoo},
 * {@link parseStatistics}) before it is shown or passed to an island, so only public
 * fields ever reach the page: no contributors, removal reasons or pending changes.
 */
import {
  type LooSearchSort,
  MAX_SEARCH_OFFSET,
  SEARCH_TEXT_MAX_LENGTH,
} from "@toiletmap/api-contract/limits";
import type { IconName } from "toiletmap-design-system";
import { isRecord } from "../lib/guards";
import { FEATURE_ICONS, FEATURE_LABELS } from "./looFeatures";

export const EXPLORER_PATH = "/explorer";

/** Toilets per page of the list. */
export const EXPLORER_PAGE_SIZE = 25;

/** The last page the search API serves at {@link EXPLORER_PAGE_SIZE} (it refuses a larger offset). */
export const EXPLORER_MAX_PAGE = Math.floor(MAX_SEARCH_OFFSET / EXPLORER_PAGE_SIZE) + 1;

export const EXPLORER_STATUSES = ["active", "removed", "all"] as const;
export type ExplorerStatus = (typeof EXPLORER_STATUSES)[number];

export const STATUS_LABELS: Record<ExplorerStatus, string> = {
  active: "On the map",
  removed: "Removed",
  all: "All",
};

/**
 * List orders, each one of the search API's `sort` values. The `checked` keys are the URL's
 * `sort` values from before "Checked" became "Verified": kept so old links still work.
 */
export const EXPLORER_SORTS = {
  updated: { label: "Recently updated", api: "updated-desc" },
  checked: { label: "Recently verified", api: "verified-desc" },
  added: { label: "Recently added", api: "created-desc" },
  // The oldest first, for spotting details that may be out of date. Toilets never
  // verified come last (the API sorts missing dates last).
  "updated-oldest": { label: "Updated longest ago", api: "updated-asc" },
  "checked-oldest": { label: "Verified longest ago", api: "verified-asc" },
  name: { label: "Name (A to Z)", api: "name-asc" },
} as const satisfies Record<string, { label: string; api: LooSearchSort }>;
export type ExplorerSort = keyof typeof EXPLORER_SORTS;
const isSort = (value: string | null): value is ExplorerSort =>
  value !== null && Object.hasOwn(EXPLORER_SORTS, value);

/** The features a list can be narrowed to: each a `true` filter on the search API. */
export const EXPLORER_FEATURES = [
  {
    key: "accessible",
    label: FEATURE_LABELS.accessible,
    icon: FEATURE_ICONS.accessible,
    api: "accessible",
  },
  { key: "free", label: FEATURE_LABELS.noPayment, icon: FEATURE_ICONS.noPayment, api: "noPayment" },
  {
    key: "baby-change",
    label: FEATURE_LABELS.babyChange,
    icon: FEATURE_ICONS.babyChange,
    api: "babyChange",
  },
  { key: "radar", label: FEATURE_LABELS.radar, icon: FEATURE_ICONS.radar, api: "radar" },
  {
    key: "all-gender",
    label: FEATURE_LABELS.allGender,
    icon: FEATURE_ICONS.allGender,
    api: "allGender",
  },
] as const satisfies ReadonlyArray<{ key: string; label: string; icon: IconName; api: string }>;
export type ExplorerFeature = (typeof EXPLORER_FEATURES)[number]["key"];
const FEATURE_KEYS = new Set<string>(EXPLORER_FEATURES.map((feature) => feature.key));

export interface ExplorerQuery {
  /** Words to find in a toilet's name or notes (or its id). */
  q: string;
  /** One area, by its exact name. */
  area: string;
  status: ExplorerStatus;
  /** Features every listed toilet must have, in {@link EXPLORER_FEATURES} order. */
  features: ExplorerFeature[];
  sort: ExplorerSort;
  /** 1-based. */
  page: number;
}

export const DEFAULT_EXPLORER_QUERY: ExplorerQuery = {
  q: "",
  area: "",
  status: "active",
  features: [],
  sort: "updated",
  page: 1,
};

/**
 * Trimmed, spaces collapsed, and cut to the API's limit. The cut counts UTF-16 code units
 * (as the input's `maxLength` does), so it never keeps more than the API allows: the API's
 * `max` counts code points, and a string has at least as many code units as code points. A
 * cut never splits an emoji in half.
 */
export const cleanText = (value: string | null | undefined): string => {
  const cut = (value ?? "").trim().replace(/\s+/g, " ").slice(0, SEARCH_TEXT_MAX_LENGTH);
  return (/[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut).trim();
};

/**
 * The query in a page URL. Anything unknown or out of range falls back to the default,
 * so a hand-edited or stale link still shows a list.
 */
export function parseExplorerQuery(params: URLSearchParams): ExplorerQuery {
  const status = params.get("status");
  const sort = params.get("sort");
  const page = Number(params.get("page"));
  const wanted = new Set(params.getAll("feature").filter((key) => FEATURE_KEYS.has(key)));
  return {
    q: cleanText(params.get("q")),
    area: cleanText(params.get("area")),
    status: EXPLORER_STATUSES.includes(status as ExplorerStatus)
      ? (status as ExplorerStatus)
      : "active",
    features: EXPLORER_FEATURES.map((feature) => feature.key).filter((key) => wanted.has(key)),
    sort: isSort(sort) ? sort : "updated",
    page: Number.isInteger(page) && page >= 1 && page <= EXPLORER_MAX_PAGE ? page : 1,
  };
}

/** The page URL's parameters for a query: defaults left out, so the plain page is `/explorer`. */
export function explorerSearchParams(query: ExplorerQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  if (query.area) params.set("area", query.area);
  if (query.status !== "active") params.set("status", query.status);
  for (const feature of query.features) params.append("feature", feature);
  if (query.sort !== "updated") params.set("sort", query.sort);
  if (query.page > 1) params.set("page", String(query.page));
  return params;
}

/** `/explorer?…` for a query (and an optional fragment such as `#toilets`). */
export function explorerHref(query: ExplorerQuery, hash = ""): string {
  const search = explorerSearchParams(query).toString();
  return `${EXPLORER_PATH}${search ? `?${search}` : ""}${hash}`;
}

/** Whether a query narrows the list at all (anything but the order and the page). */
export const isFiltered = (query: ExplorerQuery): boolean =>
  !!query.q || !!query.area || query.status !== "active" || query.features.length > 0;

/** `/api/loos/search?…` for a query. */
export function searchApiPath(query: ExplorerQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set("search", query.q);
  if (query.area) params.set("area", query.area);
  if (query.status !== "all") params.set("active", query.status === "active" ? "true" : "false");
  for (const feature of EXPLORER_FEATURES) {
    if (query.features.includes(feature.key)) params.set(feature.api, "true");
  }
  params.set("sort", EXPLORER_SORTS[query.sort].api);
  params.set("limit", String(EXPLORER_PAGE_SIZE));
  params.set("page", String(query.page));
  return `/api/loos/search?${params}`;
}

export const STATISTICS_API_PATH = "/api/loos/statistics";

// ---------------------------------------------------------------------------
// Responses, through allowlists
// ---------------------------------------------------------------------------

/** One toilet in the list: only what the list shows. */
export interface ExplorerLoo {
  id: string;
  name: string | null;
  areaName: string | null;
  active: boolean;
  accessible: boolean;
  noPayment: boolean;
  babyChange: boolean;
  radar: boolean;
  allGender: boolean;
  updatedAt: string | null;
  verifiedAt: string | null;
}

export interface ExplorerResults {
  loos: ExplorerLoo[];
  total: number;
  page: number;
}

const stringOrNull = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;

/** A search result, cut down to the fields the list shows. Null for anything unusable. */
export function toExplorerLoo(raw: unknown): ExplorerLoo | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || !raw.id) return null;
  const area = Array.isArray(raw.area) && isRecord(raw.area[0]) ? raw.area[0] : null;
  return {
    id: raw.id,
    name: stringOrNull(raw.name),
    areaName: stringOrNull(area?.name),
    active: raw.active === true,
    accessible: raw.accessible === true,
    noPayment: raw.noPayment === true,
    babyChange: raw.babyChange === true,
    radar: raw.radar === true,
    allGender: raw.allGender === true,
    updatedAt: stringOrNull(raw.updatedAt),
    verifiedAt: stringOrNull(raw.verifiedAt),
  };
}

/** The search API's body, or null when it isn't one. */
export function parseSearchResponse(body: unknown): ExplorerResults | null {
  if (!isRecord(body) || !Array.isArray(body.data)) return null;
  return {
    loos: body.data.map(toExplorerLoo).filter((loo): loo is ExplorerLoo => loo !== null),
    total: count(body.total),
    page: count(body.page) || 1,
  };
}

/** Counts for a group of toilets; the features count active toilets only. */
export interface ExplorerCounts {
  active: number;
  removed: number;
  accessible: number;
  noPayment: number;
  babyChange: number;
  radar: number;
  allGender: number;
  verifiedRecently: number;
}

/** The features the area table shows. */
const AREA_FEATURES = ["accessible", "noPayment", "babyChange"] as const satisfies ReadonlyArray<
  keyof ExplorerCounts
>;
export type AreaFeature = (typeof AREA_FEATURES)[number];

export interface ExplorerArea extends ExplorerCounts {
  name: string;
  /**
   * For each of the table's features, the area's toilets with an answer (yes + no); yes is
   * the feature's count. Only these numbers reach the page's island, to keep it small. Null
   * when the response has no per-area answers (one from before the API added them).
   */
  answered: Record<AreaFeature, number> | null;
}

/** One feature's active toilets by answer: `yes + no + unknown` is every active toilet. */
export interface ExplorerAnswers {
  yes: number;
  no: number;
  unknown: number;
}

/** The features the API splits by answer (its `featureAnswers`). */
export const ANSWER_FEATURES = [
  "accessible",
  "noPayment",
  "babyChange",
  "radar",
  "allGender",
] as const satisfies ReadonlyArray<keyof ExplorerCounts>;
type AnswerFeature = (typeof ANSWER_FEATURES)[number];
type ExplorerFeatureAnswers = Record<AnswerFeature, ExplorerAnswers>;

export interface ExplorerStatistics {
  generatedAt: string | null;
  verifiedWindowDays: number;
  totals: ExplorerCounts;
  /**
   * Each feature's yes, no and unknown counts. Null when the response has none (one from
   * before the API added them, still in a cache): the overview then shows shares of all
   * toilets.
   */
  featureAnswers: ExplorerFeatureAnswers | null;
  /** Named areas, A to Z. */
  areas: ExplorerArea[];
  /** Toilets in no known area. */
  unassigned: ExplorerCounts;
}

const toCounts = (raw: unknown): ExplorerCounts => {
  const value = isRecord(raw) ? raw : {};
  return {
    active: count(value.active),
    removed: count(value.removed),
    accessible: count(value.accessible),
    noPayment: count(value.noPayment),
    babyChange: count(value.babyChange),
    radar: count(value.radar),
    allGender: count(value.allGender),
    verifiedRecently: count(value.verifiedRecently),
  };
};

const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 0;

/** Every feature's answers, or null if any is missing or broken. */
const toFeatureAnswers = (raw: unknown): ExplorerFeatureAnswers | null => {
  if (!isRecord(raw)) return null;
  const answers: Partial<ExplorerFeatureAnswers> = {};
  for (const key of ANSWER_FEATURES) {
    const value = raw[key];
    if (!isRecord(value) || !isCount(value.yes) || !isCount(value.no) || !isCount(value.unknown)) {
      return null;
    }
    answers[key] = { yes: value.yes, no: value.no, unknown: value.unknown };
  }
  return answers as ExplorerFeatureAnswers;
};

/** Each table feature's answered count, from an area's `featureAnswers`; null if missing or broken. */
const toAnswered = (raw: unknown): Record<AreaFeature, number> | null => {
  const answers = toFeatureAnswers(raw);
  if (!answers) return null;
  const answered = {} as Record<AreaFeature, number>;
  for (const key of AREA_FEATURES) answered[key] = answers[key].yes + answers[key].no;
  return answered;
};

/** The statistics API's body, or null when it isn't one. */
export function parseStatistics(body: unknown): ExplorerStatistics | null {
  if (!isRecord(body) || !isRecord(body.totals) || !Array.isArray(body.areas)) return null;
  const areas: ExplorerArea[] = [];
  for (const raw of body.areas) {
    if (!isRecord(raw)) continue;
    const name = stringOrNull(raw.name)?.trim();
    if (name) areas.push({ name, ...toCounts(raw), answered: toAnswered(raw.featureAnswers) });
  }
  areas.sort((a, b) => a.name.localeCompare(b.name, "en-GB"));
  return {
    generatedAt: stringOrNull(body.generatedAt),
    verifiedWindowDays: count(body.verifiedWindowDays) || 365,
    totals: toCounts(body.totals),
    featureAnswers: toFeatureAnswers(body.featureAnswers),
    areas,
    unassigned: toCounts(body.unassigned),
  };
}

// ---------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------

export type ExplorerFetch<T> =
  | { kind: "ok"; data: T }
  /** 429: the API's rate limit. */
  | { kind: "rateLimited" }
  | { kind: "error" };

/** Reads a response through `parse`: a 429, an error, or the parsed body. */
export async function readExplorerResponse<T>(
  response: Response,
  parse: (body: unknown) => T | null,
): Promise<ExplorerFetch<T>> {
  if (response.status === 429) return { kind: "rateLimited" };
  if (!response.ok) return { kind: "error" };
  try {
    const data = parse(await response.json());
    return data ? { kind: "ok", data } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

/** The list for a query, from the browser (through the same-origin /api proxy). */
export async function fetchExplorerResults(
  query: ExplorerQuery,
  signal?: AbortSignal,
): Promise<ExplorerFetch<ExplorerResults>> {
  const response = await fetch(searchApiPath(query), {
    headers: { accept: "application/json" },
    signal,
  });
  return readExplorerResponse(response, parseSearchResponse);
}

// ---------------------------------------------------------------------------
// Formatting
// ---------------------------------------------------------------------------

const numberFormat = new Intl.NumberFormat("en-GB");
export const formatCount = (value: number): string => numberFormat.format(value);

/**
 * `part` as a whole percentage of `whole` ("–" when there is no whole). Never 0% for
 * something that exists, or 100% for something incomplete: "<1%" and ">99%" instead.
 */
export function formatShare(part: number, whole: number): string {
  if (whole <= 0) return "–";
  const share = (part / whole) * 100;
  if (part > 0 && share < 1) return "<1%";
  if (part < whole && share > 99) return ">99%";
  return `${Math.round(share)}%`;
}

/**
 * A share as a screen reader should say it: "less than 1%" and "more than 99%" for
 * {@link formatShare}'s "<1%" and ">99%", which some readers skip the symbol of; others as they are.
 */
export function spokenShare(share: string): string {
  if (share.startsWith("<")) return `less than ${share.slice(1)}`;
  if (share.startsWith(">")) return `more than ${share.slice(1)}`;
  return share;
}

/** One feature in the overview: yes among the toilets with an answer, and how many have one. */
export interface AnswerSummary {
  /** Toilets with an answer (yes + no). */
  answered: number;
  /** Every toilet (yes + no + unknown). */
  total: number;
  /** Yes as a share of the answered toilets, or null when no toilet has an answer. */
  share: string | null;
  /** The bar's yes segment in percent of the bar (the answered toilets); no is the rest. */
  yesWidth: number;
  /** The answered toilets as a share of every toilet. */
  coverage: string;
  /** Fewer than half the toilets have an answer. */
  lowCoverage: boolean;
}

export function summariseAnswers({ yes, no, unknown }: ExplorerAnswers): AnswerSummary {
  const answered = yes + no;
  const total = answered + unknown;
  return {
    answered,
    total,
    share: answered > 0 ? formatShare(yes, answered) : null,
    yesWidth: answered > 0 ? (yes / answered) * 100 : 0,
    coverage: formatShare(answered, total),
    lowCoverage: answered * 2 < total,
  };
}

const dateFormat = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "Europe/London",
});

/** "3 Dec 2026" in UK time, or null for a missing or broken date. */
export function formatExplorerDate(value: string | null): string | null {
  if (!value) return null;
  const time = Date.parse(value);
  return Number.isNaN(time) ? null : dateFormat.format(time);
}
