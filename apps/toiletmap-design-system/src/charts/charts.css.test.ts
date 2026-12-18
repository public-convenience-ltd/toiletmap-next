// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  declarationsFor,
  designTokens,
  readCss,
  resolveToken,
} from "../css.testutil";

/**
 * The chart tokens (tokens.css) and charts.css: contrast from the token values, as
 * notifications.css.test.ts does for the status colours, and the rules that keep charts
 * readable in forced colours and in print.
 */
const rules = readCss(join(import.meta.dirname, "charts.css"));
const tokens = designTokens();

/** A token's value as #rrggbb, following var() references to other tokens. */
const hex = (name: string): string => {
  const value = resolveToken(`var(${name})`);
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a hex colour: ${value}`);
  return value;
};

const PAGE = hex("--color-base-white");

describe("chart colour tokens", () => {
  it("has every chart token", () => {
    for (const name of [
      "--chart-yes",
      "--chart-no",
      "--chart-track",
      "--chart-edge",
      "--chart-gap",
      "--chart-grid",
      "--chart-axis",
      "--chart-series-1",
      "--chart-bar-height",
    ]) {
      expect(tokens[name], name).toBeTruthy();
    }
  });

  it("draws yes in navy and no in the neutral grey, by reference", () => {
    expect(tokens["--chart-yes"]).toBe("var(--color-primary-navy)");
    expect(tokens["--chart-no"]).toBe("var(--color-neutral-grey)");
    expect(tokens["--chart-series-1"]).toBe("var(--color-primary-navy)");
  });

  it.each([
    ["--chart-yes", "--chart-no"],
    ["--chart-yes", "--chart-track"],
    ["--chart-no", "--chart-track"],
    ["--chart-yes", "--chart-gap"],
    ["--chart-no", "--chart-gap"],
    ["--chart-series-1", "--chart-track"],
  ])("neighbouring fills %s and %s are at least 3:1 apart", (a, b) => {
    expect(contrastRatio(hex(a), hex(b))).toBeGreaterThanOrEqual(3);
  });

  it("outlines the empty track at least 3:1 against the page", () => {
    expect(contrastRatio(hex("--chart-edge"), PAGE)).toBeGreaterThanOrEqual(3);
  });

  it("writes axis text at AA (4.5:1) on the page", () => {
    expect(contrastRatio(hex("--chart-axis"), PAGE)).toBeGreaterThanOrEqual(4.5);
  });

  it("never uses a status colour for data", () => {
    const status = new Set(
      ["success", "error", "warning"].flatMap((tone) =>
        ["bg", "border", "icon"].map((part) => hex(`--color-${tone}-${part}`)),
      ),
    );
    status.add(hex("--color-success"));
    status.add(hex("--color-accent-pink"));
    for (const name of ["--chart-yes", "--chart-no", "--chart-series-1", "--chart-track"]) {
      expect(status.has(hex(name)), name).toBe(false);
    }
  });

  it("sizes the bar in em, so it grows with the text", () => {
    expect(tokens["--chart-bar-height"]).toMatch(/^[\d.]+em$/);
  });
});

describe("charts.css", () => {
  it("fills each role from its token", () => {
    expect(declarationsFor(rules, ".chart-bar__segment--yes").fill).toBe("var(--chart-yes)");
    expect(declarationsFor(rules, ".chart-bar__segment--no").fill).toBe("var(--chart-no)");
    expect(declarationsFor(rules, ".chart-bar__segment--part").fill).toBe("var(--chart-series-1)");
    expect(declarationsFor(rules, ".chart-bar__track")).toMatchObject({
      fill: "var(--chart-track)",
      stroke: "var(--chart-edge)",
    });
    expect(declarationsFor(rules, ".chart-bar__gap").fill).toBe("var(--chart-gap)");
    expect(declarationsFor(rules, ".chart-bar")["block-size"]).toBe("var(--chart-bar-height)");
  });

  it("maps every fill to a system colour in forced-colours mode, three apart", () => {
    const forced = ["@media (forced-colors: active)"];
    for (const selector of [".chart-bar", ".chart-legend__swatch", ".chart-sparkline"]) {
      expect(declarationsFor(rules, selector, forced)["forced-color-adjust"], selector).toBe(
        "none",
      );
    }
    const yes = declarationsFor(rules, ".chart-bar__segment--yes", forced).fill;
    const no = declarationsFor(rules, ".chart-bar__segment--no", forced).fill;
    const track = declarationsFor(rules, ".chart-bar__track", forced);
    expect([yes, no, track.fill]).toEqual(["CanvasText", "GrayText", "Canvas"]);
    expect(track.stroke).toBe("CanvasText");
    expect(declarationsFor(rules, ".chart-bar__segment--part", forced).fill).toBe("CanvasText");
    expect(declarationsFor(rules, ".chart-bar__gap", forced).fill).toBe("Canvas");
    expect(declarationsFor(rules, ".chart-sparkline__line", forced).stroke).toBe("CanvasText");
  });

  it("prints the colours as they are", () => {
    for (const selector of [".chart-bar", ".chart-legend__swatch", ".chart-sparkline"]) {
      expect(declarationsFor(rules, selector)["print-color-adjust"], selector).toBe("exact");
    }
  });

  it("does not animate", () => {
    for (const rule of rules) {
      for (const property of Object.keys(rule.declarations)) {
        expect(property, rule.selectors.join(", ")).not.toMatch(/^(animation|transition)/);
      }
    }
  });

  it("uses no status colour", () => {
    const values = rules.flatMap((rule) => Object.values(rule.declarations)).join(" ");
    expect(values).not.toMatch(/--color-(success|error|warning|accent-pink|destructive)/);
  });
});
