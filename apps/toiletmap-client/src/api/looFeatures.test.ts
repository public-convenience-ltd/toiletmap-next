// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FEATURE_ICONS } from "./looFeatures";

/**
 * Feature labels come from FEATURE_LABELS (./looFeatures.ts), so that one feature has one name
 * on every page. This finds string literals in src/ that spell a label out instead. A sentence
 * that only mentions a feature (a form question, a hint, page prose) is allowed by name below.
 * Tests and developer-only code (dev/ folders) are not scanned.
 */
const src = resolve(import.meta.dirname, "..");

const LABEL = /baby[- ]chang(?:e|ing)|all[- ]gender|gender[- ]neutral|radar key|urinal only/i;

/** One-line string literals: "…", '…' and `…`. */
const LITERAL = /(["'`])((?:\\.|(?!\1)[^\\\n])*)\1/g;

/** [file under src/, the literal's text]: sentences that mention a feature, not labels. */
const ALLOWED: ReadonlyArray<readonly [string, string]> = [
  // The explorer's URL values (?feature=baby-change), which never change.
  ["api/explorer.ts", "baby-change"],
  ["api/explorer.ts", "all-gender"],
  // The form's questions and hints (LooForm.tsx).
  ["components/LooForm/LooForm.tsx", "Does it need a RADAR key?"],
  ["components/LooForm/LooForm.tsx", "RADAR keys open locked accessible toilets"],
  // The review sheet's full names (describeChanges.ts).
  ["components/ReviewChanges/describeChanges.ts", "Needs a RADAR key"],
  // The details panel's "These toilets are for…" phrase (format.ts).
  ["components/ToiletDetailsPanel/format.ts", "Men (urinal only)"],
  // A toilet page's description: the label as a compound adjective mid-sentence.
  ["utils/looSeo.ts", "gender-neutral"],
  // Page prose.
  [
    "pages/app.astro",
    "Show only accessible, free, all gender or baby changing toilets, or ones with a RADAR key.",
  ],
  [
    "pages/explorer/index.astro",
    "Explore the Toilet Map's data: how many public toilets are on the map, how many are accessible, free or have baby changing, coverage in every area, and a searchable list of every toilet.",
  ],
  // The dataset reference's field meanings.
  ["utils/datasetFields.ts", "Has baby changing facilities."],
  ["utils/datasetFields.ts", "Has gender-neutral toilets."],
  [
    "utils/datasetFields.ts",
    "A RADAR key (the National Key Scheme key that opens locked accessible toilets) is needed, usually for the accessible toilet.",
  ],
  [
    "utils/seo.ts",
    "Find public toilets near you across the UK, with opening hours, accessibility, baby changing and more. The Toilet Map is free, open data, kept up to date by people like you.",
  ],
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "dev" ? [] : sourceFiles(path);
    if (!/\.(?:tsx?|astro)$/.test(name) || /\.test\.tsx?$|\.testutil\.tsx?$/.test(name)) return [];
    return name === "looFeatures.ts" ? [] : [path];
  });
}

/** Every literal in src/ that names a feature, as [file, text]. */
function labelLiterals(root: string): [string, string][] {
  return sourceFiles(root).flatMap((path) => {
    const file = relative(root, path);
    return [...readFileSync(path, "utf8").matchAll(LITERAL)]
      .map((match) => match[2] as string)
      .filter((text) => LABEL.test(text))
      .map((text): [string, string] => [file, text]);
  });
}

describe("feature labels", () => {
  const found = labelLiterals(src);
  const key = ([file, text]: readonly [string, string]) => `${file}: ${text}`;

  it("are read from FEATURE_LABELS, not spelled out", () => {
    const allowed = new Set(ALLOWED.map(key));
    expect(found.map(key).filter((entry) => !allowed.has(entry))).toEqual([]);
  });

  it("allows only sentences that are still there", () => {
    const present = new Set(found.map(key));
    expect(ALLOWED.map(key).filter((entry) => !present.has(entry))).toEqual([]);
  });
});

describe("feature icons", () => {
  it("draw Gender neutral as a toilet, not as Women's or Men's icon", () => {
    expect(FEATURE_ICONS.allGender).toBe("toilet");
    const { women, men, allGender } = FEATURE_ICONS;
    expect(new Set([women, men, allGender]).size).toBe(3);
  });
});
