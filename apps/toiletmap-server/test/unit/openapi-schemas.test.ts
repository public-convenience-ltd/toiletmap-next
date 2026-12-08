/**
 * The OpenAPI document's request and response schemas are generated from the Zod schemas
 * (src/docs/components.ts). These tests keep it honest:
 *
 * - every `$ref` resolves, and every component is generated except those in
 *   HAND_WRITTEN_COMPONENTS (none today);
 * - each loo route's validators are read from the router itself (`validate()` is mocked
 *   to tag its middleware), so a route that validates a body with another schema fails
 *   here, and its query and path parameters must be the ones generated from the schema it
 *   validates with, except those in HAND_WRITTEN_PARAMETERS;
 * - the constraints written by hand (in `.meta()`: id and geohash patterns, the removal
 *   categories, coordinate ranges, enum order; and the hand-written parameters) agree with
 *   what Zod accepts on sample values.
 */
import type {
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ReferenceObject,
  SchemaObject,
} from "openapi3-ts/oas31";
import { describe, expect, it, vi } from "vitest";
import type { z } from "zod";
import { LOO_ID_PATTERN } from "../../src/common/constants";
import {
  generateComponentSchemas,
  parametersFrom,
  requestComponents,
  responseComponents,
} from "../../src/docs/components";
import { buildOpenApiDocument } from "../../src/docs/openapi";
import { feedbackBodySchema } from "../../src/routes/feedback";
import { geocodeQuerySchema } from "../../src/routes/geocode";
import { loosRouter } from "../../src/routes/loos";
import {
  createMutationSchema,
  geohashParamSchema,
  idsQuerySchema,
  looIdSchema,
  reportSchema,
  updatesQuerySchema,
} from "../../src/routes/loos/schemas";
import { REMOVAL_CATEGORIES } from "../../src/services/loo/types";

/**
 * Components written by hand in src/docs/openapi.ts instead of generated from a Zod schema.
 * None today: give a new body a Zod schema in src/docs/components.ts (and `satisfies` where
 * a route builds it). Add a name here only with a comment saying why it cannot be generated.
 */
const HAND_WRITTEN_COMPONENTS: string[] = [];

/**
 * Query and path parameters written by hand in src/docs/openapi.ts instead of generated from
 * the schema their route validates with (`parametersFrom` in src/docs/components.ts), as
 * `METHOD path name`. Each must differ from what would be generated, and is checked against
 * the schema on sample values instead. Add one only with a comment saying why.
 */
const HAND_WRITTEN_PARAMETERS = new Set([
  // A comma list or repeated values: the transform splits and trims, which only the
  // documented patterns describe.
  "GET /api/loos ids",
  // Lenient: any value not listed means `true`, which an enum cannot say.
  "GET /api/loos/geohash/{geohash} active",
]);

type Target = "json" | "query" | "param";
type Tagged = { validated?: { target: Target; schema: z.ZodType } };

// Each validator middleware carries the schema it was given, so the test can read
// which schema each route validates with.
vi.mock("../../src/common/validator", () => ({
  validate: (target: Target, schema: z.ZodType) =>
    Object.assign(async (_c: unknown, next: () => Promise<void>) => next(), {
      validated: { target, schema },
    }),
}));

const document: OpenAPIObject = JSON.parse(JSON.stringify(buildOpenApiDocument()));
const components = document.components?.schemas ?? {};

type Method = "get" | "post" | "put";

const operation = (path: string, method: Method): OperationObject => {
  const op = document.paths?.[path]?.[method];
  if (!op) throw new Error(`No ${method.toUpperCase()} ${path} in the document`);
  return op;
};

const refName = (ref: string) => ref.replace("#/components/schemas/", "");

const property = (name: string, key: string) =>
  ((components[name] as SchemaObject).properties?.[key] ?? {}) as SchemaObject;

/** Every validator on the loo router, with its path as the document writes it. */
const looValidators = loosRouter.routes.flatMap(({ method, path, handler }) => {
  const validated = (handler as Tagged).validated;
  if (!validated) return [];
  const documentPath = `/api/loos${path === "/" ? "" : path}`.replace(/:(\w+)/g, "{$1}");
  return [{ method: method.toLowerCase() as Method, path: documentPath, ...validated }];
});

