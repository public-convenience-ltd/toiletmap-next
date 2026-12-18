/**
 * LooMap keeping the selected toilet clear of the details panel, the floating chrome
 * (developer tools gating, zoom buttons) and "Find a toilet near me".
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { useEffect } from "preact/hooks";
import { toast } from "toiletmap-design-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LooDetail } from "../../api/loos";
import LooMap from "./index";
import type { CompressedLoo, MapDataState } from "./useMapData";
import type { PanelLayout } from "./viewport";

const fakeMap = vi.hoisted(() => {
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
    getBounds: vi.fn(() => ({ contains: (): boolean => true })),
    on: vi.fn((_event: string, _handler: () => void) => m),
  };
  m.setView.mockReturnValue(m);
  return m;
});
const fakeLayers = vi.hoisted(() => [] as { kind: string; latlng: unknown; options: unknown }[]);
const mapOptions = vi.hoisted(() => ({ current: null as unknown }));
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
      map: (_el: unknown, options: unknown) => {
        mapOptions.current = options;
        return fakeMap;
      },
      tileLayer: () => ({ addTo: () => undefined }),
      marker: layer("marker"),
      circle: layer("circle"),
      divIcon: (options: unknown) => options,
    },
  };
});

const focusMarker = vi.hoisted(() => vi.fn(() => true));
vi.mock("./MapMarkers", () => ({
  default: function MapMarkersStub({
    data,
    onToiletSelect,
    focusMarkerRef,
  }: {
    data: CompressedLoo[];
    onToiletSelect: (loo: LooDetail, options?: { keepView?: boolean }) => void;
    focusMarkerRef?: { current: ((id: string) => boolean) | null };
  }) {
    if (focusMarkerRef) focusMarkerRef.current = focusMarker;
    return (
      <div>
        {data.map(([id]) => (
          <button key={id} type="button" onClick={() => onToiletSelect(looFor(id))}>
            Marker {id}
          </button>
        ))}
        {/* A tap whose details arrived after the visitor moved the map (MapMarkers). */}
        {data.map(([id]) => (
          <button
            key={`${id}-moved`}
            type="button"
            onClick={() => onToiletSelect(looFor(id), { keepView: true })}
          >
            Marker {id} after a move
          </button>
        ))}
      </div>
    );
  },
}));

/**
 * What the stub panel was last rendered with, so tests can report layouts through it.
 * `firstLayout`, when set, is reported from the stub's mount effect, the way the real panel
 * reports its first measurement (before the map's fallback frame).
 */
const panel = vi.hoisted(() => ({
  props: null as null | {
    onLayoutChange?: (layout: PanelLayout) => void;
    userLocation?: { lat: number; lng: number } | null;
    onClose: () => void;
    toilet: { name: string };
    controlRef?: { current: { collapse: () => boolean } | null };
  },
  firstLayout: null as null | PanelLayout,
  /** What the stub's controlRef collapse answers (true: it was expanded and collapsed). */
  collapse: (() => false) as () => boolean,
}));
vi.mock("../ToiletDetailsPanel", () => ({
  default: function PanelStub(props: NonNullable<typeof panel.props>) {
    panel.props = props;
    if (props.controlRef) props.controlRef.current = { collapse: () => panel.collapse() };
    useEffect(() => {
      if (panel.firstLayout) props.onLayoutChange?.(panel.firstLayout);
    }, []);
    return (
      <section data-testid="panel">
        <h2>{props.toilet.name}</h2>
        <button type="button" onClick={props.onClose}>
          Close
        </button>
      </section>
    );
  },
}));

const mapState = vi.hoisted(() => ({ current: null as unknown as MapDataState }));
vi.mock("./useMapData", () => ({ useMapData: () => mapState.current }));

const getLooDetail = vi.hoisted(() => vi.fn());
vi.mock("../../api/loos", () => ({
  getLooDetail,
  peekLooDetail: vi.fn(() => null),
  primeLooDetail: vi.fn(),
}));

const looFor = (id: string): LooDetail =>
  ({
    id,
    name: `Toilet ${id}`,
    location: { lat: 51.5, lng: -0.1 },
    active: true,
    openingTimes: null,
  }) as unknown as LooDetail;

