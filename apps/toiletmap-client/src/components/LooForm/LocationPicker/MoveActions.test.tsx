import { fireEvent, render, screen } from "@testing-library/preact";
import { createRef } from "preact";
import { describe, expect, it, vi } from "vitest";
import MoveActions, { type MoveActionsProps } from "./MoveActions";
import { describeMove } from "./move";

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
const show = (overrides: Partial<MoveActionsProps> = {}) =>
  render(<MoveActions {...props(overrides)} />).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("MoveActions", () => {
  it("adding: an optional (secondary) Use this location, primary when something blocks", () => {
    expect(show()).toMatchInlineSnapshot(
      `"<div class="_actions_4ddc4d"><button type="button" data-focus="confirm" class="button button--secondary">Use this location</button></div>"`,
    );
    expect(show({ liveIssue: "duplicate" })).toMatchInlineSnapshot(
      `"<div class="_actions_4ddc4d"><button type="button" data-focus="confirm" class="button">Use this location</button></div>"`,
    );
  });

  it("too far out: Zoom in to place the pin; checking: disabled", () => {
    expect(show({ zoomTooFar: true })).toMatchInlineSnapshot(
      `"<div class="_actions_4ddc4d"><button type="button" data-focus="confirm" class="button">Zoom in to place the pin</button></div>"`,
    );
    expect(show({ checking: true })).toMatchInlineSnapshot(
      `"<div class="_actions_4ddc4d"><button type="button" data-focus="confirm" disabled="" class="button button--secondary">Checking…</button></div>"`,
    );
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
    ).toMatchInlineSnapshot(
      `"<div class="_actions_4ddc4d"><button type="button" class="button button--secondary">Cancel move</button><button type="button" class="_linkButton_4ddc4d">Reset to original location</button><a href="/loos/add?lat=51.5009&amp;lng=-0.12&amp;zoom=18" class="_link_4ddc4d">Add as a new toilet instead</a></div>"`,
    );
  });

  it("presses zoom in or confirm, and gives the picker its container", () => {
    const zoomed = props({ zoomTooFar: true });
    const { unmount } = render(<MoveActions {...zoomed} />);
    fireEvent.click(screen.getByRole("button", { name: "Zoom in to place the pin" }));
    expect(zoomed.zoomIn).toHaveBeenCalledTimes(1);
    expect(zoomed.confirm).not.toHaveBeenCalled();
    expect(zoomed.actionsRef.current).toBeInstanceOf(HTMLDivElement);
    unmount();
    const ready = props();
    render(<MoveActions {...ready} />);
    fireEvent.click(screen.getByRole("button", { name: "Use this location" }));
    expect(ready.confirm).toHaveBeenCalledTimes(1);
  });
});
