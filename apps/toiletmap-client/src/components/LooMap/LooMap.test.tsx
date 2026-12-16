import { act, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { toast } from "toiletmap-design-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LooDetail } from "../../api/loos";
import { blankLoo } from "../../api/loos.testutil";
import { stubLocalStorage } from "../../test/stubs.testutil";
import { REMOVED_MESSAGE } from "../ToiletDetailsPanel";
import LooMap from "./index";
import type { ToiletSelectOptions } from "./MapMarkers";
import {
  ADDED_MESSAGE,
  BASIC_FAILED_MESSAGE,
  BASIC_OFFLINE_MESSAGE,
  EMPTY_FILTERED_MESSAGE,
  EMPTY_MESSAGE,
  LOAD_FAILED_MESSAGE,
  LOADING_MESSAGE,
  NOT_FOUND_MESSAGE,
  SAVED_MESSAGE,
} from "./messages";
import { basicToilet, type SelectedToilet } from "./selection";
import type { CompressedLoo, MapDataState } from "./useMapData";

// Leaflet doesn't run in happy-dom: a minimal fake map is enough for LooMap's own logic.
const fakeMap = vi.hoisted(() => {
  const handlers = new Map<string, (() => void)[]>();
  const m = {
    setView: vi.fn(),
    getZoom: vi.fn(() => 13),
    getCenter: vi.fn(() => ({ lat: 51.505, lng: -0.09 })),
    panBy: vi.fn(),
    panInside: vi.fn(),
    zoomIn: vi.fn(),
    zoomOut: vi.fn(),
    addLayer: vi.fn(),
    removeLayer: vi.fn(),
    remove: vi.fn(),
    getBounds: vi.fn(() => ({ contains: (_point: unknown): boolean => true })),
    on: vi.fn((name: string, fn: () => void) => {
      handlers.set(name, [...(handlers.get(name) ?? []), fn]);
      return m;
    }),
    /** Runs the handlers LooMap registered for `name` (e.g. "moveend" after a pan). */
    fire: (name: string) => {
      for (const fn of handlers.get(name) ?? []) fn();
    },
    handlers,
  };
  m.setView.mockReturnValue(m);
  return m;
});
/** Layers LooMap draws itself ("you are here"), recorded by kind. */
const fakeLayers = vi.hoisted(() => [] as { kind: string; latlng: unknown; options: unknown }[]);
vi.mock("leaflet", () => {
  const layer = (kind: string) => (latlng: unknown, options: unknown) => {
    const entry = { kind, latlng, options };
    fakeLayers.push(entry);
    const self = {
      addTo: () => self,
      setLatLng: (next: unknown) => {
        entry.latlng = next;
        return self;
      },
      setRadius: () => self,
    };
    return self;
  };
  return {
    default: {
      map: vi.fn(() => fakeMap),
      tileLayer: () => ({ addTo: () => undefined }),
      marker: layer("marker"),
      circle: layer("circle"),
      divIcon: (options: unknown) => options,
    },
  };
});

/**
 * What a marker tap selects (see MapMarkers' onToiletSelect): by default the toilet's details,
 * as the server sent them. A test sets it for a basic toilet or a saved copy.
 */
const markerTap = vi.hoisted(() => ({
  current: null as null | ((row: CompressedLoo) => [SelectedToilet, ToiletSelectOptions?]),
}));

// Markers are replaced by one button per data row, calling onToiletSelect like a marker tap.
vi.mock("./MapMarkers", () => ({
  default: function MapMarkersStub({
    data,
    onToiletSelect,
  }: {
    data: CompressedLoo[];
    onToiletSelect: (toilet: SelectedToilet, options?: ToiletSelectOptions) => void;
  }) {
    return (
      <div>
        {data.map((row) => (
          <button
            key={row[0]}
            type="button"
            onClick={() => {
              const tapped = markerTap.current?.(row);
              if (tapped) onToiletSelect(...tapped);
              else onToiletSelect(looFor(row[0]));
            }}
          >
            Marker {row[0]}
          </button>
        ))}
      </div>
    );
  },
}));
vi.mock("../MapControlsPanel", () => ({ default: () => null }));
vi.mock("../DeveloperTools", () => ({ default: () => null }));

const mapState = vi.hoisted(() => ({ current: null as unknown as MapDataState }));
vi.mock("./useMapData", () => ({ useMapData: () => mapState.current }));

const getLooDetail = vi.hoisted(() => vi.fn());
const peekLooDetail = vi.hoisted(() => vi.fn());
const primeLooDetail = vi.hoisted(() => vi.fn());
vi.mock("../../api/loos", () => ({ getLooDetail, peekLooDetail, primeLooDetail }));

/** Makes the next getLooDetail wait; the function returned answers it with the server's copy. */
const deferredDetail = () => {
  let resolve: (loo: LooDetail) => void = () => undefined;
  getLooDetail.mockReturnValueOnce(
    new Promise((r) => {
      resolve = (loo) => r({ loo, fresh: true });
    }),
  );
  return (loo: LooDetail) => resolve(loo);
};

const looFor = (id: string, overrides: Partial<LooDetail> = {}): LooDetail => ({
  ...blankLoo(id),
  name: `Toilet ${id}`,
  location: { lat: 51.5, lng: -0.1 },
  accessible: null,
  allGender: null,
  men: null,
  women: null,
  children: null,
  babyChange: null,
  radar: null,
  automatic: null,
  noPayment: null,
  paymentDetails: null,
  openingTimes: null,
  updatedAt: "2026-11-01T10:00:00.000Z",
  active: true,
  ...overrides,
});

const ROWS: CompressedLoo[] = [
  ["aaa", "gcpvj0", 1],
  ["bbb", "gcpvj1", 1],
];

/** When a copy was saved on the device on an earlier visit, and what the panel says of it. */
const SAVED_AT = Date.UTC(2026, 11, 3, 12);
const SAVED_NOTICE = "Offline — showing details saved on 3 December 2026";

const setMapData = (overrides: Partial<MapDataState> = {}) => {
  mapState.current = {
    data: ROWS,
    loading: false,
    status: "ok",
    lastSyncedAt: Date.now(),
    version: 1,
    lastChange: null,
    refresh: () => undefined,
    ...overrides,
  };
};

const panelHeading = (name: string) => screen.findByRole("heading", { name });

beforeEach(() => {
  setMapData();
  markerTap.current = null;
  primeLooDetail.mockReset();
  peekLooDetail.mockReset();
  peekLooDetail.mockReturnValue(null);
  getLooDetail.mockReset();
  getLooDetail.mockImplementation(async (id: string) => ({
    loo: looFor(id),
    fresh: true,
  }));
  for (const fn of Object.values(fakeMap)) if (vi.isMockFunction(fn)) fn.mockClear();
  fakeMap.handlers.clear();
  fakeMap.getCenter.mockReturnValue({ lat: 51.505, lng: -0.09 });
  fakeMap.getZoom.mockReturnValue(13);
  fakeMap.getBounds.mockReturnValue({ contains: () => true });
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.restoreAllMocks();
  // The toast store is shared by the whole page (module level).
  act(() => toast.clear());
});

describe("LooMap ?saved=1", () => {
  const toasts = () => screen.getByRole("list", { name: "Notifications" });

  it("confirms the save in a toast, outside the panel, and strips the param", async () => {
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/loos/aaa?saved=1");
    render(<LooMap initialToiletId="aaa" />);

    const heading = await panelHeading("Toilet aaa");
    const message = await screen.findByText(SAVED_MESSAGE);
    // In the polite live region the page rendered first, not in the panel.
    expect(toasts()).toContainElement(message);
    expect(toasts()).toHaveAttribute("aria-live", "polite");
    expect(heading.closest(".toilet-panel")).not.toContainElement(message);
    expect(message.closest(".notice")).toHaveClass("notice--success");
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(window.location.search).toBe("");

    await user.click(screen.getByRole("button", { name: "Dismiss message" }));
    expect(screen.queryByText(SAVED_MESSAGE)).not.toBeInTheDocument();
  });

  it("says a new toilet is on the map after saved=added", async () => {
    window.history.replaceState(null, "", "/loos/aaa?saved=added");
    render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Toilet aaa");
    expect(toasts()).toContainElement(await screen.findByText(ADDED_MESSAGE));
    expect(screen.queryByText(SAVED_MESSAGE)).not.toBeInTheDocument();
    expect(window.location.search).toBe("");
  });

  it("does not show the toast without the param", async () => {
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Toilet aaa");
    expect(screen.queryByText(SAVED_MESSAGE)).not.toBeInTheDocument();
    // The region is there all along (empty), so a later toast is announced.
    expect(toasts()).toBeEmptyDOMElement();
  });

  it("keeps the toast clear of the panel and the bottom controls: at the top of the map", async () => {
    window.history.replaceState(null, "", "/loos/aaa?saved=1");
    render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Toilet aaa");
    await screen.findByText(SAVED_MESSAGE);
    // Below the search bar (toastLayout covers the geometry; happy-dom has no layout).
    expect(document.querySelector(".toast-region")).toHaveClass("toast-region--top");
  });
});

describe("LooMap history", () => {
  it("pushes when opening the panel, replaces when switching toilets", async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, "pushState");
    const replace = vi.spyOn(window.history, "replaceState");
    render(<LooMap />);

    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    expect(push).toHaveBeenCalledTimes(1);
    expect(push.mock.calls[0][2]).toBe("/loos/aaa");

    await user.click(screen.getByRole("button", { name: "Marker bbb" }));
    await panelHeading("Toilet bbb");
    expect(push).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls.at(-1)?.[2]).toBe("/loos/bbb");
    expect(window.location.pathname).toBe("/loos/bbb");
  });

  it("does not add a history entry on the initial /loos/:id load", async () => {
    const push = vi.spyOn(window.history, "pushState");
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Toilet aaa");
    expect(push).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/loos/aaa");
  });

  it("steps back over its own entry when the panel is closed", async () => {
    const user = userEvent.setup();
    const back = vi.spyOn(window.history, "back").mockImplementation(() => undefined);
    render(<LooMap />);

    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    // The open panel's Close collapses it (as on the original site); the second closes it.
    await user.click(screen.getByRole("button", { name: "Close", expanded: true }));
    await user.click(screen.getByRole("button", { name: "Close" }));

    expect(back).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument();
  });

  it("replaces with / when closing a toilet opened directly by URL", async () => {
    const user = userEvent.setup();
    const back = vi.spyOn(window.history, "back");
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Toilet aaa");

    // The open panel's Close collapses it (as on the original site); the second closes it.
    await user.click(screen.getByRole("button", { name: "Close", expanded: true }));
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/");
  });

  it("follows Back/Forward (popstate) to close and reopen the panel", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    // Back to "/".
    act(() => {
      window.history.replaceState(null, "", "/");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
    );

    // Forward to another toilet's URL.
    const push = vi.spyOn(window.history, "pushState");
    act(() => {
      window.history.replaceState(null, "", "/loos/bbb");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await panelHeading("Toilet bbb");
    expect(getLooDetail).toHaveBeenLastCalledWith("bbb");
    // Following the address bar never writes to history itself.
    expect(push).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/loos/bbb");
  });
});