// A Pixel 7-ish map container (412×800 at the page origin) with the search bar across its top
// (12…68px) and, when open, a bottom sheet covering its last 300px.
const CONTAINER = { left: 0, top: 0, width: 412, height: 800 };
const rectOf = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON: () => ({}),
  }) as DOMRect;

let sheetHeight = 300;
const ZERO = rectOf(0, 0, 0, 0);
/** "Add a toilet here" (zero: not measured). */
let addRect = ZERO;
function mockLayoutRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.id === "map") {
      return rectOf(CONTAINER.left, CONTAINER.top, CONTAINER.width, CONTAINER.height);
    }
    if (this.tagName === "SEARCH") return rectOf(12, 12, 388, 56);
    // The freshness notice, visually hidden while a panel is open: a 1px box, bottom left.
    if (
      this.classList.contains("map-freshness-notice") &&
      !this.classList.contains("map-freshness-notice--shown")
    )
      return rectOf(12, 767, 1, 1);
    if (this.dataset.testid === "panel") return rectOf(0, 800 - sheetHeight, 412, sheetHeight);
    // A toast, below the search bar: y 84…128.
    if (this.classList.contains("toast")) return rectOf(12, 84, 388, 44);
    if (this.classList.contains("add-toilet-here")) return addRect;
    return ZERO;
  });
}

const setReducedMotion = (reduce: boolean) => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduce && query === "(prefers-reduced-motion: reduce)",
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
};

/** Lets the reveal's requestAnimationFrame run. */
const nextFrame = () =>
  act(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

beforeEach(() => {
  mapState.current = {
    data: [
      ["aaa", "gcpvj0", 1],
      ["bbb", "gcpvj1", 1],
    ],
    loading: false,
    status: "ok",
    lastSyncedAt: Date.now(),
    version: 1,
    lastChange: null,
    refresh: () => undefined,
  };
  getLooDetail.mockReset();
  getLooDetail.mockImplementation(async (id: string) => ({ loo: looFor(id), fresh: true }));
  for (const fn of Object.values(fakeMap)) if (vi.isMockFunction(fn)) fn.mockClear();
  fakeMap.getZoom.mockReturnValue(13);
  fakeMap.getBounds.mockReturnValue({ contains: () => true });
  fakeLayers.length = 0;
  focusMarker.mockClear();
  panel.props = null;
  panel.firstLayout = null;
  panel.collapse = () => false;
  sheetHeight = 300;
  addRect = ZERO;
  setReducedMotion(false);
  mockLayoutRects();
  window.history.replaceState(null, "", "/");
});

afterEach(() => {
  act(() => toast.clear());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, "geolocation");
});

// Padding the marker needs (see viewport.ts panPadding): the bar's 68px + 16px margin + the
// 44px icon above its tip; 16px + half the 28px icon at the sides; the sheet + 16px below.
const SIDE = 30;
const TOP = 128;

