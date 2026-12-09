/**
 * The facts about the stable operations that third parties rely on, read from the generated
 * OpenAPI document, and the check that a new document keeps them. The policy is the server
 * README's "Compatibility" section; test/unit/api-compatibility.test.ts runs the check against
 * the committed baseline, and `pnpm api:baseline` (./write-compat-baseline.ts) rewrites it.
 *
 * A schema is flattened into nodes keyed by their path in the value: `""` is the value itself,
 * `data[].location.lat` a property inside an array's items, `[0]` a tuple's first item, `{}`
 * an object's additional properties, and `<Name>` one branch of a `oneOf`/`anyOf` (by its
 * component name, else its index). A branch that is only `null` adds `null` to the types.
 */
import type {
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ReferenceObject,
  RequestBodyObject,
  ResponseObject,
  SchemaObject,
} from "openapi3-ts/oas31";

type Primitive = string | number | boolean | null;

/** One node of a flattened schema. Absent keys mean "no constraint". */
interface NodeFacts {
  types?: string[];
  /** Required by the object it is a property of. */
  required?: true;
  enum?: Primitive[];
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  pattern?: string;
}

type SchemaFacts = Record<string, NodeFacts>;

interface ParameterFacts {
  required: boolean;
  style?: string;
  explode?: boolean;
  schema: SchemaFacts;
}

interface OperationFacts {
  /** 2xx and 3xx statuses. */
  successStatuses: string[];
  /** Keyed `<in> <name>`, e.g. `query lat`. */
  parameters: Record<string, ParameterFacts>;
  requestBody?: { required: boolean; content: Record<string, SchemaFacts> };
  /** 2xx responses' bodies, by status and media type. */
  responses: Record<string, Record<string, SchemaFacts>>;
}

/** Keyed `METHOD /path`, as in `operationStability` (./config.ts). */
export type StableSurface = Record<string, OperationFacts>;

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

const LOWER_BOUNDS = ["minimum", "exclusiveMinimum", "minLength", "minItems"] as const;
const UPPER_BOUNDS = ["maximum", "exclusiveMaximum", "maxLength", "maxItems"] as const;

const isReference = (value: unknown): value is ReferenceObject =>
  typeof value === "object" && value !== null && "$ref" in value;

const refName = (ref: string): string => ref.slice(ref.lastIndexOf("/") + 1);

const isNullOnly = (schema: SchemaObject | ReferenceObject): boolean =>
  !isReference(schema) &&
  schema.type === "null" &&
  !schema.properties &&
  !schema.anyOf &&
  !schema.oneOf;

const childPath = (path: string, key: string): string => (path ? `${path}.${key}` : key);

/** Every operation in the document, keyed `METHOD /path`. */
export const operationsOf = (document: OpenAPIObject): Map<string, OperationObject> => {
  const operations = new Map<string, OperationObject>();
  for (const [path, item] of Object.entries(document.paths ?? {})) {
    for (const method of HTTP_METHODS) {
      const operation = item[method];
      if (operation) operations.set(`${method.toUpperCase()} ${path}`, operation);
    }
  }
  return operations;
};

/** Flattens a schema into {@link SchemaFacts}, following `$ref`s (once per branch). */
const flatten = (document: OpenAPIObject, root: SchemaObject | ReferenceObject): SchemaFacts => {
  const facts: SchemaFacts = {};
  const components = document.components?.schemas ?? {};

  const nodeAt = (path: string): NodeFacts => {
    const node = facts[path] ?? {};
    facts[path] = node;
    return node;
  };

  const visit = (
    schema: SchemaObject | ReferenceObject,
    path: string,
    seen: readonly string[],
  ): void => {
    const node = nodeAt(path);
    if (isReference(schema)) {
      const name = refName(schema.$ref);
      // A recursive schema (JsonValue) is described once.
      if (seen.includes(name)) return;
      const target = components[name];
      if (target) visit(target, path, [...seen, name]);
      return;
    }

    const types = schema.type === undefined ? [] : [schema.type].flat();
    if (types.length > 0) node.types = [...new Set([...(node.types ?? []), ...types])].sort();
    const values = schema.const === undefined ? schema.enum : [schema.const];
    if (values) node.enum = [...new Set([...(node.enum ?? []), ...values])];
    for (const key of [...LOWER_BOUNDS, ...UPPER_BOUNDS]) {
      const value = schema[key];
      if (typeof value === "number") node[key] = value;
    }
    if (schema.pattern !== undefined) node.pattern = schema.pattern;

    for (const part of schema.allOf ?? []) visit(part, path, seen);

    const branches = [...(schema.oneOf ?? []), ...(schema.anyOf ?? [])];
    if (branches.length > 0) {
      const nonNull = branches.filter((branch) => !isNullOnly(branch));
      if (nonNull.length < branches.length) {
        node.types = [...new Set([...(node.types ?? []), "null"])].sort();
      }
      if (nonNull.length === 1 && nonNull[0]) {
        visit(nonNull[0], path, seen);
      } else {
        nonNull.forEach((branch, index) => {
          const label = isReference(branch) ? refName(branch.$ref) : String(index);
          visit(branch, `${path}<${label}>`, seen);
        });
      }
    }

    for (const [key, property] of Object.entries(schema.properties ?? {})) {
      const propertyPath = childPath(path, key);
      visit(property, propertyPath, seen);
      if (schema.required?.includes(key)) nodeAt(propertyPath).required = true;
    }
    if (schema.items) visit(schema.items, `${path}[]`, seen);
    schema.prefixItems?.forEach((item, index) => {
      visit(item, `${path}[${index}]`, seen);
    });
    if (typeof schema.additionalProperties === "object") {
      visit(schema.additionalProperties, `${path}{}`, seen);
    }
  };

  visit(root, "", []);
  return facts;
};

