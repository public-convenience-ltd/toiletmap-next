/**
 * Zod never ships in the admin's browser bundle. The toilet-list island
 * (`src/admin/pages/loos/client/`, built by `vite.config.client.ts`) runs in the browser,
 * so nothing it loads may import Zod or `@toiletmap/api-contract`'s schema entry; types
 * come in with `import type`, and limits from the Zod-free `@toiletmap/api-contract/limits`.
 *
 * This walks the module graph from every entry of `vite.config.client.ts`: it parses each
 * module with Vite's own parser (so comments and spacing cannot hide an import), follows
 * every relative and workspace-package import that is not `import type` (resolved in Vite's
 * extension order), and fails on Zod, the schema entry, a computed specifier,
 * `import.meta.glob`, or a third-party package not in ZOD_FREE_PACKAGES. The test suite
 * does not build the island, so this reads source imports, not the built bundle;
 * `apps/toiletmap-client/src/apiContract.test.ts` is the site's equivalent.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve, sep } from "node:path";
import { parseSync } from "vite";
import { afterAll, describe, expect, it } from "vitest";
import clientConfig from "../../vite.config.client";

const SERVER = resolve(import.meta.dirname, "../..");
const PACKAGES = resolve(SERVER, "../../packages");

/** Third-party packages the island may load, each checked by hand to be Zod-free. */
const ZOD_FREE_PACKAGES = new Set(["hono/jsx", "hono/jsx/dom"]);

/** Imports Vite treats as assets, not modules, when the file they name exists. */
const ASSET = /\.(css|svg|png|jpe?g|webp|woff2?)$/;

/** Vite's default `resolve.extensions`, in the order it tries them. */
const EXTENSIONS = [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx", ".json"];

/** Stands in for `import.meta.glob(...)`, which bundles whatever its patterns match. */
const GLOB = "<import.meta.glob>";

type Reference = { specifier: string; typeOnly: boolean };
type Node = { type?: unknown; [key: string]: unknown };

/** Everything a module imports, re-exports, dynamically imports or requires. */
const moduleReferences = (code: string, fileName: string): Reference[] => {
  const lang = fileName.endsWith("x") ? "tsx" : "ts";
  const { program, errors } = parseSync(fileName, code, { lang });
  if (errors.length > 0) throw new Error(`${fileName}: ${errors[0]?.message}`);
  const refs: Reference[] = [];
  const literal = (node: unknown): string => {
    const n = node as Node | undefined;
    if (n?.type === "Literal" && typeof n.value === "string") return n.value;
    if (n?.type === "TemplateLiteral" && (n.expressions as unknown[]).length === 0) {
      return String((n.quasis as { value: { cooked: string } }[])[0]?.value.cooked);
    }
    return "<computed>";
  };

  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const n = node as Node;
    switch (n.type) {
      // `import { type A }` counts as a value import: it is the declaration that decides.
      case "ImportDeclaration":
        refs.push({ specifier: literal(n.source), typeOnly: n.importKind === "type" });
        break;
      case "ExportAllDeclaration":
      case "ExportNamedDeclaration":
        if (n.source)
          refs.push({ specifier: literal(n.source), typeOnly: n.exportKind === "type" });
        break;
      case "TSImportEqualsDeclaration": {
        const ref = n.moduleReference as Node;
        if (ref.type === "TSExternalModuleReference") {
          refs.push({ specifier: literal(ref.expression), typeOnly: n.importKind === "type" });
        }
        break;
      }
      case "ImportExpression":
        refs.push({ specifier: literal(n.source), typeOnly: false });
        break;
      case "CallExpression": {
        const callee = n.callee as Node;
        if (callee.type === "Identifier" && callee.name === "require") {
          refs.push({ specifier: literal((n.arguments as unknown[])[0]), typeOnly: false });
        }
        break;
      }
      // `import.meta.glob`, `import.meta.globEager` and the like, called or not.
      case "MemberExpression": {
        const object = n.object as Node;
        const property = n.property as Node;
        const name = property.type === "Identifier" ? property.name : property.value;
        const isImportMeta =
          object.type === "MetaProperty" &&
          (object.meta as Node).name === "import" &&
          (object.property as Node).name === "meta";
        if (isImportMeta && typeof name === "string" && name.startsWith("glob")) {
          refs.push({ specifier: GLOB, typeOnly: false });
        }
        break;
      }
    }
    for (const [key, value] of Object.entries(n)) if (key !== "parent") visit(value);
  };
  visit(program);
  return refs;
};

