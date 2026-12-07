// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * src/server/ is worker-only code. Browser code must never import it, even through a helper,
 * or worker code ends up in the client bundle. This follows the relative imports of every
 * TypeScript file under the browser folders and fails if any of them reaches src/server/.
 */
const src = resolve(import.meta.dirname, "..");
const serverDir = join(src, "server");
const BROWSER_DIRS = ["components", "api", "hooks", "lib"];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

function resolveImport(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ];
  return candidates.find((path) => existsSync(path) && statSync(path).isFile()) ?? null;
}

function relativeImports(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const specs = [...text.matchAll(/(?:from|import)\s*\(?\s*["'](\.{1,2}\/[^"']+)["']/g)].map(
    (match) => match[1] as string,
  );
  return specs.flatMap((spec) => resolveImport(file, spec) ?? []);
}

/** Each src/server/ file reachable from `start`, with the import chain that reaches it. */
function serverImports(start: string): string[] {
  const seen = new Set<string>([start]);
  const queue: string[][] = [[start]];
  const found: string[] = [];
  while (queue.length > 0) {
    const chain = queue.shift() as string[];
    const file = chain[chain.length - 1] as string;
    for (const next of relativeImports(file)) {
      if (seen.has(next)) continue;
      seen.add(next);
      const nextChain = [...chain, next];
      if (next.startsWith(`${serverDir}/`)) {
        found.push(nextChain.map((path) => relative(src, path)).join(" -> "));
      } else if (/\.tsx?$/.test(next)) {
        queue.push(nextChain);
      }
    }
  }
  return found;
}

describe("worker-only code", () => {
  it("is never imported by browser code", () => {
    const files = BROWSER_DIRS.flatMap((dir) => sourceFiles(join(src, dir)));
    expect(files.length).toBeGreaterThan(0);
    expect(files.flatMap(serverImports)).toEqual([]);
  });
});
