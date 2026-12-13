import { render } from "@testing-library/preact";
import { createRef } from "preact";
import { describe, expect, it, vi } from "vitest";
import MoveActions, { type MoveActionsProps } from "./MoveActions";
import { describeMove } from "./move";

// Pressing the buttons, and the container ref, are covered by LocationPicker.test.tsx.
const SAVED = { lat: 51.5, lng: -0.12 };
const FAR = { lat: 51.5009, lng: -0.12 }; // about 100 m north

const props = (overrides: Partial<MoveActionsProps> = {}): MoveActionsProps => ({
  actionsRef: createRef(),
  addFlow: true,
  zoomTooFar: false,
  liveIssue: null,
  checking: false,
  promptOpen: false,
  hasLocation: false,
  showReset: false,
  move: null,
  view: { centre: SAVED, zoom: 17 },
  zoomIn: vi.fn(),
  confirm: vi.fn(),
  cancelMoving: vi.fn(),
  resetToOriginal: vi.fn(),
  ...overrides,
});

/** The controls, as "text (secondary) (disabled)" or "text -> href". */
const show = (overrides: Partial<MoveActionsProps> = {}) => {
  const { container } = render(<MoveActions {...props(overrides)} />);
  return [...(container.firstElementChild as HTMLElement).children].map((control) => {
    if (control instanceof HTMLAnchorElement) {
      return `${control.textContent} -> ${control.getAttribute("href")}`;
    }
    const button = control as HTMLButtonElement;
    return [
      button.textContent,
      button.classList.contains("button--secondary") ? "(secondary)" : "",
      button.disabled ? "(disabled)" : "",
      button.dataset.focus ? `[${button.dataset.focus}]` : "",
    ]
      .filter(Boolean)
      .join(" ");
  });
};

describe("MoveActions", () => {
  it("adding: an optional (secondary) Use this location, primary when something blocks", () => {
    expect(show()).toEqual(["Use this location (secondary) [confirm]"]);
    expect(show({ liveIssue: "duplicate" })).toEqual(["Use this location [confirm]"]);
  });

  it("too far out: Zoom in to place the pin; checking: disabled", () => {
    expect(show({ zoomTooFar: true })).toEqual(["Zoom in to place the pin [confirm]"]);
    expect(show({ checking: true })).toEqual(["Checking… (secondary) (disabled) [confirm]"]);
  });

  it("editing a big move: cancel, reset and add as new; no button while the question is open", () => {
    expect(
      show({
        addFlow: false,
        promptOpen: true,
        hasLocation: true,
        showReset: true,
        move: describeMove(SAVED, FAR),
        view: { centre: FAR, zoom: 18 },
      }),
    ).toEqual([
      "Cancel move (secondary)",
      "Reset to original location",
      "Add as a new toilet instead -> /loos/add?lat=51.5009&lng=-0.12&zoom=18",
    ]);
  });
});