describe("LooMap keeps the selected marker in view", () => {
  it("centres a deep-linked toilet in the map left free by the bar and the panel", async () => {
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panBy).toHaveBeenCalled());
    await nextFrame();

    expect(fakeMap.setView).toHaveBeenCalledWith([51.5, -0.1], 15, { animate: false });
    // Free area: y 128…484 (centre 306) in an 800px container (centre 400).
    expect(fakeMap.panBy).toHaveBeenCalledTimes(1);
    expect(fakeMap.panBy).toHaveBeenCalledWith([0, 94], { animate: false });
  });

  it("uses the layout the panel reports over its measured box", async () => {
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await screen.findByRole("heading", { name: "Toilet aaa" });
    // The panel reports (from its ResizeObserver) before the map's own fallback frame.
    act(() =>
      panel.props?.onLayoutChange?.({
        mode: "sheet",
        state: "peek",
        occludes: { top: 0, right: 0, bottom: 200, left: 0 },
      }),
    );
    await nextFrame();
    // Free area: y 128…584, centre 356.
    expect(fakeMap.panBy).toHaveBeenCalledTimes(1);
    expect(fakeMap.panBy).toHaveBeenCalledWith([0, 44], { animate: false });
  });

  it("pans just enough when a marker is tapped (measuring the panel until it reports)", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker bbb" }));
    await screen.findByRole("heading", { name: "Toilet bbb" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalled());
    await nextFrame();

    expect(fakeMap.panBy).not.toHaveBeenCalled();
    expect(fakeMap.panInside).toHaveBeenCalledTimes(1);
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 316],
      animate: true,
    });
  });

  // The panel opens expanded: its first report is the expanded size (the sheet's 70% cap of
  // this 800px map). The measured box stays the default 300px sheet, so a pan from the
  // measurement instead would show as 316 below.
  const EXPANDED_SHEET: PanelLayout = {
    mode: "sheet",
    state: "expanded",
    occludes: { top: 0, right: 0, bottom: 560, left: 0 },
  };

  it("keeps a tapped marker above the expanded sheet from the first open, and on collapse", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker bbb" }));
    await screen.findByRole("heading", { name: "Toilet bbb" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalled());
    await nextFrame();

    // One pan, already clear of the 70% sheet: never a peek-sized pan first.
    expect(fakeMap.panBy).not.toHaveBeenCalled();
    expect(fakeMap.panInside).toHaveBeenCalledTimes(1);
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 576],
      animate: true,
    });

    // Sub-pixel jitter from the ResizeObserver doesn't move the map again.
    act(() =>
      panel.props?.onLayoutChange?.({
        ...EXPANDED_SHEET,
        occludes: { ...EXPANDED_SHEET.occludes, bottom: 561 },
      }),
    );
    expect(fakeMap.panInside).toHaveBeenCalledTimes(1);

    // Collapsed to the summary: re-checked against the smaller sheet.
    act(() =>
      panel.props?.onLayoutChange?.({
        mode: "sheet",
        state: "peek",
        occludes: { top: 0, right: 0, bottom: 200, left: 0 },
      }),
    );
    expect(fakeMap.panInside).toHaveBeenCalledTimes(2);
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 216],
      animate: true,
    });
  });

  it("leaves the map alone when the panel collapses or expands with the toilet moved off it", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker bbb" }));
    await screen.findByRole("heading", { name: "Toilet bbb" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalledTimes(1));
    await nextFrame();

    // The user pans the toilet off the map, then collapses the panel (Escape, Close).
    fakeMap.getBounds.mockReturnValue({ contains: () => false });
    act(() =>
      panel.props?.onLayoutChange?.({
        mode: "sheet",
        state: "peek",
        occludes: { top: 0, right: 0, bottom: 200, left: 0 },
      }),
    );
    act(() => panel.props?.onLayoutChange?.(EXPANDED_SHEET));
    await nextFrame();
    expect(fakeMap.panInside).toHaveBeenCalledTimes(1);

    // Another toilet tapped: the map goes to that one as usual.
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalledTimes(2));
  });

  it.each([
    ["reports its first layout", EXPANDED_SHEET],
    ["is measured instead", null],
  ])(
    "leaves the map where the visitor moved it while the tapped toilet loaded (the panel %s)",
    async (_, firstLayout) => {
      panel.firstLayout = firstLayout;
      const user = userEvent.setup();
      render(<LooMap />);
      await user.click(screen.getByRole("button", { name: "Marker bbb after a move" }));
      await screen.findByRole("heading", { name: "Toilet bbb" });
      await nextFrame();
      expect(fakeMap.panInside).not.toHaveBeenCalled();
      expect(fakeMap.panBy).not.toHaveBeenCalled();
      expect(window.location.pathname).toBe("/loos/bbb");

      // Another toilet tapped with no move in between: revealed as usual.
      await user.click(screen.getByRole("button", { name: "Marker aaa" }));
      await screen.findByRole("heading", { name: "Toilet aaa" });
      await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalledTimes(1));
    },
  );

  it("keeps the marker clear of the expanded sheet when switching toilets", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole("button", { name: "Marker bbb" }));
    await screen.findByRole("heading", { name: "Toilet bbb" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalledTimes(2));
    await nextFrame();
    expect(fakeMap.panInside).toHaveBeenCalledTimes(2);
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 576],
      animate: true,
    });
  });

  it("centres a deep-linked toilet above the expanded sheet it opens with", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    window.history.replaceState(null, "", "/loos/aaa");
    render(<LooMap initialToiletId="aaa" />);
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panBy).toHaveBeenCalled());
    await nextFrame();
    // Free area: y 128…224 (centre 176) in an 800px container (centre 400).
    expect(fakeMap.panBy).toHaveBeenCalledTimes(1);
    expect(fakeMap.panBy).toHaveBeenCalledWith([0, 224], { animate: false });
  });

  it("keeps a deep-linked toilet clear of the 'changes are live' toast it opens with", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    window.history.replaceState(null, "", "/loos/aaa?saved=1");
    render(<LooMap initialToiletId="aaa" />);
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await screen.findByText("Thanks — your changes are live.");
    await waitFor(() => expect(fakeMap.panBy).toHaveBeenCalled());
    await nextFrame();
    // As above, but the free area starts below the toast: y 188…224 (centre 206).
    expect(fakeMap.panBy).toHaveBeenCalledTimes(1);
    expect(fakeMap.panBy).toHaveBeenCalledWith([0, 194], { animate: false });
  });

  it("brings the marker back into the room the toast leaves when it goes", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/loos/aaa?saved=1");
    render(<LooMap initialToiletId="aaa" />);
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await screen.findByText("Thanks — your changes are live.");
    await waitFor(() => expect(fakeMap.panBy).toHaveBeenCalled());
    await nextFrame();
    expect(fakeMap.panInside).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Dismiss message" }));
    // Checked again without the toast: the free area starts below the bar again.
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalledTimes(1));
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 576],
      animate: true,
    });
  });

  it("leaves the map where the user moved it when the toast goes", async () => {
    panel.firstLayout = EXPANDED_SHEET;
    const user = userEvent.setup();
    window.history.replaceState(null, "", "/loos/aaa?saved=1");
    render(<LooMap initialToiletId="aaa" />);
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await screen.findByText("Thanks — your changes are live.");
    await waitFor(() => expect(fakeMap.panBy).toHaveBeenCalled());
    await nextFrame();

    // The user pans the map away from the marker.
    const onMoveStart = fakeMap.on.mock.calls.find(([event]) => event === "movestart")?.[1] as
      | (() => void)
      | undefined;
    expect(onMoveStart).toBeDefined();
    act(() => onMoveStart?.());

    await user.click(screen.getByRole("button", { name: "Dismiss message" }));
    await nextFrame();
    expect(fakeMap.panInside).not.toHaveBeenCalled();
  });

  it("hides the bottom-right buttons where, above the panel, they would reach the search bar", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    const root = document.querySelector(".loo-map-container") as HTMLElement;
    // Lifted above a tall panel, "Add a toilet here" would sit over the search bar.
    addRect = rectOf(250, 40, 150, 48);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    act(() => panel.props?.onLayoutChange?.(EXPANDED_SHEET));
    expect(root).toHaveAttribute("data-controls-crowded");
    // Hidden, it doesn't count as a control: the marker's padding is unchanged.
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 576],
      animate: true,
    });

    // Collapsed, there is room again.
    addRect = rectOf(250, 500, 150, 48);
    act(() =>
      panel.props?.onLayoutChange?.({
        mode: "sheet",
        state: "peek",
        occludes: { top: 0, right: 0, bottom: 200, left: 0 },
      }),
    );
    expect(root).not.toHaveAttribute("data-controls-crowded");

    // Closed: never hidden.
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByTestId("panel")).not.toBeInTheDocument());
    expect(root).not.toHaveAttribute("data-controls-crowded");
  });

  it("ignores the freshness notice while it is hidden in the panel (no phantom left inset)", async () => {
    mapState.current = { ...mapState.current, status: "offline" };
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalled());
    const notice = document.querySelector(".map-freshness-notice");
    expect(notice).toHaveAttribute("role", "status");
    expect(notice).not.toHaveClass("map-freshness-notice--shown");
    expect(notice).not.toHaveAttribute("data-map-control");
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [SIDE, TOP],
      paddingBottomRight: [SIDE, 316],
      animate: true,
    });
  });

  it("keeps the marker clear of the expanded desktop card on the left from the first open", async () => {
    panel.firstLayout = {
      mode: "card",
      state: "expanded",
      occludes: { top: 0, right: 0, bottom: 0, left: 412 - 100 },
    };
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalled());
    await nextFrame();
    expect(fakeMap.panInside).toHaveBeenCalledTimes(1);
    expect(fakeMap.panInside).toHaveBeenLastCalledWith([51.5, -0.1], {
      paddingTopLeft: [312 + SIDE, TOP],
      paddingBottomRight: [SIDE, 16],
      animate: true,
    });
  });

  it("doesn't animate with reduced motion", async () => {
    setReducedMotion(true);
    const user = userEvent.setup();
    render(<LooMap />);
    expect(mapOptions.current).toMatchObject({ zoomAnimation: false, fadeAnimation: false });
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() =>
      expect(fakeMap.panInside).toHaveBeenLastCalledWith(
        [51.5, -0.1],
        expect.objectContaining({ animate: false }),
      ),
    );
  });

  it("re-selecting the same toilet (a revalidated copy) doesn't pan again", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await waitFor(() => expect(fakeMap.panInside).toHaveBeenCalled());
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await nextFrame();
    await nextFrame();
    expect(fakeMap.panInside).toHaveBeenCalledTimes(1);
  });

  it("puts focus back on the toilet's marker when the panel closes", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    await user.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(focusMarker).toHaveBeenCalledWith("aaa"));
  });

  it("Escape in the search bar doesn't close the panel; elsewhere it does", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });

    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search for a location" }), {
      key: "Escape",
    });
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();

    fireEvent.keyDown(screen.getByRole("heading", { name: "Toilet aaa" }), { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
    );
  });

  it("Escape on the zoom and 'Add a toilet here' controls closes the panel", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    for (const control of [
      () => screen.getByRole("button", { name: "Zoom in" }),
      () => screen.getByRole("link", { name: "Add a toilet here" }),
    ]) {
      await user.click(screen.getByRole("button", { name: "Marker aaa" }));
      await screen.findByRole("heading", { name: "Toilet aaa" });
      fireEvent.keyDown(control(), { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
      );
    }
  });

  it("Escape on the search bar's buttons closes the panel", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    for (const name of [/^Filters/, "Find a toilet near me"]) {
      await user.click(screen.getByRole("button", { name: "Marker aaa" }));
      await screen.findByRole("heading", { name: "Toilet aaa" });
      fireEvent.keyDown(screen.getByRole("button", { name }), { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
      );
    }
  });

  it("Escape on the map collapses an expanded panel first, then closes it", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    let expanded = true;
    panel.collapse = () => {
      const was = expanded;
      expanded = false;
      return was;
    };
    fireEvent.keyDown(document.body, { key: "Escape" });
    await nextFrame();
    expect(expanded).toBe(false);
    expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
    expect(window.location.pathname).toBe("/loos/aaa");

    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
    );
  });

  it("Escape with nothing focused closes the panel", async () => {
    const user = userEvent.setup();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("heading", { name: "Toilet aaa" })).not.toBeInTheDocument(),
    );
  });

  it("Escape outside the map (the page header's menu) leaves the panel open", async () => {
    const user = userEvent.setup();
    // The header and its menu drawer are siblings of the map, not inside it.
    const header = document.createElement("header");
    header.innerHTML = '<div class="drawer"><a href="/about">About</a></div>';
    document.body.insertBefore(header, document.body.firstChild);
    try {
      render(<LooMap />);
      await user.click(screen.getByRole("button", { name: "Marker aaa" }));
      await screen.findByRole("heading", { name: "Toilet aaa" });
      fireEvent.keyDown(screen.getByRole("link", { name: "About" }), { key: "Escape" });
      await nextFrame();
      expect(screen.getByRole("heading", { name: "Toilet aaa" })).toBeInTheDocument();
      expect(window.location.pathname).toBe("/loos/aaa");
    } finally {
      header.remove();
    }
  });
});

