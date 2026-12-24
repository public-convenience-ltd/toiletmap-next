import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { feedbackBodySchema } from "../../src/routes/feedback";
import {
  baseMutationSchema,
  reportSchema,
  restoreSchema,
  searchQuerySchema,
} from "../../src/routes/loos/schemas";

const feedback = { text: "text", email: "", route: "/" };
const report = { reason: "other" };

/** Postgres refuses a NUL in text, so it has to be a 400 before the query. */
describe("NUL characters in free text", () => {
  it.each<[string, string, z.ZodType, object]>([
    ["toilet", "name", baseMutationSchema, {}],
    ["toilet", "notes", baseMutationSchema, {}],
    ["toilet", "paymentDetails", baseMutationSchema, {}],
    ["toilet", "removalReason", baseMutationSchema, {}],
    ["search", "search", searchQuerySchema, {}],
    ["search", "areaName", searchQuerySchema, {}],
    ["search", "area", searchQuerySchema, {}],
    ["search", "areaType", searchQuerySchema, {}],
    ["report", "details", reportSchema, report],
    ["restore", "details", restoreSchema, {}],
    ["feedback", "text", feedbackBodySchema, feedback],
    ["feedback", "email", feedbackBodySchema, feedback],
    ["feedback", "route", feedbackBodySchema, feedback],
  ])("%s: refuses one in %s", (_name, field, schema, body) => {
    const valid = field === "email" ? "a@example.org" : "text";
    expect(schema.safeParse({ ...body, [field]: valid }).success).toBe(true);
    const result = schema.safeParse({ ...body, [field]: `${valid}\u0000` });
    expect(result.error?.issues[0]?.path).toEqual([field]);
  });
});
