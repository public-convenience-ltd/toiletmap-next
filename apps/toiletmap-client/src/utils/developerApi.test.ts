// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  API_BASE_URL,
  API_LIMITS,
  EXAMPLE_RESPONSE,
  STABLE_OPERATIONS,
  type StableOperation,
} from "./developerApi";

/*
 * The /developers page against the server's committed OpenAPI document (regenerated with
 * `pnpm docs:generate` in apps/toiletmap-server, and checked there against the code), so
 * the page's operations, examples, example answer, address and numbers cannot drift from
 * the API. A small schema check, enough for this document; no validator dependency. The
 * rate limits are held to the server's production wrangler.jsonc.
 */

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  const?: unknown;
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  minItems?: number;
  maxItems?: number;
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  allOf?: Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  items?: Schema;
  prefixItems?: Schema[];
}

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: Schema;
}

interface Operation {
  "x-stability"?: string;
  description?: string;
  parameters?: Parameter[];
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
}

interface OpenApiDocument {
  servers: { url: string; description?: string }[];
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const serverFile = (path: string) =>
  readFileSync(resolve(import.meta.dirname, "../../../toiletmap-server", path), "utf8");

const document: OpenApiDocument = JSON.parse(serverFile("docs/openapi.json"));

/** Removes // and /* *\/ comments outside strings, then trailing commas (as wrangler-config.test.ts). */
const parseJsonc = (text: string): unknown => {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") out += text[++i] ?? "";
      else if (char === '"') inString = false;
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += char;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
};

interface RateLimit {
  name: string;
  simple: { limit: number; period: number };
}

/** A production rate-limit binding from the server's wrangler.jsonc. */
const productionRateLimit = (binding: string): RateLimit | undefined =>
  (
    parseJsonc(serverFile("wrangler.jsonc")) as {
      env: { production: { ratelimits: RateLimit[] } };
    }
  ).env.production.ratelimits.find((limit) => limit.name === binding);

/** The binding a limiter in the server's `rateLimiters` uses. */
const limiterBinding = (limiter: string): string | undefined =>
  new RegExp(`\\b${limiter}: cloudflareRateLimit\\(\\{\\s*binding: "(\\w+)"`).exec(
    serverFile("src/middleware/cloudflare-rate-limit.ts"),
  )?.[1];

const operationOf = ({ method, path }: StableOperation): Operation | undefined =>
  document.paths[path]?.[method.toLowerCase()];

const parameterOf = (path: string, location: string, name: string): Parameter | undefined =>
  document.paths[path]?.get?.parameters?.find(
    (parameter) => parameter.in === location && parameter.name === name,
  );

const deref = (schema: Schema): Schema =>
  schema.$ref
    ? deref(document.components.schemas[schema.$ref.slice(schema.$ref.lastIndexOf("/") + 1)] ?? {})
    : schema;

/** Every property name a schema's objects may have, through `$ref`, `allOf` and unions. */
const propertiesOf = (schema: Schema | undefined): Map<string, Schema> => {
  const found = new Map<string, Schema>();
  if (!schema) return found;
  const target = deref(schema);
  for (const [key, value] of Object.entries(target.properties ?? {})) found.set(key, value);
  for (const part of [...(target.allOf ?? []), ...(target.anyOf ?? []), ...(target.oneOf ?? [])]) {
    for (const [key, value] of propertiesOf(part)) found.set(key, value);
  }
  return found;
};

/** Item schema of an array property, through `$ref` and nullable unions. */
const itemsOf = (schema: Schema | undefined): Schema | undefined => {
  if (!schema) return undefined;
  const target = deref(schema);
  return target.items ?? target.anyOf?.map(itemsOf).find(Boolean);
};

/** Keys of `value` (deeply) that `schema` does not document, as paths. */
const undocumentedKeys = (value: unknown, schema: Schema | undefined, path = ""): string[] => {
  if (Array.isArray(value)) {
    const items = itemsOf(schema);
    return value.flatMap((item) =>
      typeof item === "object" && item !== null && !Array.isArray(item)
        ? undocumentedKeys(item, items, `${path}[]`)
        : [],
    );
  }
  if (typeof value !== "object" || value === null) return [];
  const properties = propertiesOf(schema);
  return Object.entries(value).flatMap(([key, inner]) => {
    const property = properties.get(key);
    if (!property) return [`${path}.${key}`];
    return undocumentedKeys(inner, property, `${path}.${key}`);
  });
};

const typeOf = (value: unknown): string[] => {
  if (value === null) return ["null"];
  if (Array.isArray(value)) return ["array"];
  if (typeof value === "number")
    return Number.isInteger(value) ? ["integer", "number"] : ["number"];
  return [typeof value];
};

/**
 * Where `value` breaks `schema`: types, enums, patterns, lengths, bounds, required
 * properties, tuple and array items. Properties a schema does not list are left to
 * undocumentedKeys. A `oneOf`/`anyOf` passes when one branch does.
 */
const schemaProblems = (value: unknown, raw: Schema, path = "$"): string[] => {
  const schema = deref(raw);
  const problems: string[] = [];
  for (const part of schema.allOf ?? []) problems.push(...schemaProblems(value, part, path));
  const branches = [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])];
  if (
    branches.length > 0 &&
    !branches.some((branch) => schemaProblems(value, branch, path).length === 0)
  ) {
    problems.push(`${path}: ${JSON.stringify(value)} matches no allowed shape`);
  }
  if (schema.type !== undefined) {
    const types = [schema.type].flat();
    if (!typeOf(value).some((type) => types.includes(type))) {
      return [...problems, `${path}: ${JSON.stringify(value)} is not ${types.join(" or ")}`];
    }
  }
  if (schema.enum && !schema.enum.includes(value)) problems.push(`${path}: not one of the enum`);
  if (schema.const !== undefined && schema.const !== value) problems.push(`${path}: not the const`);
  if (typeof value === "string") {
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) {
      problems.push(`${path}: ${JSON.stringify(value)} does not match ${schema.pattern}`);
    }
    if (schema.minLength !== undefined && value.length < schema.minLength)
      problems.push(`${path}: too short`);
    if (schema.maxLength !== undefined && value.length > schema.maxLength)
      problems.push(`${path}: too long`);
  }
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      problems.push(`${path}: below minimum`);
    if (schema.maximum !== undefined && value > schema.maximum)
      problems.push(`${path}: above maximum`);
    if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) {
      problems.push(`${path}: not above exclusiveMinimum`);
    }
    if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) {
      problems.push(`${path}: not below exclusiveMaximum`);
    }
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      problems.push(`${path}: too few items`);
    if (schema.maxItems !== undefined && value.length > schema.maxItems)
      problems.push(`${path}: too many items`);
    value.forEach((item, index) => {
      const itemSchema = schema.prefixItems?.[index] ?? schema.items;
      if (itemSchema) problems.push(...schemaProblems(item, itemSchema, `${path}[${index}]`));
    });
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      if (key in record) problems.push(...schemaProblems(record[key], property, `${path}.${key}`));
    }
  }
  return problems;
};

