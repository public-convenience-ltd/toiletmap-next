import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import type { ValidationErrorResponse } from "./responses";

export const validate = <T extends z.ZodType>(
  target: "json" | "query" | "param" | "form" | "header" | "cookie",
  schema: T,
  message: string = "Invalid request",
) =>
  zValidator(target, schema, (result, c) => {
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
