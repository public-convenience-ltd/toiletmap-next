// @vitest-environment node
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CUSTOMERS_ONLY_NOTE,
  PUBLIC_TOILET_DEFINITION,
  PUBLIC_TOILET_EXAMPLES,
  promptFeedbackHref,
  signInLead,
  toiletPageHref,
  WHY_AN_ACCOUNT,
} from "./copy";

/** The About page's Markdown: the prompt repeats its definition and examples. */
const about = readFileSync(resolve(import.meta.dirname, "../../content/pages/about.md"), "utf8");
const aboutBullets = about
  .split("\n")
  .filter((line) => line.startsWith("- "))
  .map((line) => line.slice(2));

describe("the sign-in prompt's copy", () => {
  it("lists the About page's examples, in its order, and its note on customers-only toilets", () => {
    expect(aboutBullets).toEqual([...PUBLIC_TOILET_EXAMPLES, CUSTOMERS_ONLY_NOTE]);
  });

  it("defines a publicly-accessible toilet as the About page does", () => {
    const definition = "the public can access without needing to be a customer";
    expect(about).toContain(definition);
    expect(PUBLIC_TOILET_DEFINITION).toContain(definition);
  });

  it("says once that an account is free, and never names the old email address", () => {
    expect(WHY_AN_ACCOUNT).toMatch(/^An account is free/);
    expect(WHY_AN_ACCOUNT.split(". ")).toHaveLength(1);
    for (const text of [PUBLIC_TOILET_DEFINITION, WHY_AN_ACCOUNT, ...PUBLIC_TOILET_EXAMPLES]) {
      expect(text).not.toMatch(/@|anyone can go on the website/i);
    }
  });

  it("leads with what the visitor was about to do", () => {
    const toilet = { id: "0123456789abcdef01234567", name: "Victoria Park" };
    expect(signInLead("add")).toBe("To add a toilet to the map, sign in or create an account.");
    expect(signInLead("edit", toilet)).toBe("To edit Victoria Park, sign in or create an account.");
    expect(signInLead("report", toilet)).toBe(
      "To report a problem with Victoria Park, sign in or create an account.",
    );
    expect(signInLead("edit")).toBe("To edit this toilet, sign in or create an account.");
    expect(promptFeedbackHref(toilet)).toBe(`/feedback?loo=${toilet.id}`);
    expect(promptFeedbackHref()).toBe("/feedback");
    expect(toiletPageHref(toilet)).toBe(`/loos/${toilet.id}`);
  });
});
