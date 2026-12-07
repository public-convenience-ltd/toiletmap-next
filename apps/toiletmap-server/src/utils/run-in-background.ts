import type { Context } from "hono";

/**
 * Hands `promise` to `waitUntil`, so it can finish after the response is
 * sent. Without an execution context (`app.request` in tests, some unit-test
 * harnesses) Hono throws; the promise then runs unattended.
 */
export const runInBackground = (c: Context, promise: Promise<unknown>): void => {
  try {
    c.executionCtx.waitUntil(promise);
  } catch {
    // No ExecutionContext: let it run unattended.
  }
};
