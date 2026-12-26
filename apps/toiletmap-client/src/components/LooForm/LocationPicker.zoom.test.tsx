import { fireEvent, render, screen, waitFor } from "@testing-library/preact";
import L from "leaflet";
import { useState } from "preact/hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { jsonResponse, stubFetch, stubLocalStorage } from "../../test/stubs.testutil";
import { nextTask } from "../../test/timers.testutil";
import LocationPicker from "./LocationPicker";

/**
 * Jumps made while Leaflet's zoom animation runs, with the real Leaflet (LocationPicker.test.tsx
 * uses a fake one, which has no animation). Leaflet needs a map size, and only animates when the
 * browser has 3D transforms: happy-dom has neither, so both are stubbed before Leaflet loads.
 */
vi.hoisted(() => {
  Object.assign(window, {
    WebKitCSSMatrix: class {
      m11 = 1;
    },
  });
  for (const [name, value] of [
    ["clientWidth", 400],
    ["clientHeight", 300],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
  }
});

const TARGET = { lat: 51.51, lng: -0.1 };

beforeEach(() => {
  stubFetch(() => Promise.resolve(jsonResponse(200, { data: [], count: 0 })));
  stubLocalStorage();
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      getCurrentPosition: (found: PositionCallback) =>
        found({
          coords: { latitude: TARGET.lat, longitude: TARGET.lng, accuracy: 5 },
        } as GeolocationPosition),
    },
  });
  // No map tiles: tests make no network calls.
  vi.spyOn(L, "tileLayer").mockImplementation(() => L.layerGroup() as unknown as L.TileLayer);
});

afterEach(() => {
  Reflect.deleteProperty(navigator, "geolocation");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const showCoordinates = () => {
  fireEvent.click(screen.getByText("Enter coordinates"));
  fireEvent.input(screen.getByLabelText("Latitude, longitude"), {
    target: { value: `${TARGET.lat}, ${TARGET.lng}` },
  });
  fireEvent.click(screen.getByRole("button", { name: "Show on map" }));
};

const useMyLocation = () =>
  fireEvent.click(screen.getByRole("button", { name: "Use my location" }));

const zoomAnimating = () => document.querySelector(".leaflet-zoom-anim") !== null;
const announced = () =>
  document.querySelector<HTMLElement>('[class*="srOnly"][role="status"]')?.textContent;

// At 14 the jump also changes the zoom, which Leaflet ignores during an animation. From 17 the
// animation is already going to the jump's zoom: Leaflet moves, then goes back when it ends.
it.each([
  ["typed coordinates, zooming from 14", 14, showCoordinates],
  ["typed coordinates, zooming from 17", 17, showCoordinates],
  ["my location, zooming from 14", 14, useMyLocation],
])("a jump during a zoom animation lands, and stays, there (%s)", async (_label, zoom, jump) => {
  const onChange = vi.fn();
  render(
    <LocationPicker
      mode="add"
      location={null}
      originalLocation={null}
      initialView={{ lat: 51.5, lng: -0.12, zoom }}
      onChange={onChange}
      onEditExisting={vi.fn()}
      onRestoreExisting={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  await waitFor(() => expect(zoomAnimating()).toBe(true));

  jump();
  expect(zoomAnimating()).toBe(true);
  await waitFor(() => expect(zoomAnimating()).toBe(false));

  await waitFor(() => expect(announced()).toMatch(/^Pin placed at /));
  fireEvent.click(screen.getByRole("button", { name: "Use this location" }));
  await waitFor(() => expect(onChange).toHaveBeenCalledWith(TARGET.lat, TARGET.lng, "confirmed"));
});

it("a jump still waiting for the zoom is dropped once the pin is kept", async () => {
  const createMap = vi.spyOn(L, "map");
  const onChange = vi.fn();
  const start = { lat: 51.5, lng: -0.12 };
  const Form = () => {
    const [location, setLocation] = useState<typeof start | null>(null);
    return (
      <LocationPicker
        mode="add"
        location={location}
        originalLocation={null}
        initialView={{ ...start, zoom: 17 }}
        onChange={(lat, lng, source) => {
          onChange(lat, lng, source);
          setLocation({ lat, lng });
        }}
        onEditExisting={vi.fn()}
        onRestoreExisting={vi.fn()}
      />
    );
  };
  render(<Form />);
  fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
  await waitFor(() => expect(zoomAnimating()).toBe(true));

  showCoordinates();
  fireEvent.click(screen.getByRole("button", { name: "Use this location" }));
  await waitFor(() => expect(announced()).toBe("Location set."));
  expect(zoomAnimating()).toBe(true);
  await waitFor(() => expect(zoomAnimating()).toBe(false));
  await nextTask();

  expect(onChange.mock.calls).toEqual([[start.lat, start.lng, "confirmed"]]);
  expect(announced()).toBe("Location set.");
  const centre = (createMap.mock.results[0].value as L.Map).getCenter();
  expect(centre.lat).toBeCloseTo(start.lat, 5);
  expect(centre.lng).toBeCloseTo(start.lng, 5);
});