/**
 * A query or path value as the server reads it: numbers for number schemas, the text
 * otherwise. A value that cannot be a number for a number schema stays text, so it fails.
 */
const parameterValue = (schema: Schema, value: string): unknown => {
  const types = [deref(schema).type ?? []].flat();
  if ((types.includes("integer") || types.includes("number")) && value.trim() !== "") {
    const number = Number(value);
    if (Number.isFinite(number)) return number;
  }
  return value;
};

/** Where an example call breaks its operation's documented parameters. */
const exampleProblems = (operation: StableOperation): string[] => {
  const url = new URL(operation.example, API_BASE_URL);
  const template = new RegExp(`^${operation.path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`);
  const match = template.exec(url.pathname);
  if (!match) return [`${url.pathname} is not ${operation.path}`];

  const given: [string, string, string][] = [
    ...Object.entries(match.groups ?? {}).map(
      ([name, value]) => ["path", name, decodeURIComponent(value)] as [string, string, string],
    ),
    ...[...url.searchParams].map(
      ([name, value]) => ["query", name, value] as [string, string, string],
    ),
  ];
  const problems: string[] = [];
  for (const [location, name, value] of given) {
    const parameter = parameterOf(operation.path, location, name);
    // An unknown query parameter is a 400 on most operations.
    if (!parameter) {
      problems.push(`${location} ${name}: not a documented parameter`);
      continue;
    }
    if (!parameter.schema) continue;
    // A one-value parameter may be documented as a string or as an array of strings.
    const schema = deref(parameter.schema);
    const asArray = [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])].some(
      (branch) => deref(branch).type === "array",
    );
    const valueProblems = schemaProblems(
      parameterValue(schema, value),
      schema,
      `${location} ${name}`,
    );
    const arrayProblems = asArray
      ? schemaProblems([value], schema, `${location} ${name}`)
      : valueProblems;
    if (valueProblems.length > 0 && arrayProblems.length > 0) problems.push(...valueProblems);
  }
  for (const parameter of operationOf(operation)?.parameters ?? []) {
    if (!parameter.required) continue;
    if (!given.some(([location, name]) => location === parameter.in && name === parameter.name)) {
      problems.push(`required ${parameter.in} ${parameter.name} missing`);
    }
  }
  return problems;
};

