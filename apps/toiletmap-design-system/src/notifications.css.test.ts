// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  contrastRatio,
  declarationsFor,
  designTokens,
  readCss,
  resolveToken,
} from "./css.testutil";

/**
 * The status tokens and the CSS of Notice, Toast and ConfirmDialog: contrast is checked from
 * the token values, layout rules from what the stylesheets say.
 */
const read = (path: string) => readCss(join(import.meta.dirname, path));
const tokens = designTokens();

/** A token's value as #rrggbb, following var() references to other tokens. */
const hex = (name: string): string => {
  const value = resolveToken(`var(${name})`);
  if (!/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${name} is not a hex colour`);
  return value;
};

const WHITE = "#ffffff";
const TONES = ["info", "success", "warning", "error"] as const;

describe("status colour tokens", () => {
  it.each(TONES)("%s: body text and icon are AA on the background", (tone) => {
    const bg = hex(`--color-${tone}-bg`);
    expect(contrastRatio(hex("--color-text"), bg)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(hex(`--color-${tone}-icon`), bg)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(TONES)("%s: the border is at least 3:1 against its background and white", (tone) => {
    const border = hex(`--color-${tone}-border`);
    expect(contrastRatio(border, hex(`--color-${tone}-bg`))).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(border, WHITE)).toBeGreaterThanOrEqual(3);
  });

  it("muted and error text are AA on white and on light grey", () => {
    for (const name of ["--color-text-muted", "--color-text-error"]) {
      expect(contrastRatio(hex(name), WHITE), name).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(hex(name), hex("--color-light-grey")), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("white text is AA on a destructive button, resting and hovered", () => {
    expect(contrastRatio(WHITE, hex("--color-destructive"))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(WHITE, hex("--color-destructive-hover"))).toBeGreaterThanOrEqual(4.5);
  });

  it("has radius, elevation and stacking tokens", () => {
    for (const name of [
      "--radius-sm",
      "--radius-md",
      "--radius-lg",
      "--radius-pill",
      "--shadow-1",
      "--shadow-2",
      "--shadow-3",
      "--z-toast",
      "--z-dialog",
    ]) {
      expect(tokens[name], name).toBeTruthy();
    }
    // A toast can't be clicked through a dialog's backdrop.
    expect(Number(tokens["--z-toast"])).toBeLessThan(Number(tokens["--z-dialog"]));
    expect(Number(tokens["--z-toast"])).toBeGreaterThan(Number(tokens["--z-sheet"]));
  });
});

describe("subtle badges", () => {
  // The subtle text colour on each tint (Badge.css), and neutral on light grey.
  it.each([
    ["--color-text-muted", "--color-light-grey"],
    ["--color-info-icon", "--color-info-bg"],
    ["--color-success-icon", "--color-success-bg"],
    ["--color-warning-icon", "--color-warning-bg"],
    ["--color-text-error", "--color-error-bg"],
  ])("%s is AA on %s", (text, bg) => {
    expect(contrastRatio(hex(text), hex(bg))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("notice plate tokens", () => {
  it.each(TONES)(
    "%s: body text is AA on the plate, and the glyph is visible on its disc",
    (tone) => {
      const surface = hex(`--notice-${tone}-surface`);
      expect(contrastRatio(hex("--color-text"), surface)).toBeGreaterThanOrEqual(4.5);
      // The glyph is a shape inside the disc: 3:1 (non-text contrast).
      expect(
        contrastRatio(hex(`--notice-${tone}-on-accent`), hex(`--notice-${tone}-accent`)),
      ).toBeGreaterThanOrEqual(3);
    },
  );

  it.each(TONES)("%s: the outline is at least 3:1 against white", (tone) => {
    expect(contrastRatio(hex(`--notice-${tone}-edge`), WHITE)).toBeGreaterThanOrEqual(3);
  });

  it.each(TONES)("%s: the disc stands out from its plate, by colour or by a navy ring", (tone) => {
    const surface = hex(`--notice-${tone}-surface`);
    const ring = declarationsFor(read("components/Notice/Notice.css"), `.notice--${tone}`)[
      "--notice-disc-ring"
    ];
    if (ring === undefined) {
      expect(contrastRatio(hex(`--notice-${tone}-accent`), surface)).toBeGreaterThanOrEqual(3);
    } else {
      expect(ring).toBe("var(--color-primary-navy)");
      expect(contrastRatio(hex("--color-primary-navy"), surface)).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("Notice.css", () => {
  const rules = read("components/Notice/Notice.css");

  it.each(TONES)("the %s tone uses its own plate tokens", (tone) => {
    expect(declarationsFor(rules, `.notice--${tone}`)).toMatchObject({
      "--notice-surface": `var(--notice-${tone}-surface)`,
      "--notice-edge": `var(--notice-${tone}-edge)`,
      "--notice-accent": `var(--notice-${tone}-accent)`,
      "--notice-on-accent": `var(--notice-${tone}-on-accent)`,
    });
  });

  it("is a plate with a full outline, not a coloured start stripe", () => {
    const notice = declarationsFor(rules, ".notice");
    expect(notice.border).toMatch(/\bsolid var\(--notice-edge\)$/);
    expect(notice["border-inline-start-width"]).toBeUndefined();
    expect(notice["border-radius"]).toBeDefined();
  });

  it("lines the disc up with the first line in both sizes (not the middle of a multi-line notice)", () => {
    expect(declarationsFor(rules, ".notice")["align-items"]).toBe("flex-start");
    // Compact notices (and every toast) don't override it.
    expect(declarationsFor(rules, ".notice--compact")["align-items"]).toBeUndefined();
    const disc = declarationsFor(rules, ".notice__icon");
    expect(disc["border-radius"]).toBe("50%");
    // Centred on the first line (1.5em tall), not the whole notice.
    expect(disc["margin-block-start"]).toContain("1.5em");
  });

  it("keeps the disc outlined in forced-colours mode", () => {
    expect(declarationsFor(rules, ".notice__icon", ["@media (forced-colors: active)"]).border).toBe(
      "1.5px solid CanvasText",
    );
  });

  it("has a tap-sized dismiss button", () => {
    expect(declarationsFor(rules, ".notice__dismiss")).toMatchObject({
      "min-width": "var(--tap-min)",
      "min-height": "var(--tap-min)",
    });
  });

  it("centres the dismiss button on the first line in both sizes, inside the plate", () => {
    // One rule for both sizes: each size names its first line's height.
    expect(declarationsFor(rules, ".notice")["--notice-line"]).toBe("calc(var(--text-0) * 1.5)");
    expect(declarationsFor(rules, ".notice--compact")["--notice-line"]).toBe(
      "calc(var(--text--1) * 1.5)",
    );
    expect(declarationsFor(rules, ".notice__dismiss")["margin-block"]).toBe(
      "calc((var(--notice-line) - var(--tap-min)) / 2)",
    );
    expect(declarationsFor(rules, ".notice--compact .notice__dismiss")).toEqual({});
    // Where the button is taller than the line and the padding, the plate grows to hold it.
    expect(declarationsFor(rules, ".notice:has(> .notice__dismiss)")["padding-block"]).toContain(
      "calc((var(--tap-min) - var(--notice-line)) / 2)",
    );
  });
});

describe("Toast.css", () => {
  const rules = read("components/Toast/Toast.css");

  it("clears the safe-area insets and the offset", () => {
    const bottom = declarationsFor(rules, ".toast-region--bottom").bottom;
    expect(bottom).toContain("var(--toast-offset");
    expect(bottom).toContain("var(--safe-bottom)");
    const region = declarationsFor(rules, ".toast-region");
    expect(region.left).toContain("var(--safe-left)");
    expect(region.right).toContain("var(--safe-right)");
    expect(region).toMatchObject({ "z-index": "var(--z-toast)", "pointer-events": "none" });
    expect(declarationsFor(rules, ".toast-region__item")["pointer-events"]).toBe("auto");
  });

  it("doesn't animate under reduced motion", () => {
    expect(
      declarationsFor(rules, ".toast-region__item", ["@media (prefers-reduced-motion: reduce)"]),
    ).toEqual({ animation: "none" });
  });
});

describe("ConfirmDialog.css", () => {
  const rules = read("components/ConfirmDialog/ConfirmDialog.css");
  const sheetQuery = ["@media (max-width: 47.99em), (pointer: coarse) and (max-width: 64em)"];

  it("is centred on wide screens and a bottom sheet on narrow or touch screens", () => {
    expect(declarationsFor(rules, ".confirm-dialog")).toMatchObject({
      position: "fixed",
      "align-items": "center",
      "z-index": "var(--z-dialog)",
    });
    expect(declarationsFor(rules, ".confirm-dialog", sheetQuery)["align-items"]).toBe("flex-end");
    expect(declarationsFor(rules, ".confirm-dialog__panel", sheetQuery).padding).toContain(
      "var(--safe-bottom)",
    );
  });

  it("puts the primary on the right on wide screens and on top when stacked", () => {
    expect(declarationsFor(rules, ".confirm-dialog__actions")["flex-direction"]).toBe(
      "row-reverse",
    );
    expect(declarationsFor(rules, ".confirm-dialog__actions", sheetQuery)["flex-direction"]).toBe(
      "column",
    );
  });

  it("doesn't animate under reduced motion", () => {
    expect(
      declarationsFor(rules, ".confirm-dialog__panel", ["@media (prefers-reduced-motion: reduce)"]),
    ).toEqual({ animation: "none" });
  });
});

describe("shared focus ring", () => {
  it("is one token, used by buttons, icon buttons (dismiss, close), notices and dialog titles", () => {
    expect(tokens["--focus-ring"]).toContain("var(--focus-ring-color)");
    expect(tokens["--focus-ring-offset"]).toBeDefined();
    const ring = { outline: "var(--focus-ring)", "outline-offset": "var(--focus-ring-offset)" };
    const check = (file: string, selector: string) =>
      expect(declarationsFor(read(file), selector), selector).toMatchObject(ring);
    check("components/Button/Button.css", ".button:not(:disabled):focus-visible");
    check("components/IconButton/IconButton.css", ".icon-button:focus-visible");
    check("components/Notice/Notice.css", ".notice:focus-visible");
    check("components/ConfirmDialog/ConfirmDialog.css", ".confirm-dialog__title:focus-visible");
  });
});

describe("sheets and drawers", () => {
  it("take their backdrop, radius, elevation and stacking from the tokens, as ConfirmDialog does", () => {
    const sheet = read("components/Sheet/Sheet.css");
    expect(declarationsFor(sheet, ".sheet__overlay").background).toBe("var(--color-backdrop)");
    expect(declarationsFor(sheet, ".sheet--bottom")).toMatchObject({
      "border-radius": "var(--radius-lg) var(--radius-lg) 0 0",
      "box-shadow": "var(--shadow-sheet)",
    });
    const drawer = read("components/Drawer/Drawer.css");
    expect(declarationsFor(drawer, ".drawer")["z-index"]).toBe("var(--z-drawer)");
    // No hard-coded colours left in them.
    for (const file of ["components/Sheet/Sheet.css", "components/Drawer/Drawer.css"]) {
      const values = read(file).flatMap((rule) => Object.values(rule.declarations));
      expect(
        values.filter((value) => /rgba?\(/.test(value)),
        file,
      ).toEqual([]);
    }
  });
});

describe("Badge.css", () => {
  const rules = read("components/Badge/Badge.css");

  it("is a pill in the shared status tones", () => {
    expect(declarationsFor(rules, ".badge")["border-radius"]).toBe("var(--radius-pill)");
    for (const tone of TONES) {
      expect(declarationsFor(rules, `.badge--${tone}`)).toEqual({
        "--badge-bg": `var(--color-${tone}-bg)`,
        "--badge-border": `var(--color-${tone}-border)`,
      });
    }
  });
});
