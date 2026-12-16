/**
 * The toilet-list island (`src/admin/pages/loos/client/`): the page's config block in, the
 * search request and the pager's links out. Its pure helpers only, so no DOM.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildNavigationUrl,
  buildSearchParams,
} from "../../src/admin/pages/loos/client/utils/builders";
import { readPageConfig } from "../../src/admin/pages/loos/client/utils/config";
import {
  type LoosPageConfig,
  loosPageConfig,
  serializeConfig,
} from "../../src/admin/pages/loos/helpers";

/** The island's config for an `/admin/loos` URL, as the page writes it and the island reads it. */
const configFor = (query: string) => {
  const config = readPageConfig(serializeConfig(loosPageConfig(new URLSearchParams(query))));
  if (!config) throw new Error(`no config for ?${query}`);
  return config;
};

/** The URL `useLoosData`'s `fetchSearch` requests: the endpoint, `?`, the search params. */
const requestFor = (query: string) => {
  const config = configFor(query);
  return `${config.api.search}?${buildSearchParams(config.query)}`;
};

describe("admin toilet list island: the search request", () => {
  it("asks for the most recently updated first by default", () => {
    expect(requestFor("")).toBe("/api/loos/search?page=1&limit=25&sort=updated-desc");
  });

  it.each([
    ["name", "asc", "name-asc"],
    ["name", "desc", "name-desc"],
    ["updated_at", "asc", "updated-asc"],
    ["updated_at", "desc", "updated-desc"],
    ["verified_at", "asc", "verified-asc"],
    ["verified_at", "desc", "verified-desc"],
    ["created_at", "asc", "created-asc"],
    ["created_at", "desc", "created-desc"],
  ])("sorts by %s %s", (sortBy, sortOrder, sort) => {
    expect(requestFor(`sortBy=${sortBy}&sortOrder=${sortOrder}`)).toBe(
      `/api/loos/search?page=1&limit=25&sort=${sort}`,
    );
  });

  it.each([
    ["status=all", ""],
    ["status=active", "&active=true"],
    ["status=inactive", "&active=false"],
    ["access=all", ""],
    ["access=accessible", "&accessible=true"],
    ["access=not_accessible", "&accessible=false"],
    ["payment=all", ""],
    ["payment=free", "&noPayment=true"],
    ["payment=paid", "&noPayment=false"],
    ["verification=all", ""],
    ["verification=verified", "&verified=true"],
    ["verification=unverified", "&verified=false"],
  ])("filters %s", (filter, param) => {
    expect(requestFor(filter)).toBe(`/api/loos/search?page=1&limit=25&sort=updated-desc${param}`);
  });

  it("sends a search term, an area and a page", () => {
    expect(requestFor("search=High+Street")).toBe(
      "/api/loos/search?search=High+Street&page=1&limit=25&sort=updated-desc",
    );
    expect(requestFor("area=Cardiff")).toBe(
      "/api/loos/search?area=Cardiff&page=1&limit=25&sort=updated-desc",
    );
    expect(requestFor("page=2")).toBe("/api/loos/search?page=2&limit=25&sort=updated-desc");
    expect(
      requestFor(
        "search=Station&area=Leeds&page=2&pageSize=50&sortBy=name&sortOrder=asc&status=active&payment=free",
      ),
    ).toBe(
      "/api/loos/search?search=Station&area=Leeds&page=2&limit=50&sort=name-asc&active=true&noPayment=true",
    );
  });
});

describe("admin toilet list island: the pager's links", () => {
  const linkFor = (query: string, overrides?: Record<string, string | number | undefined>) => {
    const config = configFor(query);
    return buildNavigationUrl(config.query, config.currentPath, overrides);
  };

  it("keeps the list's search, area, sort and filters, and changes the page", () => {
    expect(linkFor("", { page: 2 })).toBe("/admin/loos?pageSize=25&page=2");
    expect(
      linkFor("search=Station&area=Leeds&page=2&sortBy=name&sortOrder=asc&status=active", {
        page: 3,
      }),
    ).toBe(
      "/admin/loos?search=Station&area=Leeds&sortBy=name&sortOrder=asc&pageSize=25&page=3&status=active",
    );
  });

  it("drops a parameter whose override is empty", () => {
    expect(linkFor("area=Leeds&page=2", { area: "", page: 1 })).toBe(
      "/admin/loos?pageSize=25&page=1",
    );
  });
});

describe("admin toilet list island: reading the page's config block", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const valid = (): LoosPageConfig =>
    JSON.parse(serializeConfig(loosPageConfig(new URLSearchParams("page=2"))));

  it("accepts the block the page writes", () => {
    expect(readPageConfig(JSON.stringify(valid()))).toEqual(valid());
    expect(console.error).not.toHaveBeenCalled();
  });

  it.each([
    ["no element", null],
    ["an empty block", ""],
    ["not JSON", "{api:"],
    ["null", "null"],
    ["{}", "{}"],
    ["[]", "[]"],
    ["a string", '"config"'],
  ])("rejects %s", (_name, text) => {
    expect(readPageConfig(text)).toBeNull();
    expect(console.error).toHaveBeenCalledTimes(1);
  });

  // `undefined` leaves the key out of the JSON.
  const withQuery = (query: Record<string, unknown>) => ({
    ...valid(),
    query: { ...valid().query, ...query },
  });
  it.each([
    ["api missing", { ...valid(), api: undefined }],
    ["api null", { ...valid(), api: null }],
    ["api.search missing", { ...valid(), api: {} }],
    ["api.search a number", { ...valid(), api: { search: 1 } }],
    ["currentPath missing", { ...valid(), currentPath: undefined }],
    ["query missing", { ...valid(), query: undefined }],
    ["query a string", { ...valid(), query: "page=2" }],
    ["query an array", { ...valid(), query: [] }],
    ["query.filters missing", withQuery({ filters: undefined })],
    ["query.filters null", withQuery({ filters: null })],
    ["query.page missing", withQuery({ page: undefined })],
    ["query.page a string", withQuery({ page: "2" })],
    ["query.pageSize a string", withQuery({ pageSize: "25" })],
    ["query.search a number", withQuery({ search: 1 })],
    ["query.area null", withQuery({ area: null })],
    ["query.sortBy a number", withQuery({ sortBy: 1 })],
    ["query.sortOrder null", withQuery({ sortOrder: null })],
    ["query.hasCustomSort a string", withQuery({ hasCustomSort: "true" })],
  ])("rejects %s", (_name, config) => {
    expect(readPageConfig(JSON.stringify(config))).toBeNull();
    expect(console.error).toHaveBeenCalledTimes(1);
  });
});
