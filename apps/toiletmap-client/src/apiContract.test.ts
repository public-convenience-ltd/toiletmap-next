// @vitest-environment node
/**
 * Zod never ships to the browser. Browser code takes the API contract's types with
 * `import type` from `@toiletmap/api-contract`, and values only from its Zod-free entries
 * (ZOD_FREE: `@toiletmap/api-contract/limits` and `/geohash`). Only the server-only modules in SERVER_ONLY import
 * Zod or the schemas as values.
 *
 * Two checks. The source scan parses every module under src/ (and the frontmatter and
 * `<script>` blocks of `.astro` files) with the TypeScript parser, so comments, spacing,
 * dynamic imports and `require` cannot hide an import from it. It cannot see what a
 * module pulls in transitively. The built-bundle check can: it looks for Zod in every
 * `.js` file under `dist/client`, and it is the authoritative one. Without `dist/` it is
 * skipped locally and fails in CI, which builds the client first
 * (src/test/builtWorker.testutil.ts).
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { DIST_CLIENT, hasBuild } from "./test/builtWorker.testutil";

const SRC = import.meta.dirname;
const CONTRACT_SRC = resolve(SRC, "../../../packages/api-contract/src");

/** The contract's entries that import nothing, so browser code may import them as values. */
const ZOD_FREE = ["limits", "geohash"];

/** Modules that may import Zod or the schemas as values, and why that stays out of the browser. */
const SERVER_ONLY = new Map([
  ["server/loadLoo.ts", "parses toilet responses for the worker-rendered pages"],
  ["server/dataset.ts", "parses the dataset manifest in the worker"],
  ["server/writeAccess.ts", "parses the write-access answer for the worker-rendered pages"],
  ["server/contributions.ts", "parses the contributions answer for the worker-rendered page"],
  ["utils/contentSchemas.ts", "astro/zod content-collection schemas, run at build time only"],
]);

type Reference = { specifier: string; typeOnly: boolean };

/** Everything a module imports, re-exports, dynamically imports or requires. */
const moduleReferences = (code: string, fileName = "module.ts"): Reference[] => {
  const kind = fileName.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const file = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, false, kind);
  const refs: Reference[] = [];
  const literal = (node: ts.Node | undefined) =>
    node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
      ? node.text
      : undefined;

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node)) {
      // `import { type A }` is not type-only: with verbatimModuleSyntax it still loads the module.
      const typeOnly = node.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword;
      refs.push({ specifier: literal(node.moduleSpecifier) ?? "<computed>", typeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      refs.push({
        specifier: literal(node.moduleSpecifier) ?? "<computed>",
        typeOnly: node.isTypeOnly,
      });
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      refs.push({
        specifier: literal(node.moduleReference.expression) ?? "<computed>",
        typeOnly: node.isTypeOnly,
      });
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require"))
    ) {
      // A computed specifier could be anything, so it counts as an offender.
      refs.push({ specifier: literal(node.arguments[0]) ?? "<computed>", typeOnly: false });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return refs;
};

/** The code in an `.astro` file: its frontmatter and the bodies of its `<script>` blocks. */
const astroCode = (source: string) => {
  const frontmatter = /^\s*---\r?\n([\s\S]*?)\r?\n---/.exec(source)?.[1] ?? "";
  const scripts = [...source.matchAll(/<script\b[^>]*?(?<!\/)>([\s\S]*?)<\/script>/g)].map(
    (m) => m[1],
  );
  return [frontmatter, ...scripts];
};

const referencesIn = (file: string): Reference[] => {
  const source = readFileSync(file, "utf8");
  if (!file.endsWith(".astro")) return moduleReferences(source, file);
  return astroCode(source).flatMap((code) => moduleReferences(code));
};

/** Why a value import of `specifier` from `file` could bring Zod, or null if it cannot. */
const zodRisk = (specifier: string, file: string): string | null => {
  if (specifier === "<computed>") return "computed specifier";
  if (/^zod(\/|$)/.test(specifier) || specifier === "astro/zod") return "Zod";
  if (specifier.startsWith("@toiletmap/api-contract")) {
    return ZOD_FREE.some((entry) => specifier === `@toiletmap/api-contract/${entry}`)
      ? null
      : "the schemas";
  }
  if (specifier.startsWith(".")) {
    const target = resolve(dirname(file), specifier);
    const inContract = target === CONTRACT_SRC || target.startsWith(CONTRACT_SRC + sep);
    const entry = relative(CONTRACT_SRC, target).replace(/\.ts$/, "");
    if (inContract && !ZOD_FREE.includes(entry)) {
      return "the schemas, by path";
    }
  }
  return null;
};

const offendersIn = (refs: Reference[], file: string) =>
  refs
    .filter((ref) => !ref.typeOnly)
    .flatMap(({ specifier }) => {
      const risk = zodRisk(specifier, file);
      return risk ? [`${specifier} (${risk})`] : [];
    });

const sourceFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|astro|js|mjs)$/.test(entry.name) && !/\.test(util)?\./.test(entry.name)
      ? [path]
      : [];
  });