/** Request values as a query string or path delivers them. */
const wire = (value: unknown) => String(value);

/**
 * Sample values a documented parameter schema says are accepted (`ok: true`) or
 * refused, from its numeric limits, lengths, enum and example.
 */
const samplesFor = (schema: SchemaObject, lenientEnum: boolean) => {
  const samples: { value: string; ok: boolean; rule: string }[] = [];
  const step = schema.type === "integer" ? 1 : 0.5;
  const { minimum, maximum, exclusiveMinimum, minLength, maxLength } = schema;
  if (typeof minimum === "number") {
    samples.push({ value: wire(minimum), ok: true, rule: "minimum" });
    samples.push({ value: wire(minimum - step), ok: false, rule: "minimum" });
  }
  if (typeof exclusiveMinimum === "number") {
    samples.push({ value: wire(exclusiveMinimum), ok: false, rule: "exclusiveMinimum" });
    samples.push({ value: wire(exclusiveMinimum + step), ok: true, rule: "exclusiveMinimum" });
  }
  if (typeof maximum === "number") {
    samples.push({ value: wire(maximum), ok: true, rule: "maximum" });
    samples.push({ value: wire(maximum + step), ok: false, rule: "maximum" });
  }
  if (schema.type === "integer") {
    const low = minimum ?? (typeof exclusiveMinimum === "number" ? exclusiveMinimum + 1 : 0);
    samples.push({ value: wire(low + 0.5), ok: false, rule: "integer" });
  }
  // "0" is a hex digit and a base32 geohash character, so only the length is wrong.
  if (typeof minLength === "number") {
    samples.push({ value: "0".repeat(minLength), ok: true, rule: "minLength" });
    if (minLength > 0)
      samples.push({ value: "0".repeat(minLength - 1), ok: false, rule: "minLength" });
  }
  if (typeof maxLength === "number") {
    samples.push({ value: "0".repeat(maxLength), ok: true, rule: "maxLength" });
    samples.push({ value: "0".repeat(maxLength + 1), ok: false, rule: "maxLength" });
  }
  for (const value of schema.enum ?? [])
    samples.push({ value: wire(value), ok: true, rule: "enum" });
  if (schema.enum && !lenientEnum) samples.push({ value: "not-listed", ok: false, rule: "enum" });
  if (schema.example !== undefined) {
    samples.push({ value: wire(schema.example), ok: true, rule: "example" });
  }
  return samples;
};

// Documented as accepting any value: absent, or anything not listed, means `true`.
const LENIENT_ENUMS = new Set(["GET /api/loos/geohash/{geohash} active"]);

/**
 * The documented parameters in `location` are the ones generated from the schema, in its
 * key order, except those in HAND_WRITTEN_PARAMETERS. Every one has a description, is
 * required exactly when the schema refuses its absence, and its limits, enum, example and
 * default agree with what the schema accepts (which also checks what `.meta()` overrides).
 * Returns the HAND_WRITTEN_PARAMETERS labels it met.
 */
