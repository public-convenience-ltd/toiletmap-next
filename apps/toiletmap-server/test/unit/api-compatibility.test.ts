import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { OpenAPIObject, OperationObject, ParameterObject } from "openapi3-ts/oas31";
import { describe, expect, it } from "vitest";
import {
  compatibilityProblems,
  formatSurface,
  operationsOf,
  type StableSurface,
  stableSurface,
} from "../../src/docs/compatibility";
import { operationStability } from "../../src/docs/config";
import { buildOpenApiDocument } from "../../src/docs/openapi";

/*
 * The stable operations keep their promises (the server README's "Compatibility" section).
 * The baseline records what third parties may rely on, and must equal the current document's
 * facts: every change to the stable surface, additive or not, shows as a baseline diff in the
 * pull request (`pnpm api:baseline`). compatibilityProblems names the changes that break a
 * caller; those need the notice period, or the README's exception, stated in the pull request.
 */
const baselinePath = fileURLToPath(
  new URL("../fixtures/api-compat/stable-surface.json", import.meta.url),
);

// Round-trip through JSON, as docs/openapi.json is written.
const freshDocument = (): OpenAPIObject => JSON.parse(JSON.stringify(buildOpenApiDocument()));
const document = freshDocument();
const baselineText = readFileSync(baselinePath, "utf8");
const baseline: StableSurface = JSON.parse(baselineText);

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

  it("match the baseline exactly (run `pnpm api:baseline` and commit the diff; see the README's Compatibility section)", () => {
    expect(formatSurface(stableSurface(document))).toBe(baselineText);
  });
});

/** The current document after a change to a copy of it. */
const changed = (change: (copy: OpenAPIObject) => void): OpenAPIObject => {
  const copy = freshDocument();
  change(copy);
  return copy;
};

/** The problems a change to a copy of the current document causes, against the current one. */
const problemsAfter = (change: (copy: OpenAPIObject) => void): string[] =>
  compatibilityProblems(stableSurface(document), stableSurface(changed(change)));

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
    [
      "an input default changed",
      (copy) => {
        (parameter(copy, "/api/loos/proximity", "radius").schema as { default: number }).default =
          500;
      },
      /query radius: default 1000 became 500/,
    ],
    [
      "credentials now required",
      (copy) => {
        operation(copy, "/api/areas").security = [{ bearerAuth: [] }];
      },
      /GET \/api\/areas: now requires credentials/,
    ],
    [
      "credentials now required for every operation",
      (copy) => {
        copy.security = [{ bearerAuth: [] }];
      },
      /GET \/api\/loos\/proximity: now requires credentials/,
    ],
    [
      "a response header removed",
      (copy) => {
        const ok = operation(copy, "/api/loos/{id}").responses?.[200] as {
          headers: Record<string, unknown>;
        };
        Reflect.deleteProperty(ok.headers, "ETag");
      },
      /GET \/api\/loos\/\{id\} 200: header ETag removed/,
    ],
    [
      "an output format changed",
      (copy) => {
        schemaOf(copy, "Loo").properties.createdAt.format = "date";
      },
      /GET \/api\/loos\/\{id\} 200 createdAt: format date-time became date/,
    ],
    [
      "an input format added",
      (copy) => {
        (parameter(copy, "/api/loos/search", "search").schema as { format: string }).format =
          "email";
      },
      /query search: format added/,
    ],
    [
      "an input multipleOf added",
      (copy) => {
        (
          parameter(copy, "/api/loos/proximity", "radius").schema as { multipleOf: number }
        ).multipleOf = 100;
      },
      /query radius: multipleOf added/,
    ],
    [
      "a required path-item parameter added",
      (copy) => {
        const item = copy.paths?.["/api/loos/proximity"] as { parameters?: unknown[] };
        item.parameters = [
          { name: "key", in: "query", required: true, schema: { type: "string" } },
        ];
      },
      /GET \/api\/loos\/proximity query key: new required parameter/,
    ],
    [
      "a new variant under an existing response node",
      (copy) => {
        const ok = operation(copy, "/api/loos/geohash/{geohash}").responses?.[200] as {
          content: Record<string, { schema: { oneOf: unknown[] } }>;
        };
        ok.content["application/json"]?.schema.oneOf.push({
          $ref: "#/components/schemas/DumpResponse",
        });
      },
      /GET \/api\/loos\/geohash\/\{geohash\} 200: new variant DumpResponse/,
    ],
    [
      "an error status removed",
      (copy) => {
        Reflect.deleteProperty(operation(copy, "/api/loos/proximity").responses ?? {}, "400");
      },
      /GET \/api\/loos\/proximity: status 400 removed/,
    ],
    [
      "an error body field removed",
      (copy) => {
        Reflect.deleteProperty(schemaOf(copy, "ErrorResponse").properties, "message");
      },
      /GET \/api\/loos\/\{id\} 404 message: removed/,
    ],
    [
      "a parameter written as a $ref",
      (copy) => {
        operation(copy, "/api/areas").parameters = [{ $ref: "#/components/parameters/Page" }];
      },
      /GET \/api\/areas: a parameter \(#\/components\/parameters\/Page\) is a \$ref/,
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
    [
      "an error status added",
      (copy) => {
        (operation(copy, "/api/areas").responses ?? {})[400] = { description: "Bad request." };
      },
    ],
    [
      "a response header added",
      (copy) => {
        const ok = operation(copy, "/api/areas").responses?.[200] as { headers?: object };
        ok.headers = { ETag: { schema: { type: "string" } } };
      },
    ],
  ])("passes when %s", (_name, change) => {
    expect(problemsAfter(change)).toEqual([]);
  });

  it("records additions, so taking one back later is a problem", () => {
    const addition = (copy: OpenAPIObject) => {
      schemaOf(copy, "Loo").properties.wheelchairRamp = { type: ["boolean", "null"] };
      operation(copy, "/api/loos/proximity").parameters?.push({
        name: "limit",
        in: "query",
        schema: { type: "integer", maximum: 50 },
      });
      (parameter(copy, "/api/loos/proximity", "radius").schema as { maximum: number }).maximum *= 2;
      (
        parameter(copy, "/api/loos/geohash/{geohash}", "active").schema as { enum: string[] }
      ).enum.push("removed");
    };
    const added = stableSurface(changed(addition));
    // Additive: no problem, but the baseline changes, so the pull request shows it.
    expect(compatibilityProblems(stableSurface(document), added)).toEqual([]);
    expect(formatSurface(added)).not.toBe(formatSurface(stableSurface(document)));
    // Once that baseline is committed, removing the additions again breaks it.
    const problems = compatibilityProblems(added, stableSurface(document));
    for (const line of [
      /200 data\[\]\.wheelchairRamp: removed/,
      /query limit: parameter removed/,
      /query radius: maximum fell/,
      /query active: enum lost \["removed"\]/,
    ]) {
      expect(
        problems.some((problem) => line.test(problem)),
        `${line}\n${problems.join("\n")}`,
      ).toBe(true);
    }
  });
});