const proximityAnswer = (): Schema | undefined =>
  document.paths["/api/loos/proximity"]?.get?.responses?.["200"]?.content?.["application/json"]
    ?.schema;

/** Where an example answer breaks the proximity response schema. */
const answerProblems = (answer: unknown): string[] => {
  const schema = proximityAnswer();
  if (!schema) return ["no proximity response schema"];
  return [
    ...undocumentedKeys(answer, schema).map((key) => `${key}: not a documented field`),
    ...schemaProblems(answer, schema),
  ];
};

/** Great-circle distance in metres (mean Earth radius). */
const metresBetween = (a: { lat: number; lng: number }, b: { lat: number; lng: number }) => {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(radians(b.lat - a.lat) / 2) ** 2 +
    Math.cos(radians(a.lat)) * Math.cos(radians(b.lat)) * Math.sin(radians(b.lng - a.lng) / 2) ** 2;
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(h));
};

describe("the /developers page's API facts", () => {
  it("lists exactly the operations stamped x-stability: stable", () => {
    const stable = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item)
        .filter(([, operation]) => operation["x-stability"] === "stable")
        .map(([method]) => `${method.toUpperCase()} ${path}`),
    );
    expect(STABLE_OPERATIONS.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(
      stable.sort(),
    );
  });

  it("gives the production server's address", () => {
    const production = document.servers.find((server) => server.description === "Production");
    expect(API_BASE_URL).toBe(production?.url);
  });

  it.each(STABLE_OPERATIONS.map((operation) => [operation.path, operation] as const))(
    "%s: the example is a valid call",
    (_path, operation) => {
      expect(exampleProblems(operation)).toEqual([]);
    },
  );

  it("shows only documented fields, with documented values, in the example answer", () => {
    expect(answerProblems(EXAMPLE_RESPONSE)).toEqual([]);
  });

  it("gives the example toilet the distance its coordinates imply", () => {
    const query = new URL(STABLE_OPERATIONS[0]?.example ?? "", API_BASE_URL).searchParams;
    const [toilet] = EXAMPLE_RESPONSE.data;
    const metres = metresBetween(
      { lat: Number(query.get("lat")), lng: Number(query.get("lng")) },
      toilet?.location ?? { lat: 0, lng: 0 },
    );
    expect(Math.abs((toilet?.distance ?? 0) - metres)).toBeLessThan(1);
  });

  it("quotes the limits the document states", () => {
    const limit = parameterOf("/api/loos/search", "query", "limit")?.schema;
    expect(limit?.maximum).toBe(API_LIMITS.searchLimitMax);
    expect(limit?.default).toBe(API_LIMITS.searchLimitDefault);
    const geohash = parameterOf("/api/loos/geohash/{geohash}", "path", "geohash")?.schema;
    expect(geohash?.minLength).toBe(API_LIMITS.geohashPrefixMin);
    expect(geohash?.maxLength).toBe(API_LIMITS.geohashPrefixMax);
    const radius = parameterOf("/api/loos/proximity", "query", "radius")?.schema;
    expect(radius?.maximum).toBe(API_LIMITS.proximityRadiusMax);
    expect(radius?.default).toBe(API_LIMITS.proximityRadiusDefault);
  });

  it("quotes production's rate limits, a minute each", () => {
    const read = productionRateLimit(limiterBinding("read") ?? "");
    const heavy = productionRateLimit(limiterBinding("heavyRead") ?? "");
    expect(read?.simple).toEqual({ limit: API_LIMITS.readRequestsPerMinute, period: 60 });
    expect(heavy?.simple).toEqual({ limit: API_LIMITS.heavyRequestsPerMinute, period: 60 });
  });

  it("names the heavy requests as the document does", () => {
    // These sentences are built from HEAVY_SEARCH_LIMIT, HEAVY_SEARCH_OFFSET,
    // HEAVY_PROXIMITY_RADIUS and MIN_GEOHASH_PREFIX_LENGTH on the server.
    expect(document.paths["/api/loos/search"]?.get?.description).toContain(
      `A page of more than ${API_LIMITS.heavySearchLimit} rows, or one skipping more than ${API_LIMITS.heavySearchOffset} rows, takes the stricter heavy-read rate limit`,
    );
    expect(parameterOf("/api/loos/proximity", "query", "radius")?.schema).toBeDefined();
    const radius = document.paths["/api/loos/proximity"]?.get?.parameters?.find(
      (parameter) => parameter.name === "radius",
    ) as (Parameter & { description?: string }) | undefined;
    expect(radius?.description).toContain(
      `A radius over ${API_LIMITS.heavyProximityRadius} takes the stricter heavy-read rate limit`,
    );
    const geohash = parameterOf("/api/loos/geohash/{geohash}", "path", "geohash") as
      | (Parameter & { description?: string })
      | undefined;
    expect(geohash?.description).toContain(
      `Prefixes of exactly ${API_LIMITS.geohashPrefixMin} characters take the stricter heavy-read rate limit`,
    );
  });
});