/** The map's own history entry, as pushState(PUSHED_STATE, …) leaves it. */
const PUSHED = { toiletmapSelection: true };

/**
 * Emulates the browser's session history for Back/Forward: two entries, "/" and the map's
 * pushed `/loos/<id>`, with `history.back()`/`forward()` moving between them and firing
 * popstate asynchronously, as browsers do.
 */
function fakeTwoEntryHistory(id: string) {
  const go = (to: "/" | "toilet") => {
    if (to === "/") window.history.replaceState(null, "", "/");
    else window.history.replaceState(PUSHED, "", `/loos/${id}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  };
  const back = vi.spyOn(window.history, "back").mockImplementation(() => {
    setTimeout(() => go("/"));
  });
  return { back, go };
}

/** Waits for the next frame, after which Preact has run the effects it had queued. */
const afterNextFrame = () =>
  act(() => new Promise<void>((resolve) => requestAnimationFrame(() => setTimeout(resolve))));

/** Lets Preact render (a microtask) without running effects, which wait for the next frame. */
const renderOnly = async () => {
  for (let i = 0; i < 3; i++) await Promise.resolve();
};

describe("LooMap Back/Forward races", () => {
  it("Forward straight after Back reopens the panel (the close isn't replayed onto the new URL)", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    expect(window.location.pathname).toBe("/loos/aaa");
    const { back, go } = fakeTwoEntryHistory("aaa");

    // Back: the panel closes (rendered), but effects for that render haven't run yet when
    // Forward arrives.
    go("/");
    await renderOnly();
    expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument();
    go("toilet");

    await panelHeading("Toilet aaa");
    // Let any deferred effect run: nothing may step back off the restored entry.
    await afterNextFrame();
    expect(back).not.toHaveBeenCalled();
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
  });

  it("a slow Forward fetch overtaken by Back doesn't reopen the panel", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    go("/");
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
    );

    const resolveForward = deferredDetail();
    act(() => go("toilet"));
    act(() => go("/"));
    await act(async () => {
      resolveForward(looFor("aaa"));
      await Promise.resolve();
    });
    expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/");
  });

  it("shows the cached copy at once on Forward, then the server's", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    const resolveForward = deferredDetail();
    peekLooDetail.mockReturnValue(looFor("aaa", { name: "Cached copy" }));
    act(() => go("toilet"));
    await panelHeading("Cached copy");
    await act(async () => {
      resolveForward(looFor("aaa", { name: "Server copy" }));
      await Promise.resolve();
    });
    await panelHeading("Server copy");
    expect(window.location.pathname).toBe("/loos/aaa");
  });

  it("Escape closes a panel Forward just reopened, before its effects have run", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { back, go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));
    getLooDetail.mockReturnValueOnce(new Promise(() => undefined));
    peekLooDetail.mockReturnValue(looFor("aaa"));

    go("toilet");
    await renderOnly();
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    // A second close before Back lands must not step back twice.
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
    );
    expect(back).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("resets the address bar to / when the toilet Forward lands on doesn't exist (404)", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
    act(() => go("toilet"));
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
  });

  it("says the toilet Forward lands on wasn't found (404), as a link to it does", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
    act(() => go("toilet"));
    expect(screen.getByRole("list", { name: "Notifications" })).toContainElement(
      await screen.findByText(NOT_FOUND_MESSAGE),
    );
  });

  it("shows the removed state when the toilet Forward reopened from its cached copy 404s", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    peekLooDetail.mockReturnValue(looFor("aaa"));
    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
    act(() => go("toilet"));
    expect(await screen.findByText(new RegExp(REMOVED_MESSAGE))).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(screen.queryByText(NOT_FOUND_MESSAGE)).not.toBeInTheDocument();
  });

  it("keeps the address when Forward's request fails (and the map hasn't the toilet), and offers Retry", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));
    setMapData({ data: [ROWS[1]], version: 2 });
    rerender(<LooMap />);

    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: false });
    act(() => go("toilet"));
    expect(await screen.findByText(LOAD_FAILED_MESSAGE)).toBeInTheDocument();
    expect(screen.queryByText(NOT_FOUND_MESSAGE)).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Retry" }));
    await panelHeading("Toilet aaa");
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(screen.queryByText(LOAD_FAILED_MESSAGE)).not.toBeInTheDocument();
  });

  it("opens the basic panel when Forward's request fails and the map has the toilet", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: false });
    act(() => go("toilet"));
    const heading = await panelHeading("Unnamed Toilet");
    expect(heading.closest(".toilet-panel")).toHaveTextContent(BASIC_FAILED_MESSAGE);
    expect(screen.queryByText(LOAD_FAILED_MESSAGE)).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
  });

  it("opens a copy saved on an earlier visit on Forward, saying so", async () => {
    const user = userEvent.setup();
    setMapData({ status: "offline" });
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    getLooDetail.mockResolvedValueOnce({
      loo: looFor("aaa", { name: "Saved copy" }),
      fresh: false,
      savedAt: SAVED_AT,
    });
    act(() => go("toilet"));
    const heading = await panelHeading("Saved copy");
    expect(heading.closest(".toilet-panel")).toHaveTextContent(SAVED_NOTICE);
  });

  it("says the copy Forward reopened couldn't be checked when its request fails", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    const { go } = fakeTwoEntryHistory("aaa");
    act(() => go("/"));

    const cached = looFor("aaa", { name: "Cached copy" });
    peekLooDetail.mockReturnValue(cached);
    getLooDetail.mockResolvedValueOnce({ loo: cached, fresh: false });
    act(() => go("toilet"));
    const panel = (await panelHeading("Cached copy")).closest(".toilet-panel");
    await waitFor(() =>
      expect(panel).toHaveTextContent("Couldn't refresh — showing details loaded earlier"),
    );
  });
});

describe("LooMap initial /loos/:id load", () => {
  it("a marker tapped while the initial toilet loads wins, and the URL follows it", async () => {
    const user = userEvent.setup();
    const push = vi.spyOn(window.history, "pushState");
    const resolveInitial = deferredDetail();
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);

    await user.click(screen.getByRole("button", { name: "Marker bbb" }));
    await panelHeading("Toilet bbb");
    expect(window.location.pathname).toBe("/loos/bbb");
    // Replaced, not pushed: Back/close must not reopen the never-shown initial toilet.
    expect(push).not.toHaveBeenCalled();

    await act(async () => {
      resolveInitial(looFor("aaa"));
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Toilet bbb" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/bbb");
    // The map was not panned to the initial toilet (only the default view was set).
    expect(fakeMap.setView).not.toHaveBeenCalledWith([51.5, -0.1], 15, { animate: false });
  });

  it("a late initial result doesn't override the same toilet tapped meanwhile", async () => {
    const user = userEvent.setup();
    const resolveInitial = deferredDetail();
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);

    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    await act(async () => {
      resolveInitial(looFor("aaa", { name: "Older copy" }));
      await Promise.resolve();
    });
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
  });

  it("resets the address bar to / when the server says the initial toilet doesn't exist", async () => {
    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await waitFor(() => expect(window.location.pathname).toBe("/"));
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();
    // And says why the map opened without it.
    expect(screen.getByRole("list", { name: "Notifications" })).toContainElement(
      await screen.findByText(NOT_FOUND_MESSAGE),
    );
  });

  it("opens the basic panel when the initial request fails and the map has the toilet", async () => {
    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: false });
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Unnamed Toilet");
    expect(screen.queryByText(LOAD_FAILED_MESSAGE)).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
    // Moved to it, as for the toilet's details.
    const { location } = basicToilet(ROWS[0]);
    expect(fakeMap.setView).toHaveBeenCalledWith([location.lat, location.lng], 15, {
      animate: false,
    });
  });

  it("opens a copy saved on an earlier visit when the initial request fails, saying so", async () => {
    setMapData({ status: "offline" });
    getLooDetail.mockResolvedValueOnce({
      loo: looFor("aaa", { name: "Saved copy" }),
      fresh: false,
      savedAt: SAVED_AT,
    });
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    const heading = await panelHeading("Saved copy");
    expect(heading.closest(".toilet-panel")).toHaveTextContent(SAVED_NOTICE);
  });

  it("keeps the address when the initial request fails (and the map hasn't the toilet), and Retry opens the toilet", async () => {
    const user = userEvent.setup();
    setMapData({ data: [ROWS[1]] });
    getLooDetail
      .mockResolvedValueOnce({ loo: null, fresh: false })
      .mockResolvedValueOnce({ loo: null, fresh: false });
    window.history.replaceState(null, "", "/loos/aaa?saved=1");
    render(<LooMap initialToiletId="aaa" />);

    const message = await screen.findByText(LOAD_FAILED_MESSAGE);
    expect(screen.getByRole("list", { name: "Notifications" })).toContainElement(message);
    expect(message.closest(".notice")).toHaveClass("notice--warning");
    expect(screen.queryByText(NOT_FOUND_MESSAGE)).not.toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(screen.queryByRole("heading")).not.toBeInTheDocument();

    // Still failing: the message stays, with its Retry.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(getLooDetail).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Retry" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");

    // Back: the toilet opens, and the save it was opened for is still confirmed.
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await panelHeading("Toilet aaa");
    expect(getLooDetail).toHaveBeenLastCalledWith("aaa");
    expect(screen.queryByText(LOAD_FAILED_MESSAGE)).not.toBeInTheDocument();
    expect(await screen.findByText(SAVED_MESSAGE)).toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");
  });

  describe("the toilet the page's server-side load handed over", () => {
    const handed = looFor("aaa", { name: "From the page" });
    const openHanded = async () => {
      window.history.replaceState(null, "", "/loos/aaa");
      const view = render(<LooMap initialToiletId="aaa" initialToilet={handed} />);
      await panelHeading("From the page");
      return view;
    };
    /** How often the map has been moved so far. */
    const moves = () =>
      fakeMap.setView.mock.calls.length +
      fakeMap.panBy.mock.calls.length +
      fakeMap.panInside.mock.calls.length;

    it("opens at once, then is checked with one background request", async () => {
      deferredDetail();
      await openHanded();
      // Kept for a later tap or Back/Forward to show at once.
      expect(primeLooDetail).toHaveBeenCalledWith(handed);
      expect(fakeMap.setView).toHaveBeenCalledWith([51.5, -0.1], 15, { animate: false });
      await waitFor(() => expect(getLooDetail).toHaveBeenCalledTimes(1));
      expect(getLooDetail).toHaveBeenCalledWith("aaa");
    });

    it("is replaced by a newer copy from the server, without moving the map again", async () => {
      const answer = deferredDetail();
      await openHanded();
      await afterNextFrame();
      const before = moves();

      await act(async () => {
        answer(looFor("aaa", { name: "Edited since" }));
        await Promise.resolve();
      });
      await panelHeading("Edited since");
      await afterNextFrame();
      expect(moves()).toBe(before);
      expect(window.location.pathname).toBe("/loos/aaa");
    });

    it("shows the removed state when the server now says 404", async () => {
      getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
      await openHanded();
      expect(await screen.findByText(new RegExp(REMOVED_MESSAGE))).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "From the page" })).toBeInTheDocument();
      expect(window.location.pathname).toBe("/loos/aaa");
    });

    it("stays as it is when the check fails, with no toast: the panel says it wasn't checked", async () => {
      // getLooDetail falls back to the primed copy when the request fails.
      getLooDetail.mockResolvedValueOnce({ loo: handed, fresh: false });
      await openHanded();
      await waitFor(() => expect(getLooDetail).toHaveBeenCalledTimes(1));
      await afterNextFrame();
      const heading = screen.getByRole("heading", { name: "From the page" });
      expect(screen.queryByText(new RegExp(REMOVED_MESSAGE))).not.toBeInTheDocument();
      expect(screen.getByRole("list", { name: "Notifications" })).toBeEmptyDOMElement();
      expect(heading.closest(".toilet-panel")).toHaveTextContent(
        "Couldn't refresh — showing details loaded earlier",
      );
    });

    it("doesn't overwrite a toilet the visitor opened before the check came back", async () => {
      const user = userEvent.setup();
      const answer = deferredDetail();
      await openHanded();
      await user.click(screen.getByRole("button", { name: "Marker bbb" }));
      await panelHeading("Toilet bbb");

      await act(async () => {
        answer(looFor("aaa", { name: "Edited since" }));
        await Promise.resolve();
      });
      await afterNextFrame();
      expect(screen.getByRole("heading", { name: "Toilet bbb" })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Edited since" })).not.toBeInTheDocument();
      expect(window.location.pathname).toBe("/loos/bbb");
    });
  });

  it("fetches the toilet when the page handed over a different one", async () => {
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" initialToilet={looFor("bbb")} />);
    await panelHeading("Toilet aaa");
    expect(getLooDetail).toHaveBeenCalledWith("aaa");
    expect(primeLooDetail).not.toHaveBeenCalled();
  });
});

describe("LooMap freshness", () => {
  it("revalidates the open toilet when the map data changes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    getLooDetail.mockResolvedValueOnce({
      loo: looFor("aaa", { name: "Renamed elsewhere" }),
      fresh: true,
    });
    setMapData({ data: [ROWS[0], ["bbb", "gcpvj1", 3]], version: 2 });
    rerender(<LooMap />);

    await panelHeading("Renamed elsewhere");
    expect(getLooDetail).toHaveBeenLastCalledWith("aaa");
  });

  it("revalidates the open toilet when a delta names it but its row is unchanged (name edit)", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    getLooDetail.mockResolvedValueOnce({
      loo: looFor("aaa", { name: "Renamed in another tab" }),
      fresh: true,
    });
    // Same data array: only the change set says "aaa" was upserted.
    setMapData({ lastChange: { upserted: ["aaa"], deleted: [] } });
    rerender(<LooMap />);

    await panelHeading("Renamed in another tab");
    expect(getLooDetail).toHaveBeenLastCalledWith("aaa");
  });

  it("ignores a delta that names other toilets", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    setMapData({ lastChange: { upserted: ["bbb"], deleted: [] } });
    rerender(<LooMap />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(getLooDetail).not.toHaveBeenCalled();
  });

  it("shows the removed state when the open toilet leaves the map and 404s", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
    setMapData({ data: [ROWS[1]], version: 2 });
    rerender(<LooMap />);

    expect(await screen.findByText(new RegExp(REMOVED_MESSAGE))).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
  });

  it("shows the removed state when the open toilet leaves the map and the refetch fails", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    // Network error: getLooDetail falls back to the (stale, still active) cached copy.
    getLooDetail.mockResolvedValueOnce({ loo: looFor("aaa"), fresh: false });
    setMapData({ data: [ROWS[1]], lastChange: { upserted: [], deleted: ["aaa"] }, version: 2 });
    rerender(<LooMap />);

    expect(await screen.findByText(new RegExp(REMOVED_MESSAGE))).toBeInTheDocument();
  });

  it("keeps the panel as it is when the refetch fails but the toilet is still on the map", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    getLooDetail.mockResolvedValueOnce({ loo: looFor("aaa", { name: "Stale" }), fresh: false });
    setMapData({ lastChange: { upserted: ["aaa"], deleted: [] } });
    rerender(<LooMap />);
    await waitFor(() => expect(getLooDetail).toHaveBeenCalledTimes(1));
    await act(async () => {
      await Promise.resolve();
    });
    const heading = screen.getByRole("heading", { name: "Toilet aaa" });
    expect(screen.queryByText(new RegExp(REMOVED_MESSAGE))).not.toBeInTheDocument();
    // It says the copy couldn't be checked.
    await waitFor(() =>
      expect(heading.closest(".toilet-panel")).toHaveTextContent(
        "Couldn't refresh — showing details loaded earlier",
      ),
    );
  });

  it("shows the removed state when the open toilet comes back inactive", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    getLooDetail.mockResolvedValueOnce({ loo: looFor("aaa", { active: false }), fresh: true });
    setMapData({ data: [ROWS[1]], version: 2 });
    rerender(<LooMap />);

    expect(await screen.findByText(new RegExp(REMOVED_MESSAGE))).toBeInTheDocument();
  });

  it("shows why the open toilet was removed, and offers to restore it, from the record it came back with", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");

    getLooDetail.mockResolvedValueOnce({
      loo: looFor("aaa", {
        active: false,
        removalCategory: "permanently_closed",
        removalReason: "Demolished in October",
      }),
      fresh: true,
    });
    setMapData({ data: [ROWS[1]], version: 2 });
    rerender(<LooMap />);

    expect(
      await screen.findByText(
        "Removed from the map: Permanently closed or demolished — Demolished in October",
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /it's still here — ask to restore/i }),
    ).toBeInTheDocument();
  });

  it("does not refetch when nothing is selected", async () => {
    const { rerender } = render(<LooMap />);
    setMapData({ data: [ROWS[1]], version: 2 });
    rerender(<LooMap />);
    await Promise.resolve();
    expect(getLooDetail).not.toHaveBeenCalled();
  });

  it("shows a status notice when the data is stale or offline", () => {
    const at = new Date(2026, 10, 17, 14, 30).getTime();
    setMapData({ status: "stale", lastSyncedAt: at });
    const { rerender } = render(<LooMap />);
    const notice = screen.getByText("Couldn't refresh — showing data from 14:30");
    expect(notice.closest('[role="status"]')).not.toBeNull();
    // A DS Notice in the bottom-right column, above "Add a toilet here", never over it.
    expect(notice.closest(".notice")).toHaveClass("notice--warning");
    const column = notice.closest(".map-chrome-bottom-right");
    expect(column).not.toBeNull();
    expect(column).toContainElement(screen.getByRole("link", { name: "Add a toilet here" }));

    setMapData({ status: "offline" });
    rerender(<LooMap />);
    expect(screen.getByText("Offline — showing saved data")).toBeInTheDocument();

    setMapData({ status: "ok" });
    rerender(<LooMap />);
    expect(screen.queryByText(/showing saved data|Couldn't refresh/)).not.toBeInTheDocument();
  });

  it("shows the notice in the open panel (which would cover it), keeping one live region", async () => {
    const user = userEvent.setup();
    setMapData({ status: "offline" });
    const { container } = render(<LooMap />);
    const mapNotice = container.querySelector(".map-freshness-notice");
    expect(mapNotice).toHaveClass("map-freshness-notice--shown");

    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    const heading = await panelHeading("Toilet aaa");
    const panel = heading.closest(".toilet-panel");
    expect(panel).toHaveTextContent("Offline — showing saved data");
    // The panel's copy is visual only; the map's live region still carries it.
    expect(panel?.querySelector('div[aria-hidden="true"] .notice')).toHaveTextContent(
      "Offline — showing saved data",
    );
    expect(mapNotice).not.toHaveClass("map-freshness-notice--shown");
    expect(mapNotice).toHaveTextContent("Offline — showing saved data");

    // The panel opens expanded: the first Escape (focus is on its heading) collapses it, and
    // the notice stays in the panel; the second closes it.
    await user.keyboard("{Escape}");
    expect(screen.getByRole("button", { name: "Details" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(mapNotice).not.toHaveClass("map-freshness-notice--shown");
    expect(mapNotice).toHaveTextContent("Offline — showing saved data");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(container.querySelector(".toilet-panel")).toBeNull());
    expect(mapNotice).toHaveClass("map-freshness-notice--shown");
  });
});

describe("LooMap offline details", () => {
  /** How often the map has been moved so far. */
  const moves = () =>
    fakeMap.setView.mock.calls.length +
    fakeMap.panBy.mock.calls.length +
    fakeMap.panInside.mock.calls.length;
  const liveNotice = (container: Element) =>
    container.querySelector(".map-freshness-notice") as HTMLElement;
  const toasts = () => screen.getByRole("list", { name: "Notifications" });

  /** Opens toilet aaa's basic panel, as a tap with no connection and nothing saved does. */
  const openBasic = async () => {
    const user = userEvent.setup();
    markerTap.current = (row) => [basicToilet(row)];
    const view = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    const heading = await panelHeading("Unnamed Toilet");
    markerTap.current = null;
    return { ...view, user, heading };
  };

  it("a tap with nothing saved opens the basic panel: one notice, announced by the map, no toast", async () => {
    setMapData({ status: "offline" });
    const { container, heading } = await openBasic();
    const panel = heading.closest(".toilet-panel") as HTMLElement;
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(panel).toHaveTextContent(BASIC_OFFLINE_MESSAGE);
    expect(panel).not.toHaveTextContent("Offline — showing saved data");
    expect(within(panel).getByRole("button", { name: "Try again" })).toBeInTheDocument();
    // The map's live region says it, hidden behind the panel.
    expect(liveNotice(container)).toHaveTextContent(BASIC_OFFLINE_MESSAGE);
    expect(liveNotice(container)).not.toHaveClass("map-freshness-notice--shown");
    expect(toasts()).toBeEmptyDOMElement();
  });

  it("says the details couldn't be loaded when the failure wasn't the connection", async () => {
    const { heading } = await openBasic();
    expect(heading.closest(".toilet-panel")).toHaveTextContent(BASIC_FAILED_MESSAGE);
  });

  it("says it's offline when the browser is, though the map's last sync went fine", async () => {
    const onLine = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { heading } = await openBasic();
    expect(heading.closest(".toilet-panel")).toHaveTextContent(BASIC_OFFLINE_MESSAGE);
    onLine.mockRestore();
  });

  it("a copy saved on an earlier visit says when it was saved, in place of the map's notice", async () => {
    const user = userEvent.setup();
    setMapData({ status: "offline" });
    markerTap.current = (row) => [
      looFor(row[0], { name: "Saved copy" }),
      { unconfirmed: { savedAt: SAVED_AT } },
    ];
    const { container } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    const panel = (await panelHeading("Saved copy")).closest(".toilet-panel") as HTMLElement;
    expect(panel).toHaveTextContent(SAVED_NOTICE);
    expect(panel).not.toHaveTextContent("Offline — showing saved data");
    expect(panel.querySelectorAll(".notice")).toHaveLength(1);
    expect(liveNotice(container)).toHaveTextContent(SAVED_NOTICE);

    // Closed, the map's own notice is back.
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(container.querySelector(".toilet-panel")).toBeNull());
    expect(liveNotice(container)).toHaveTextContent("Offline — showing saved data");
  });

  it("the copy on screen says it couldn't be checked when its revalidation fails", async () => {
    const user = userEvent.setup();
    markerTap.current = (row) => [looFor(row[0]), { unconfirmed: { savedAt: null } }];
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    const panel = (await panelHeading("Toilet aaa")).closest(".toilet-panel");
    expect(panel).toHaveTextContent("Couldn't refresh — showing details loaded earlier");
  });

  it("the details replace the basic panel when the browser is back online, without moving the map or focus", async () => {
    setMapData({ status: "offline" });
    await openBasic();
    await afterNextFrame();
    const before = moves();
    const outside = screen.getByRole("link", { name: "Add a toilet here" });
    outside.focus();

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    await panelHeading("Toilet aaa");
    expect(getLooDetail).toHaveBeenLastCalledWith("aaa");
    await afterNextFrame();
    expect(moves()).toBe(before);
    expect(outside).toHaveFocus();
    expect(window.location.pathname).toBe("/loos/aaa");
    expect(screen.queryByText(BASIC_OFFLINE_MESSAGE)).not.toBeInTheDocument();
  });

  it("the details replace the basic panel when the map syncs again", async () => {
    setMapData({ status: "offline" });
    const { rerender } = await openBasic();
    expect(getLooDetail).not.toHaveBeenCalled();
    setMapData({ status: "ok" });
    rerender(<LooMap />);
    await panelHeading("Toilet aaa");
    expect(getLooDetail).toHaveBeenCalledTimes(1);
  });

  it("Try again asks again: a failure keeps the basic panel, then the details replace it", async () => {
    setMapData({ status: "offline" });
    const { user } = await openBasic();
    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: false });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(getLooDetail).toHaveBeenCalledTimes(1));
    await afterNextFrame();
    expect(screen.getByRole("heading", { name: "Unnamed Toilet" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Try again" }));
    const heading = await panelHeading("Toilet aaa");
    // Focus was on Try again: it moves to the new heading, not out of the panel.
    await waitFor(() => expect(heading).toHaveFocus());
    expect(toasts()).toBeEmptyDOMElement();
  });

  it("a 404 for the basic panel's toilet closes it and says it wasn't found", async () => {
    const { user } = await openBasic();
    getLooDetail.mockResolvedValueOnce({ loo: null, fresh: true });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText(NOT_FOUND_MESSAGE)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Unnamed Toilet" })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(window.location.pathname).toBe("/"));
  });

  it("a saved copy is checked again when the browser is back online", async () => {
    const user = userEvent.setup();
    setMapData({ status: "offline" });
    markerTap.current = (row) => [
      looFor(row[0], { name: "Saved copy" }),
      { unconfirmed: { savedAt: SAVED_AT } },
    ];
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Saved copy");
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    const panel = (await panelHeading("Toilet aaa")).closest(".toilet-panel");
    expect(panel).not.toHaveTextContent(SAVED_NOTICE);
  });

  it("details the server confirmed aren't asked for again when the browser is back online", async () => {
    const user = userEvent.setup();
    markerTap.current = (row) => [looFor(row[0])];
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await panelHeading("Toilet aaa");
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    expect(getLooDetail).not.toHaveBeenCalled();
  });
});

describe("LooMap empty state", () => {
  const nothingInView = () => fakeMap.getBounds.mockReturnValue({ contains: () => false });

  it("says so when there are no toilets in view, once the data is in", () => {
    nothingInView();
    setMapData({ loading: true });
    const { rerender } = render(<LooMap />);
    expect(screen.queryByText(EMPTY_MESSAGE)).not.toBeInTheDocument();

    setMapData({ loading: false });
    rerender(<LooMap />);
    const notice = screen.getByText(EMPTY_MESSAGE);
    expect(notice.closest(".notice")).toHaveClass("notice--info");
    expect(notice.closest(".map-chrome-bottom-right")).not.toBeNull();
  });

  it("announces through a live region that is on the page before the message", () => {
    nothingInView();
    setMapData({ loading: true });
    const { container, rerender } = render(<LooMap />);
    const region = container.querySelector(".map-empty-notice");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toBeEmptyDOMElement();
    expect(region).not.toHaveClass("map-empty-notice--shown");
    expect(region).not.toHaveAttribute("data-map-control");

    setMapData({ loading: false });
    rerender(<LooMap />);
    // The same element, now with the message in it (the Notice itself isn't a second region).
    expect(container.querySelector(".map-empty-notice")).toBe(region);
    expect(region).toHaveTextContent(EMPTY_MESSAGE);
    expect(region).toHaveClass("map-empty-notice--shown");
    expect(region?.querySelector(".notice")).not.toHaveAttribute("role");
  });

  it.each([
    ["offline", "You're offline — toilets couldn't be loaded"],
    ["stale", "Couldn't load toilets"],
  ] as const)(
    "doesn't claim the area is empty when the first load failed (%s) and nothing is cached",
    (status, freshness) => {
      nothingInView();
      setMapData({ loading: false, status, data: [], lastSyncedAt: null });
      render(<LooMap />);
      expect(screen.getByText(freshness)).toBeInTheDocument();
      expect(screen.queryByText(/saved data/)).not.toBeInTheDocument();
      expect(screen.queryByText(EMPTY_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryByText(EMPTY_FILTERED_MESSAGE)).not.toBeInTheDocument();
    },
  );

  it("still says the area is empty when saved data is on screen while offline", () => {
    nothingInView();
    setMapData({ loading: false, status: "offline" });
    render(<LooMap />);
    expect(screen.getByText(EMPTY_MESSAGE)).toBeInTheDocument();
  });

  it("shows nothing while toilets are in view", () => {
    render(<LooMap />);
    expect(screen.queryByText(EMPTY_MESSAGE)).not.toBeInTheDocument();
    expect(screen.queryByText(EMPTY_FILTERED_MESSAGE)).not.toBeInTheDocument();
  });

  it("updates as the map moves", () => {
    render(<LooMap />);
    expect(screen.queryByText(EMPTY_MESSAGE)).not.toBeInTheDocument();
    nothingInView();
    act(() => fakeMap.fire("moveend"));
    expect(screen.getByText(EMPTY_MESSAGE)).toBeInTheDocument();
  });

  it("counts a toilet just west of the antimeridian when the view runs past 180", () => {
    // Taveuni, Fiji (-16.8, -179.95), seen in a view whose (unwrapped) bounds run 170..190.
    setMapData({ data: [["fiji", "2j003j", 1]] });
    fakeMap.getBounds.mockReturnValue({
      contains: (point: unknown) => {
        const [, lng] = point as [number, number];
        return lng >= 170 && lng <= 190;
      },
    });
    render(<LooMap />);
    expect(screen.queryByText(EMPTY_MESSAGE)).not.toBeInTheDocument();
  });
});

describe("LooMap view memory and 'Add a toilet here'", () => {
  const VIEW_KEY = "toiletmap-map-view";

  beforeEach(() => {
    stubLocalStorage();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const addLink = () => screen.getByRole("link", { name: "Add a toilet here" });

  it("opens at the remembered view when there is no deep link", () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ lat: 53.48, lng: -2.24, zoom: 15 }));
    render(<LooMap />);
    expect(fakeMap.setView).toHaveBeenCalledWith([53.48, -2.24], 15);
    expect(addLink()).toHaveAttribute("href", "/loos/add?lat=53.48&lng=-2.24&zoom=15");
  });

  it("opens at a ?lat&lng&zoom link (a legacy /map URL), then drops it from the address bar", () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ lat: 53.48, lng: -2.24, zoom: 15 }));
    window.history.replaceState(null, "", "/?lat=51.539&lng=-0.1426&zoom=16&utm_source=x#top");
    render(<LooMap />);
    expect(fakeMap.setView).toHaveBeenCalledWith([51.539, -0.1426], 16);
    expect(addLink()).toHaveAttribute("href", "/loos/add?lat=51.539&lng=-0.1426&zoom=16");
    // A reload (or the shared address) follows the map: the link's view is remembered for it.
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe(
      "/?utm_source=x#top",
    );
    expect(JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null")).toEqual({
      lat: 51.539,
      lng: -0.1426,
      zoom: 16,
    });
  });

  it("ignores the remembered view for a /loos/:id deep link", () => {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ lat: 53.48, lng: -2.24, zoom: 15 }));
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    expect(fakeMap.setView).toHaveBeenNthCalledWith(1, [51.505, -0.09], 13);
  });

  it("falls back to London with nothing (or junk) remembered", () => {
    localStorage.setItem(VIEW_KEY, "{junk");
    render(<LooMap />);
    expect(fakeMap.setView).toHaveBeenCalledWith([51.505, -0.09], 13);
  });

  it("remembers the view and moves the add link with the map", () => {
    render(<LooMap />);
    fakeMap.getCenter.mockReturnValue({ lat: 52.2053, lng: 0.1218 });
    fakeMap.getZoom.mockReturnValue(16);
    act(() => fakeMap.fire("moveend"));

    expect(JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null")).toEqual({
      lat: 52.2053,
      lng: 0.1218,
      zoom: 16,
    });
    expect(addLink()).toHaveAttribute("href", "/loos/add?lat=52.2053&lng=0.1218&zoom=16");
  });

  it("wraps the centre's longitude after panning onto another copy of the world", () => {
    render(<LooMap />);
    fakeMap.getCenter.mockReturnValue({ lat: -17.7, lng: 190 });
    fakeMap.getZoom.mockReturnValue(12);
    act(() => fakeMap.fire("moveend"));

    expect(JSON.parse(localStorage.getItem(VIEW_KEY) ?? "null")).toEqual({
      lat: -17.7,
      lng: -170,
      zoom: 12,
    });
    expect(addLink()).toHaveAttribute("href", "/loos/add?lat=-17.7&lng=-170&zoom=12");
  });

  it("jumps back to the main copy of the world when panned past the antimeridian", async () => {
    const L = (await import("leaflet")).default;
    render(<LooMap />);
    expect(L.map).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ worldCopyJump: true }),
    );
  });

  it("keeps working when storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("SecurityError");
      },
      setItem: () => {
        throw new Error("SecurityError");
      },
    });
    render(<LooMap />);
    fakeMap.getCenter.mockReturnValue({ lat: 52.2, lng: 0.12 });
    expect(() => act(() => fakeMap.fire("moveend"))).not.toThrow();
    expect(addLink()).toHaveAttribute("href", "/loos/add?lat=52.2&lng=0.12&zoom=13");
  });
});

describe("LooMap first load", () => {
  const NOTHING_LOADED = { data: [], lastSyncedAt: null, version: 0 };

  it("offers Retry when nothing could be loaded, and it syncs again", async () => {
    const user = userEvent.setup();
    const refresh = vi.fn();
    setMapData({ ...NOTHING_LOADED, loading: false, status: "stale", refresh });
    render(<LooMap />);
    const notice = screen.getByText("Couldn't load toilets").closest(".notice") as HTMLElement;
    expect(notice.closest(".map-freshness-notice")).toHaveClass("map-freshness-notice--shown");
    await user.click(within(notice).getByRole("button", { name: "Retry" }));
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("has no Retry in the notice while it is hidden behind an open panel", async () => {
    setMapData({ ...NOTHING_LOADED, loading: false, status: "stale" });
    window.history.replaceState(null, "", "/loos/aaa");
    const { container } = render(<LooMap initialToiletId="aaa" />);
    await panelHeading("Toilet aaa");
    const region = container.querySelector(".map-freshness-notice");
    expect(region).not.toHaveClass("map-freshness-notice--shown");
    expect(region).toHaveTextContent("Couldn't load toilets");
    expect(region?.querySelector("button")).toBeNull();
  });

  it("has no Retry while saved data is on the map (the automatic retry is enough)", () => {
    setMapData({ status: "stale" });
    render(<LooMap />);
    expect(screen.getByText(/^Couldn't refresh/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });

  describe("loading state", () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("says the toilets are loading once the first load has taken a moment", () => {
      setMapData({ ...NOTHING_LOADED, loading: true });
      const { container, rerender } = render(<LooMap />);
      const region = container.querySelector(".map-freshness-notice");
      expect(region).toBeEmptyDOMElement();

      act(() => {
        vi.advanceTimersByTime(500);
      });
      // In the live region that was on the page all along, so it is announced.
      expect(container.querySelector(".map-freshness-notice")).toBe(region);
      expect(region).toHaveAttribute("role", "status");
      expect(region).toHaveTextContent(LOADING_MESSAGE);
      expect(region).toHaveClass("map-freshness-notice--shown");

      setMapData({ loading: false });
      rerender(<LooMap />);
      expect(region).toBeEmptyDOMElement();
      expect(region).not.toHaveClass("map-freshness-notice--shown");
    });

    it("never shows it when a saved map comes up at once", () => {
      setMapData({ ...NOTHING_LOADED, loading: true });
      const { rerender } = render(<LooMap />);
      expect(screen.queryByText(LOADING_MESSAGE)).not.toBeInTheDocument();
      // The saved map is read before the delay is up.
      setMapData({ loading: false });
      rerender(<LooMap />);
      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(screen.queryByText(LOADING_MESSAGE)).not.toBeInTheDocument();
    });

    it("shows it, not the failure, while a Retry runs", () => {
      setMapData({ ...NOTHING_LOADED, loading: false, status: "stale" });
      const { rerender } = render(<LooMap />);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.getByText("Couldn't load toilets")).toBeInTheDocument();

      setMapData({ ...NOTHING_LOADED, loading: true, status: "stale" });
      rerender(<LooMap />);
      expect(screen.getByText(LOADING_MESSAGE)).toBeInTheDocument();
      expect(screen.queryByText("Couldn't load toilets")).not.toBeInTheDocument();
    });
  });
});
