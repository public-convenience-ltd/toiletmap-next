import type { Context } from "hono";
import type { AppVariables, Env } from "../../types";

type AppContext = Context<{ Variables: AppVariables; Bindings: Env }>;

export const badRequest = (c: AppContext, message: string, issues?: unknown) =>
  c.json(
    issues
      ? {
          message,
          issues,
        }
      : { message },
    400,
  );

export const notFound = (c: AppContext, message: string) => c.json({ message }, 404);
