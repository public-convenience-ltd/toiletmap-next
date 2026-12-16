import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guards for the two workers' wrangler.jsonc: previews must not share production's
 * rate-limit counters (the Nominatim budget among them: it lives on RATE_LIMIT_ADMIN), so a
 * preview cannot use up production's limits, and production must not serve per-version
 * preview URLs, which would serve any uploaded version outside the deploy pipeline.
 */

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const readRepoFile = (path: string) => readFileSync(`${repoRoot}${path}`, "utf8");

/** Removes // and /* *\/ comments outside strings, then trailing commas. */
const parseJsonc = (text: string): unknown => {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inString) {
      out += char;
      if (char === "\\") {
        out += text[++i] ?? "";
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === '"') {
      inString = true;
      out += char;
    } else if (char === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
    } else if (char === "/" && text[i + 1] === "*") {
      i = text.indexOf("*/", i + 2) + 1;
    } else {
      out += char;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
};

type RateLimit = { name: string; namespace_id: string };
type WorkerEnv = {
  name?: string;
  preview_urls?: boolean;
  workers_dev?: boolean;
  ratelimits?: RateLimit[];
  analytics_engine_datasets?: { binding: string; dataset: string }[];
  vars?: Record<string, string>;
};
type WranglerConfig = WorkerEnv & { env: Record<string, WorkerEnv> };

const serverConfig = parseJsonc(
  readRepoFile("apps/toiletmap-server/wrangler.jsonc"),
) as WranglerConfig;
const clientConfig = parseJsonc(
  readRepoFile("apps/toiletmap-client/wrangler.jsonc"),
) as WranglerConfig;

const namespaces = (env: WorkerEnv) =>
  Object.fromEntries((env.ratelimits ?? []).map((limit) => [limit.name, limit.namespace_id]));

describe("server rate-limit namespaces", () => {
  const production = namespaces(serverConfig.env.production);
  const preview = namespaces(serverConfig.env.preview);

  it("keeps the production namespace ids unchanged", () => {
    expect(production).toEqual({
      RATE_LIMIT_READ: "1000",
      RATE_LIMIT_WRITE: "1001",
      RATE_LIMIT_ADMIN: "1002",
      RATE_LIMIT_AUTH: "1003",
      RATE_LIMIT_ANON_WRITE: "1004",
    });
  });

  it("binds the same limiters in preview as in production", () => {
    expect(Object.keys(preview).sort()).toEqual(Object.keys(production).sort());
  });

  it("gives previews namespaces that production does not use (incl. the Nominatim budget)", () => {
    const productionIds = new Set(Object.values(production));
    for (const [name, id] of Object.entries(preview)) {
      expect(productionIds.has(id), `${name} shares namespace ${id} with production`).toBe(false);
    }
    expect(preview.RATE_LIMIT_ADMIN).not.toBe(production.RATE_LIMIT_ADMIN);
    expect(new Set(Object.values(preview)).size).toBe(Object.keys(preview).length);
  });
});

describe("legacy GraphQL usage counter", () => {
  it("is bound in production only", () => {
    expect(serverConfig.env.production.analytics_engine_datasets).toEqual([
      { binding: "LEGACY_GRAPHQL_USAGE", dataset: "toiletmap_legacy_graphql" },
    ]);
    expect(serverConfig.analytics_engine_datasets).toBeUndefined();
    for (const name of ["development", "preview"]) {
      expect(serverConfig.env[name]?.analytics_engine_datasets, name).toBeUndefined();
    }
  });
});

describe.each([
  ["toiletmap-server", serverConfig],
  ["toiletmap-client", clientConfig],
])("%s production worker", (workerName, config) => {
  it("is the production script name", () => {
    expect(config.env.production.name).toBe(workerName);
  });

  it("serves no per-version preview URLs", () => {
    expect(config.env.production.preview_urls).toBe(false);
  });

  it("keeps workers.dev on until the custom-domain cutover", () => {
    expect(config.env.production.workers_dev).toBe(true);
  });
});

describe.each([
  ["toiletmap-server", serverConfig],
  ["toiletmap-client", clientConfig],
])("%s local development config", (_workerName, config) => {
  // Only env.development (wrangler dev, astro dev) may name the local stack or the mock Auth0.
  const deployed = [
    ["top level", config] as const,
    ...Object.entries(config.env).filter(([name]) => name !== "development"),
  ];

  it("never points the top level or a deployed environment at a local server or the mock", () => {
    for (const [name, env] of deployed) {
      for (const [key, value] of Object.entries(env.vars ?? {})) {
        expect(value, `${name} ${key}`).not.toMatch(
          /localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0|test_client_id|test_client_secret/,
        );
      }
      expect(env.vars?.ENVIRONMENT, `${name} ENVIRONMENT`).not.toBe("development");
    }
  });

  it("points development at the mock Auth0 with the shared development client id", () => {
    const development = config.env.development;
    const vars = development?.vars ?? {};
    expect(vars.AUTH0_ISSUER_BASE_URL).toBe("http://127.0.0.1:44555/");
    // The same id in both: on localhost the workers share cookies, id_token included.
    expect(vars.AUTH0_CLIENT_ID).toBe("test_client_id");
    expect(vars.ENVIRONMENT).toBe("development");
    // Never deployed, and no URL to reach it by if someone tried.
    expect(development?.workers_dev).toBe(false);
    expect(development?.preview_urls).toBe(false);
  });
});

describe("place search secret (SITE_PROXY_SECRET)", () => {
  const LOCAL_VALUE = "local-dev-only";

  it("gives both workers the same local value in development only", () => {
    expect(serverConfig.env.development?.vars?.SITE_PROXY_SECRET).toBe(LOCAL_VALUE);
    expect(clientConfig.env.development?.vars?.SITE_PROXY_SECRET).toBe(LOCAL_VALUE);
  });

  it.each([
    ["toiletmap-server", "apps/toiletmap-server/wrangler.jsonc", serverConfig],
    ["toiletmap-client", "apps/toiletmap-client/wrangler.jsonc", clientConfig],
  ])(
    "is never a var outside development in %s (there it is only a secret)",
    (_name, path, config) => {
      const { env: _environments, ...topLevel } = config;
      for (const [name, env] of [
        ["top level", topLevel] as const,
        ...Object.entries(config.env).filter(([name]) => name !== "development"),
      ]) {
        expect(env.vars ?? {}, name).not.toHaveProperty("SITE_PROXY_SECRET");
        expect(JSON.stringify(env), name).not.toContain(LOCAL_VALUE);
      }
      // The local value appears once: in env.development.
      expect(readRepoFile(path).split(LOCAL_VALUE)).toHaveLength(2);
    },
  );
});

describe("admin site links (PUBLIC_SITE_URL)", () => {
  it("has no fixed value in preview, so a preview admin never links to the production site", () => {
    expect(serverConfig.env.preview.vars ?? {}).not.toHaveProperty("PUBLIC_SITE_URL");
  });

  it("is set by the preview deploy to the branch's own client", () => {
    const workflow = readRepoFile(".github/workflows/deploy-preview.yml");
    const branchClient = ["https://$", "{BRANCH}-toiletmap-client.gbtoiletmap.workers.dev"].join(
      "",
    );
    expect(workflow).toContain(`--var "PUBLIC_SITE_URL:${branchClient}"`);
  });
});

describe.each([
  ["toiletmap-server", serverConfig],
  ["toiletmap-client", clientConfig],
])("%s logs", (_workerName, config) => {
  // An invocation log holds the request's full URL. Query strings carry search
  // terms, coordinates and sign-in codes, which must never reach the logs.
  it("keeps Workers Logs on and Cloudflare's invocation logs off", () => {
    const { observability } = config as {
      observability?: { enabled?: boolean; logs?: { invocation_logs?: boolean } };
    };
    expect(observability?.enabled).toBe(true);
    expect(observability?.logs?.invocation_logs).toBe(false);
  });

  it("does not turn them back on in any environment", () => {
    for (const env of Object.values(config.env)) {
      expect(env).not.toHaveProperty("observability");
    }
  });
});

describe("package scripts", () => {
  it.each(["apps/toiletmap-server/package.json", "apps/toiletmap-client/package.json"])(
    "%s has no script that uploads versions to the production script name",
    (path) => {
      const { scripts } = JSON.parse(readRepoFile(path)) as { scripts: Record<string, string> };
      expect(scripts).not.toHaveProperty("deploy:preview");
      for (const command of Object.values(scripts)) {
        expect(command).not.toMatch(/wrangler versions upload/);
      }
    },
  );
});
