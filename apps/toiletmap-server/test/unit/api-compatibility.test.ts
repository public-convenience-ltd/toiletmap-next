import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { OpenAPIObject, OperationObject, ParameterObject } from "openapi3-ts/oas31";
import { describe, expect, it } from "vitest";
import {
  compatibilityProblems,
  operationsOf,
  type StableSurface,
  stableSurface,
} from "../../src/docs/compatibility";
import { operationStability } from "../../src/docs/config";
import { buildOpenApiDocument } from "../../src/docs/openapi";

/*
 * The stable operations keep their promises (the server README's "Compatibility" section).
 * The baseline records what third parties may rely on; a change that only adds passes without
 * touching it. Rewrite it with `pnpm api:baseline` only for a deliberate change that followed
 * the policy, never just to make this test pass.
 */
const baselinePath = fileURLToPath(
  new URL("../fixtures/api-compat/stable-surface.json", import.meta.url),
);

// Round-trip through JSON, as docs/openapi.json is written.
const freshDocument = (): OpenAPIObject => JSON.parse(JSON.stringify(buildOpenApiDocument()));
const document = freshDocument();
const baseline: StableSurface = JSON.parse(readFileSync(baselinePath, "utf8"));

describe("x-stability", () => {
  it("stamps every operation with stable, internal or frozen", () => {
    const unstamped = [...operationsOf(document)]
      .filter(
        ([, operation]) => !["stable", "internal", "frozen"].includes(operation["x-stability"]),
      )
      .map(([key]) => key);
    expect(unstamped, "add these to operationStability in src/docs/config.ts").toEqual([]);
  });

  it("lists no operation the document does not have", () => {
    const documented = operationsOf(document);
    expect(Object.keys(operationStability).filter((key) => !documented.has(key))).toEqual([]);
  });

  it("starts each internal operation's description by saying it may change", () => {
    for (const [key, operation] of operationsOf(document)) {
      if (operation["x-stability"] !== "internal") continue;
      expect(operation.description, key).toMatch(/^Internal: .*may change without notice\./);
    }
  });
});

describe("stable operations", () => {
  it("are all in the baseline (a new one: `pnpm api:baseline`)", () => {
    const missing = Object.keys(stableSurface(document)).filter((key) => !(key in baseline));
    expect(missing).toEqual([]);
  });

  it("keep every promise in test/fixtures/api-compat/stable-surface.json", () => {
    expect(compatibilityProblems(baseline, stableSurface(document))).toEqual([]);
  });
});

/** The problems a change to a copy of the current document causes, against the current one. */
const problemsAfter = (change: (copy: OpenAPIObject) => void): string[] => {
  const copy = freshDocument();
  change(copy);
  return compatibilityProblems(stableSurface(document), stableSurface(copy));
};

const operation = (copy: OpenAPIObject, path: string, method = "get"): OperationObject =>
  copy.paths?.[path]?.[method as "get"] as OperationObject;

const parameter = (copy: OpenAPIObject, path: string, name: string): ParameterObject =>
  operation(copy, path).parameters?.find(
    (value) => (value as ParameterObject).name === name,
  ) as ParameterObject;

const schemaOf = (copy: OpenAPIObject, name: string) => copy.components?.schemas?.[name] as any;

