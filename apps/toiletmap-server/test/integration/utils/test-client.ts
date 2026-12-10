import { expect } from "vitest";
import type { z } from "zod";
import worker from "../../../src/index";
import type { Env } from "../../../src/types";
import { createTestExecutionContext } from "../../helpers/worker";
import { buildTestEnv } from "./env";

const baseUrl = "https://integration.test";

/** Invokes the Worker's fetch handler directly, without a network hop. */
export const callApi = (
  path: string,
  init?: RequestInit,
  options: { env?: Partial<Env>; ctx?: ExecutionContext } = {},
): Promise<Response> => {
  const request = new Request(`${baseUrl}${path}`, init);
  return worker.fetch(
    request,
    buildTestEnv(options.env),
    options.ctx ?? createTestExecutionContext(),
  );
};

/**
 * Parses a JSON response body as `T`.
 *
 * This is a test-only assertion of the response shape: the body is not
 * validated, so pair it with `expect(...)` checks on the fields that matter.
 */
export const readJson = async <T>(response: Response): Promise<T> => (await response.json()) as T;

/**
 * Like {@link readJson}, and checks the body is exactly `schema` (one of
 * `@toiletmap/api-contract`'s). The contract's objects let readers ignore unknown fields and
 * default some missing ones; the server must send exactly the contract, so parsing it must
 * neither drop a field, at any depth, nor add one.
 */
export const readContract = async <S extends z.ZodType>(
  response: Response,
  schema: S,
): Promise<z.output<S>> => {
  const body: unknown = await response.json();
  const parsed = schema.safeParse(body);
  expect(parsed.error?.issues, "the body does not parse with the contract").toBeUndefined();
  expect(body, "the body differs from the contract (an unknown or missing field)").toEqual(
    parsed.data,
  );
  return body as z.output<S>;
};

export const jsonRequest = (
  method: string,
  body: unknown,
  headers: Record<string, string> = {},
): RequestInit => ({
  method,
  headers: {
    "content-type": "application/json",
    ...headers,
  },
  body: JSON.stringify(body),
});
