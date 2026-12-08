import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import LockedControls from "./LockedControls";

const show = (describedBy: string | undefined, lockedMessage: boolean) =>
  render(
    <LockedControls
      describedBy={describedBy}
      lockedMessage={lockedMessage}
      onChangeLocation={vi.fn()}
    />,
  ).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("LockedControls", () => {
  it("is Change location, described by the line when there is one", () => {
    expect(show(undefined, false)).toMatchInlineSnapshot(
      `"<div class="_mapActions_4ddc4d"><button type="button" data-focus="movePin" class="button _movePin_4ddc4d">Change location</button></div>"`,
    );
    expect(show("location-line", false)).toMatchInlineSnapshot(
      `"<div class="_mapActions_4ddc4d"><button type="button" data-focus="movePin" aria-describedby="location-line" class="button _movePin_4ddc4d">Change location</button></div>"`,
    );
  });

  it("shows the locked message (hidden from screen readers, which hear it announced)", () => {
    expect(show(undefined, true)).toMatchInlineSnapshot(
      `"<div class="_mapActions_4ddc4d"><button type="button" data-focus="movePin" class="button _movePin_4ddc4d">Change location</button></div><p aria-hidden="true" class="_lockedMessage_4ddc4d">Choose Change location to move the pin.</p>"`,
    );
  });

  it("presses Change location", () => {
    const onChangeLocation = vi.fn();
    render(
      <LockedControls
        describedBy={undefined}
        lockedMessage={false}
        onChangeLocation={onChangeLocation}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Change location" }));
    expect(onChangeLocation).toHaveBeenCalledTimes(1);
  });
});
