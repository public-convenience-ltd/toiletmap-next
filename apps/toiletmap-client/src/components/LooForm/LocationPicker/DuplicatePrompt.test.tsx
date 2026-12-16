import { render, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import DuplicatePrompt, { type DuplicatePromptProps } from "./DuplicatePrompt";
import { LOCATION_ERROR_ID } from "./ids";
import type { NearbyMatch } from "./nearby";

// The form's handlers (Edit, Restore, No) are covered by LocationPicker.test.tsx.
const ACTIVE: NearbyMatch = {
  kind: "active",
  loo: { id: "abc/1", name: "Station toilets", active: true, location: { lat: 51.5, lng: -0.1 } },
  distance: 12.4,
};
const REMOVED: NearbyMatch = {
  kind: "removed",
  loo: { id: "gone", name: null, active: false, location: { lat: 51.5, lng: -0.1 } },
  distance: 8,
};

const show = (props: Partial<DuplicatePromptProps> = {}) => {
  const { container } = render(
    <DuplicatePrompt
      match={ACTIVE}
      blocked={false}
      labelId="p-prompt"
      onNotTheSame={vi.fn()}
      {...props}
    />,
  );
  const group = container.querySelector("fieldset") as HTMLFieldSetElement;
  return { group, view: within(group) };
};

describe("DuplicatePrompt", () => {
  it("asks about an active toilet in a focusable group named by the question", () => {
    const { group, view } = show();
    expect(group.getAttribute("aria-labelledby")).toBe("p-prompt");
    expect(group.tabIndex).toBe(-1);
    expect(group.dataset.focus).toBe("prompt");
    expect(group.id).toBe("");
    expect(group.querySelector("#p-prompt")?.textContent).toBe(
      "There's already a toilet 12 m away: Station toilets. Is it the same one?",
    );
    expect(group.querySelector(".notice")?.classList).toContain("notice--info");
    // The form's one notice size.
    expect(group.querySelector(".notice")?.classList).not.toContain("notice--compact");
    expect(group.querySelector(".notice")?.hasAttribute("role")).toBe(false);
    expect(view.getByRole("link", { name: "Edit that toilet" }).getAttribute("href")).toBe(
      "/loos/abc%2F1/edit",
    );
    expect(view.getByRole("button", { name: "No, this is a different toilet" })).toBeTruthy();
  });

  it("is the location's inline error when Save was blocked by it", () => {
    const { group } = show({ blocked: true });
    expect(group.id).toBe(LOCATION_ERROR_ID);
    expect(group.querySelector(".notice")?.classList).toContain("notice--error");
  });

  it("asks about a removed toilet, linking to its page", () => {
    const { group, view } = show({ match: REMOVED });
    expect(group.querySelector("#p-prompt")?.textContent).toBe(
      "A removed toilet was recorded 8 m away. Is this the same toilet, back again?",
    );
    expect(view.getByRole("link", { name: "Restore it" }).getAttribute("href")).toBe("/loos/gone");
  });

  it("uses buttons, not links, when the form has handlers", () => {
    const handlers = { onEditExisting: vi.fn(), onRestoreExisting: vi.fn() };
    expect(show(handlers).view.getByRole("button", { name: "Edit that toilet" })).toBeTruthy();
    expect(
      show({ ...handlers, match: REMOVED }).view.getByRole("button", { name: "Restore it" }),
    ).toBeTruthy();
  });
});