const isFile = (path: string) => existsSync(path) && statSync(path).isFile();

/** The source file a relative specifier names, as Vite resolves it. */
const resolveRelative = (from: string, specifier: string): string | null => {
  const base = resolve(dirname(from), specifier);
  const candidates = [
    base,
    ...EXTENSIONS.map((ext) => base + ext),
    ...EXTENSIONS.map((ext) => join(base, `index${ext}`)),
  ];
  return candidates.find(isFile) ?? null;
};

/** Whether an asset specifier names a file that exists (a bare one through Node's resolution). */
const assetExists = (specifier: string, from: string): boolean => {
  if (specifier.startsWith(".")) return isFile(resolve(dirname(from), specifier));
  try {
    return isFile(createRequire(from).resolve(specifier));
  } catch {
    return false;
  }
};

/** A workspace package's source file for `@toiletmap/<name>[/<sub>]`, from its `exports`. */
const resolveWorkspace = (specifier: string): string | null => {
  const [, name, sub] = /^@toiletmap\/([^/]+)(\/.+)?$/.exec(specifier) ?? [];
  const manifest = join(PACKAGES, String(name), "package.json");
  if (!name || !isFile(manifest)) return null;
  const exports = JSON.parse(readFileSync(manifest, "utf8")).exports as Record<string, string>;
  const target = exports[`.${sub ?? ""}`];
  return target ? resolve(PACKAGES, name, target) : null;
};

type Step = { next: string } | { offender: string } | null;

/** What a value import leads to: another module to walk, an offender, or nothing. */
const follow = (specifier: string, from: string): Step => {
  if (specifier === "<computed>") return { offender: "computed specifier" };
  if (specifier === GLOB) return { offender: "import.meta.glob" };
  // An asset-looking name that is not a file (`./x.css` for `x.css.ts`) is a module.
  if (ASSET.test(specifier) && assetExists(specifier, from)) return null;
  if (/^zod(\/|$)/.test(specifier)) return { offender: "Zod" };
  if (specifier.startsWith(".")) {
    const next = resolveRelative(from, specifier);
    return next ? { next } : { offender: "not found" };
  }
  if (
    specifier.startsWith("@toiletmap/api-contract") &&
    specifier !== "@toiletmap/api-contract/limits"
  ) {
    return { offender: "the schemas" };
  }
  if (specifier.startsWith("@toiletmap/")) {
    const next = resolveWorkspace(specifier);
    return next ? { next } : { offender: "not found" };
  }
  return ZOD_FREE_PACKAGES.has(specifier) ? null : { offender: "package not in ZOD_FREE_PACKAGES" };
};

const label = (file: string) => relative(SERVER, file).split(sep).join("/");

/** Walks the island from its entries; returns the modules reached and the offenders found. */
const walk = (entries: string[]) => {
  const seen = new Set<string>();
  const offenders: string[] = [];
  const queue = [...entries];
  for (let file = queue.shift(); file; file = queue.shift()) {
    if (seen.has(file)) continue;
    seen.add(file);
    if (file.endsWith(".json")) continue; // Data: it imports nothing.
    for (const { specifier, typeOnly } of moduleReferences(readFileSync(file, "utf8"), file)) {
      if (typeOnly) continue;
      const step = follow(specifier, file);
      if (step && "next" in step) queue.push(step.next);
      if (step && "offender" in step) {
        offenders.push(`${label(file)}: ${specifier} (${step.offender})`);
      }
    }
  }
  return { modules: [...seen].map(label), offenders };
};

const entries = Object.values(clientConfig.build?.rollupOptions?.input ?? {}) as string[];

