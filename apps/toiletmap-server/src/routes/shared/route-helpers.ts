import type { AppContext } from "../../types";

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
