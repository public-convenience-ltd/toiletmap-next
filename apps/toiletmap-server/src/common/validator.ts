import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ErrorResponse, ValidationErrorResponse } from "./responses";

/** What Hono's validator parses as JSON (`jsonRegex` in hono/validator); anything else it reads as `{}`. */
const JSON_CONTENT_TYPE = /^application\/([a-z-.]+\+)?json(;\s*[a-zA-Z0-9-]+=([^;]+))*$/i;

export const validate = <T extends z.ZodType>(
  target: "json" | "query" | "param" | "form" | "header" | "cookie",
  schema: T,
  message: string = "Invalid request",
) => {
  const middleware = zValidator(target, schema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          message,
          issues: z.formatError(result.error),
        } satisfies ValidationErrorResponse,
        400,
      );
    }
  });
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