describe("LooMap floating controls", () => {
  // Vitest runs as a dev build, where the developer controls always show.
  beforeEach(() => {
    vi.stubEnv("DEV", false);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("hides the developer tools without developer data (production)", () => {
    render(<LooMap />);
    expect(screen.queryByRole("button", { name: "Developer tools" })).not.toBeInTheDocument();
  });

  it.each(["preview", "development"])(
    "shows one developer tools button in %s, beside the search bar",
    async (environment) => {
      const developer = { environment, serverUrl: "", signedIn: false };
      render(<LooMap developer={developer} />);
      // Loaded on demand (see LooMap.devcontrols.test.tsx).
      const button = await screen.findByRole("button", { name: "Developer tools" });
      expect(screen.queryByRole("button", { name: "Open settings" })).not.toBeInTheDocument();
      // In the same flex row as the search bar, so it can't overlap it.
      const group = button.closest(".map-chrome-utilities");
      expect(group).not.toBeNull();
      expect(group?.querySelectorAll("button")).toHaveLength(1);
      const search = document.querySelector('search[aria-label="Map search and filters"]');
      expect(search).not.toBeNull();
      expect(group?.parentElement).toBe(search?.parentElement);
    },
  );

  it("zooms with the + and − buttons, without animating under reduced motion", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(fakeMap.zoomIn).toHaveBeenCalledWith(1, { animate: true });
    await user.click(screen.getByRole("button", { name: "Zoom out" }));
    expect(fakeMap.zoomOut).toHaveBeenCalledWith(1, { animate: true });
    unmount();

    setReducedMotion(true);
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(fakeMap.zoomIn).toHaveBeenLastCalledWith(1, { animate: false });
  });
});

describe("LooMap 'Find a toilet near me'", () => {
  type Success = (position: GeolocationPosition) => void;
  const stubGeolocation = () => {
    const watch: { success?: Success; failure?: (e: GeolocationPositionError) => void } = {};
    Object.defineProperty(navigator, "geolocation", {
      configurable: true,
      value: {
        watchPosition: vi.fn((success: Success, failure: (e: GeolocationPositionError) => void) => {
          watch.success = success;
          watch.failure = failure;
          return 7;
        }),
        clearWatch: vi.fn(),
      },
    });
    return watch;
  };
  const at = (latitude: number, longitude: number) =>
    ({ coords: { latitude, longitude, accuracy: 20 } }) as GeolocationPosition;

  it("centres on the viewer, shows the dot, follows them and tells the panel", async () => {
    const user = userEvent.setup();
    const watch = stubGeolocation();
    render(<LooMap />);

    await user.click(screen.getByRole("button", { name: "Find a toilet near me" }));
    act(() => watch.success?.(at(52.2, 0.12)));
    expect(fakeMap.setView).toHaveBeenLastCalledWith([52.2, 0.12], 16, { animate: true });
    const dot = fakeLayers.find((l) => l.kind === "marker");
    expect(dot?.latlng).toEqual([52.2, 0.12]);
    expect(dot?.options).toMatchObject({ interactive: false, keyboard: false });

    // A later fix moves the dot but leaves the map where the user put it.
    fakeMap.setView.mockClear();
    act(() => watch.success?.(at(52.21, 0.13)));
    expect(dot?.latlng).toEqual([52.21, 0.13]);
    expect(fakeMap.setView).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Marker aaa" }));
    await screen.findByRole("heading", { name: "Toilet aaa" });
    expect(panel.props?.userLocation).toEqual({ lat: 52.21, lng: 0.13, accuracy: 20 });
  });

  it("shows why the location couldn't be found, until dismissed", async () => {
    const user = userEvent.setup();
    const watch = stubGeolocation();
    render(<LooMap />);
    await user.click(screen.getByRole("button", { name: "Find a toilet near me" }));
    act(() => watch.failure?.({ code: 1 } as GeolocationPositionError));
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent(/Location access is blocked/);
    await user.click(within(alert).getByRole("button", { name: "Dismiss message" }));
    expect(screen.queryByText(/Location access is blocked/)).not.toBeInTheDocument();
  });
});
