import { fireEvent, render, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import DuplicatePrompt, { type DuplicatePromptProps } from "./DuplicatePrompt";
import { LOCATION_ERROR_ID } from "./ids";
import type { NearbyMatch } from "./nearby";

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
      onEditExisting={vi.fn()}
      onRestoreExisting={vi.fn()}
      onNotTheSame={vi.fn()}
      {...props}
    />,
  );
  const group = container.querySelector("fieldset") as HTMLFieldSetElement;
  return { group, view: within(group) };
};

describe("DuplicatePrompt", () => {
  it("asks about an active toilet in a focusable group named by the question", () => {
    const handlers = { onEditExisting: vi.fn(), onNotTheSame: vi.fn() };
    const { group, view } = show(handlers);
    expect(group.getAttribute("aria-labelledby")).toBe("p-prompt");
    expect(group.tabIndex).toBe(-1);
    expect(group.dataset.focus).toBe("prompt");
    expect(group.id).toBe("");
    expect(group.querySelector("#p-prompt")?.textContent).toBe(
      "There's already a toilet 12 m away: Station toilets. Is it the same one?",
    );
    expect(group.querySelector(".notice")?.classList).toContain("notice--info");
    expect(group.querySelector(".notice")?.hasAttribute("role")).toBe(false);
    fireEvent.click(view.getByRole("button", { name: "Edit that toilet" }));
    expect(handlers.onEditExisting).toHaveBeenCalledWith("abc/1");
    fireEvent.click(view.getByRole("button", { name: "No, this is a different toilet" }));
    expect(handlers.onNotTheSame).toHaveBeenCalledTimes(1);
  });

  it("is the location's inline error when Save was blocked by it", () => {
    const { group } = show({ blocked: true });
    expect(group.id).toBe(LOCATION_ERROR_ID);
    expect(group.querySelector(".notice")?.classList).toContain("notice--error");
  });

  it("asks about a removed toilet, offering to restore it", () => {
    const onRestoreExisting = vi.fn();
    const { group, view } = show({ match: REMOVED, onRestoreExisting });
    expect(group.querySelector("#p-prompt")?.textContent).toBe(
      "A removed toilet was recorded 8 m away. Is this the same toilet, back again?",
    );
    fireEvent.click(view.getByRole("button", { name: "Restore it" }));
    expect(onRestoreExisting).toHaveBeenCalledWith("gone");
  });
});
