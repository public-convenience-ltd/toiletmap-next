import { act, render, waitFor } from "@testing-library/preact";
import { decodeGeohash } from "@toiletmap/api-contract/geohash";
import { clear } from "idb-keyval";
import L from "leaflet";
import { toast } from "toiletmap-design-system";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { clearLooDetailCache, type LooDetail, primeLooDetail } from "../../api/loos";
import { savedLooDetailsWritten } from "../../api/savedLooDetails";
import { nextTask } from "../../test/timers.testutil";
import { DEFAULT_FILTERS } from "../../types/filters";
import MapMarkers, { diffMarkers, filterLoos } from "./MapMarkers";
import { LOAD_FAILED_MESSAGE, NOT_FOUND_MESSAGE } from "./messages";
import { basicToilet, type SelectedToilet } from "./selection";
import type { CompressedLoo } from "./useMapData";

const A: CompressedLoo = ["a", "gcpvj0", 0b001000]; // accessible
const B: CompressedLoo = ["b", "gcpvj1", 0b000001]; // free
const C: CompressedLoo = ["c", "gcpvj2", 0b001001]; // accessible + free

const byId = (rows: CompressedLoo[]) => new Map(rows.map((r) => [r[0], r] as const));

describe("diffMarkers", () => {
  it("reports nothing when the data is unchanged", () => {
    expect(diffMarkers(byId([A, B]), [A, B])).toEqual({ added: [], removed: [], updated: [] });
  });

  it("finds added, removed and updated ids", () => {
    const movedB: CompressedLoo = ["b", "gcpvjz", B[2]];
    const remaskedA: CompressedLoo = ["a", A[1], 0];
    expect(diffMarkers(byId([A, B]), [remaskedA, movedB, C])).toEqual({
      added: [C],
      removed: [],
      updated: [remaskedA, movedB],
    });
    expect(diffMarkers(byId([A, B, C]), [B])).toEqual({
      added: [],
      removed: ["a", "c"],
      updated: [],
    });
  });

  it("treats everything as added from empty and removed to empty", () => {
    expect(diffMarkers(new Map(), [A, B]).added).toEqual([A, B]);
    expect(diffMarkers(byId([A, B]), []).removed).toEqual(["a", "b"]);
  });

  it("lets the last duplicate id win", () => {
    const a2: CompressedLoo = ["a", "gcpvjy", 5];
    expect(diffMarkers(new Map(), [A, a2]).added).toEqual([a2]);
  });
});

describe("filterLoos", () => {
  it("returns the same array when no filter is active", () => {
    const data = [A, B, C];
    expect(filterLoos(data, DEFAULT_FILTERS)).toBe(data);
  });

  it("requires every active filter bit", () => {
    expect(filterLoos([A, B, C], { ...DEFAULT_FILTERS, ACCESSIBLE: true })).toEqual([A, C]);
    expect(
      filterLoos([A, B, C], { ...DEFAULT_FILTERS, ACCESSIBLE: true, NO_PAYMENT: true }),
    ).toEqual([C]);
  });

  it("ignores a stale AUTOMATIC selection: the site has no such filter (the server's 0b100 bit)", () => {
    const auto: CompressedLoo = ["d", "gcpvj3", 0b000100];
    const data = [A, B, C, auto];
    // A selection saved before the filter was hidden, carrying the key the type no longer has.
    const stale = { ...DEFAULT_FILTERS, AUTOMATIC: true } as typeof DEFAULT_FILTERS;
    expect(filterLoos(data, stale)).toBe(data);
    expect(filterLoos(data, { ...stale, ACCESSIBLE: true })).toEqual([A, C]);
  });
});