const expectParametersMatch = (
  where: string,
  op: OperationObject,
  location: "query" | "path",
  schema: z.ZodObject,
): string[] => {
  const documented = (op.parameters ?? []).filter(
    (p): p is ParameterObject => "in" in p && p.in === location,
  );
  const generated = parametersFrom(schema, location);
  const handWrittenLabels: string[] = [];
  const expected = generated.map((parameter) => {
    const label = `${where} ${parameter.name}`;
    if (!HAND_WRITTEN_PARAMETERS.has(label)) return parameter;
    handWrittenLabels.push(label);
    const handWritten = documented.find((p) => p.name === parameter.name);
    expect(handWritten, `${label} is hand-written, so differs from the generated one`).not.toEqual(
      parameter,
    );
    return handWritten;
  });
  expect(documented, where).toEqual(expected);
  for (const parameter of documented) {
    const field = schema.shape[parameter.name] as z.ZodType;
    const label = `${where} ${parameter.name}`;
    // A field without `.describe()` would generate a parameter with no description.
    expect(parameter.description?.trim(), `${label} description`).toBeTruthy();
    const absent = field.safeParse(undefined);
    expect(parameter.required ?? false, `${label} required`).toBe(!absent.success);
    const documentedSchema = (parameter.schema ?? {}) as SchemaObject;
    const lenient = LENIENT_ENUMS.has(label);
    for (const sample of samplesFor(documentedSchema, lenient)) {
      expect(field.safeParse(sample.value).success, `${label} ${sample.rule} ${sample.value}`).toBe(
        sample.ok,
      );
    }
    // A documented enum lists every value the schema accepts (in any order).
    if (documentedSchema.enum && !lenient) {
      const issue = field
        .safeParse("not-listed")
        .error?.issues.find((i) => i.code === "invalid_value");
      expect([...documentedSchema.enum].map(String).sort(), `${label} enum`).toEqual(
        (issue?.values ?? []).map(String).sort(),
      );
    }
    // Leaving the parameter out behaves as sending its documented default.
    if (documentedSchema.default !== undefined) {
      expect(absent.success, `${label} default`).toBe(true);
      expect(absent.data, `${label} default`).toEqual(
        field.safeParse(wire(documentedSchema.default)).data,
      );
    }
  }
  return handWrittenLabels;
};