describe("the drift checks themselves", () => {
  const withExample = (path: string, example: string): StableOperation => {
    const operation = STABLE_OPERATIONS.find((candidate) => candidate.path === path);
    if (!operation) throw new Error(path);
    return { ...operation, example };
  };

  it.each([
    [
      "a radius over the maximum",
      "/api/loos/proximity",
      "/api/loos/proximity?lat=51.5&lng=-0.1&radius=500000",
    ],
    ["a latitude out of range", "/api/loos/proximity", "/api/loos/proximity?lat=151&lng=-0.1"],
    ["a missing required parameter", "/api/loos/proximity", "/api/loos/proximity?lat=51.5"],
    [
      "an unknown parameter",
      "/api/loos/proximity",
      "/api/loos/proximity?lat=51.5&lng=-0.1&cachebust=1",
    ],
    ["a search limit over the maximum", "/api/loos/search", "/api/loos/search?limit=500"],
    ["a value outside an enum", "/api/loos/search", "/api/loos/search?accessible=yes"],
    [
      "ids separated by semicolons",
      "/api/loos",
      "/api/loos?ids=0123456789abcdef01234567;89abcdef0123456701234567",
    ],
    ["a malformed id in the list", "/api/loos", "/api/loos?ids=0123456789abcdef01234567,not-an-id"],
    ["a malformed id in the path", "/api/loos/{id}", "/api/loos/not-an-id"],
    ["a geohash prefix too short", "/api/loos/geohash/{geohash}", "/api/loos/geohash/gcp"],
  ])("an example with %s fails", (_name, path, example) => {
    expect(exampleProblems(withExample(path, example))).not.toEqual([]);
  });

  const toilet = EXAMPLE_RESPONSE.data[0] ?? {};
  it.each<[string, unknown]>([
    ["a distance as text", { ...EXAMPLE_RESPONSE, data: [{ ...toilet, distance: "212m" }] }],
    [
      "opening times with six days",
      { ...EXAMPLE_RESPONSE, data: [{ ...toilet, openingTimes: [[], [], [], [], [], []] }] },
    ],
    [
      "an opening time out of range",
      {
        ...EXAMPLE_RESPONSE,
        data: [{ ...toilet, openingTimes: [["25:00", "26:00"], [], [], [], [], [], []] }],
      },
    ],
    [
      "a day with one time",
      {
        ...EXAMPLE_RESPONSE,
        data: [{ ...toilet, openingTimes: [["09:00"], [], [], [], [], [], []] }],
      },
    ],
    ["a location as text", { ...EXAMPLE_RESPONSE, data: [{ ...toilet, location: "51.5,-0.1" }] }],
    ["an undocumented field", { ...EXAMPLE_RESPONSE, data: [{ ...toilet, toiletType: "x" }] }],
    ["a count as text", { ...EXAMPLE_RESPONSE, count: "1" }],
  ])("an example answer with %s fails", (_name, answer) => {
    expect(answerProblems(answer)).not.toEqual([]);
  });
});