describe("MapMarkers", () => {
  let container: HTMLDivElement;
  let map: L.Map;
  let fetchMock: Mock;

  const clusterGroup = () => {
    let group: L.MarkerClusterGroup | null = null;
    map.eachLayer((layer) => {
      if (layer instanceof L.MarkerClusterGroup) group = layer;
    });
    if (!group) throw new Error("no cluster group");
    return group as L.MarkerClusterGroup;
  };
  const markerFor = (id: string, rows: CompressedLoo[]) => {
    const index = rows.findIndex((r) => r[0] === id);
    return clusterGroup().getLayers()[index] as L.Marker | undefined;
  };
  const markerIds = () => clusterGroup().getLayers().length;

  beforeEach(async () => {
    container = document.createElement("div");
    container.style.width = "400px";
    container.style.height = "400px";
    document.body.appendChild(container);
    map = L.map(container, { maxZoom: 19 }).setView([51.5, -0.09], 13);
    fetchMock = vi.fn();
    global.fetch = fetchMock;
    clearLooDetailCache();
    // Details saved on the device by an earlier test would otherwise be fallen back to.
    await savedLooDetailsWritten();
    await clear();
  });

  afterEach(() => {
    map.remove();
    container.remove();
    vi.restoreAllMocks();
  });

  const props = (
    data: CompressedLoo[],
    overrides: Partial<Parameters<typeof MapMarkers>[0]> = {},
  ) => ({
    map,
    data,
    activeFilters: DEFAULT_FILTERS,
    selectedToiletId: null,
    onToiletSelect: () => undefined,
    ...overrides,
  });

  it("does not prefetch details when the map moves", () => {
    render(<MapMarkers {...props([A, B, C])} />);
    map.fire("moveend");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("updates markers incrementally instead of rebuilding the whole layer", () => {
    const { rerender } = render(<MapMarkers {...props([A, B, C])} />);
    expect(markerIds()).toBe(3);
    const group = clusterGroup();
    const markerA = markerFor("a", [A, B, C]);
    const clear = vi.spyOn(group, "clearLayers");
    const add = vi.spyOn(group, "addLayers");
    const remove = vi.spyOn(group, "removeLayers");

    const D: CompressedLoo = ["d", "gcpvj4", 0];
    rerender(<MapMarkers {...props([A, B, C, D])} />);
    expect(clear).not.toHaveBeenCalled();
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0][0]).toHaveLength(1);
    expect(markerIds()).toBe(4);
    // Unchanged markers are the same instances.
    expect(group.getLayers()).toContain(markerA);

    rerender(<MapMarkers {...props([A, B, C])} />);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls[0][0]).toHaveLength(1);
    expect(markerIds()).toBe(3);
    expect(clear).not.toHaveBeenCalled();
  });

  it("moves a marker whose geohash changed and keeps it for a mask-only change", () => {
    const { rerender } = render(<MapMarkers {...props([A, B])} />);
    const group = clusterGroup();
    const before = new Set(group.getLayers());

    rerender(<MapMarkers {...props([["a", A[1], 0b111111], B])} />);
    expect(new Set(group.getLayers())).toEqual(before);

    rerender(<MapMarkers {...props([["a", "u10hb0", A[2]], B])} />);
    const after = group.getLayers() as L.Marker[];
    expect(after).toHaveLength(2);
    const moved = after.find((m) => !before.has(m));
    expect(moved).toBeDefined();
    const target = decodeGeohash("u10hb0");
    expect(moved?.getLatLng().lat).toBeCloseTo(target.latitude, 6);
    expect(moved?.getLatLng().lng).toBeCloseTo(target.longitude, 6);
  });

  it("applies filters", () => {
    const { rerender } = render(<MapMarkers {...props([A, B, C])} />);
    rerender(
      <MapMarkers
        {...props([A, B, C], { activeFilters: { ...DEFAULT_FILTERS, ACCESSIBLE: true } })}
      />,
    );
    expect(markerIds()).toBe(2);
    rerender(<MapMarkers {...props([A, B, C])} />);
    expect(markerIds()).toBe(3);
  });

  it("marker click shows the cached detail, then the revalidated one", async () => {
    const cached = { id: "a", name: "Cached" } as unknown as LooDetail;
    primeLooDetail(cached, 'W/"loo-a-1"');
    fetchMock.mockImplementation(
      async () =>
        new Response(JSON.stringify({ id: "a", name: "Fresh" }), {
          status: 200,
          headers: { ETag: 'W/"loo-a-2"' },
        }),
    );
    let selectedId: string | null = null;
    const onToiletSelect = vi.fn((loo: SelectedToilet) => {
      selectedId = loo.id;
      rerender(<MapMarkers {...props([A], { onToiletSelect, selectedToiletId: selectedId })} />);
    });
    const { rerender } = render(<MapMarkers {...props([A], { onToiletSelect })} />);

    clusterGroup().getLayers()[0].fire("click");
    expect(onToiletSelect).toHaveBeenNthCalledWith(1, cached);
    await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(2));
    expect(onToiletSelect.mock.calls[1][0]).toMatchObject({ name: "Fresh" });
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).get("If-None-Match")).toBe(
      'W/"loo-a-1"',
    );
  });

  it("marker click with a 304 does not select twice", async () => {
    const cached = { id: "a", name: "Cached" } as unknown as LooDetail;
    primeLooDetail(cached, 'W/"loo-a-1"');
    fetchMock.mockImplementation(async () => new Response(null, { status: 304 }));
    const onToiletSelect = vi.fn();
    render(<MapMarkers {...props([A], { onToiletSelect })} />);
    clusterGroup().getLayers()[0].fire("click");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Let the 304 be read.
    await nextTask();
    expect(onToiletSelect).toHaveBeenCalledTimes(1);
  });

  describe("a tap whose details aren't cached", () => {
    let sizedContainer: HTMLDivElement;
    beforeEach(() => {
      // happy-dom has no layout: give the map a real size so the tapped pin is drawn.
      map.remove();
      sizedContainer = document.createElement("div");
      Object.defineProperty(sizedContainer, "clientWidth", { value: 400 });
      Object.defineProperty(sizedContainer, "clientHeight", { value: 400 });
      document.body.appendChild(sizedContainer);
      map = L.map(sizedContainer, { maxZoom: 18 }).setView(geohashCentre(A), 17);
      vi.spyOn(console, "error").mockImplementation(() => undefined);
    });
    afterEach(() => {
      act(() => toast.clear());
      sizedContainer.remove();
    });

    /** A fetch the test answers later. */
    const deferredFetch = () => {
      let answer: (response: Response | Error) => void = () => undefined;
      fetchMock.mockReturnValueOnce(
        new Promise<Response>((resolve, reject) => {
          answer = (response) => (response instanceof Error ? reject(response) : resolve(response));
        }),
      );
      return (response: Response | Error) => answer(response);
    };
    const loo = (name: string) => new Response(JSON.stringify({ id: "a", name }), { status: 200 });
    const pin = () => markerFor("a", [A]) as L.Marker;
    const messages = () => toast.getAll().map((t) => t.message);

    it("marks the pin until the details arrive, then opens them", async () => {
      const answer = deferredFetch();
      const onToiletSelect = vi.fn();
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      expect(pin().getElement()).toHaveClass("loo-marker--loading");
      expect(onToiletSelect).not.toHaveBeenCalled();

      answer(loo("Fresh"));
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      // No move in between: the panel reveals the toilet as usual (no options).
      expect(onToiletSelect.mock.calls[0]).toEqual([expect.objectContaining({ name: "Fresh" })]);
      expect(pin().getElement()).not.toHaveClass("loo-marker--loading");
      expect(messages()).toEqual([]);
    });

    it("opens the basic toilet, with no toast, when the request fails and nothing is saved", async () => {
      const answer = deferredFetch();
      const onToiletSelect = vi.fn();
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      answer(new TypeError("Failed to fetch"));
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      // Only what the map data knows, as a plain selection (no options).
      expect(onToiletSelect.mock.calls[0]).toEqual([basicToilet(A)]);
      expect(messages()).toEqual([]);
      expect(pin().getElement()).not.toHaveClass("loo-marker--loading");

      // Tapping again tries again.
      fetchMock.mockResolvedValueOnce(loo("Second try"));
      pin().fire("click");
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(2));
      expect(onToiletSelect.mock.calls[1][0]).toMatchObject({ name: "Second try" });
      expect(messages()).not.toContain(LOAD_FAILED_MESSAGE);
    });

    it("does the same for a server error, keeping the view if the map moved meanwhile", async () => {
      const answer = deferredFetch();
      const onToiletSelect = vi.fn();
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      map.panBy([200, 0], { animate: false });
      answer(new Response("", { status: 503 }));
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      expect(onToiletSelect.mock.calls[0]).toEqual([basicToilet(A), { keepView: true }]);
      expect(messages()).toEqual([]);
    });

    it("builds the basic toilet from the latest map data, not the marker's first row", async () => {
      const answer = deferredFetch();
      const onToiletSelect = vi.fn();
      const { rerender } = render(<MapMarkers {...props([A], { onToiletSelect })} />);
      // A feature-only change keeps the marker (and its click handler's row).
      const changed: CompressedLoo = ["a", A[1], 0b000001];
      rerender(<MapMarkers {...props([changed], { onToiletSelect })} />);
      pin().fire("click");
      answer(new TypeError("Failed to fetch"));
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      expect(onToiletSelect.mock.calls[0]).toEqual([basicToilet(changed)]);
    });

    it("says 'not found' for a 404, and opens nothing", async () => {
      fetchMock.mockResolvedValueOnce(new Response("", { status: 404 }));
      const onToiletSelect = vi.fn();
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      await waitFor(() => expect(messages()).toEqual([NOT_FOUND_MESSAGE]));
      expect(toast.getAll()[0].tone).toBe("warning");
      expect(onToiletSelect).not.toHaveBeenCalled();
    });

    it("opens the details saved on an earlier visit when offline, saying when they were saved", async () => {
      vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
      fetchMock.mockResolvedValueOnce(loo("Saved"));
      const onToiletSelect = vi.fn();
      const { unmount } = render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      unmount();
      // A later visit: nothing in memory, no connection.
      await savedLooDetailsWritten();
      clearLooDetailCache();
      onToiletSelect.mockClear();
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      expect(onToiletSelect.mock.calls[0]).toEqual([
        expect.objectContaining({ id: "a", name: "Saved" }),
        { unconfirmed: { savedAt: 1_700_000_000_000 } },
      ]);
      expect(messages()).toEqual([]);
    });

    it("says a copy on screen couldn't be checked when the request fails", async () => {
      const cached = { id: "a", name: "Cached" } as unknown as LooDetail;
      primeLooDetail(cached, 'W/"loo-a-1"');
      fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
      const onToiletSelect = vi.fn();
      const { rerender } = render(<MapMarkers {...props([A], { onToiletSelect })} />);
      onToiletSelect.mockImplementation(() =>
        rerender(<MapMarkers {...props([A], { onToiletSelect, selectedToiletId: "a" })} />),
      );
      pin().fire("click");
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(2));
      expect(onToiletSelect.mock.calls).toEqual([
        [cached],
        [cached, { unconfirmed: { savedAt: null } }],
      ]);
    });

    it("opens the panel without moving the map back when the map moved meanwhile", async () => {
      const answer = deferredFetch();
      const onToiletSelect = vi.fn();
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      map.panBy([200, 0], { animate: false });
      answer(loo("Fresh"));
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      expect(onToiletSelect.mock.calls[0][1]).toEqual({ keepView: true });

      // The next tap, with no move: revealed as usual.
      fetchMock.mockResolvedValueOnce(loo("Again"));
      onToiletSelect.mockClear();
      clearLooDetailCache();
      pin().fire("click");
      await waitFor(() => expect(onToiletSelect).toHaveBeenCalledTimes(1));
      expect(onToiletSelect.mock.calls[0]).toHaveLength(1);
    });

    it("doesn't mark a pin whose cached details show at once", () => {
      primeLooDetail({ id: "a", name: "Cached" } as unknown as LooDetail);
      fetchMock.mockReturnValueOnce(new Promise(() => undefined));
      const onToiletSelect = vi.fn();
      render(<MapMarkers {...props([A], { onToiletSelect })} />);
      pin().fire("click");
      expect(onToiletSelect).toHaveBeenCalledTimes(1);
      expect(pin().getElement()).not.toHaveClass("loo-marker--loading");
    });
  });

  describe("the selected marker", () => {
    /** Markers drawn straight on the map (not through the cluster group). */
    const looseMarkers = () => {
      const found: L.Marker[] = [];
      map.eachLayer((layer) => {
        if (layer instanceof L.Marker && !(layer instanceof L.MarkerCluster)) {
          if (!clusterGroup().hasLayer(layer)) found.push(layer);
        }
      });
      return found;
    };
    const iconHeight = (marker: L.Marker) =>
      (marker.options.icon as L.DivIcon).options.iconSize as [number, number];

    it("is taken out of the clusters, highlighted and drawn on top", () => {
      const { rerender } = render(<MapMarkers {...props([A, B, C])} />);
      rerender(<MapMarkers {...props([A, B, C], { selectedToiletId: "b" })} />);

      expect(markerIds()).toBe(2);
      const loose = looseMarkers();
      expect(loose).toHaveLength(1);
      const target = decodeGeohash(B[1]);
      expect(loose[0].getLatLng().lat).toBeCloseTo(target.latitude, 6);
      expect(iconHeight(loose[0])[1]).toBe(44);
      expect(loose[0].options.zIndexOffset).toBeGreaterThan(1000);

      // Deselecting puts it back in the group, plain.
      rerender(<MapMarkers {...props([A, B, C])} />);
      expect(markerIds()).toBe(3);
      expect(looseMarkers()).toHaveLength(0);
      expect(
        clusterGroup()
          .getLayers()
          .every((m) => iconHeight(m as L.Marker)[1] === 33),
      ).toBe(true);
    });

    it("moves between toilets as the selection changes", () => {
      const { rerender } = render(<MapMarkers {...props([A, B])} />);
      rerender(<MapMarkers {...props([A, B], { selectedToiletId: "a" })} />);
      const first = looseMarkers()[0];
      rerender(<MapMarkers {...props([A, B], { selectedToiletId: "b" })} />);
      const loose = looseMarkers();
      expect(loose).toHaveLength(1);
      expect(loose[0]).not.toBe(first);
      expect(clusterGroup().hasLayer(first)).toBe(true);
      expect(markerIds()).toBe(1);
    });

    it("is detached once its row arrives, when selected before the data loaded (deep link)", () => {
      const { rerender } = render(<MapMarkers {...props([], { selectedToiletId: "c" })} />);
      expect(looseMarkers()).toHaveLength(0);
      rerender(<MapMarkers {...props([A, C], { selectedToiletId: "c" })} />);
      expect(markerIds()).toBe(1);
      expect(looseMarkers()).toHaveLength(1);
    });

    it("leaves the map when its toilet leaves the data, and follows a move", () => {
      const { rerender } = render(<MapMarkers {...props([A, B], { selectedToiletId: "b" })} />);
      expect(looseMarkers()).toHaveLength(1);

      const movedB: CompressedLoo = ["b", "u10hb0", B[2]];
      rerender(<MapMarkers {...props([A, movedB], { selectedToiletId: "b" })} />);
      const loose = looseMarkers();
      expect(loose).toHaveLength(1);
      expect(loose[0].getLatLng().lat).toBeCloseTo(decodeGeohash("u10hb0").latitude, 6);
      expect(markerIds()).toBe(1);

      rerender(<MapMarkers {...props([A], { selectedToiletId: "b" })} />);
      expect(looseMarkers()).toHaveLength(0);
      expect(markerIds()).toBe(1);
    });

    it("stays out of the group through a full rebuild (a filter switched on)", () => {
      const { rerender } = render(<MapMarkers {...props([A, B, C], { selectedToiletId: "c" })} />);
      rerender(
        <MapMarkers
          {...props([A, B, C], {
            selectedToiletId: "c",
            activeFilters: { ...DEFAULT_FILTERS, ACCESSIBLE: true, NO_PAYMENT: true },
          })}
        />,
      );
      // Only C passes both filters, and it is the detached one.
      expect(markerIds()).toBe(0);
      expect(looseMarkers()).toHaveLength(1);
    });
  });

  describe("clustering by zoom", () => {
    // Two toilets about 6m apart (16px at zoom 18, 8px at 17), two at exactly one spot and a
    // third about a metre from them (3px at zoom 18).
    const NEAR_1: CompressedLoo = ["n1", "gcpuvzq3nzg4k3gq86qr", 0];
    const NEAR_2: CompressedLoo = ["n2", "gcpuvzq90zg4k3gq86qr", 0];
    const SAME_1: CompressedLoo = ["s1", "gcpuvzw0000000000000", 0];
    const SAME_2: CompressedLoo = ["s2", "gcpuvzw0000000000000", 0];
    const STACKED: CompressedLoo = ["s3", "gcpuvzw00242n018n210", 0];
    const rows = [NEAR_1, NEAR_2, SAME_1, SAME_2, STACKED];

    let sizedContainer: HTMLDivElement;
    beforeEach(() => {
      // jsdom has no layout: give the map a real size so markers in view are drawn.
      map.remove();
      sizedContainer = document.createElement("div");
      Object.defineProperty(sizedContainer, "clientWidth", { value: 800 });
      Object.defineProperty(sizedContainer, "clientHeight", { value: 800 });
      document.body.appendChild(sizedContainer);
      map = L.map(sizedContainer, { maxZoom: 18 }).setView([51.5, -0.09], 18);
    });
    afterEach(() => sizedContainer.remove());

    const marker = (id: string) => markerFor(id, rows) as L.Marker;
    const shownAs = (id: string) => clusterGroup().getVisibleParent(marker(id));

    it("shows toilets a few metres apart as their own pins at the closest zoom, even if they overlap", () => {
      render(<MapMarkers {...props(rows)} />);
      map.setView(geohashCentre(NEAR_1), 18, { animate: false });
      expect(shownAs("n1")).toBe(marker("n1"));
      expect(shownAs("n2")).toBe(marker("n2"));
    });

    it("does not move the map to give a marker out of view the focus (the panel closing)", () => {
      const focusMarkerRef: { current: ((id: string) => boolean) | null } = { current: null };
      const view = render(
        <MapMarkers {...props(rows, { selectedToiletId: "n1", focusMarkerRef })} />,
      );
      map.setView(geohashCentre(NEAR_1), 18, { animate: false });
      // The user looks somewhere else: the toilet is now off screen, to the left.
      map.panBy([700, 0], { animate: false });
      const moved = vi.fn();
      map.on("movestart", moved);
      // The panel closes: the marker goes back to its clusters, and focus is offered to it.
      view.rerender(<MapMarkers {...props(rows, { selectedToiletId: null, focusMarkerRef })} />);

      const focused = focusMarkerRef.current?.("n1");
      expect(moved).not.toHaveBeenCalled();
      expect(focused).toBe(false);
    });

    it("gives a marker in view the focus (to return it from the panel), selected or not", () => {
      const focusMarkerRef: { current: ((id: string) => boolean) | null } = { current: null };
      const view = render(
        <MapMarkers {...props(rows, { selectedToiletId: "n1", focusMarkerRef })} />,
      );
      map.setView(geohashCentre(NEAR_1), 18, { animate: false });
      const moved = vi.fn();
      map.on("movestart", moved);

      expect(focusMarkerRef.current?.("n1")).toBe(true);
      expect(document.activeElement?.classList.contains("loo-marker")).toBe(true);
      expect(focusMarkerRef.current?.("zzz")).toBe(false);

      // Back in its clusters, it is drawn again: focus goes to the new pin.
      view.rerender(<MapMarkers {...props(rows, { selectedToiletId: null, focusMarkerRef })} />);
      (document.activeElement as HTMLElement | null)?.blur();
      expect(focusMarkerRef.current?.("n1")).toBe(true);
      expect(document.activeElement?.classList.contains("loo-marker")).toBe(true);
      expect(moved).not.toHaveBeenCalled();
    });

    it("leaves a marker cut off by the edge of the map alone, as Leaflet would pan to it", () => {
      const focusMarkerRef: { current: ((id: string) => boolean) | null } = { current: null };
      render(<MapMarkers {...props(rows, { focusMarkerRef })} />);
      map.setView(geohashCentre(NEAR_1), 18, { animate: false });
      // Its tip is 2px inside the left edge: most of the pin is outside.
      map.panBy([398, 0], { animate: false });
      const moved = vi.fn();
      map.on("movestart", moved);

      expect(focusMarkerRef.current?.("n1")).toBe(false);
      expect(moved).not.toHaveBeenCalled();
    });

    it("folds overlapping pins together one zoom out", () => {
      render(<MapMarkers {...props(rows)} />);
      map.setView(geohashCentre(NEAR_1), 17, { animate: false });
      const parent = shownAs("n1");
      expect(parent).toBeInstanceOf(L.MarkerCluster);
      expect(parent).toBe(shownAs("n2"));
    });

    it("keeps stacked toilets reachable at the closest zoom: tapping spreads them out", () => {
      render(<MapMarkers {...props(rows)} />);
      map.setView(geohashCentre(SAME_1), 18, { animate: false });
      const cluster = shownAs("s1") as L.MarkerCluster;
      expect(cluster).toBeInstanceOf(L.MarkerCluster);
      expect(cluster.getChildCount()).toBe(3);
      expect(shownAs("s3")).toBe(cluster);
      cluster.fire("click", { latlng: cluster.getLatLng() }, true);
      for (const id of ["s1", "s2", "s3"]) expect(shownAs(id)).toBe(marker(id));
      // The pins spread out were drawn, so each can be tapped (and reached by keyboard).
      expect(marker("s1").getElement()?.isConnected).toBe(true);
      expect(marker("s1").getElement()?.getAttribute("aria-label")).toBe("Toilet");
    });

    it("spreads stacked toilets out from the keyboard too (Enter on the cluster)", () => {
      render(<MapMarkers {...props(rows)} />);
      map.setView(geohashCentre(SAME_1), 18, { animate: false });
      const cluster = shownAs("s1") as L.MarkerCluster;
      expect(cluster.getElement()?.tabIndex).toBe(0);
      expect(cluster.getElement()?.getAttribute("aria-label")).toBe("3 toilets");
      cluster.fire("keypress", { originalEvent: { keyCode: 13 } }, true);
      for (const id of ["s1", "s2", "s3"]) expect(shownAs(id)).toBe(marker(id));
    });
  });
});

function geohashCentre(row: CompressedLoo): [number, number] {
  const { latitude, longitude } = decodeGeohash(row[1]);
  return [latitude, longitude];
}
