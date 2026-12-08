import { z } from "zod";

/*
 * The error bodies every route and middleware sends. Each place that builds one checks it
 * with `satisfies`, and the OpenAPI document (src/docs/components.ts) is generated from
 * these. Nothing parses with them.
 */

/** Any error: a message for people, and a code for programs when there is one. */
export const ErrorResponseSchema = z.object({
  message: z.string().meta({ example: "Route not found" }),
  error: z
    .string()
    .optional()
    .describe(
      "On most errors a short machine-readable code (such as `rate_limit_exceeded`); on an unexpected error (500), a sentence.",
    ),
});
export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

/**
 * A 400 for a request that failed validation. `issues` is Zod's `format()` tree, keyed by
 * field, which the site reads to place messages; it is not modelled here.
 */
export const ValidationErrorResponseSchema = z.intersection(
  ErrorResponseSchema,
  z.object({ issues: z.unknown().optional() }),
);
export type ValidationErrorResponse = z.infer<typeof ValidationErrorResponseSchema>;
