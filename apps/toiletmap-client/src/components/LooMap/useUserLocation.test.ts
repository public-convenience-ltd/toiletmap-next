import { act, renderHook } from "@testing-library/preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COARSE_WATCH_OPTIONS,
  GEOLOCATION_DENIED,
  GEOLOCATION_FAILED,
  GEOLOCATION_UNSUPPORTED,
  geolocationErrorMessage,
  toUserLocation,
  useUserLocation,
  WATCH_OPTIONS,
} from "./useUserLocation";

type Success = (position: GeolocationPosition) => void;
type Failure = (error: GeolocationPositionError) => void;

const position = (latitude: number, longitude: number, accuracy = 25) =>
  ({ coords: { latitude, longitude, accuracy } }) as GeolocationPosition;

/** A navigator.geolocation stub whose watch callbacks the test drives. */
function stubGeolocation() {
  const watches: { success: Success; failure: Failure; options?: PositionOptions }[] = [];
  const geolocation = {
    watchPosition: vi.fn((success: Success, failure: Failure, options?: PositionOptions) => {
      watches.push({ success, failure, options });
      return watches.length;
    }),
    clearWatch: vi.fn(),
    getCurrentPosition: vi.fn(),
  };
  Object.defineProperty(navigator, "geolocation", { value: geolocation, configurable: true });
  return {
    geolocation,
    watches,
    fix: (p: GeolocationPosition) => act(() => watches.at(-1)?.success(p)),
    fail: (code: number) =>
      act(() => watches.at(-1)?.failure({ code } as GeolocationPositionError)),
  };
}

afterEach(() => {
  Reflect.deleteProperty(navigator, "geolocation");
});

describe("toUserLocation", () => {
  it("keeps real coordinates and the accuracy", () => {
    expect(toUserLocation(position(51.5, -0.12, 30))).toEqual({
      lat: 51.5,
      lng: -0.12,
      accuracy: 30,
    });
  });

  it("rejects impossible coordinates", () => {
    expect(toUserLocation(position(Number.NaN, 0))).toBeNull();
    expect(toUserLocation(position(91, 0))).toBeNull();
    expect(toUserLocation(position(0, 181))).toBeNull();
  });

  it("drops a missing accuracy", () => {
    expect(toUserLocation({ coords: { latitude: 1, longitude: 2, accuracy: null } })).toEqual({
      lat: 1,
      lng: 2,
    });
  });
});

describe("geolocationErrorMessage", () => {
  it("explains a blocked permission separately", () => {
    expect(geolocationErrorMessage({ code: 1 })).toBe(GEOLOCATION_DENIED);
    expect(geolocationErrorMessage({ code: 3 })).toBe(GEOLOCATION_FAILED);
    expect(geolocationErrorMessage(null)).toBe(GEOLOCATION_FAILED);
  });
});

