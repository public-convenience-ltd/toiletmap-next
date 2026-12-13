import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * A small CSS reader for tests: the style rules of a stylesheet with their at-rule context and
 * declarations, so tests can check what a rule says rather than how its source is formatted.
 * The design system's, the client's and the server's CSS tests all use it.
 */

export interface CssRule {
  /** Enclosing at-rule preludes, outermost first (whitespace collapsed), e.g. "@media (hover: hover)". */
  at: string[];
  selectors: string[];
  declarations: Record<string, string>;
}

const collapse = (text: string) =>
  text.replace(/\s+/g, " ").replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").trim();

/** Splits on `separator` outside parentheses. */
function splitTopLevel(text: string, separator: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (c === separator && depth === 0) {
      parts.push(text.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(text.slice(start));
  return parts.map(collapse).filter(Boolean);
}

export function parseCss(source: string): CssRule[] {
  const css = source.replace(/\/\*[\s\S]*?\*\//g, "");
  const rules: CssRule[] = [];
  const walk = (from: number, to: number, at: string[]) => {
    let i = from;
    while (i < to) {
      const open = css.indexOf("{", i);
      if (open < 0 || open >= to) return;
      // A statement at-rule (`@import "…";`) has no block: skip it.
      const semicolon = css.indexOf(";", i);
      if (semicolon >= 0 && semicolon < open && css.slice(i, semicolon).trim().startsWith("@")) {
        i = semicolon + 1;
        continue;
      }
      let depth = 0;
      let close = open;
      for (; close < to; close++) {
        if (css[close] === "{") depth++;
        else if (css[close] === "}" && --depth === 0) break;
      }
      const prelude = collapse(css.slice(i, open));
      if (prelude.startsWith("@")) {
        walk(open + 1, close, [...at, prelude]);
      } else {
        const declarations: Record<string, string> = {};
        for (const declaration of splitTopLevel(css.slice(open + 1, close), ";")) {
          const colon = declaration.indexOf(":");
          if (colon > 0) {
            declarations[collapse(declaration.slice(0, colon))] = collapse(
              declaration.slice(colon + 1),
            );
          }
        }
        rules.push({ at, selectors: splitTopLevel(prelude, ","), declarations });
      }
      i = close + 1;
    }
  };
  walk(0, css.length, []);
  return rules;
}

/**
 * The declarations for `selector` in the given at-rule context (top level by default), merged
 * in source order.
 */
export function declarationsFor(
  rules: CssRule[],
  selector: string,
  at: string[] = [],
): Record<string, string> {
  const merged: Record<string, string> = {};
  for (const rule of rules) {
    if (rule.at.join(" | ") !== at.join(" | ")) continue;
    if (!rule.selectors.includes(selector)) continue;
    Object.assign(merged, rule.declarations);
  }
  return merged;
}

/** WCAG contrast ratio between two #rrggbb colours. */
export function contrastRatio(a: string, b: string): number {
  const luminance = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Reads and parses a stylesheet. */
export const readCss = (path: string): CssRule[] => parseCss(readFileSync(path, "utf8"));

let tokens: Record<string, string> | null = null;

/** The custom properties the design system's tokens.css sets on `:root`. */
export function designTokens(): Record<string, string> {
  tokens ??= declarationsFor(readCss(join(import.meta.dirname, "tokens.css")), ":root");
  return tokens;
}

/**
 * Resolves `var(--name)` (and chains of them) to the value tokens.css gives it, so a rule that
 * uses a token can still be checked for contrast. Anything else is returned as it is.
 */
export function resolveToken(value: string): string {
  const all = designTokens();
  let current = value.trim();
  for (let i = 0; i < 10; i++) {
    const match = /^var\((--[\w-]+)(?:,[^)]*)?\)$/.exec(current);
    if (!match) return current;
    const next = all[match[1]];
    if (next === undefined) return current;
    current = next.trim();
  }
  return current;
}

/** A stylesheet's source with everything it @imports inlined, in order. */
export const readWithImports = (file: string): string =>
  readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_match, href: string) =>
    readWithImports(join(dirname(file), href)),
  );

/** Every class name used in a selector of the stylesheet. */
export function classesIn(css: string): Set<string> {
  const classes = new Set<string>();
  for (const rule of parseCss(css)) {
    for (const selector of rule.selectors) {
      for (const match of selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) classes.add(match[1]);
    }
  }
  return classes;
}