/** Parameters, bodies and responses are written inline; only schemas use components. */
const inline = <T extends object>(value: T | ReferenceObject): T => {
  if (!isReference(value)) return value;
  throw new Error(`Unexpected $ref outside a schema: ${value.$ref}`);
};

const contentFacts = (
  document: OpenAPIObject,
  content: RequestBodyObject["content"] | ResponseObject["content"],
): Record<string, SchemaFacts> =>
  Object.fromEntries(
    Object.entries(content ?? {}).flatMap(([mediaType, media]) =>
      media.schema ? [[mediaType, flatten(document, media.schema)]] : [],
    ),
  );

const operationFacts = (document: OpenAPIObject, operation: OperationObject): OperationFacts => {
  const parameters: Record<string, ParameterFacts> = {};
  for (const value of operation.parameters ?? []) {
    const parameter = inline<ParameterObject>(value);
    parameters[`${parameter.in} ${parameter.name}`] = {
      required: parameter.required === true,
      ...(parameter.style === undefined ? {} : { style: parameter.style }),
      ...(parameter.explode === undefined ? {} : { explode: parameter.explode }),
      schema: parameter.schema ? flatten(document, parameter.schema) : {},
    };
  }

  const statuses = operation.responses ?? {};
  const successStatuses = Object.keys(statuses)
    .filter((status) => /^[23]\d\d$/.test(status))
    .sort();
  const responses: OperationFacts["responses"] = {};
  for (const status of successStatuses.filter((status) => status.startsWith("2"))) {
    const response = inline<ResponseObject>(statuses[status]);
    // A response keeps only what outputProblems checks: bounds and patterns limit what the
    // server sends, which readers do not depend on.
    responses[status] = Object.fromEntries(
      Object.entries(contentFacts(document, response.content)).map(([mediaType, facts]) => [
        mediaType,
        Object.fromEntries(
          Object.entries(facts).map(([path, { types, required, enum: values }]) => [
            path,
            {
              ...(types ? { types } : {}),
              ...(required ? { required } : {}),
              ...(values ? { enum: values } : {}),
            },
          ]),
        ),
      ]),
    );
  }

  const body = operation.requestBody && inline<RequestBodyObject>(operation.requestBody);
  return {
    successStatuses,
    parameters,
    ...(body
      ? {
          requestBody: {
            required: body.required === true,
            content: contentFacts(document, body.content),
          },
        }
      : {}),
    responses,
  };
};

/** The facts about every operation stamped `x-stability: stable`. */
export const stableSurface = (document: OpenAPIObject): StableSurface =>
  Object.fromEntries(
    [...operationsOf(document)]
      .filter(([, operation]) => operation["x-stability"] === "stable")
      .map(([key, operation]) => [key, operationFacts(document, operation)]),
  );

