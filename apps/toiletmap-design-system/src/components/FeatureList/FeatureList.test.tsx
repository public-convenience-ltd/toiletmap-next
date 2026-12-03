import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import FeatureList from "./FeatureList";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

const rows = () => [...container.querySelectorAll<HTMLElement>(".feature-list__row")];

describe("FeatureList", () => {
  it("keeps the given order and reads Yes, No or Not known after each label", () => {
    act(() =>
      render(
        <FeatureList
          aria-label="Facilities"
          items={[
            { key: "baby", label: "Baby changing", value: true, icon: "baby" },
            { key: "women", label: "Women's toilets", value: false },
            { key: "men", label: "Men's toilets", value: null },
            { key: "auto", label: "Automatic", value: undefined },
          ]}
        />,
        container,
      ),
    );
    expect(container.querySelector("dl")?.getAttribute("aria-label")).toBe("Facilities");
    expect(rows().map((row) => row.dataset.answer)).toEqual(["yes", "no", "unknown", "unknown"]);
    expect(rows().map((row) => row.textContent)).toEqual([
      "Baby changingYes",
      "Women's toiletsNo",
      "Men's toiletsNot known",
      "AutomaticNot known",
    ]);
    // Each row is a term with its answer.
    for (const row of rows()) {
      expect(row.querySelector("dt")).not.toBeNull();
      expect(row.querySelector("dd")).not.toBeNull();
    }
  });

  it("shows Not known in words, and hides only Yes and No behind the glyph", () => {
    act(() =>
      render(
        <FeatureList
          items={[
            { key: "a", label: "A", value: true },
            { key: "b", label: "B", value: false },
            { key: "c", label: "C", value: null },
          ]}
        />,
        container,
      ),
    );
    const hidden = rows().map((row) => !!row.querySelector("dd .visually-hidden"));
    expect(hidden).toEqual([true, true, false]);
    const glyphs = rows().map((row) =>
      row.querySelector("dd use")?.getAttribute("href")?.replace("/sprites/solid.svg#", ""),
    );
    expect(glyphs).toEqual(["check", "xmark", "question"]);
  });
});