describe("useUserLocation", () => {
  beforeEach(() => {
    Reflect.deleteProperty(navigator, "geolocation");
  });

  it("asks for nothing until locate is called", () => {
    const { geolocation } = stubGeolocation();
    const { result } = renderHook(() => useUserLocation());
    expect(result.current.location).toBeNull();
    expect(geolocation.watchPosition).not.toHaveBeenCalled();
  });

  it("watches after locate, hands the first fix to onFix, then keeps tracking", () => {
    const { geolocation, fix } = stubGeolocation();
    const { result } = renderHook(() => useUserLocation());
    const onFix = vi.fn();

    act(() => result.current.locate(onFix));
    expect(geolocation.watchPosition).toHaveBeenCalledTimes(1);
    fix(position(51.5, -0.1));
    expect(onFix).toHaveBeenCalledWith({ lat: 51.5, lng: -0.1, accuracy: 25 });
    expect(result.current.location).toEqual({ lat: 51.5, lng: -0.1, accuracy: 25 });

    // The dot follows the viewer, but the map isn't re-centred on every fix.
    fix(position(51.51, -0.11));
    expect(onFix).toHaveBeenCalledTimes(1);
    expect(result.current.location).toMatchObject({ lat: 51.51, lng: -0.11 });
  });

  it("a second locate re-uses the watch and the current fix", () => {
    const { geolocation, fix } = stubGeolocation();
    const { result } = renderHook(() => useUserLocation());
    act(() => result.current.locate());
    fix(position(51.5, -0.1));

    const onFix = vi.fn();
    act(() => result.current.locate(onFix));
    expect(geolocation.watchPosition).toHaveBeenCalledTimes(1);
    expect(onFix).toHaveBeenCalledWith({ lat: 51.5, lng: -0.1, accuracy: 25 });
  });

  it("stops and explains when permission is denied", () => {
    const { geolocation, fail } = stubGeolocation();
    const { result } = renderHook(() => useUserLocation());
    act(() => result.current.locate(vi.fn()));
    fail(1);
    expect(result.current.error).toBe(GEOLOCATION_DENIED);
    expect(result.current.location).toBeNull();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(1);
    // Never asked again without high accuracy.
    expect(geolocation.watchPosition).toHaveBeenCalledTimes(1);
  });

  describe("a failed first try", () => {
    it.each([
      ["times out", 3],
      ["finds no position", 2],
    ])("that %s is tried once more without high accuracy, which can succeed", (_label, code) => {
      const { geolocation, watches, fix, fail } = stubGeolocation();
      const { result } = renderHook(() => useUserLocation());
      const onFix = vi.fn();
      act(() => result.current.locate(onFix));
      expect(watches[0]?.options).toEqual(WATCH_OPTIONS);

      fail(code);
      // No error yet: the first watch is stopped and a coarse one started.
      expect(result.current.error).toBeNull();
      expect(geolocation.clearWatch).toHaveBeenCalledWith(1);
      expect(geolocation.watchPosition).toHaveBeenCalledTimes(2);
      expect(watches[1]?.options).toEqual(COARSE_WATCH_OPTIONS);
      // Coarse, with a shorter timeout (the error comes within 20s + 10s), the same maximumAge.
      expect(COARSE_WATCH_OPTIONS).toEqual({
        enableHighAccuracy: false,
        maximumAge: WATCH_OPTIONS.maximumAge,
        timeout: 10_000,
      });
      expect(WATCH_OPTIONS).toMatchObject({ enableHighAccuracy: true, timeout: 20_000 });

      fix(position(51.5, -0.1, 900));
      expect(result.current.error).toBeNull();
      expect(result.current.location).toEqual({ lat: 51.5, lng: -0.1, accuracy: 900 });
      expect(onFix).toHaveBeenCalledTimes(1);
    });

    it("shows the error once when the retry fails too, and leaves no watch running", () => {
      const { geolocation, fail } = stubGeolocation();
      const { result, unmount } = renderHook(() => useUserLocation());
      const errors: (string | null)[] = [];
      const onFix = vi.fn();
      act(() => result.current.locate(onFix));
      errors.push(result.current.error);
      fail(3);
      errors.push(result.current.error);
      fail(3);
      errors.push(result.current.error);
      expect(errors).toEqual([null, null, GEOLOCATION_FAILED]);
      expect(geolocation.watchPosition).toHaveBeenCalledTimes(2);
      expect(geolocation.clearWatch.mock.calls).toEqual([[1], [2]]);
      expect(onFix).not.toHaveBeenCalled();
      unmount();
      expect(geolocation.clearWatch).toHaveBeenCalledTimes(2);
    });

    it("stops at once when the retry is denied", () => {
      const { geolocation, fail } = stubGeolocation();
      const { result } = renderHook(() => useUserLocation());
      act(() => result.current.locate());
      fail(3);
      fail(1);
      expect(result.current.error).toBe(GEOLOCATION_DENIED);
      expect(geolocation.watchPosition).toHaveBeenCalledTimes(2);
      expect(geolocation.clearWatch.mock.calls).toEqual([[1], [2]]);
    });

    it("is retried once per locate: the next locate asks for high accuracy again", () => {
      const { geolocation, watches, fail } = stubGeolocation();
      const { result } = renderHook(() => useUserLocation());
      act(() => result.current.locate());
      fail(3);
      fail(3);
      expect(result.current.error).toBe(GEOLOCATION_FAILED);

      act(() => result.current.locate());
      expect(result.current.error).toBeNull();
      expect(watches[2]?.options).toEqual(WATCH_OPTIONS);
      fail(2);
      expect(result.current.error).toBeNull();
      expect(watches[3]?.options).toEqual(COARSE_WATCH_OPTIONS);
      fail(2);
      expect(result.current.error).toBe(GEOLOCATION_FAILED);
      expect(geolocation.watchPosition).toHaveBeenCalledTimes(4);
      expect(geolocation.clearWatch.mock.calls).toEqual([[1], [2], [3], [4]]);
    });

    it("stops the coarse watch on unmount", () => {
      const { geolocation, fail } = stubGeolocation();
      const { result, unmount } = renderHook(() => useUserLocation());
      act(() => result.current.locate());
      fail(3);
      unmount();
      expect(geolocation.clearWatch.mock.calls).toEqual([[1], [2]]);
    });
  });

  it("keeps the last fix through a later timeout", () => {
    const { geolocation, fix, fail } = stubGeolocation();
    const { result } = renderHook(() => useUserLocation());
    act(() => result.current.locate());
    fix(position(51.5, -0.1));
    fail(3);
    expect(result.current.error).toBeNull();
    expect(result.current.location).toMatchObject({ lat: 51.5 });
    expect(geolocation.clearWatch).not.toHaveBeenCalled();
  });

  // A timeout (3) shows its error after the retry fails too.
  it.each([
    [1, 1, GEOLOCATION_DENIED],
    [3, 2, GEOLOCATION_FAILED],
  ])("dismissError hides the message (code %i) until the next failure", (code, tries, message) => {
    const { geolocation, fail } = stubGeolocation();
    const { result } = renderHook(() => useUserLocation());
    const failEveryTry = () => {
      for (let i = 0; i < tries; i++) fail(code);
    };
    act(() => result.current.locate());
    failEveryTry();
    expect(result.current.error).toBe(message);
    const watches = geolocation.watchPosition.mock.calls.length;
    const clears = geolocation.clearWatch.mock.calls.length;

    act(() => result.current.dismissError());
    expect(result.current.error).toBeNull();
    // Dismissing neither asks again nor stops anything.
    expect(geolocation.watchPosition).toHaveBeenCalledTimes(watches);
    expect(geolocation.clearWatch).toHaveBeenCalledTimes(clears);

    act(() => result.current.locate());
    expect(result.current.error).toBeNull();
    failEveryTry();
    expect(result.current.error).toBe(message);
  });

  it("says so when the browser has no geolocation", () => {
    const { result } = renderHook(() => useUserLocation());
    act(() => result.current.locate(vi.fn()));
    expect(result.current.error).toBe(GEOLOCATION_UNSUPPORTED);
  });

  it("stops watching on unmount", () => {
    const { geolocation } = stubGeolocation();
    const { result, unmount } = renderHook(() => useUserLocation());
    act(() => result.current.locate());
    unmount();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(1);
  });
});