/** The path of the node a node belongs to (`data[].id` → `data[]`), or null at the root. */
const parentOf = (path: string): string | null => {
  if (path === "") return null;
  const match = path.match(/^(.*?)(?:\.[^.[<{]+|\[\d*\]|<[^>]+>|\{\})$/);
  return match ? (match[1] ?? "") : "";
};

const sameSet = (a: readonly unknown[] = [], b: readonly unknown[] = []): boolean =>
  a.length === b.length && a.every((value) => b.includes(value));

/**
 * Input (parameters, request bodies) may accept more, never less: no node removed or newly
 * required, no type or enum value dropped, no lower bound raised, no upper bound lowered, no
 * pattern changed or added.
 */
const inputProblems = (where: string, before: SchemaFacts, after: SchemaFacts): string[] => {
  const problems: string[] = [];
  for (const [path, old] of Object.entries(before)) {
    const at = `${where}${path ? ` ${path}` : ""}`;
    const now = after[path];
    if (!now) {
      problems.push(`${at}: no longer accepted`);
      continue;
    }
    if (now.required && !old.required) problems.push(`${at}: became required`);
    if (now.types && !old.types?.every((type) => now.types?.includes(type))) {
      problems.push(`${at}: type ${JSON.stringify(old.types)} became ${JSON.stringify(now.types)}`);
    }
    if (now.enum) {
      const lost = old.enum ? old.enum.filter((value) => !now.enum?.includes(value)) : null;
      if (!lost) problems.push(`${at}: now limited to ${JSON.stringify(now.enum)}`);
      else if (lost.length > 0) problems.push(`${at}: enum lost ${JSON.stringify(lost)}`);
    }
    for (const key of LOWER_BOUNDS) {
      const value = now[key];
      const was = old[key];
      if (value !== undefined && (was === undefined || value > was)) {
        problems.push(`${at}: ${key} rose from ${was ?? "none"} to ${value}`);
      }
    }
    for (const key of UPPER_BOUNDS) {
      const value = now[key];
      const was = old[key];
      if (value !== undefined && (was === undefined || value < was)) {
        problems.push(`${at}: ${key} fell from ${was ?? "none"} to ${value}`);
      }
    }
    if (now.pattern !== undefined && now.pattern !== old.pattern) {
      problems.push(`${at}: pattern changed`);
    }
  }
  for (const [path, now] of Object.entries(after)) {
    const parent = parentOf(path);
    if (now.required && !before[path] && parent !== null && before[parent]) {
      problems.push(`${where} ${path}: new and required`);
    }
  }
  return problems;
};

/**
 * Output (2xx bodies) keeps every field it had, with the same types, required where it was
 * required, and every enum value it had.
 */
const outputProblems = (where: string, before: SchemaFacts, after: SchemaFacts): string[] => {
  const problems: string[] = [];
  for (const [path, old] of Object.entries(before)) {
    const at = `${where}${path ? ` ${path}` : ""}`;
    const now = after[path];
    if (!now) {
      problems.push(`${at}: removed`);
      continue;
    }
    if (!sameSet(old.types, now.types)) {
      problems.push(`${at}: type ${JSON.stringify(old.types)} became ${JSON.stringify(now.types)}`);
    }
    if (old.required && !now.required) problems.push(`${at}: no longer required`);
    const lost = (old.enum ?? []).filter((value) => now.enum && !now.enum.includes(value));
    if (lost.length > 0) problems.push(`${at}: enum lost ${JSON.stringify(lost)}`);
  }
  return problems;
};

/**
 * Every way `current` breaks a promise `baseline` records, as readable lines (empty when
 * compatible). Anything `current` adds compatibly (an operation, an optional parameter or
 * field, a response field, an enum value) is no problem.
 */
export const compatibilityProblems = (
  baseline: StableSurface,
  current: StableSurface,
): string[] => {
  const problems: string[] = [];
  for (const [key, before] of Object.entries(baseline)) {
    const after = current[key];
    if (!after) {
      problems.push(`${key}: removed, or no longer stable`);
      continue;
    }
    for (const status of before.successStatuses) {
      if (!after.successStatuses.includes(status))
        problems.push(`${key}: status ${status} removed`);
    }

    for (const [name, old] of Object.entries(before.parameters)) {
      const now = after.parameters[name];
      if (!now) {
        problems.push(`${key} ${name}: parameter removed`);
        continue;
      }
      if (now.required && !old.required) problems.push(`${key} ${name}: became required`);
      if (now.style !== old.style || now.explode !== old.explode) {
        problems.push(`${key} ${name}: serialisation (style, explode) changed`);
      }
      problems.push(...inputProblems(`${key} ${name}`, old.schema, now.schema));
    }
    for (const [name, now] of Object.entries(after.parameters)) {
      if (now.required && !before.parameters[name]) {
        problems.push(`${key} ${name}: new required parameter`);
      }
    }

    if (after.requestBody?.required && !before.requestBody?.required) {
      problems.push(`${key}: request body became required`);
    }
    for (const [mediaType, old] of Object.entries(before.requestBody?.content ?? {})) {
      const now = after.requestBody?.content[mediaType];
      if (!now) problems.push(`${key} body ${mediaType}: no longer accepted`);
      else problems.push(...inputProblems(`${key} body ${mediaType}`, old, now));
    }

    for (const [status, content] of Object.entries(before.responses)) {
      for (const [mediaType, old] of Object.entries(content)) {
        const now = after.responses[status]?.[mediaType];
        if (!now) problems.push(`${key} ${status} ${mediaType}: removed`);
        else problems.push(...outputProblems(`${key} ${status}`, old, now));
      }
    }
  }
  return problems;
};

/**
 * The baseline file's text: indented JSON, with each leaf (a node's facts, a status list) on
 * one line so a diff shows one line per changed field.
 */
export const formatSurface = (surface: StableSurface): string => {
  const isLeaf = (value: unknown): boolean =>
    typeof value !== "object" ||
    value === null ||
    Object.values(value).every(
      (inner) =>
        typeof inner !== "object" ||
        inner === null ||
        (Array.isArray(inner) && inner.every((item) => typeof item !== "object" || item === null)),
    );
  const format = (value: unknown, indent: string): string => {
    if (isLeaf(value) || Array.isArray(value)) return JSON.stringify(value);
    const entries = Object.entries(value as Record<string, unknown>);
    if (entries.length === 0) return "{}";
    const inner = `${indent}  `;
    const lines = entries.map(
      ([key, item]) => `${inner}${JSON.stringify(key)}: ${format(item, inner)}`,
    );
    return `{\n${lines.join(",\n")}\n${indent}}`;
  };
  return `${format(surface, "")}\n`;
};