describe("OpenAPI schemas", () => {
  it("resolves every $ref to a component", () => {
    const refs = new Set<string>();
    const walk = (node: unknown) => {
      if (Array.isArray(node)) node.forEach(walk);
      else if (node && typeof node === "object") {
        for (const [key, value] of Object.entries(node)) {
          if (key === "$ref" && typeof value === "string") refs.add(value);
          else walk(value);
        }
      }
    };
    walk(document);
    expect(refs.size).toBeGreaterThan(0);
    for (const ref of refs) {
      expect(ref, ref).toMatch(/^#\/components\/schemas\/[A-Za-z]+$/);
      expect(components, ref).toHaveProperty([refName(ref)]);
    }
  });

  it("writes no component by hand beyond HAND_WRITTEN_COMPONENTS", () => {
    const generated = new Set([
      ...Object.keys(requestComponents),
      ...Object.keys(responseComponents),
    ]);
    const handWritten = Object.keys(components).filter((name) => !generated.has(name));
    expect(handWritten.sort()).toEqual([...HAND_WRITTEN_COMPONENTS].sort());
  });

  it("serves each generated component as generated, with no hand-written copy", () => {
    const generated = generateComponentSchemas();
    const names = new Set([...Object.keys(requestComponents), ...Object.keys(responseComponents)]);
    expect(Object.keys(generated).sort()).toEqual([...names].sort());
    for (const name of names) {
      expect(components[name], name).toEqual(JSON.parse(JSON.stringify(generated[name])));
    }
  });

  it("documents each loo route's body with the schema the route validates", () => {
    const bodies = looValidators.filter((v) => v.target === "json");
    expect(bodies.length).toBeGreaterThan(0);
    const documented = Object.entries(document.paths ?? {}).flatMap(([path, item]) =>
      (["post", "put"] as const)
        .filter((method) => path.startsWith("/api/loos") && item[method]?.requestBody)
        .map((method) => `${method} ${path}`),
    );
    expect(bodies.map((v) => `${v.method} ${v.path}`).sort()).toEqual(documented.sort());
    for (const { method, path, schema } of bodies) {
      const body = operation(path, method).requestBody;
      const content = body && "content" in body ? body.content : {};
      expect(Object.keys(content).length, `${method} ${path}`).toBeGreaterThan(0);
      for (const media of Object.values(content)) {
        const name = refName((media.schema as ReferenceObject).$ref);
        expect(requestComponents[name as keyof typeof requestComponents], name).toBe(schema);
      }
    }
  });

  it("documents the feedback body with the schema the route parses", () => {
    // The feedback route parses with feedbackBodySchema itself rather than validate().
    expect(requestComponents.FeedbackRequest).toBe(feedbackBodySchema);
    const body = operation("/api/feedback", "post").requestBody;
    const content = body && "content" in body ? body.content : {};
    for (const media of Object.values(content)) {
      expect((media.schema as ReferenceObject).$ref).toBe("#/components/schemas/FeedbackRequest");
    }
  });

  const parameterValidators = looValidators.filter((v) => v.target !== "json");

  /** Checks every loo route's parameters; returns the hand-written labels met. */
  const expectLooParametersMatch = () =>
    parameterValidators.flatMap(({ method, path, target, schema }) =>
      expectParametersMatch(
        `${method.toUpperCase()} ${path}`,
        operation(path, method),
        target === "param" ? "path" : "query",
        schema as z.ZodObject,
      ),
    );

  // The geocode route parses with geocodeQuerySchema itself rather than validate().
  const expectGeocodeParametersMatch = () =>
    expectParametersMatch(
      "GET /api/geocode",
      operation("/api/geocode", "get"),
      "query",
      geocodeQuerySchema,
    );

  it("documents each loo route's parameters as generated from the schema it validates with", () => {
    expect(parameterValidators.length).toBeGreaterThan(0);
    expectLooParametersMatch();
    // And no documented loo operation has path or query parameters that nothing validates.
    for (const [path, item] of Object.entries(document.paths ?? {})) {
      if (!path.startsWith("/api/loos")) continue;
      for (const method of ["get", "post", "put"] as const) {
        for (const parameter of item[method]?.parameters ?? []) {
          const where = (parameter as ParameterObject).in;
          if (where !== "path" && where !== "query") continue;
          const location = where === "path" ? "param" : "query";
          expect(
            parameterValidators.some(
              (v) => v.method === method && v.path === path && v.target === location,
            ),
            `${method.toUpperCase()} ${path} ${location}`,
          ).toBe(true);
        }
      }
    }
  });

  it("documents the geocode query as generated from the schema the route parses with", () => {
    expectGeocodeParametersMatch();
  });

  it("lists only hand-written parameters that the routes have", () => {
    const met = [...expectLooParametersMatch(), ...expectGeocodeParametersMatch()];
    expect(met.sort()).toEqual([...HAND_WRITTEN_PARAMETERS].sort());
  });
});

describe("OpenAPI constraints written by hand agree with Zod", () => {
  const hex = "0123456789abcdef01234567";
  // Surrounding whitespace is left out: looIdSchema trims it, the pattern describes the
  // id itself. The parameter descriptions say ids are matched with case ignored.
  const idSamples = [
    hex,
    hex.toUpperCase(),
    "0123456789ABCdef01234567",
    hex.slice(1),
    `${hex}0`,
    "g".repeat(24),
    `${hex.slice(0, 23)}z`,
    `0x${hex.slice(2)}`,
    "",
  ];
  const matches = (schema: SchemaObject, value: string) =>
    new RegExp(schema.pattern ?? "").test(value) &&
    value.length >= (schema.minLength ?? 0) &&
    value.length <= (schema.maxLength ?? Number.POSITIVE_INFINITY);

  it("documents the id a caller may send as looIdSchema accepts it", () => {
    const documented = operation("/api/loos/{id}", "get").parameters?.[0] as ParameterObject;
    const schema = documented.schema as SchemaObject;
    for (const value of idSamples) {
      expect(looIdSchema.safeParse(value).success, value).toBe(matches(schema, value));
    }
  });

  it("documents the geohash prefixes geohashParamSchema accepts", () => {
    const documented = operation("/api/loos/geohash/{geohash}", "get").parameters?.find(
      (p): p is ParameterObject => "name" in p && p.name === "geohash",
    );
    const schema = documented?.schema as SchemaObject;
    // Surrounding whitespace is left out, as for ids: the schema trims it.
    for (const value of [
      "gcpv",
      "gcpvj",
      "GCPVJ",
      "GcPvJ",
      "0123",
      "gcpvjzzzzzzz",
      "gcp",
      "gcpvjzzzzzzzz",
      "gcpa",
      "gcpi",
      "gcpl",
      "gcpo",
      "GCPA",
      "gc%v",
      "gc_v",
      "",
    ]) {
      expect(geohashParamSchema.shape.geohash.safeParse(value).success, value).toBe(
        matches(schema, value),
      );
    }
  });

  it("documents the id the server sends as the ids it stores", () => {
    const schema = property("Loo", "id");
    for (const value of idSamples) {
      expect(matches(schema, value), value).toBe(LOO_ID_PATTERN.test(value));
      const parsed = looIdSchema.safeParse(value);
      if (parsed.success) expect(matches(schema, parsed.data), value).toBe(true);
    }
  });

  it("documents the ?ids= values idsQuerySchema accepts", () => {
    const ids = operation("/api/loos", "get").parameters?.find(
      (p): p is ParameterObject => "name" in p && p.name === "ids",
    );
    const [single, repeated] = ((ids?.schema as SchemaObject | undefined)?.oneOf ??
      []) as SchemaObject[];
    const value = new RegExp(single?.pattern ?? "");
    const repeatedValue = new RegExp((repeated?.items as SchemaObject | undefined)?.pattern ?? "");
    const other = "89ABCDEF0123456701234567";
    for (const ids of [
      hex,
      `${hex},${other}`,
      `${hex}, ${other}`,
      `${hex},${other},`,
      `,${hex}`,
      ` ${hex} `,
      `${hex},,${other}`,
      `${hex},${hex}`,
      `${hex}\t,\n${other}`,
      `${hex};${other}`,
      `${hex} ${other}`,
      `${hex}${other}`,
      `${hex},xyz`,
      hex.slice(1),
      "",
      ",",
      " , ",
    ]) {
      expect(idsQuerySchema.safeParse({ ids }).success, JSON.stringify(ids)).toBe(value.test(ids));
    }
    // Repeated: each value matches the repeated-value pattern, and one holds at least one id.
    for (const ids of [
      [hex, other],
      [` ${hex}`, other],
      [`${hex},${other}`, hex],
      [hex, ""],
      [hex, ","],
      ["", ""],
      [hex, `${other};`],
      [hex, "xyz"],
    ]) {
      const documented = ids.every((v) => repeatedValue.test(v)) && ids.some((v) => value.test(v));
      expect(idsQuerySchema.safeParse({ ids }).success, JSON.stringify(ids)).toBe(documented);
    }
  });

  it("lists the removal categories a report accepts", () => {
    expect(property("Loo", "removalCategory").enum).toEqual([...REMOVAL_CATEGORIES, null]);
    expect(property("ReportLooRequest", "reason").enum).toEqual([...REMOVAL_CATEGORIES]);
    const reason = reportSchema.shape.reason;
    for (const value of REMOVAL_CATEGORIES) {
      expect(reason.safeParse(value).success, value).toBe(true);
    }
    for (const value of ["closed", "", null]) expect(reason.safeParse(value).success).toBe(false);
  });

  it("gives the coordinate ranges a write accepts", () => {
    const location = createMutationSchema.shape.location;
    for (const [axis, other] of [
      ["lat", "lng"],
      ["lng", "lat"],
    ] as const) {
      const { minimum, maximum } = property("Coordinates", axis);
      expect(typeof minimum, axis).toBe("number");
      expect(typeof maximum, axis).toBe("number");
      const at = (value: number) => location.safeParse({ [axis]: value, [other]: 1 }).success;
      expect(at(minimum as number), `${axis} ${minimum}`).toBe(true);
      expect(at(maximum as number), `${axis} ${maximum}`).toBe(true);
      expect(at((minimum as number) - 0.001), `${axis} below ${minimum}`).toBe(false);
      expect(at((maximum as number) + 0.001), `${axis} above ${maximum}`).toBe(false);
    }
  });

  it("accepts a `since` cursor in UTC with a trailing Z only, as documented", () => {
    const since = updatesQuerySchema.shape.since;
    const cursor = new Date(Date.now() - 60_000).toISOString();
    expect(since.safeParse(cursor).success).toBe(true);
    expect(since.safeParse(cursor.replace("Z", "+00:00")).success).toBe(false);
  });
});
