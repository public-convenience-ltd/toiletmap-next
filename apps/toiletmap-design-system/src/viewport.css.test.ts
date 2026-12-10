// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationsFor, designTokens, readCss } from "./css.testutil";

const read = (path: string) => readCss(join(import.meta.dirname, path));

const tokens = read("tokens.css");
const stylesheet = read("stylesheet.css");

describe("viewport custom properties (tokens.css)", () => {
  it.each(["top", "right", "bottom", "left"])(
    "defines --safe-%s from the safe-area inset",
    (side) => {
      expect(designTokens()[`--safe-${side}`]).toBe(`env(safe-area-inset-${side}, 0px)`);
    },
  );

  it("uses 100dvh for --app-height where supported, 100vh otherwise", () => {
    expect(designTokens()["--app-height"]).toBe("100vh");
    expect(declarationsFor(tokens, ":root", ["@supports (height: 100dvh)"])["--app-height"]).toBe(
      "100dvh",
    );
  });

  it("sets --tap-min to 44px on touch screens and 36px otherwise", () => {
    expect(designTokens()["--tap-min"]).toBe("36px");
    expect(declarationsFor(tokens, ":root", ["@media (pointer: coarse)"])["--tap-min"]).toBe(
      "44px",
    );
  });
});

describe("global reset (stylesheet.css)", () => {
  it("uses border-box sizing everywhere", () => {
    for (const selector of ["*", "*::before", "*::after"]) {
      expect(declarationsFor(stylesheet, selector)["box-sizing"], selector).toBe("border-box");
    }
  });

  it("makes form controls inherit the page font", () => {
    for (const selector of ["button", "input", "select", "textarea"]) {
      expect(declarationsFor(stylesheet, selector).font, selector).toBe("inherit");
    }
  });

  it("keeps text fields at 16px or more on touch screens (no iOS focus zoom)", () => {
    const coarse = ["@media (pointer: coarse)"];
    for (const selector of ["select", "textarea"]) {
      expect(declarationsFor(stylesheet, selector, coarse)["font-size"], selector).toBe(
        "max(16px, 1em)",
      );
    }
    // After the reset, so it wins over `font: inherit` at the same specificity.
    const reset = stylesheet.findIndex((rule) => rule.declarations.font === "inherit");
    const zoom = stylesheet.findIndex(
      (rule) => rule.at.join() === coarse.join() && rule.selectors.includes("textarea"),
    );
    expect(reset).toBeGreaterThanOrEqual(0);
    expect(zoom).toBeGreaterThan(reset);
  });
});

describe("Drawer.css", () => {
  const drawer = read("components/Drawer/Drawer.css");

  it("sits under the real header and fills the visible viewport, not 100vh", () => {
    const panel = declarationsFor(drawer, ".drawer");
    expect(panel["--drawer-offset"]).toContain("var(--header-height");
    expect(panel.top).toBe("var(--drawer-offset)");
    expect(panel.height).toMatch(/^calc\(var\(--app-height\b/);
  });

  it("stops animating for prefers-reduced-motion", () => {
    expect(
      declarationsFor(drawer, ".drawer", ["@media (prefers-reduced-motion: reduce)"]).transition,
    ).toBe("none");
  });
});

describe("Sheet.css", () => {
  it("uses --app-height for full-height sheets", () => {
    const sheet = read("components/Sheet/Sheet.css");
    for (const side of [".sheet--left", ".sheet--right"]) {
      expect(declarationsFor(sheet, side).height, side).toMatch(/^var\(--app-height\b/);
    }
  });
});
