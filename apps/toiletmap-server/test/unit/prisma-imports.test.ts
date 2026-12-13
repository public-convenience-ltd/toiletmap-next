/**
 * AGENTS.md: the Prisma client and the `Prisma` namespace come from `src/prisma.ts`, which
 * picks the Workers or Node client. Type-only imports from `src/generated/prisma/client` are
 * fine. Never import from `node_modules/.prisma/`.
 */
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const serverDir = fileURLToPath(new URL("../../", import.meta.url));
const PRISMA_MODULE = "src/prisma.ts";
const GENERATED_DIRS = ["src/generated/", "test/integration/generated/"];

const sourceFiles = (dir: string): string[] =>
  readdirSync(join(serverDir, dir), { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) {
      return GENERATED_DIRS.includes(`${path}/`) || path === "test/fixtures"
        ? []
        : sourceFiles(path);
    }
    return /\.(ts|tsx|mts)$/.test(entry.name) ? [path] : [];
  });

type ModuleImport = { specifier: string; typeOnly: boolean };

/** The module specifiers a file imports or re-exports, and whether each is type-only. */
const importsOf = (code: string): ModuleImport[] => {
  const found: ModuleImport[] = [];
  for (const match of code.matchAll(
    /^\s*(?:import|export)\s+(type\s+)?[^;]*?\bfrom\s*["']([^"']+)["']/gm,
  )) {
    found.push({ specifier: match[2] ?? "", typeOnly: Boolean(match[1]) });
  }
  for (const match of code.matchAll(/^\s*import\s*["']([^"']+)["']/gm)) {
    found.push({ specifier: match[1] ?? "", typeOnly: false });
  }
  for (const match of code.matchAll(/(typeof\s+)?\bimport\(\s*["']([^"']+)["']\s*\)/g)) {
    found.push({ specifier: match[2] ?? "", typeOnly: Boolean(match[1]) });
  }
  return found;
};

const isGenerated = (file: string, specifier: string) => {
  if (!specifier.startsWith(".")) return false;
  const target = relative(serverDir, resolve(serverDir, dirname(file), specifier))
    .split(sep)
    .join("/");
  return GENERATED_DIRS.some((dir) => `${target}/`.startsWith(dir));
};

/** Why a file's import breaks the rule, or `null`. */
const violation = (file: string, { specifier, typeOnly }: ModuleImport): string | null => {
  if (/node_modules|(^|\/)\.prisma(\/|$)/.test(specifier)) {
    return "never import from node_modules/.prisma";
  }
  if (file === PRISMA_MODULE) return null;
  if (specifier.startsWith("@prisma/")) {
    return `create clients with ${PRISMA_MODULE} or src/with-prisma.ts`;
  }
  if (isGenerated(file, specifier) && !typeOnly) {
    return `use "import type" here, or get the client and Prisma from ${PRISMA_MODULE}`;
  }
  return null;
};

const violationsIn = (file: string, code: string) =>
  importsOf(code).flatMap((entry) => {
    const reason = violation(file, entry);
    return reason ? [`${file}: "${entry.specifier}": ${reason}`] : [];
  });

describe("Prisma imports", () => {
  it("follow the rules in src, test and scripts", () => {
    const files = ["src", "test", "scripts"].flatMap(sourceFiles);
    expect(files).toContain(PRISMA_MODULE);
    expect(files).toContain("test/integration/setup.ts");
    const found = files.flatMap((file) =>
      violationsIn(file, readFileSync(join(serverDir, file), "utf8")),
    );
    expect(found).toEqual([]);
  });

  it("are read the way the rules need", () => {
    const service = "src/services/loo/mutation.ts";
    expect(
      violationsIn(service, 'import type { Prisma } from "../../generated/prisma/client";'),
    ).toEqual([]);
    expect(violationsIn(service, 'import { Prisma } from "../../prisma";')).toEqual([]);
    expect(
      violationsIn(service, 'import {\n  Prisma,\n} from "../../generated/prisma/client";'),
    ).toHaveLength(1);
    expect(
      violationsIn(service, 'const m = await import("../../generated/prisma/client");'),
    ).toHaveLength(1);
    expect(violationsIn(service, 'import { PrismaClient } from "@prisma/client";')).toHaveLength(1);
    expect(
      violationsIn(
        "test/unit/x.test.ts",
        'import type { X } from "../../node_modules/.prisma/client";',
      ),
    ).toHaveLength(1);
    expect(
      violationsIn("test/unit/x.test.ts", 'import { createPrismaClient } from "../../src/prisma";'),
    ).toEqual([]);
  });
});
