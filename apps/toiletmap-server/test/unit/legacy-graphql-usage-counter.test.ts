/**
 * The legacy GraphQL usage counter: what goes into each Analytics Engine data
 * point, and that a missing or failing binding never throws. The route wiring
 * is covered in test/integration/legacy-graphql.http.spec.ts.
 */
import { parse } from "graphql";
import { describe, expect, it, vi } from "vitest";
import {
  legacyGraphqlDataPoint,
  originLabel,
  recordLegacyGraphqlUsage,
} from "../../src/routes/legacy-graphql/usage-counter";

const base = { method: "GET", errored: false };

describe("legacyGraphqlDataPoint", () => {
  it("indexes a named operation by its name", () => {
    const document = parse('query findLoo { loo(id: "x") { id } areas { name } }');
    expect(legacyGraphqlDataPoint({ ...base, document })).toEqual({
      indexes: ["findLoo"],
      blobs: ["findLoo", "areas,loo", "none", "GET", "ok"],
    });
  });

  it("indexes an anonymous operation by its sorted, unique root fields", () => {
    const document = parse("{ statistics { total } a: loo(id: 1) { id } b: loo(id: 2) { id } }");
    expect(legacyGraphqlDataPoint({ ...base, document }).indexes).toEqual(["loo,statistics"]);
  });

  it("picks the operation the caller named, and ignores names the document lacks", () => {
    const document = parse("query a { areas { name } } query b { statistics { total } }");
    expect(legacyGraphqlDataPoint({ ...base, document, operationName: "b" }).blobs).toEqual([
      "b",
      "statistics",
      "none",
      "GET",
      "ok",
    ]);
    expect(
      legacyGraphqlDataPoint({ ...base, document, operationName: "not in the document" }),
    ).toEqual({ indexes: ["(none)"], blobs: ["", "", "none", "GET", "ok"] });
  });

  it("truncates long names and field lists", () => {
    const name = `q${"x".repeat(200)}`;
    const named = legacyGraphqlDataPoint({ ...base, document: parse(`query ${name} { areas }`) });
    expect(named.indexes?.[0]).toHaveLength(64);
    expect(named.blobs?.[0]).toHaveLength(64);
    const many = Array.from({ length: 60 }, (_, i) => `f${i}`.padEnd(20, "x")).join(" ");
    const long = legacyGraphqlDataPoint({ ...base, document: parse(`{ ${many} }`) });
    expect(long.blobs?.[1]).toHaveLength(256);
    expect(long.indexes?.[0]).toHaveLength(64);
  });

  it("records a request that never parsed", () => {
    expect(
      legacyGraphqlDataPoint({ method: "POST", origin: "https://a.example", errored: true }),
    ).toEqual({ indexes: ["(none)"], blobs: ["", "", "https://a.example", "POST", "error"] });
  });
});

describe("originLabel", () => {
  it.each([
    [undefined, "none"],
    [null, "none"],
    ["", "none"],
    ["null", "null"],
    ["https://explorer.toiletmap.org.uk", "https://explorer.toiletmap.org.uk"],
    ["http://localhost:3000", "http://localhost:3000"],
    ["https://user:secret@a.example/path?token=1", "https://a.example"],
    ["not a url", "invalid"],
  ])("%j -> %s", (origin, label) => {
    expect(originLabel(origin)).toBe(label);
  });

  it("truncates a long host", () => {
    expect(originLabel(`https://${"a".repeat(200)}.example`)).toHaveLength(100);
  });
});

describe("recordLegacyGraphqlUsage", () => {
  it("does nothing without a binding", () => {
    expect(() => recordLegacyGraphqlUsage(undefined, base)).not.toThrow();
  });

  it("writes one data point", () => {
    const writeDataPoint = vi.fn();
    recordLegacyGraphqlUsage({ writeDataPoint }, base);
    expect(writeDataPoint).toHaveBeenCalledTimes(1);
  });

  it("swallows a failing binding", () => {
    const writeDataPoint = vi.fn(() => {
      throw new Error("dataset unavailable");
    });
    expect(() => recordLegacyGraphqlUsage({ writeDataPoint }, base)).not.toThrow();
  });
});
