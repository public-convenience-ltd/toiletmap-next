import { randomBytes } from "node:crypto";
import { expect } from "vitest";
import type { Env } from "../../../src/types";
import { getPrismaClient } from "../setup";
import { cleanupManager } from "./cleanup";
import { createFixtureFactory, uniqueLocation } from "./fixtures";
import type { QueuedBody, SavedLooBody } from "./response-types";
import { callApi, jsonRequest, readJson } from "./test-client";

const fixtures = createFixtureFactory();

type Headers = Record<string, string>;
type Options = { env?: Partial<Env>; ctx?: ExecutionContext };

/**
 * Each write that needs an account, sent against a fresh loo. `direct` is its status when it is
 * applied, `queuedType` the kind of change it is queued as.
 */
export const looWrites = [
  {
    name: "create",
    route: "POST /api/loos",
    direct: 201,
    queuedType: "create",
    send: (headers: Headers, options: Options = {}) =>
      callApi(
        "/api/loos",
        jsonRequest(
          "POST",
          { name: `Loo write ${randomBytes(4).toString("hex")}`, location: uniqueLocation() },
          headers,
        ),
        options,
      ),
  },
  {
    name: "edit",
    route: "PUT /api/loos/:id",
    direct: 200,
    queuedType: "update",
    send: async (headers: Headers, options: Options = {}) => {
      const loo = await fixtures.loos.create({ notes: "Before" });
      return callApi(
        `/api/loos/${loo.id}`,
        jsonRequest("PUT", { notes: "After" }, headers),
        options,
      );
    },
  },
  {
    name: "report",
    route: "POST /api/loos/:id/report",
    direct: 200,
    queuedType: "remove",
    send: async (headers: Headers, options: Options = {}) => {
      const loo = await fixtures.loos.create();
      return callApi(
        `/api/loos/${loo.id}/report`,
        jsonRequest("POST", { reason: "not_public" }, headers),
        options,
      );
    },
  },
  {
    name: "restore",
    route: "POST /api/loos/:id/restore",
    direct: 200,
    queuedType: "restore",
    send: async (headers: Headers, options: Options = {}) => {
      const loo = await fixtures.loos.create({ active: false });
      return callApi(`/api/loos/${loo.id}/restore`, jsonRequest("POST", {}, headers), options);
    },
  },
] as const;

/** Asserts a write applied directly, and tracks a created loo for cleanup. */
export const expectDirect = async (response: Response, status: number) => {
  expect(response.status).toBe(status);
  const body = await readJson<SavedLooBody & { queued?: boolean }>(response);
  expect(body.queued).toBeUndefined();
  if (status === 201) cleanupManager.trackLoo(body.id);
};

/** Asserts a write queued as `type`, tracks it for cleanup, and returns its answer and row. */
export const expectQueued = async (response: Response, type: string) => {
  expect(response.status).toBe(202);
  const body = await readJson<QueuedBody>(response);
  cleanupManager.trackPendingChange(body.id);
  expect(body.queued).toBe(true);
  const row = await getPrismaClient().pending_change.findUnique({ where: { id: body.id } });
  expect(row?.type).toBe(type);
  return { body, row };
};

/** Asserts a write refused for want of an account. */
export const expectRefused = async (response: Response, error = "sign_in_required") => {
  expect(response.status).toBe(401);
  const body = await readJson<{ error: string; message: string }>(response);
  expect(body.error).toBe(error);
  expect(body.message).toMatch(/sign/i);
};
