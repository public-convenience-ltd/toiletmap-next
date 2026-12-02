// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FACILITIES } from "toiletmap-design-system";
import { describe, expect, it } from "vitest";

/** The ids of the symbols in the icon sprite that `Icon` points at (`/sprites/solid.svg#id`). */
const spriteIds = new Set(
  [
    ...readFileSync(join(import.meta.dirname, "../public/sprites/solid.svg"), "utf8").matchAll(
      /<symbol id="([^"]+)"/g,
    ),
  ].map((m) => m[1]),
);

describe("icon sprite", () => {
  it("has a symbol for every facility's icon", () => {
    for (const term of Object.values(FACILITIES)) {
      expect(spriteIds.has(term.icon), `${term.key}: ${term.icon}`).toBe(true);
    }
  });
});
