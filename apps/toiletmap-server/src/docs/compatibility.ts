/**
 * The facts about the stable operations that third parties rely on, read from the generated
 * OpenAPI document, and the check that names a change that breaks them. The policy is the
 * server README's "Compatibility" section. test/unit/api-compatibility.test.ts requires the
 * committed baseline to equal the current facts (so every change to the stable surface shows
 * in a pull request's diff) and names any break against it; `pnpm api:baseline`
 * (./write-compat-baseline.ts) rewrites it.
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
  PathItemObject,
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
  format?: string;
  default?: unknown;
  minimum?: number;
  exclusiveMinimum?: number;
  maximum?: number;
  exclusiveMaximum?: number;
  minLength?: number;
  maxLength?: number;
  minItems?: number;
  maxItems?: number;
  multipleOf?: number;
  pattern?: string;
  /** The labels of a `oneOf`/`anyOf` with more than one non-null branch. */
  branches?: string[];
}

type SchemaFacts = Record<string, NodeFacts>;

interface ParameterFacts {
  required: boolean;
  style?: string;
  explode?: boolean;
  schema: SchemaFacts;
}

interface ResponseFacts {
  /** Documented header names. */
  headers: string[];
  /** Body facts by media type: what a reader may rely on (see OUTPUT_KEYS). */
  content: Record<string, SchemaFacts>;
}

interface OperationFacts {
  /**
   * The ways a caller may authenticate: each a `+`-joined list of scheme names, `none` for
   * anonymous. Empty: no security declared, so anyone may call it.
   */
  security: string[];
  /** Keyed `<in> <name>`, e.g. `query lat`; path-item parameters included. */
  parameters: Record<string, ParameterFacts>;
  requestBody?: { required: boolean; content: Record<string, SchemaFacts> };
  /** 2xx, 3xx and 4xx responses by status. */
  responses: Record<string, ResponseFacts>;
  /** Parameters, bodies or responses written as `$ref`, which this check does not read. */
  unread?: string[];
}

/** Keyed `METHOD /path`, as in `operationStability` (./config.ts). */
export type StableSurface = Record<string, OperationFacts>;

const HTTP_METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"] as const;

const LOWER_BOUNDS = ["minimum", "exclusiveMinimum", "minLength", "minItems"] as const;
const UPPER_BOUNDS = ["maximum", "exclusiveMaximum", "maxLength", "maxItems"] as const;

/** What a response body records: bounds, patterns and defaults limit only what the server sends. */
const OUTPUT_KEYS = ["types", "required", "enum", "format", "branches"] as const;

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

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** Every operation in the document with its path item, keyed `METHOD /path`. */
const pathOperations = (document: OpenAPIObject): [string, OperationObject, PathItemObject][] =>
  Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
    HTTP_METHODS.flatMap((method) => {
      const operation = item[method];
      return operation
        ? [
            [`${method.toUpperCase()} ${path}`, operation, item] as [
              string,
              OperationObject,
              PathItemObject,
            ],
          ]
        : [];
    }),
  );

