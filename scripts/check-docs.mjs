#!/usr/bin/env node
// Checks the repository's Markdown docs, with no dependencies:
// - relative links resolve to a tracked file or folder, and `#anchors` to a heading;
// - repository paths quoted in inline code (`apps/.../file.ts`) exist;
// - strings that only ever appear in stale docs are absent.
// Run from anywhere in the repository: `pnpm docs:check`. Prints `file:line: message` for
// each problem and exits 1 if there is any.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const root = execFileSync("git", ["rev-parse", "--show-toplevel"], { encoding: "utf8" }).trim();
process.chdir(root);

/** Tracked files, plus new files not yet added (so the check works before a commit). */
const files = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter(Boolean);
const fileSet = new Set(files);
const dirSet = new Set();
for (const file of files) {
  let dir = path.posix.dirname(file);
  while (dir !== "." && !dirSet.has(dir)) {
    dirSet.add(dir);
    dir = path.posix.dirname(dir);
  }
}
const exists = (p) => fileSet.has(p) || dirSet.has(p.replace(/\/$/, ""));

/** Docs not checked, with the reason. */
const SKIPPED_DOCS = [
  [/^apps\/toiletmap-client\/src\/content\//, "site content, edited through the CMS"],
  [/LaunchImage\.imageset\/README\.md$/, "Xcode template file"],
];

/** Quoted paths that need not exist in the repository, with the reason. */
const ALLOWED_PATH_PREFIXES = [
  ["src/generated/", "generated Prisma client (gitignored)"],
  ["test/integration/generated/", "generated Prisma client (gitignored)"],
  ["node_modules/", "installed packages"],
  ["public/admin/", "built admin islands (gitignored)"],
  ["dist/", "build output"],
  [".wrangler/", "Wrangler's local state"],
  ["e2e/.logs/", "Playwright web server logs (gitignored)"],
  ["e2e/.wrangler.e2e.ports.jsonc", "written by playwright.config.ts for other ports (gitignored)"],
  ["playwright-report/", "Playwright output"],
  ["test-results/", "Playwright output"],
  ["android/key.properties", "the app's signing config, never committed"],
  ["latest/", "R2 object keys of the dataset export"],
  ["archive/", "R2 object keys of the dataset export"],
  ["_state/", "R2 object keys of the dataset export"],
  ["toiletmap-exports/", "the R2 bucket"],
  ["exports/", "the legacy Vercel Blob prefix"],
  ["app/privacy.html", "a prerendered page in the build output"],
  ["toiletmap-design-system/", "the design system's package export names"],
];

/** Docs whose quoted paths are not checked, with the reason. */
const PATH_CHECK_SKIPPED = [
  [/^apps\/toiletmap-server\/test\/fixtures\/.*README\.md$/, "kept byte-identical; cites the legacy repository"],
];

/** Strings that only appear in stale docs. `allow` lists files where the string is correct. */
const BANNED = [
  { text: "KEEP_SUPABASE" },
  { text: "tests/e2e" },
  { text: "prisma-client.ts" },
  { text: "src/env.ts" },
  { text: "jsonwebtoken" },
  { text: "vanilla JavaScript", ignoreCase: true },
  { text: "Node.js 20" },
  { text: "Node.js 18" },
  { text: "/health/readiness", pattern: /\/health\/readiness(?!\.ts)/ },
  { text: "5 entries" },
  { text: "wrangler.toml" },
  { text: "toiletmap-server.git" },
  { text: "ONBOARDING.md" },
  { text: "docs/onboarding" },
  { text: "docs/authentication" },
  { text: "docs/getting-started" },
  { text: "src/auth/verify.ts" },
  { text: "@/generated" },
  { text: "Last Updated" },
  // Progress notes. The fixture README must stay byte-identical.
  {
    text: "Phase N",
    pattern: /\bPhase \d/,
    allow: ["apps/toiletmap-server/test/fixtures/legacy-graphql/README.md"],
  },
  // AGENTS.md explains why it is wrong.
  { text: "pnpm deploy", allow: ["AGENTS.md"] },
  // The Makefile was replaced by root pnpm scripts (#60). The client's `test:e2e` is still
  // Playwright, so only the server's old name is banned.
  { text: "Makefile" },
  {
    text: "make <target>",
    pattern:
      /\bmake (?:db|dev|test|build|deploy|setup|lint|prisma|token|cf|check|fix|format)-[a-z-]+/,
  },
  { text: "make check", pattern: /`make (?:check|lint|format|help)`/ },
  { text: "test-e2e.sh" },
  { text: "toiletmap-server test:e2e" },
];

const PATH_EXTENSIONS =
  /\.(md|ts|tsx|mts|js|mjs|cjs|json|jsonc|ya?ml|sql|sh|astro|css|dart|toml|html|txt|png|svg|prisma|example)$/;

const isSkipped = (file) => SKIPPED_DOCS.some(([pattern]) => pattern.test(file));
const docs = files.filter((file) => file.endsWith(".md") && !isSkipped(file));

/** Heading text with HTML tags removed, repeated until none are left. */
const stripTags = (text) => {
  let previous;
  let current = text;
  do {
    previous = current;
    current = current.replace(/<[^>]+>/g, "");
  } while (current !== previous);
  return current;
};

/** GitHub's heading slug: lower case, punctuation dropped, each space a hyphen. */
const slugify = (heading) =>
  stripTags(heading)
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/ /g, "-");

