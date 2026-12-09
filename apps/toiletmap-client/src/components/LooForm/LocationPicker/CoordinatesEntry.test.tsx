import { render, within } from "@testing-library/preact";
import { createRef } from "preact";
import { describe, expect, it, vi } from "vitest";
import CoordinatesEntry, { type CoordinatesEntryProps } from "./CoordinatesEntry";

// Typing, Enter and Show on map are covered by LocationPicker.test.tsx.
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
const show = (overrides: Partial<CoordinatesEntryProps> = {}) => {
  const given = props(overrides);
  const { container } = render(<CoordinatesEntry {...given} />);
  const view = within(container as HTMLElement);
  return {
    container,
    given,
    box: view.getByRole("textbox", { name: "Latitude, longitude" }) as HTMLInputElement,
  };
};

describe("CoordinatesEntry", () => {
  it("is a closed 'Enter coordinates' section with a box described by its hint", () => {
    const { container, box, given } = show();
    expect(container.querySelector("details")?.open).toBe(false);
    expect(container.querySelector("summary")?.textContent).toBe("Enter coordinates");
    expect(box.id).toBe("p-coords");
    expect(box.value).toBe("51.5034, -0.1276");
    expect(box.getAttribute("aria-describedby")).toBe("p-coords-hint");
    expect(box.hasAttribute("aria-invalid")).toBe(false);
    expect(container.querySelector("#p-coords-hint")?.textContent).toContain("Google Maps link");
    expect(
      within(container as HTMLElement).getByRole("button", { name: "Show on map" }),
    ).toBeTruthy();
    // The row holding the box and Show on map, for the picker to keep in view.
    expect(given.showOnMapRef.current?.contains(box)).toBe(true);
    expect(container.querySelector('[role="alert"]')).toBeNull();
  });

  it("shows an error, and the box points to it first", () => {
    const { container, box } = show({ coordError: "Enter a latitude and a longitude." });
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(box.getAttribute("aria-describedby")).toBe("p-coords-error p-coords-hint");
    const error = container.querySelector("#p-coords-error");
    expect(error?.getAttribute("role")).toBe("alert");
    expect(error?.textContent).toBe("Enter a latitude and a longitude.");
  });
});