/** Every operation in the document, keyed `METHOD /path`. */
export const operationsOf = (document: OpenAPIObject): Map<string, OperationObject> =>
  new Map(pathOperations(document).map(([key, operation]) => [key, operation]));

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
    for (const key of [...LOWER_BOUNDS, ...UPPER_BOUNDS, "multipleOf"] as const) {
      const value = schema[key];
      if (typeof value === "number") node[key] = value;
    }
    if (schema.pattern !== undefined) node.pattern = schema.pattern;
    if (schema.format !== undefined) node.format = schema.format;
    if (schema.default !== undefined) node.default = schema.default;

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
        const labels = nonNull.map((branch, index) =>
          isReference(branch) ? refName(branch.$ref) : String(index),
        );
        node.branches = [...new Set([...(node.branches ?? []), ...labels])];
        nonNull.forEach((branch, index) => {
          visit(branch, `${path}<${labels[index]}>`, seen);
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

const contentFacts = (
  document: OpenAPIObject,
  content: RequestBodyObject["content"] | ResponseObject["content"],
): Record<string, SchemaFacts> =>
  Object.fromEntries(
    Object.entries(content ?? {}).flatMap(([mediaType, media]) =>
      media.schema ? [[mediaType, flatten(document, media.schema)]] : [],
    ),
  );

/** Keeps only {@link OUTPUT_KEYS} of each node. */
const outputFacts = (facts: SchemaFacts): SchemaFacts =>
  Object.fromEntries(
    Object.entries(facts).map(([path, node]) => [
      path,
      Object.fromEntries(
        OUTPUT_KEYS.flatMap((key) => (node[key] === undefined ? [] : [[key, node[key]]])),
      ),
    ]),
  );

const operationFacts = (
  document: OpenAPIObject,
  operation: OperationObject,
  item: PathItemObject,
): OperationFacts => {
  const unread: string[] = [];
  /** The object itself, or undefined (noted in `unread`) when it is a `$ref`. */
  const read = <T extends object>(where: string, value: T | ReferenceObject): T | undefined => {
    if (!isReference(value)) return value;
    unread.push(`${where} (${value.$ref})`);
    return undefined;
  };

  const parameters: Record<string, ParameterFacts> = {};
  // Path-item parameters first: an operation's own parameter of the same name overrides it.
  for (const value of [...(item.parameters ?? []), ...(operation.parameters ?? [])]) {
    const parameter = read<ParameterObject>("a parameter", value);
    if (!parameter) continue;
    parameters[`${parameter.in} ${parameter.name}`] = {
      required: parameter.required === true,
      ...(parameter.style === undefined ? {} : { style: parameter.style }),
      ...(parameter.explode === undefined ? {} : { explode: parameter.explode }),
      schema: parameter.schema ? flatten(document, parameter.schema) : {},
    };
  }

  const responses: Record<string, ResponseFacts> = {};
  for (const [status, value] of Object.entries(operation.responses ?? {})) {
    if (!/^[234]\d\d$/.test(status)) continue;
    const response = read<ResponseObject>(`response ${status}`, value);
    if (!response) continue;
    responses[status] = {
      headers: Object.keys(response.headers ?? {}),
      content: Object.fromEntries(
        Object.entries(contentFacts(document, response.content)).map(([mediaType, facts]) => [
          mediaType,
          outputFacts(facts),
        ]),
      ),
    };
  }

  const security = (operation.security ?? document.security ?? []).map((requirement) => {
    const schemes = Object.keys(requirement).sort();
    return schemes.length > 0 ? schemes.join("+") : "none";
  });

  const body =
    operation.requestBody && read<RequestBodyObject>("the request body", operation.requestBody);
  return {
    security,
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
    ...(unread.length > 0 ? { unread } : {}),
  };
};

/** The facts about every operation stamped `x-stability: stable`. */
export const stableSurface = (document: OpenAPIObject): StableSurface =>
  Object.fromEntries(
    pathOperations(document)
      .filter(([, operation]) => operation["x-stability"] === "stable")
      .map(([key, operation, item]) => [key, operationFacts(document, operation, item)]),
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
 * pattern, format or multipleOf added or changed, and no default changed.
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
    for (const key of ["pattern", "format", "multipleOf"] as const) {
      if (now[key] !== undefined && now[key] !== old[key]) {
        problems.push(`${at}: ${key} ${old[key] === undefined ? "added" : "changed"}`);
      }
    }
    if (!same(old.default, now.default)) {
      problems.push(
        `${at}: default ${JSON.stringify(old.default) ?? "none"} became ${JSON.stringify(now.default) ?? "none"}`,
      );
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
 * Output (response bodies) keeps every field it had, with the same types and format,
 * required where it was required, every enum value it had, and no new variant of a union.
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
    if (old.format !== now.format) {
      problems.push(`${at}: format ${old.format ?? "none"} became ${now.format ?? "none"}`);
    }
    if (old.required && !now.required) problems.push(`${at}: no longer required`);
    const lost = (old.enum ?? []).filter((value) => now.enum && !now.enum.includes(value));
    if (lost.length > 0) problems.push(`${at}: enum lost ${JSON.stringify(lost)}`);
    const added = old.branches
      ? (now.branches ?? []).filter((label) => !old.branches?.includes(label))
      : [];
    if (added.length > 0) problems.push(`${at}: new variant ${added.join(", ")}`);
  }
  return problems;
};

const allowsAnonymous = (security: readonly string[]): boolean =>
  security.length === 0 || security.includes("none");

/**
 * Every way `current` breaks a promise `baseline` records, as readable lines (empty when
 * compatible). Anything `current` adds compatibly (an operation, an optional parameter, a
 * response field or header, an enum value, an error status) is no problem here; the
 * baseline test still requires it to be recorded.
 */
export const compatibilityProblems = (
  baseline: StableSurface,
  current: StableSurface,
): string[] => {
  const problems: string[] = [];
  for (const [key, after] of Object.entries(current)) {
    for (const what of after.unread ?? []) {
      problems.push(`${key}: ${what} is a $ref, which this check cannot read; write it inline`);
    }
  }
  for (const [key, before] of Object.entries(baseline)) {
    const after = current[key];
    if (!after) {
      problems.push(`${key}: removed, or no longer stable`);
      continue;
    }
    if (allowsAnonymous(before.security) && !allowsAnonymous(after.security)) {
      problems.push(`${key}: now requires credentials (${after.security.join(" or ")})`);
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

    for (const [status, old] of Object.entries(before.responses)) {
      const now = after.responses[status];
      if (!now) {
        problems.push(`${key}: status ${status} removed`);
        continue;
      }
      for (const header of old.headers) {
        if (!now.headers.includes(header))
          problems.push(`${key} ${status}: header ${header} removed`);
      }
      for (const [mediaType, body] of Object.entries(old.content)) {
        const nowBody = now.content[mediaType];
        if (!nowBody) problems.push(`${key} ${status} ${mediaType}: removed`);
        else problems.push(...outputProblems(`${key} ${status}`, body, nowBody));
      }
    }
  }
  return problems;
};

/**
 * The baseline file's text: indented JSON, with each leaf (a node's facts, a header list) on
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