const filesUnder = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });

describe("the import scan", () => {
  const offenders = (code: string, file = join(SRC, "components/Example.tsx")) =>
    offendersIn(moduleReferences(code, file), file);

  it.each([
    ['import{z}from"zod"', "zod (Zod)"],
    ['import "zod"', "zod (Zod)"],
    ['import { type ZodType } from "zod"', "zod (Zod)"],
    ['const m = import(/* c */ "zod")', "zod (Zod)"],
    ["const m = import(`zod/mini`)", "zod/mini (Zod)"],
    ['const m = import("zod", { with: { type: "js" } })', "zod (Zod)"],
    ["const m = import(name)", "<computed> (computed specifier)"],
    ['const m = require("zod")', "zod (Zod)"],
    ['import { z } from "astro/zod"', "astro/zod (Zod)"],
    [
      'export { LooResponseSchema } from "@toiletmap/api-contract"',
      "@toiletmap/api-contract (the schemas)",
    ],
    [
      'import { LooResponseSchema } from "@toiletmap/api-contract/loo"',
      "@toiletmap/api-contract/loo (the schemas)",
    ],
    [
      'import { LooResponseSchema } from "../../../../packages/api-contract/src/loo"',
      "../../../../packages/api-contract/src/loo (the schemas, by path)",
    ],
  ])("flags %s", (code, offender) => {
    expect(offenders(code)).toEqual([offender]);
  });

  it.each([
    'import type { LooResponse } from "@toiletmap/api-contract"',
    'export type { LooResponse } from "@toiletmap/api-contract"',
    'import { LOO_TEXT_MAX_LENGTH } from "@toiletmap/api-contract/limits"',
    'import { LOO_TEXT_MAX_LENGTH } from "../../../../packages/api-contract/src/limits"',
    'import { decodeGeohash } from "@toiletmap/api-contract/geohash"',
    'import { decodeGeohash } from "../../../../packages/api-contract/src/geohash.ts"',
    'type Z = typeof import("zod")',
    '// import { z } from "zod"',
    '/* const m = import("zod") */',
    'const text = "import { z } from \\"zod\\""',
  ])("allows %s", (code) => {
    expect(offenders(code)).toEqual([]);
  });

  it("reads an .astro file's frontmatter and scripts, not its markup", () => {
    const code = astroCode(
      '---\nimport type { A } from "@toiletmap/api-contract";\n---\n<p>import "zod"</p>\n' +
        '<script is:inline set:html={x} />\n<script>import("zod/mini");</script>',
    );
    expect(
      code.flatMap((c) => offendersIn(moduleReferences(c), join(SRC, "pages/x.astro"))),
    ).toEqual(["zod/mini (Zod)"]);
  });
});

describe("the API contract in browser code", () => {
  it("only server-only modules import Zod or the schemas as values", () => {
    const found = sourceFiles(SRC).flatMap((file) => {
      const path = relative(SRC, file).split(sep).join("/");
      if (SERVER_ONLY.has(path)) return [];
      return offendersIn(referencesIn(file), file).map((offender) => `${path}: ${offender}`);
    });
    expect(found).toEqual([]);
  });

  it("the server-only modules still exist", () => {
    for (const path of SERVER_ONLY.keys()) expect(existsSync(join(SRC, path)), path).toBe(true);
  });

  it.each(ZOD_FREE)("the %s entry imports nothing", (entry) => {
    expect(moduleReferences(readFileSync(join(CONTRACT_SRC, `${entry}.ts`), "utf8"))).toEqual([]);
  });

  const built = DIST_CLIENT;
  it.skipIf(!hasBuild({ files: ["_astro"] }))(
    "no built browser file contains Zod (needs dist/ from `astro build`; skipped without it locally)",
    () => {
      const withZod = filesUnder(built)
        .filter((path) => path.endsWith(".js") && readFileSync(path, "utf8").includes("$Zod"))
        .map((path) => relative(built, path));
      expect(withZod).toEqual([]);
    },
  );
});