describe("the island import scan", () => {
  const from = join(SERVER, "src/admin/pages/loos/client/Example.tsx");
  const offenders = (code: string) =>
    moduleReferences(code, from)
      .filter((ref) => !ref.typeOnly)
      .flatMap(({ specifier }) => {
        const step = follow(specifier, from);
        return step && "offender" in step ? [`${specifier} (${step.offender})`] : [];
      });

  it.each([
    ['import{z}from"zod"', "zod (Zod)"],
    ['import "zod"', "zod (Zod)"],
    ['import { type ZodType } from "zod"', "zod (Zod)"],
    ['const m = import(/* c */ "zod")', "zod (Zod)"],
    ["const m = import(`zod/mini`)", "zod/mini (Zod)"],
    ["const m = import(name)", "<computed> (computed specifier)"],
    ['const m = require("zod")', "zod (Zod)"],
    ['export * from "zod"', "zod (Zod)"],
    [
      'import { LooResponseSchema } from "@toiletmap/api-contract"',
      "@toiletmap/api-contract (the schemas)",
    ],
    [
      'export { x } from "@toiletmap/api-contract/loo"',
      "@toiletmap/api-contract/loo (the schemas)",
    ],
    ['import { x } from "./missing"', "./missing (not found)"],
    ['import { Hono } from "hono"', "hono (package not in ZOD_FREE_PACKAGES)"],
  ])("flags %s", (code, offender) => {
    expect(offenders(code)).toEqual([offender]);
  });

  it.each([
    'import type { LooResponse } from "@toiletmap/api-contract"',
    'export type { LooResponse } from "@toiletmap/api-contract"',
    'import { LOO_TEXT_MAX_LENGTH } from "@toiletmap/api-contract/limits"',
    'import { useState } from "hono/jsx"',
    'import "../../../styles/admin.css"',
    'type Z = typeof import("zod")',
    '// import { z } from "zod"',
    'const text = "import { z } from \\"zod\\""',
  ])("allows %s", (code) => {
    expect(offenders(code)).toEqual([]);
  });

  it("follows modules that a module imports", () => {
    const helpers = join(SERVER, "src/admin/pages/loos/helpers.ts");
    // helpers.ts is server code that imports Zod; reaching it from an entry must fail.
    expect(walk([helpers]).offenders).toContain("src/admin/pages/loos/helpers.ts: zod (Zod)");
  });
});

describe("the island walk, on fixture modules", () => {
  const dir = mkdtempSync(join(tmpdir(), "admin-island-imports-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  /** Writes `files` into a fresh folder and walks from its `entry.ts`. */
  const offendersOf = (name: string, files: Record<string, string>) => {
    const root = join(dir, name);
    for (const [file, code] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      writeFileSync(join(root, file), code);
    }
    return walk([join(root, "entry.ts")]).offenders.map((o) => o.slice(o.lastIndexOf("/") + 1));
  };

  it("flags import.meta.glob, which bundles the modules it matches", () => {
    expect(
      offendersOf("glob", {
        "entry.ts": 'const m = import.meta.glob("./x.ts", { eager: true });',
        "x.ts": 'export { z } from "zod";',
      }),
    ).toEqual(["entry.ts: <import.meta.glob> (import.meta.glob)"]);
    expect(offendersOf("glob-eager", { "entry.ts": 'import.meta.globEager("./x.ts");' })).toEqual([
      "entry.ts: <import.meta.glob> (import.meta.glob)",
    ]);
  });

  it("follows an asset-looking import that names a module, not a file", () => {
    expect(
      offendersOf("css-module", {
        "entry.ts": 'import { s } from "./x.css";',
        "x.css.ts": 'import { z } from "zod";\nexport const s = z.string();',
      }),
    ).toEqual(["x.css.ts: zod (Zod)"]);
  });

  it("resolves an extensionless import as Vite does, .js before .ts", () => {
    expect(
      offendersOf("extensions", {
        "entry.ts": 'import "./x";',
        "x.js": 'import "zod";',
        "x.ts": "export {};",
      }),
    ).toEqual(["x.js: zod (Zod)"]);
  });
});

describe("the admin island bundle", () => {
  it("has its entries in vite.config.client.ts", () => {
    expect(entries.map(label)).toContain("src/admin/pages/loos/client/index.client.tsx");
  });

  it("imports neither Zod nor the API contract's schemas, directly or through another module", () => {
    expect(walk(entries).offenders).toEqual([]);
  });

  it("is walked beyond the island's own folder", () => {
    // The walk reaches shared modules and workspace packages, so an import of Zod there counts.
    expect(walk(entries).modules).toEqual(
      expect.arrayContaining([
        "src/admin/components/ds.tsx",
        "src/admin/pages/loos/constants.ts",
        "../../packages/api-contract/src/limits.ts",
        "../../packages/opening-hours/src/index.ts",
      ]),
    );
  });
});
