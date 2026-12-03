// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationsFor, parseCss } from "./css.testutil";

const rules = parseCss(readFileSync(join(import.meta.dirname, "Button.css"), "utf8"));
const selectors = rules.flatMap((rule) => rule.selectors.map((selector) => ({ selector, rule })));

describe("Button.css", () => {
  it("fills the button on keyboard focus only (:focus-visible), not after a tap or click", () => {
    const focus = selectors.filter(({ selector }) => /:focus(?!-visible)/.test(selector));
    expect(focus.map(({ selector }) => selector)).toEqual([]);
    expect(declarationsFor(rules, ".button:not(:disabled):focus-visible")).toMatchObject({
      color: "var(--color-turquoise)",
      "background-color": "var(--color-blue)",
    });
    expect(declarationsFor(rules, ".button--secondary:not(:disabled):focus-visible")).toEqual({
      color: "var(--color-white)",
    });
  });

  it("applies hover only where the device can hover, so it doesn't stick on touch", () => {
    const hovers = selectors.filter(({ selector }) => selector.includes(":hover"));
    expect(hovers.length).toBeGreaterThan(0);
    for (const { selector, rule } of hovers) {
      expect(rule.at, selector).toEqual(["@media (hover: hover)"]);
    }
    expect(
      declarationsFor(rules, ".button:not(:disabled):hover", ["@media (hover: hover)"]),
    ).toMatchObject({ "background-color": "var(--color-blue)" });
  });

  it("keeps the 44px touch size", () => {
    expect(declarationsFor(rules, ".button", ["@media (pointer: coarse)"])).toMatchObject({
      "min-height": "var(--tap-min)",
      "min-width": "var(--tap-min)",
    });
  });

  it("draws the tertiary variant as a link: no fill or outline, underlined, even on hover and focus", () => {
    expect(declarationsFor(rules, ".button--tertiary")).toMatchObject({
      "border-color": "transparent",
      "background-color": "transparent",
      "text-decoration": "underline",
    });
    expect(
      declarationsFor(rules, ".button--tertiary:not(:disabled):hover", ["@media (hover: hover)"]),
    ).toMatchObject({ "background-color": "transparent", color: "var(--color-blue)" });
    expect(declarationsFor(rules, ".button--tertiary:not(:disabled):focus-visible")).toMatchObject({
      "background-color": "transparent",
      color: "var(--color-blue)",
    });
  });
});

describe("IconButton.css", () => {
  const iconRules = parseCss(
    readFileSync(join(import.meta.dirname, "../IconButton/IconButton.css"), "utf8"),
  );

  it("draws the subtle variant at 2.25rem with a hit area of at least --tap-min", () => {
    expect(declarationsFor(iconRules, ".icon-button--subtle")).toMatchObject({
      width: "2.25rem",
      height: "2.25rem",
      "border-radius": "50%",
      position: "relative",
    });
    expect(declarationsFor(iconRules, ".icon-button--subtle::before").inset).toBe(
      "calc((2.25rem - max(2.25rem, var(--tap-min))) / 2)",
    );
  });
});
