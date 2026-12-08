/**
 * The OpenAPI document's request and response schemas are generated from the Zod schemas
 * (src/docs/components.ts). These tests keep it that way: each request body is documented
 * by the very schema its route validates with, no hand-written component shadows a
 * generated one, every `$ref` resolves, and the hand-written query parameters name exactly
 * what the routes' strict query schemas accept.
 */
import type {
  OpenAPIObject,
  OperationObject,
  ParameterObject,
  ReferenceObject,
} from "openapi3-ts/oas31";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import {
  generateComponentSchemas,
  requestComponents,
  responseComponents,
} from "../../src/docs/components";
import { buildOpenApiDocument } from "../../src/docs/openapi";
import { feedbackBodySchema } from "../../src/routes/feedback";
import { geocodeQuerySchema } from "../../src/routes/geocode";
import {
  createMutationSchema,
  dumpQuerySchema,
  geohashParamSchema,
  geohashQuerySchema,
  idsQuerySchema,
  looIdParamSchema,
  proximitySchema,
  reportSchema,
  reportsQuerySchema,
  restoreSchema,
  searchQuerySchema,
  statisticsQuerySchema,
  updateMutationSchema,
  updatesQuerySchema,
} from "../../src/routes/loos/schemas";

const document: OpenAPIObject = JSON.parse(JSON.stringify(buildOpenApiDocument()));
const components = document.components?.schemas ?? {};

const operation = (path: string, method: "get" | "post" | "put"): OperationObject => {
  const op = document.paths?.[path]?.[method];
  if (!op) throw new Error(`No ${method.toUpperCase()} ${path} in the document`);
  return op;
};

const refName = (ref: string) => ref.replace("#/components/schemas/", "");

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

  it("serves each generated component as generated, with no hand-written copy", () => {
    const generated = generateComponentSchemas();
    const names = new Set([...Object.keys(requestComponents), ...Object.keys(responseComponents)]);
    expect(Object.keys(generated).sort()).toEqual([...names].sort());
    for (const name of names) {
      expect(components[name], name).toEqual(JSON.parse(JSON.stringify(generated[name])));
    }
  });

  it("documents each request body with the schema its route validates", () => {
    const bodies: [string, "post" | "put", keyof typeof requestComponents, z.ZodType][] = [
      ["/api/loos", "post", "CreateLooRequest", createMutationSchema],
      ["/api/loos/{id}", "put", "UpdateLooRequest", updateMutationSchema],
      ["/api/loos/{id}/report", "post", "ReportLooRequest", reportSchema],
      ["/api/loos/{id}/restore", "post", "RestoreLooRequest", restoreSchema],
      ["/api/feedback", "post", "FeedbackRequest", feedbackBodySchema],
    ];
    for (const [path, method, name, schema] of bodies) {
      expect(requestComponents[name], name).toBe(schema);
      const body = operation(path, method).requestBody;
      const content = body && "content" in body ? body.content : {};
      expect(Object.keys(content).length, `${method} ${path}`).toBeGreaterThan(0);
      for (const media of Object.values(content)) {
        expect((media.schema as ReferenceObject).$ref, `${method} ${path}`).toBe(
          `#/components/schemas/${name}`,
        );
      }
    }
  });

  it("lists exactly the parameters each route's strict schema accepts", () => {
    const routes: [string, "query" | "path", z.ZodObject][] = [
      ["/api/loos", "query", idsQuerySchema],
      ["/api/loos/updates", "query", updatesQuerySchema],
      ["/api/loos/{id}", "path", looIdParamSchema],
      ["/api/loos/{id}/reports", "path", looIdParamSchema],
      ["/api/loos/{id}/reports", "query", reportsQuerySchema],
      ["/api/loos/dump", "query", dumpQuerySchema],
      ["/api/loos/geohash/{geohash}", "path", geohashParamSchema],
      ["/api/loos/geohash/{geohash}", "query", geohashQuerySchema],
      ["/api/loos/proximity", "query", proximitySchema],
      ["/api/loos/search", "query", searchQuerySchema],
      ["/api/loos/statistics", "query", statisticsQuerySchema],
      ["/api/geocode", "query", geocodeQuerySchema],
    ];
    for (const [path, location, schema] of routes) {
      const documented = (operation(path, "get").parameters ?? []).filter(
        (p): p is ParameterObject => "in" in p && p.in === location,
      );
      const where = `GET ${path} ${location}`;
      expect(documented.map((p) => p.name).sort(), where).toEqual(Object.keys(schema.shape).sort());
      for (const parameter of documented) {
        // Required exactly when the schema refuses the parameter's absence.
        const optional = schema.shape[parameter.name].safeParse(undefined).success;
        expect(parameter.required ?? false, `${where} ${parameter.name}`).toBe(!optional);
      }
    }
  });
});
