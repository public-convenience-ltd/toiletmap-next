// @vitest-environment node
/**
 * Zod never ships to the browser. Browser code takes the API contract's types with
 * `import type` from `@toiletmap/api-contract`, and its limits from the Zod-free
 * `@toiletmap/api-contract/limits`. Only the worker modules in WORKER_ONLY parse
 * with Zod.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = import.meta.dirname;
const WORKER_ONLY = new Set(["utils/looPage.ts", "server/dataset.ts"]);

/** Specifiers that bring Zod with them when imported as a value. */
const ZOD_SPECIFIER = /^(zod(\/.*)?|@toiletmap\/api-contract)$/;

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|astro|js|mjs)$/.test(entry.name) && !/\.test(util)?\./.test(entry.name)
      ? [path]
      : [];
  });

/**
 * Every import, export-from and dynamic import of `source`, and whether it is
 * type-only. `import { type A }` is not: with verbatimModuleSyntax it still loads
 * the module.
 */
const moduleReferences = (source: string) => {
  const statements = source.matchAll(
    /\b(import|export)\s+(type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"']+)["']/g,
  );
  const dynamic = source.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g);
  return [
    ...[...statements].map((m) => ({ specifier: m[3], typeOnly: Boolean(m[2]) })),
    ...[...dynamic].map((m) => ({ specifier: m[1], typeOnly: false })),
  ];
};

describe("the API contract in browser code", () => {
  it("finds the imports it is guarding", () => {
    const refs = moduleReferences(
      'import type { A } from "@toiletmap/api-contract";\nimport { type B } from "zod";\n' +
        'export { C } from "@toiletmap/api-contract/limits";\nconst d = import("zod/mini");',
    );
    expect(refs).toEqual([
      { specifier: "@toiletmap/api-contract", typeOnly: true },
      { specifier: "zod", typeOnly: false },
      { specifier: "@toiletmap/api-contract/limits", typeOnly: false },
      { specifier: "zod/mini", typeOnly: false },
    ]);
  });

  it("only imports Zod or the schemas as types, outside the worker-only modules", () => {
    const offenders = sourceFiles(SRC).flatMap((file) => {
      const path = relative(SRC, file);
      if (WORKER_ONLY.has(path)) return [];
      return moduleReferences(readFileSync(file, "utf8"))
        .filter(({ specifier, typeOnly }) => ZOD_SPECIFIER.test(specifier) && !typeOnly)
        .map(({ specifier }) => `${path}: ${specifier}`);
    });
    expect(offenders).toEqual([]);
  });

  it("the worker-only modules still exist", () => {
    for (const path of WORKER_ONLY) expect(existsSync(join(SRC, path)), path).toBe(true);
  });

  it("the limits entry imports nothing", () => {
    const limits = readFileSync(
      resolve(SRC, "../../../packages/api-contract/src/limits.ts"),
      "utf8",
    );
    expect(moduleReferences(limits)).toEqual([]);
  });

  const assets = resolve(SRC, "../dist/client/_astro");
  it.skipIf(!existsSync(assets))(
    "no built browser chunk contains Zod (needs dist/ from `astro build`; skipped without it)",
    () => {
      const withZod = readdirSync(assets).filter(
        (name) => name.endsWith(".js") && readFileSync(join(assets, name), "utf8").includes("$Zod"),
      );
      expect(withZod).toEqual([]);
    },
  );
});
