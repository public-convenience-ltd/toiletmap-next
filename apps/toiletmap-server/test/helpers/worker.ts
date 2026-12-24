/**
 * Stand-ins for the Workers runtime: an ExecutionContext, the `caches.default`
 * edge cache, a Hono app with injected services and bindings for the app with
 * no database. Nothing here imports the worker (src/index.ts), so unit tests
 * stay light.
 */
import { Hono } from "hono";
import type { AppVariables, Env } from "../../src/types";

const unavailable = (what: string): never => {
  throw new Error(`${what} is not available in tests.`);
};

/**
 * An ExecutionContext. By default background work passed to `waitUntil` is not awaited. What the
 * worker never uses throws.
 */
export const createTestExecutionContext = (
  waitUntil: ExecutionContext["waitUntil"] = () => undefined,
): ExecutionContext => ({
  waitUntil,
  passThroughOnException: () => undefined,
  get exports() {
    return unavailable("ctx.exports");
  },
  get tracing() {
    return unavailable("ctx.tracing");
  },
  mapVirtualHost: () => unavailable("ctx.mapVirtualHost()"),
  abort: () => unavailable("ctx.abort()"),
  props: undefined,
});

/**
 * An ExecutionContext that keeps everything passed to `waitUntil`, so a test
 * can await background work (e.g. moderation alerts, edge-cache writes).
 */
export const createCapturingExecutionContext = () => {
  const tasks: Promise<unknown>[] = [];
  const ctx = createTestExecutionContext((promise) => {
    tasks.push(promise);
  });
  return { ctx, tasks, settle: () => Promise.allSettled(tasks) };
};

const cacheKey = (request: RequestInfo | URL) =>
  typeof request === "string" ? request : request instanceof URL ? request.href : request.url;

/**
 * Installs an in-memory stand-in for the Cloudflare `caches.default` Cache API.
 * `restore` puts back whatever was there before.
 */
export const installEdgeCache = () => {
  const store = new Map<string, Response>();
  const defaultCache: Pick<Cache, "match" | "put" | "delete"> = {
    match: (request) => Promise.resolve(store.get(cacheKey(request))?.clone()),
    put: (request, response) => {
      store.set(cacheKey(request), response.clone());
      return Promise.resolve();
    },
    delete: (request) => Promise.resolve(store.delete(cacheKey(request))),
  };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", {
    value: { default: defaultCache },
    configurable: true,
    writable: true,
  });
  return {
    store,
    restore: () => {
      if (previous) Object.defineProperty(globalThis, "caches", previous);
      else Reflect.deleteProperty(globalThis, "caches");
    },
  };
};

type AppEnv = { Variables: AppVariables; Bindings: Env };

/** `router` mounted at `path`, with `variables` (services, user) set on every request. */
export const appWith = (
  path: string,
  router: Hono<AppEnv>,
  variables: Partial<AppVariables> = {},
) => {
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    for (const [name, value] of Object.entries(variables)) {
      if (value !== undefined) c.set(name as keyof AppVariables, value as never);
    }
    await next();
  });
  app.route(path, router);
  return app;
};

/**
 * Bindings for `createApp` with no database: the connection string points at a
 * closed port and is never connected to (each test is answered before a query).
 */
export const offlineEnv = (overrides: Partial<Record<keyof Env, unknown>> = {}): Env =>
  ({
    ENVIRONMENT: "production",
    ALLOWED_ORIGINS: "",
    AUTH0_ISSUER_BASE_URL: "https://tenant.example/",
    TEST_HYPERDRIVE: { connectionString: "postgres://test@localhost:1/none" },
    ...overrides,
  }) as unknown as Env;
