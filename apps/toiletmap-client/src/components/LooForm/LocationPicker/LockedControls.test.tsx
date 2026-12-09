import { render, within } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import LockedControls from "./LockedControls";
import { CHANGE_LOCATION_LABEL, LOCKED_MESSAGE } from "./labels";

// Pressing Change location is covered by LocationPicker.test.tsx.
const show = (describedBy: string | undefined, lockedMessage: boolean) => {
  const { container } = render(
    <LockedControls
      describedBy={describedBy}
      lockedMessage={lockedMessage}
      onChangeLocation={vi.fn()}
    />,
  );
  return {
    container,
    button: within(container as HTMLElement).getByRole("button", { name: CHANGE_LOCATION_LABEL }),
  };
};

describe("LockedControls", () => {
  it("is Change location, the picker's focus target, described by the line when there is one", () => {
    const { button } = show(undefined, false);
    expect(button.dataset.focus).toBe("movePin");
    expect(button.classList).toContain("button");
    expect(button.classList).not.toContain("button--secondary");
    expect(button.hasAttribute("aria-describedby")).toBe(false);
    expect(show("location-line", false).button.getAttribute("aria-describedby")).toBe(
      "location-line",
    );
  });

  it("shows the locked message only when asked, hidden from screen readers (they hear it announced)", () => {
    expect(show(undefined, false).container.textContent).not.toContain(LOCKED_MESSAGE);
    const message = [...show(undefined, true).container.querySelectorAll("p")].find(
      (p) => p.textContent === LOCKED_MESSAGE,
    );
    expect(message?.getAttribute("aria-hidden")).toBe("true");
  });
});
