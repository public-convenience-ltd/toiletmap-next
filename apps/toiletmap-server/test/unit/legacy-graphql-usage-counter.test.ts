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
  queryShapeHash,
  recordLegacyGraphqlUsage,
} from "../../src/routes/legacy-graphql/usage-counter";
import { flutterQuery } from "../integration/utils/legacy-graphql-fixtures";

const base = { method: "GET", errored: false };

describe("queryShapeHash", () => {
  it("hashes the query shape without its literal values", () => {
    const a = queryShapeHash(parse('{ loo(id: "a") { id } }'));
    expect(queryShapeHash(parse('{ loo(id: "b") { id } }'))).toBe(a);
    expect(queryShapeHash(parse('{ loo(id: "a") { name } }'))).not.toBe(a);
  });

  it("treats lists of any length as one shape", () => {
    const one = queryShapeHash(parse('{ looNamesByIds(idList: ["a"]) { id } }'));
    expect(queryShapeHash(parse('{ looNamesByIds(idList: ["a", "b"]) { id } }'))).toBe(one);
  });

  it("has the shape hash the README names for the app", () => {
    // Literals are replaced, so the coordinates do not change the hash.
    expect(queryShapeHash(parse(flutterQuery(51.5, -0.12, 2000)))).toBe("bdd1f39a");
    expect(queryShapeHash(parse(flutterQuery(53.4, -2.2, 500)))).toBe("bdd1f39a");
  });
});

describe("legacyGraphqlDataPoint", () => {
  it("indexes a named operation by its name", () => {
    const document = parse('query findLoo { loo(id: "x") { id } areas { name } }');
    expect(legacyGraphqlDataPoint({ ...base, document })).toEqual({
      indexes: ["findLoo"],
      blobs: ["findLoo", "areas,loo", "none", "GET", "ok", queryShapeHash(document)],
    });
  });

  it("indexes an anonymous operation by its sorted, unique root fields", () => {
    const document = parse("{ statistics { total } a: loo(id: 1) { id } b: loo(id: 2) { id } }");
    expect(legacyGraphqlDataPoint({ ...base, document }).indexes).toEqual(["loo,statistics"]);
  });

  it("picks the operation the caller named, and ignores names the document lacks", () => {
    const document = parse("query a { areas { name } } query b { statistics { total } }");
    const hash = queryShapeHash(document);
    expect(legacyGraphqlDataPoint({ ...base, document, operationName: "b" }).blobs).toEqual([
      "b",
      "statistics",
      "none",
      "GET",
      "ok",
      hash,
    ]);
    expect(
      legacyGraphqlDataPoint({ ...base, document, operationName: "not in the document" }),
    ).toEqual({ indexes: ["(none)"], blobs: ["", "", "none", "GET", "ok", hash] });
  });

  it("tells apart callers of one root field by the shape of their query", () => {
    const app = parse("{ loosByProximity(from: { lat: 51.5, lng: -0.1 }) { id name active } }");
    const sameShape = parse(
      "{ loosByProximity(from: { lat: 53.4, lng: -2.2 }) { id name active } }",
    );
    const other = parse("{ loosByProximity(from: { lat: 51.5, lng: -0.1 }) { id } }");
    const shape = (document: typeof app) =>
      legacyGraphqlDataPoint({ ...base, document }).blobs?.[5];
    expect(shape(sameShape)).toBe(shape(app));
    expect(shape(other)).not.toBe(shape(app));
    expect(JSON.stringify(legacyGraphqlDataPoint({ ...base, document: app }))).not.toContain(
      "51.5",
    );
  });

  it("counts root fields the schema lacks as ?", () => {
    const document = parse("{ areas { name } madeUpField anotherOne { x } __typename }");
    expect(legacyGraphqlDataPoint({ ...base, document })).toMatchObject({
      indexes: ["?,__typename,areas"],
      blobs: ["", "?,__typename,areas", "none", "GET", "ok", queryShapeHash(document)],
    });
  });

  it("truncates long names", () => {
    const name = `q${"x".repeat(200)}`;
    const named = legacyGraphqlDataPoint({ ...base, document: parse(`query ${name} { areas }`) });
    expect(named.indexes?.[0]).toHaveLength(64);
    expect(named.blobs?.[0]).toHaveLength(64);
  });

  it("records a request that never parsed", () => {
    expect(
      legacyGraphqlDataPoint({ method: "POST", origin: "https://a.example", errored: true }),
    ).toEqual({
      indexes: ["(none)"],
      blobs: ["", "", "https://a.example", "POST", "error", ""],
    });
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
    ["http://81.2.3.4:8080", "http://ip"],
    ["http://[2001:db8::1]:8080", "http://ip"],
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
