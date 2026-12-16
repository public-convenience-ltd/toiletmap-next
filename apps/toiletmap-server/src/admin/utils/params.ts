/**
 * Schemas for admin query and form fields. A bad value never fails a page: each one falls
 * back to its default, so a stale or hand-edited URL still opens.
 */
import { z } from "zod";

/**
 * A 1-based page number, read as `Number.parseInt` reads it (" 2" and "2nd" are page 2).
 * Anything else, including a missing field or one that is not a string, is page 1.
 */
export const pageNumber = z
  .string()
  .transform((value) => Number.parseInt(value, 10))
  .pipe(z.number().positive())
  .catch(1);
