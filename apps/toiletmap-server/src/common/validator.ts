import type { Env, MiddlewareHandler } from "hono";
import { validator } from "hono/validator";
import { z } from "zod";
import type { ErrorResponse, ValidationErrorResponse } from "./responses";

/** What Hono's validator parses as JSON (`jsonRegex` in hono/validator); anything else it reads as `{}`. */
const JSON_CONTENT_TYPE = /^application\/([a-z-.]+\+)?json(;\s*[a-zA-Z0-9-]+=([^;]+))*$/i;

/** Validates one part of the request with `schema`; the route reads the result with `c.req.valid(target)`. */
export const validate = <T extends z.ZodType, Target extends "json" | "query" | "param" | "form">(
  target: Target,
  schema: T,
  message: string = "Invalid request",
) => {
  const middleware = validator(target, async (value, c) => {
    const result = await schema.safeParseAsync(value);
    if (!result.success) {
      return c.json(
        {
          message,
          issues: z.formatError(result.error),
        } satisfies ValidationErrorResponse,
        400,
      );
    }
    return result.data;
  }) as MiddlewareHandler<
    Env,
    string,
    { in: { [K in Target]: z.input<T> }; out: { [K in Target]: z.output<T> } }
  >;
  if (target !== "json") return middleware;

  // A body with another content type would be validated as `{}`, its fields dropped: refuse it.
  // No body at all is still validated as `{}`.
  return (async (c, next) => {
    if (!JSON_CONTENT_TYPE.test(c.req.header("content-type") ?? "")) {
      // Runs after the route's body limit, so this read is bounded.
      if ((await c.req.arrayBuffer()).byteLength > 0) {
        return c.json(
          {
            message: "Send the request body as JSON (Content-Type: application/json)",
          } satisfies ErrorResponse,
          415,
        );
      }
    }
    return middleware(c, next);
  }) as typeof middleware;
};