/** Lines outside fenced code blocks, with their 1-based numbers. */
const proseLines = (text) => {
  const out = [];
  let fence = null;
  text.split("\n").forEach((line, index) => {
    const match = line.match(/^\s*(`{3,}|~{3,})/);
    if (match) {
      if (!fence) fence = match[1][0];
      else if (match[1][0] === fence) fence = null;
      return;
    }
    if (!fence) out.push({ line, number: index + 1 });
  });
  return out;
};

const anchorCache = new Map();
const anchorsOf = (file) => {
  if (anchorCache.has(file)) return anchorCache.get(file);
  const anchors = new Set();
  const counts = new Map();
  for (const { line } of proseLines(readFileSync(file, "utf8"))) {
    const heading = line.match(/^#{1,6}\s+(.+?)\s*#*\s*$/);
    if (heading) {
      const base = slugify(heading[1]);
      const seen = counts.get(base) ?? 0;
      anchors.add(seen === 0 ? base : `${base}-${seen}`);
      counts.set(base, seen + 1);
    }
    for (const id of line.matchAll(/<a\s+(?:id|name)="([^"]+)"/g)) anchors.add(id[1]);
  }
  anchorCache.set(file, anchors);
  return anchors;
};

/** The workspace folder (`apps/x` or `packages/x`) a file is in, if any. */
const workspaceOf = (file) => file.match(/^((?:apps|packages)\/[^/]+)\//)?.[1];
const workspaces = [...dirSet].filter((dir) => /^(apps|packages)\/[^/]+$/.test(dir));

const problems = [];
const report = (file, number, message) => problems.push(`${file}:${number}: ${message}`);

for (const file of docs) {
  const dir = path.posix.dirname(file);
  const text = readFileSync(file, "utf8");

  text.split("\n").forEach((line, index) => {
    for (const banned of BANNED) {
      if (banned.allow?.includes(file)) continue;
      const found = banned.pattern
        ? banned.pattern.test(line)
        : banned.ignoreCase
          ? line.toLowerCase().includes(banned.text.toLowerCase())
          : line.includes(banned.text);
      if (found) report(file, index + 1, `stale text "${banned.text}"`);
    }
  });

  const checkPaths = !PATH_CHECK_SKIPPED.some(([pattern]) => pattern.test(file));
  for (const { line, number } of proseLines(text)) {
    const withoutCode = line.replace(/`[^`]*`/g, "");

    for (const link of withoutCode.matchAll(/!?\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)) {
      const target = link[1];
      if (/^(https?:|mailto:|tel:)/.test(target)) continue;
      const [rawPath, anchor] = target.split("#");
      const linked = rawPath
        ? path.posix.normalize(path.posix.join(dir, decodeURIComponent(rawPath)))
        : file;
      if (rawPath && !exists(linked)) {
        report(file, number, `broken link ${target}`);
        continue;
      }
      if (anchor !== undefined && linked.endsWith(".md") && !anchorsOf(linked).has(anchor)) {
        report(file, number, `missing anchor #${anchor} in ${linked}`);
      }
    }

    for (const span of checkPaths ? line.matchAll(/`([^`\n]+)`/g) : []) {
      const quoted = span[1].trim();
      if (
        !quoted.includes("/") ||
        /[\s<>*{}$|#:'"]/.test(quoted) ||
        /^(\/|~|http|\.\.\.)/.test(quoted) ||
        // A host name such as cdn.example.net/path, not a repository path.
        /^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(quoted) ||
        !(PATH_EXTENSIONS.test(quoted) || quoted.endsWith("/"))
      ) {
        continue;
      }
      const candidate = quoted.replace(/^\.\//, "");
      if (ALLOWED_PATH_PREFIXES.some(([prefix]) => candidate.startsWith(prefix))) continue;
      const bases = [dir, ".", workspaceOf(file), ...workspaces].filter(Boolean);
      const found = bases.some((base) => exists(path.posix.normalize(path.posix.join(base, candidate))));
      if (!found) report(file, number, `quoted path not in the repository: ${quoted}`);
    }
  }
}

if (problems.length > 0) {
  console.error(problems.join("\n"));
  console.error(`\n${problems.length} problem(s) in ${docs.length} Markdown files.`);
  process.exit(1);
}
console.log(`Docs check passed: ${docs.length} Markdown files.`);