describe("compatibilityProblems", () => {
  it.each<[string, (copy: OpenAPIObject) => void, RegExp]>([
    [
      "a response field removed",
      (copy) => {
        Reflect.deleteProperty(schemaOf(copy, "Loo").properties, "name");
      },
      /GET \/api\/loos\/\{id\} 200 name: removed/,
    ],
    [
      "a response field no longer required",
      (copy) => {
        const area = schemaOf(copy, "AreaListResponse");
        area.required = area.required.filter((key: string) => key !== "count");
      },
      /GET \/api\/areas 200 count: no longer required/,
    ],
    [
      "a response field's type changed",
      (copy) => {
        schemaOf(copy, "AreaListResponse").properties.count.type = "string";
      },
      /GET \/api\/areas 200 count: type/,
    ],
    [
      "a parameter made required",
      (copy) => {
        parameter(copy, "/api/loos/proximity", "radius").required = true;
      },
      /query radius: became required/,
    ],
    [
      "a new required parameter",
      (copy) => {
        operation(copy, "/api/areas").parameters = [
          { name: "key", in: "query", required: true, schema: { type: "string" } },
        ];
      },
      /GET \/api\/areas query key: new required parameter/,
    ],
    [
      "a parameter removed",
      (copy) => {
        const search = operation(copy, "/api/loos/search");
        search.parameters = search.parameters?.filter(
          (value) => (value as ParameterObject).name !== "sort",
        );
      },
      /query sort: parameter removed/,
    ],
    [
      "an enum value dropped",
      (copy) => {
        const schema = parameter(copy, "/api/loos/geohash/{geohash}", "active").schema as {
          enum: string[];
        };
        schema.enum = schema.enum.filter((value) => value !== "all");
      },
      /query active: enum lost \["all"\]/,
    ],
    [
      "a maxLength lowered",
      (copy) => {
        (parameter(copy, "/api/loos/search", "search").schema as { maxLength: number }).maxLength -=
          1;
      },
      /query search: maxLength fell/,
    ],
    [
      "a maximum lowered",
      (copy) => {
        (parameter(copy, "/api/loos/proximity", "radius").schema as { maximum: number }).maximum -=
          1;
      },
      /query radius: maximum fell/,
    ],
    [
      "a minimum raised",
      (copy) => {
        (parameter(copy, "/api/loos/search", "limit").schema as { minimum: number }).minimum += 1;
      },
      /query limit: minimum rose/,
    ],
    [
      "a pattern changed",
      (copy) => {
        (
          parameter(copy, "/api/loos/geohash/{geohash}", "geohash").schema as { pattern: string }
        ).pattern = "^[0-9a-z]{5,12}$";
      },
      /path geohash: pattern changed/,
    ],
    [
      "a success status removed",
      (copy) => {
        Reflect.deleteProperty(operation(copy, "/api/loos/{id}").responses ?? {}, "304");
      },
      /GET \/api\/loos\/\{id\}: status 304 removed/,
    ],
    [
      "a stable operation removed",
      (copy) => {
        Reflect.deleteProperty(copy.paths ?? {}, "/api/loos/statistics");
      },
      /GET \/api\/loos\/statistics: removed, or no longer stable/,
    ],
    [
      "a stable operation made internal",
      (copy) => {
        operation(copy, "/api/areas")["x-stability"] = "internal";
      },
      /GET \/api\/areas: removed, or no longer stable/,
    ],
  ])("fails on %s", (_name, change, problem) => {
    const problems = problemsAfter(change);
    expect(
      problems.some((line) => problem.test(line)),
      problems.join("\n"),
    ).toBe(true);
  });

  it.each<[string, (copy: OpenAPIObject) => void]>([
    [
      "an optional parameter added",
      (copy) => {
        operation(copy, "/api/loos/proximity").parameters?.push({
          name: "limit",
          in: "query",
          required: false,
          schema: { type: "integer", minimum: 1, maximum: 50 },
        });
      },
    ],
    [
      "a response field added",
      (copy) => {
        const loo = schemaOf(copy, "Loo");
        loo.properties.wheelchairRamp = { type: ["boolean", "null"] };
        loo.required.push("wheelchairRamp");
      },
    ],
    [
      "an enum value added",
      (copy) => {
        (
          parameter(copy, "/api/loos/geohash/{geohash}", "active").schema as { enum: string[] }
        ).enum.push("removed");
      },
    ],
    [
      "a limit relaxed",
      (copy) => {
        (parameter(copy, "/api/loos/search", "search").schema as { maxLength: number }).maxLength +=
          100;
        (parameter(copy, "/api/loos/search", "limit").schema as { minimum: number }).minimum = 0;
      },
    ],
    [
      "a success status added",
      (copy) => {
        (operation(copy, "/api/areas").responses ?? {})[304] = { description: "Not modified." };
      },
    ],
    [
      "a parameter made optional",
      (copy) => {
        parameter(copy, "/api/loos/proximity", "lat").required = false;
      },
    ],
  ])("passes when %s", (_name, change) => {
    expect(problemsAfter(change)).toEqual([]);
  });
});
