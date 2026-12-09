import { fireEvent, render, screen } from "@testing-library/preact";
import { createRef } from "preact";
import { describe, expect, it, vi } from "vitest";
import CoordinatesEntry, { type CoordinatesEntryProps } from "./CoordinatesEntry";

const props = (overrides: Partial<CoordinatesEntryProps> = {}): CoordinatesEntryProps => ({
  ids: { coords: "p-coords", coordsHint: "p-coords-hint", coordsError: "p-coords-error" },
  showOnMapRef: createRef(),
  coordText: "51.5034, -0.1276",
  coordError: null,
  coordDirtyRef: { current: false },
  setCoordText: vi.fn(),
  setCoordError: vi.fn(),
  showCoordinates: vi.fn(),
  ...overrides,
});
const show = (overrides: Partial<CoordinatesEntryProps> = {}) =>
  render(<CoordinatesEntry {...props(overrides)} />).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("CoordinatesEntry", () => {
  it("is a box for a latitude, longitude", () => {
    expect(show()).toMatchInlineSnapshot(
      `"<details class="_coords_4ddc4d"><summary class="_coordsSummary_4ddc4d">Enter coordinates</summary><div class="_coordsBody_4ddc4d"><label for="p-coords" class="_label_4ddc4d">Latitude, longitude</label><p id="p-coords-hint" class="_hint_4ddc4d">For example 51.5034, -0.1276. You can also paste a Google Maps link.</p><div class="_coordsRow_4ddc4d"><input id="p-coords" type="text" autocomplete="off" aria-describedby="p-coords-hint" class="input _input_4ddc4d"><button type="button" class="button button--secondary">Show on map</button></div></div></details>"`,
    );
  });

  it("shows an error, and the box points to it", () => {
    expect(show({ coordError: "Enter a latitude and a longitude." })).toMatchInlineSnapshot(
      `"<details class="_coords_4ddc4d"><summary class="_coordsSummary_4ddc4d">Enter coordinates</summary><div class="_coordsBody_4ddc4d"><label for="p-coords" class="_label_4ddc4d">Latitude, longitude</label><p id="p-coords-hint" class="_hint_4ddc4d">For example 51.5034, -0.1276. You can also paste a Google Maps link.</p><div class="_coordsRow_4ddc4d"><input id="p-coords" type="text" autocomplete="off" aria-invalid="true" aria-describedby="p-coords-error p-coords-hint" class="input _input_4ddc4d"><button type="button" class="button button--secondary">Show on map</button></div><p id="p-coords-error" role="alert" class="_error_4ddc4d">Enter a latitude and a longitude.</p></div></details>"`,
    );
  });

  it("typing marks the box as edited and clears the error; Enter shows the place", () => {
    const given = props({ coordError: "Enter a latitude and a longitude." });
    render(<CoordinatesEntry {...given} />);
    const box = screen.getByRole("textbox", { name: "Latitude, longitude" });
    fireEvent.input(box, { target: { value: "51.5, -0.1" } });
    expect(given.coordDirtyRef.current).toBe(true);
    expect(given.setCoordText).toHaveBeenCalledWith("51.5, -0.1");
    expect(given.setCoordError).toHaveBeenCalledWith(null);
    fireEvent.keyDown(box, { key: "Enter" });
    expect(given.showCoordinates).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Show on map" }));
    expect(given.showCoordinates).toHaveBeenCalledTimes(2);
  });
});
