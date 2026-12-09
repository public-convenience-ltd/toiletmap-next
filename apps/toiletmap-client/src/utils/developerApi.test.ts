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
 * the page's operations, examples, address and numbers cannot drift from the API.
 */

interface Schema {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  pattern?: string;
  minLength?: number;
  maxLength?: number;
  maximum?: number;
  default?: unknown;
  properties?: Record<string, Schema>;
  allOf?: Schema[];
  anyOf?: Schema[];
  oneOf?: Schema[];
  items?: Schema;
}

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  schema?: Schema;
}

interface Operation {
  "x-stability"?: string;
  parameters?: Parameter[];
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
}

interface OpenApiDocument {
  servers: Array<{ url: string; description?: string }>;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}

const document: OpenApiDocument = JSON.parse(
  readFileSync(resolve(import.meta.dirname, "../../../toiletmap-server/docs/openapi.json"), "utf8"),
);

const operationOf = ({ method, path }: StableOperation): Operation | undefined =>
  document.paths[path]?.[method.toLowerCase()];

const parameterOf = (path: string, location: string, name: string): Parameter | undefined =>
  document.paths[path]?.get?.parameters?.find(
    (parameter) => parameter.in === location && parameter.name === name,
  );

/** Every property name a schema's objects may have, through `$ref`, `allOf` and unions. */
const propertiesOf = (schema: Schema | undefined): Map<string, Schema> => {
  const found = new Map<string, Schema>();
  if (!schema) return found;
  if (schema.$ref) {
    const name = schema.$ref.slice(schema.$ref.lastIndexOf("/") + 1);
    return propertiesOf(document.components.schemas[name]);
  }
  for (const [key, value] of Object.entries(schema.properties ?? {})) found.set(key, value);
  for (const part of [...(schema.allOf ?? []), ...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) {
    for (const [key, value] of propertiesOf(part)) found.set(key, value);
  }
  return found;
};

/** Item schema of an array property, through `$ref` and nullable unions. */
const itemsOf = (schema: Schema | undefined): Schema | undefined => {
  if (!schema) return undefined;
  if (schema.$ref) {
    return itemsOf(
      document.components.schemas[schema.$ref.slice(schema.$ref.lastIndexOf("/") + 1)],
    );
  }
  return schema.items ?? schema.anyOf?.map(itemsOf).find(Boolean);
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
      const url = new URL(operation.example, API_BASE_URL);
      const template = new RegExp(`^${operation.path.replace(/\{(\w+)\}/g, "(?<$1>[^/]+)")}$`);
      const match = template.exec(url.pathname);
      expect(match, url.pathname).not.toBeNull();

      const values: [string, string, string][] = [
        ...Object.entries(match?.groups ?? {}).map(
          ([name, value]) => ["path", name, value] as [string, string, string],
        ),
        ...[...url.searchParams].map(
          ([name, value]) => ["query", name, value] as [string, string, string],
        ),
      ];
      for (const [location, name, value] of values) {
        const parameter = parameterOf(operation.path, location, name);
        // An unknown query parameter is a 400.
        expect(parameter, `${location} ${name}`).toBeDefined();
        const schema = parameter?.schema;
        if (schema?.enum) expect(schema.enum, name).toContain(value);
        if (schema?.pattern) expect(value, name).toMatch(new RegExp(schema.pattern));
      }
      for (const parameter of operationOf(operation)?.parameters ?? []) {
        if (!parameter.required) continue;
        const given = values.some(
          ([location, name]) => location === parameter.in && name === parameter.name,
        );
        expect(given, `required ${parameter.in} ${parameter.name}`).toBe(true);
      }
    },
  );

  it("shows only documented fields in the example response", () => {
    const schema =
      document.paths["/api/loos/proximity"]?.get?.responses?.["200"]?.content?.["application/json"]
        ?.schema;
    expect(schema).toBeDefined();
    expect(undocumentedKeys(EXAMPLE_RESPONSE, schema)).toEqual([]);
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
});
