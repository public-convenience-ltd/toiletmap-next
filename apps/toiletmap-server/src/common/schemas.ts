import { type OpeningTimes, OpeningTimesSchema } from "@toiletmap/api-contract";
import { z } from "zod";

/**
 * Opening times: seven days of `["HH:mm", "HH:mm"]` (open) or `[]` (closed), Monday
 * first, or null when unknown. Defined in @toiletmap/api-contract.
 */
export const openingTimesSchema = OpeningTimesSchema;

// Database records occasionally contain legacy or incomplete opening_times data.
// This schema gracefully falls back to null instead of throwing so searches don't explode.
export const openingTimesFromDbSchema = openingTimesSchema.catch(null);

export type { OpeningTimes };

export const nullableTrimmed = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s.length ? s : null))
    .nullable()
    .optional();

export const booleanField = z.boolean().nullable().optional();

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

export const jsonValueSchema: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.union([jsonValueSchema, z.null()])),
    z.record(z.string(), z.union([jsonValueSchema, z.null()])),
  ]),
);

export const normalizeOptionalOption = (value: unknown) => {
  if (typeof value !== "string") return value;
  const trimmed = value.trim().toLowerCase();
  return trimmed.length ? trimmed : undefined;
};

export const optionalTrimmedFilter = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .optional()
    .transform((value) => (value === undefined || value.length === 0 ? undefined : value));

const triStateOptions = ["true", "false", "unknown"] as const;
export const triStateFilterSchema = z
  .preprocess(normalizeOptionalOption, z.enum(triStateOptions).optional())
  .transform((value) => {
    if (!value) return undefined;
    if (value === "unknown") return null;
    return value === "true";
  });

const booleanOptions = ["true", "false", "any"] as const;
/**
 * `true`, `false` or `any` (case and surrounding whitespace ignored); absent or empty is `any`,
 * which applies no filter. The docs list `any` first (`.meta()`); the enum keeps its own
 * order because the 400 message lists the options in it.
 */
export const booleanFilterSchema = z
  .preprocess(normalizeOptionalOption, z.enum(booleanOptions).default("any"))
  .transform((value) => (value === "any" ? undefined : value === "true"))
  .meta({ enum: ["any", "true", "false"] });

/**
 * A number as a query parameter may write it, once surrounding whitespace is trimmed: an
 * optional sign, decimal digits with an optional fraction (`5`, `5.`, `.5`, `-0.12`) and an
 * optional exponent (`1e-7`, `2E+3`). The site sends `String(number)`, which uses an exponent
 * for very small values.
 */
const DECIMAL_NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

const NUMBER_FORMAT_RULES =
  "surrounding whitespace is ignored, and hexadecimal, binary and octal forms are refused. Empty counts as absent.";

/** {@link DECIMAL_NUMBER} for the API docs, for a parameter that takes any number. */
export const QUERY_NUMBER_FORMAT = `Written in decimal, with an optional sign, fraction and exponent (\`51.5\`, \`-0.12\`, \`.5\`, \`1e-7\`); ${NUMBER_FORMAT_RULES}`;

/** {@link DECIMAL_NUMBER} for the API docs, for a parameter that takes a whole number. */
export const QUERY_WHOLE_NUMBER_FORMAT = `A whole number, written in decimal; a fraction or exponent is allowed if the value is whole (\`25\`, \`25.0\`, \`2.5e1\`); ${NUMBER_FORMAT_RULES}`;

/**
 * The one way a number query parameter is read, before `schema` checks it: empty (or only
 * whitespace) is absent, so `schema` refuses it or takes its default, and a
 * {@link DECIMAL_NUMBER} is that number. `Number()` would also read `0x10`, `0b1` and `0o7`;
 * those become NaN, which `schema` refuses. Anything else (`abc`, `Infinity`, repeated
 * values) reaches `schema` as before and is refused there.
 */
export const queryNumber = <T extends z.ZodType>(schema: T) =>
  z.preprocess((value) => {
    if (typeof value !== "string") return value;
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) && !DECIMAL_NUMBER.test(trimmed) ? Number.NaN : parsed;
  }, schema);

/** A whole-number query parameter from `min` to `max`; absent or empty is `fallback`. */
export const createNumberParam = (min: number, max: number, fallback: number) =>
  queryNumber(
    z.coerce
      .number()
      .int()
      .min(min)
      .max(max, `must be between ${min} and ${max}`)
      .default(fallback),
  );
