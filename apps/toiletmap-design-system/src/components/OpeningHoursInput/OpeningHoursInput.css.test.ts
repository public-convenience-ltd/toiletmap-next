// @vitest-environment node
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { declarationsFor, readCss } from "../../css.testutil";

const rules = readCss(join(import.meta.dirname, "OpeningHoursInput.css"));
const rule = (selector: string, at: string[] = []) => declarationsFor(rules, selector, at);

/** The editor's narrow layout: its only `@container (max-width: …)` query. */
const narrowQueries = [
  ...new Set(
    rules.flatMap((r) => r.at).filter((prelude) => /^@container \(max-width: /.test(prelude)),
  ),
];
const narrow = (selector: string) => rule(selector, narrowQueries);

describe("OpeningHoursInput.css", () => {
  it("lays the rows out by the editor's own width, not the viewport's", () => {
    expect(rule(".oh-input")["container-type"]).toBe("inline-size");
    expect(narrowQueries).toHaveLength(1);
    expect(rules.flatMap((r) => r.at).filter((prelude) => /^@media .*width/.test(prelude))).toEqual(
      [],
    );
  });

  it("stacks the day, a full-width status control and the times when narrow", () => {
    expect(narrow(".oh-row")["grid-template-columns"]).toBe("minmax(0, 1fr)");
    expect(narrow(".oh-status").width).toBe("100%");
    expect(narrow(".oh-status .oh-toggle-option").flex).toBe("1 1 0");
  });

  it("puts the copy link under the times, in the times column or the single column", () => {
    expect(rule(".oh-copy")["grid-column"]).toBe("3");
    expect(narrow(".oh-copy")["grid-column"]).toBe("1");
  });
});
