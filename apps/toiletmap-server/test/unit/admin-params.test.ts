/**
 * Admin query and form parameters: a bad value falls back to its default and never fails
 * the page.
 */
import { describe, expect, it } from "vitest";
import { parseLoosListQuery } from "../../src/admin/pages/loos/helpers";
import { pageNumber } from "../../src/admin/utils/params";

describe("pageNumber", () => {
  it("reads a page number as parseInt does", () => {
    expect(pageNumber.parse("1")).toBe(1);
    expect(pageNumber.parse("3")).toBe(3);
    expect(pageNumber.parse(" 4")).toBe(4);
    expect(pageNumber.parse("5th")).toBe(5);
    expect(pageNumber.parse("6.9")).toBe(6);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["zero", "0"],
    ["negative", "-2"],
    ["not a number", "abc"],
    ["hexadecimal", "0x10"],
    ["too large to be finite", "9".repeat(400)],
    ["null", null],
    ["a number rather than a string", 2],
    ["a repeated form field", ["2", "3"]],
    ["an uploaded file", new Blob(["2"])],
  ])("is page 1 when the value is %s", (_label, value) => {
    expect(pageNumber.parse(value)).toBe(1);
  });
});

const DEFAULTS = {
  search: "",
  page: 1,
  pageSize: 25,
  sortBy: "updated_at",
  sortOrder: "desc",
  hasCustomSort: false,
  filters: { status: "all", access: "all", payment: "all", verification: "all" },
  area: "",
};

const query = (search: string) => parseLoosListQuery(new URLSearchParams(search));

describe("parseLoosListQuery", () => {
  it("gives the defaults without parameters", () => {
    expect(query("")).toEqual(DEFAULTS);
  });

  it("keeps every allowed value", () => {
    expect(
      query(
        "search=+Station+&area=St%20Albans&page=3&pageSize=100&sortBy=name&sortOrder=asc" +
          "&status=inactive&access=not_accessible&payment=paid&verification=unverified",
      ),
    ).toEqual({
      search: "Station",
      page: 3,
      pageSize: 100,
      sortBy: "name",
      sortOrder: "asc",
      hasCustomSort: true,
      filters: {
        status: "inactive",
        access: "not_accessible",
        payment: "paid",
        verification: "unverified",
      },
      area: "St Albans",
    });
  });

  it("counts the default column as a chosen sort when it is asked for", () => {
    expect(query("sortBy=updated_at")).toMatchObject({
      sortBy: "updated_at",
      hasCustomSort: true,
    });
  });

  it("falls back to the default for junk in every parameter", () => {
    expect(
      query(
        "page=abc&pageSize=33&sortBy=password&sortOrder=up&status=deleted" +
          "&access=maybe&payment=1&verification=ALL",
      ),
    ).toEqual(DEFAULTS);
    expect(
      query(
        "page=0&pageSize=&sortBy=&sortOrder=&status=&access=&payment=&verification=&search=&area=",
      ),
    ).toEqual(DEFAULTS);
    expect(query("page&pageSize&sortBy&sortOrder&status&access&payment&verification")).toEqual(
      DEFAULTS,
    );
  });

  it("reads page sizes as parseInt does, keeping only the offered sizes", () => {
    expect(query("pageSize=50").pageSize).toBe(50);
    expect(query("pageSize=10rows").pageSize).toBe(10);
    expect(query("pageSize=50.5").pageSize).toBe(50);
    expect(query("pageSize=1000").pageSize).toBe(25);
  });

  it("trims the area and caps it at 200 characters", () => {
    expect(query(`area=${encodeURIComponent(`  ${"a".repeat(250)}  `)}`).area).toBe(
      "a".repeat(200),
    );
  });

  it("reads a repeated parameter by its first value", () => {
    expect(query("status=active&status=inactive&page=2&page=5")).toMatchObject({
      page: 2,
      filters: { status: "active" },
    });
    expect(query("status=junk&status=active").filters.status).toBe("all");
  });
});
