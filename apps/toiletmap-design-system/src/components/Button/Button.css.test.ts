// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationsFor, readCss } from "../../css.testutil";

/** Every rule about Button (and IconButton, which Button.test.tsx also covers). */
const rules = readCss(join(import.meta.dirname, "Button.css"));
const iconButton = readCss(join(import.meta.dirname, "../IconButton/IconButton.css"));
const selectors = rules.flatMap((rule) => rule.selectors.map((selector) => ({ selector, rule })));
const HOVER = ["@media (hover: hover)"];
const COARSE = ["@media (pointer: coarse)"];

describe("Button.css", () => {
  it("fills the button on keyboard focus only (:focus-visible), not after a tap or click", () => {
    const focus = selectors.filter(({ selector }) => /:focus(?!-visible)/.test(selector));
    expect(focus.map(({ selector }) => selector)).toEqual([]);
    const resting = declarationsFor(rules, ".button");
    const focused = declarationsFor(rules, ".button:not(:disabled):focus-visible");
    expect(focused["background-color"]).toBeDefined();
    expect(focused["background-color"]).not.toBe(resting["background-color"]);
    const secondary = declarationsFor(rules, ".button--secondary:not(:disabled):focus-visible");
    expect(secondary.color).toBeDefined();
    expect(secondary.color).not.toBe(resting.color);
  });

  it("applies hover only where the device can hover, so it doesn't stick on touch", () => {
    const hovers = selectors.filter(({ selector }) => selector.includes(":hover"));
    expect(hovers.length).toBeGreaterThan(0);
    for (const { selector, rule } of hovers) {
      expect(rule.at, selector).toEqual(HOVER);
    }
    const hovered = declarationsFor(rules, ".button:not(:disabled):hover", HOVER);
    expect(hovered["background-color"]).toBeDefined();
    expect(hovered["background-color"]).not.toBe(
      declarationsFor(rules, ".button")["background-color"],
    );
  });

  it("is white on red when destructive, and stays red on hover and keyboard focus", () => {
    expect(declarationsFor(rules, ".button--destructive")).toMatchObject({
      color: "var(--color-base-white)",
      "background-color": "var(--color-destructive)",
    });
    expect(
      declarationsFor(rules, ".button--destructive:not(:disabled):focus-visible")[
        "background-color"
      ],
    ).toBe("var(--color-destructive-hover)");
    expect(
      declarationsFor(rules, ".button--destructive:not(:disabled):hover", HOVER)[
        "background-color"
      ],
    ).toBe("var(--color-destructive-hover)");
  });

  it.each([
    [".button", rules],
    [".icon-button", iconButton],
  ])("gives %s a --tap-min target on touch screens", (selector, sheet) => {
    expect(declarationsFor(sheet, selector, COARSE)).toMatchObject({
      "min-height": "var(--tap-min)",
      "min-width": "var(--tap-min)",
    });
  });
});
