import type { ErrorResponse, ValidationErrorResponse } from "../../common/responses";
import type { AppContext } from "../../types";

export const badRequest = (c: AppContext, message: string, issues?: unknown) =>
  c.json(
    (issues
      ? {
          message,
          issues,
        }
      : { message }) satisfies ValidationErrorResponse,
    400,
  );

export const notFound = (c: AppContext, message: string) =>
  c.json({ message } satisfies ErrorResponse, 404);
