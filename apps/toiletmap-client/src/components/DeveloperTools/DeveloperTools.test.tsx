import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { clear, get, set } from "idb-keyval";
import type L from "leaflet";
import { render as renderNow } from "preact";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MAP_CACHE_KEY } from "../../api/constants";
import DeveloperTools, {
  DEVELOPER_TOOLS_SIDE_BY_SIDE_QUERY,
  type DeveloperToolsProps,
} from "./index";

/** Makes clearMapCache fail, as it does when IndexedDB is blocked. */
const cacheFailure = vi.hoisted(() => ({ clear: false }));
vi.mock("../../api/mapCache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/mapCache")>();
  return {
    ...actual,
    clearMapCache: () =>
      cacheFailure.clear
        ? Promise.reject(new Error("IndexedDB is blocked"))
        : actual.clearMapCache(),
  };
});

/** A window this wide or not, as far as matchMedia goes. */
function stubWideScreen(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: wide && query === DEVELOPER_TOOLS_SIDE_BY_SIDE_QUERY,
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
}

/** Just enough of a Leaflet map: a view that can move, and its events. */
function fakeMap() {
  const handlers = new Map<string, Set<() => void>>();
  const container = document.createElement("div");
  const view = { zoom: 13, lat: 51.5, lng: -0.1 };
  const map = {
    getZoom: () => view.zoom,
    getCenter: () => ({ lat: view.lat, lng: view.lng }),
    getBounds: () => ({
      getNorth: () => view.lat + 0.04,
      getSouth: () => view.lat - 0.04,
      getEast: () => view.lng + 0.05,
      getWest: () => view.lng - 0.05,
    }),
    getContainer: () => container,
    on(types: string, fn: () => void) {
      for (const type of types.split(" ")) {
        if (!handlers.has(type)) handlers.set(type, new Set());
        handlers.get(type)?.add(fn);
      }
      return map;
    },
    off(types: string, fn: () => void) {
      for (const type of types.split(" ")) handlers.get(type)?.delete(fn);
      return map;
    },
    moveTo(zoom: number, lat: number, lng: number) {
      Object.assign(view, { zoom, lat, lng });
      for (const fn of handlers.get("moveend") ?? []) fn();
    },
    listeners: () => [...handlers.values()].reduce((n, set) => n + set.size, 0),
  };
  return map;
}

const buildProps = (overrides: Partial<DeveloperToolsProps> = {}) => {
  const map = fakeMap();
  const refresh = vi.fn();
  const props: DeveloperToolsProps = {
    map: map as unknown as L.Map,
    mapData: { count: 1234, status: "ok", lastSyncedAt: Date.now(), version: 1, refresh },
    developer: {
      environment: "preview",
      serverUrl: "https://branch-toiletmap-server.example.dev/",
      signedIn: true,
    },
    canWriteDirectly: true,
    ...overrides,
  };
  return { props, map, refresh };
};

const setup = (overrides: Partial<DeveloperToolsProps> = {}) => {
  const { props, map, refresh } = buildProps(overrides);
  render(<DeveloperTools {...props} />);
  return { map, refresh };
};

const button = () => screen.getByRole("button", { name: "Developer tools" });
const panel = () => screen.getByRole("dialog", { name: "Developer tools" });
const openPanel = async () => {
  fireEvent.click(button());
  await waitFor(() => expect(panel()).toHaveAttribute("aria-modal", "true"));
  return panel();
};

// A phone unless a test says otherwise (happy-dom's window is 1024px wide).
beforeEach(() => stubWideScreen(false));

afterEach(async () => {
  cacheFailure.clear = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await clear();
  // biome-ignore lint/suspicious/noDocumentCookie: removes the token cookie one test plants
  document.cookie = "access_token=; max-age=0";
});

describe("DeveloperTools button", () => {
  it("is one labelled wrench button with its shortcut", () => {
    setup();
    const tools = button();
    expect(tools.querySelector("use")?.getAttribute("href")).toBe("/sprites/solid.svg#wrench");
    expect(tools).toHaveAttribute("aria-keyshortcuts", "Shift+D");
    expect(tools).toHaveAttribute("aria-haspopup", "dialog");
    expect(tools).toHaveAttribute("aria-expanded", "false");
    // The visible label beside it (shown on hover and keyboard focus).
    expect(screen.getByText("Developer tools (Shift+D)")).toBeInTheDocument();
    // Closed: the panel is in the page but not a modal, and nothing is read yet.
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DeveloperTools panel", () => {
  it("opens as a modal dialog named by its heading, with focus inside", async () => {
    setup();
    const dialog = await openPanel();
    expect(button()).toHaveAttribute("aria-expanded", "true");
    expect(dialog.contains(document.activeElement)).toBe(true);
    // Above the details panel, rendered in the body (outside the map's controls).
    expect(dialog.parentElement).toBe(document.body);
    for (const name of ["Environment", "Data and cache", "Map", "Links"]) {
      expect(within(dialog).getByRole("heading", { name, level: 3 })).toBeInTheDocument();
    }
  });

  it("closes on Escape and gives focus back to the button", async () => {
    setup();
    button().focus();
    const dialog = await openPanel();
    fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
    await waitFor(() => expect(dialog).not.toHaveAttribute("aria-modal"));
    expect(document.activeElement).toBe(button());
  });

  it("gives focus back to the button even when the click didn't focus it (Safari)", async () => {
    setup();
    (document.activeElement as HTMLElement | null)?.blur();
    const dialog = await openPanel();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close developer tools" }));
    await waitFor(() => expect(dialog).not.toHaveAttribute("aria-modal"));
    expect(document.activeElement).toBe(button());
  });

  it("gives focus to the button when Shift+D opened it with nothing focused", async () => {
    setup();
    (document.activeElement as HTMLElement | null)?.blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: "D", shiftKey: true });
    const dialog = await screen.findByRole("dialog", { name: "Developer tools" });
    fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
    await waitFor(() => expect(dialog).not.toHaveAttribute("aria-modal"));
    // Not left on <body>, where the next Tab would leave the page.
    expect(document.activeElement).toBe(button());
  });

  it("answers Shift+D as soon as its button is in the page, before the next frame", async () => {
    // Preact's own render, not Testing Library's: that one waits for effects, which run after
    // the next paint. A key pressed before then must not be lost.
    const host = document.body.appendChild(document.createElement("div"));
    try {
      renderNow(<DeveloperTools {...buildProps().props} />, host);
      expect(button()).toBeInTheDocument();
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "D", shiftKey: true, bubbles: true, cancelable: true }),
      );
      await waitFor(() => expect(panel()).toHaveAttribute("aria-modal", "true"));
    } finally {
      renderNow(null, host);
      host.remove();
    }
  });

  it("gives focus back to what had it when Shift+D opened it", async () => {
    setup();
    const other = document.body.appendChild(document.createElement("button"));
    try {
      other.focus();
      fireEvent.keyDown(other, { key: "D", shiftKey: true });
      const dialog = await screen.findByRole("dialog", { name: "Developer tools" });
      fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
      await waitFor(() => expect(dialog).not.toHaveAttribute("aria-modal"));
      expect(document.activeElement).toBe(other);
    } finally {
      other.remove();
    }
  });

  it("closes with its close button", async () => {
    setup();
    const dialog = await openPanel();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close developer tools" }));
    await waitFor(() => expect(dialog).not.toHaveAttribute("aria-modal"));
  });

  it("opens and closes with Shift+D, but not while typing", async () => {
    setup();
    const input = document.body.appendChild(document.createElement("input"));
    try {
      fireEvent.keyDown(input, { key: "D", shiftKey: true });
      expect(screen.queryByRole("dialog")).toBeNull();

      fireEvent.keyDown(document.body, { key: "D", shiftKey: true });
      const dialog = await screen.findByRole("dialog", { name: "Developer tools" });
      fireEvent.keyDown(document.activeElement ?? dialog, { key: "D", shiftKey: true });
      await waitFor(() => expect(dialog).not.toHaveAttribute("aria-modal"));
    } finally {
      input.remove();
    }
  });

  it("shows the environment, never tokens or personal data", async () => {
    // biome-ignore lint/suspicious/noDocumentCookie: a token the panel must never show
    document.cookie = "access_token=SECRET-TOKEN-VALUE";
    setup({ canWriteDirectly: false });
    const dialog = await openPanel();
    const environment = within(dialog).getByRole("region", { name: "Environment" });
    expect(environment).toHaveTextContent("Deploymentpreview");
    expect(environment).toHaveTextContent("Serverhttps://branch-toiletmap-server.example.dev");
    expect(environment).toHaveTextContent("Signed inYes");
    expect(environment).toHaveTextContent("Edits go liveNo, queued for review");
    expect(dialog.textContent).not.toContain("SECRET");
    expect(dialog.textContent).not.toMatch(/@/);
  });

  it("says when edits are queued because of queue mode", async () => {
    setup({ canWriteDirectly: false, queueMode: true });
    const dialog = await openPanel();
    expect(within(dialog).getByRole("region", { name: "Environment" })).toHaveTextContent(
      "Edits go liveNo, queue mode: queued for review",
    );
  });

  it("says when the page's data has no ENVIRONMENT or server URL", async () => {
    setup({ developer: { environment: "", serverUrl: "", signedIn: false } });
    const dialog = await openPanel();
    const environment = within(dialog).getByRole("region", { name: "Environment" });
    expect(environment).toHaveTextContent("DeploymentNot set");
    expect(environment).toHaveTextContent("ServerUnknown");
    expect(environment).toHaveTextContent("Signed inNo");
    // No server URL, so no links to its docs or admin.
    expect(within(dialog).queryByRole("link", { name: "Admin" })).toBeNull();
  });

  it("shows what is cached, and re-syncs on request", async () => {
    await set(MAP_CACHE_KEY, {
      schemaVersion: 2,
      cursor: "2026-12-06T12:00:00.000Z",
      data: [["aaa", "gcpvj", 1]],
      rev: 4,
      syncedAt: Date.now(),
    });
    const { refresh } = setup();
    const dialog = await openPanel();
    const data = within(dialog).getByRole("region", { name: "Data and cache" });
    expect(data).toHaveTextContent("Toilets loaded1,234");
    await waitFor(() => expect(data).toHaveTextContent("Updates cursor2026-12-06T12:00:00.000Z"));
    expect(data).toHaveTextContent("Cache revision4 (schema v2)");
    expect(data).toHaveTextContent("IndexedDB1 entry, about");

    fireEvent.click(within(data).getByRole("button", { name: "Re-sync now" }));
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(within(data).getByRole("status")).toHaveTextContent("Asked the server for changes.");
  });

  it("asks before clearing the cache, with a dialog rather than window.confirm", async () => {
    await set(MAP_CACHE_KEY, { schemaVersion: 2, cursor: null, data: [], rev: 1, syncedAt: null });
    const confirmSpy = vi.fn(() => true);
    vi.stubGlobal("confirm", confirmSpy);
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    setup();
    const dialog = await openPanel();
    const user = userEvent.setup();

    await user.click(within(dialog).getByRole("button", { name: "Clear cache and reload" }));
    const ask = await screen.findByRole("alertdialog", { name: "Clear the cache and reload?" });
    // The safe choice has focus; Escape answers "no".
    expect(within(ask).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await get(MAP_CACHE_KEY)).not.toBeUndefined();
    // Escape in the confirmation closed only the confirmation, not the panel.
    expect(dialog).toHaveAttribute("aria-modal", "true");

    await user.click(within(dialog).getByRole("button", { name: "Clear cache and reload" }));
    const again = await screen.findByRole("alertdialog");
    await user.click(within(again).getByRole("button", { name: "Clear cache and reload" }));
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    expect(await get(MAP_CACHE_KEY)).toBeUndefined();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("says so when clearing the cache fails, and doesn't reload", async () => {
    cacheFailure.clear = true;
    const reload = vi.spyOn(window.location, "reload").mockImplementation(() => undefined);
    setup();
    const dialog = await openPanel();
    const user = userEvent.setup();
    await user.click(within(dialog).getByRole("button", { name: "Clear cache and reload" }));
    const ask = await screen.findByRole("alertdialog");
    await user.click(within(ask).getByRole("button", { name: "Clear cache and reload" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const data = within(dialog).getByRole("region", { name: "Data and cache" });
    expect(within(data).getByRole("status")).toHaveTextContent("Couldn't clear the cache.");
    expect(reload).not.toHaveBeenCalled();
  });

  it("follows the map while open, and stops listening when closed", async () => {
    const { map } = setup();
    const dialog = await openPanel();
    const section = within(dialog).getByRole("region", { name: "Map" });
    expect(section).toHaveTextContent("Zoom13");
    expect(section).toHaveTextContent("Centre51.5, -0.1");
    expect(section).toHaveTextContent("Cluster radius100 px");
    expect(section).toHaveTextContent("In view0 pins, 0 clusters");

    act(() => map.moveTo(16, 53.4, -2.25));
    await waitFor(() => expect(section).toHaveTextContent("Zoom16"));
    expect(section).toHaveTextContent("Centre53.4, -2.25");
    expect(section).toHaveTextContent("Cluster radius40 px");

    fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
    await waitFor(() => expect(map.listeners()).toBe(0));
  });

  it("copies a link to the view and the coordinates", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    setup();
    const dialog = await openPanel();
    const section = within(dialog).getByRole("region", { name: "Map" });

    fireEvent.click(within(section).getByRole("button", { name: "Copy link to this view" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith(
        `${window.location.origin}/?lat=51.5&lng=-0.1&zoom=13`,
      ),
    );
    await waitFor(() =>
      expect(within(section).getByRole("status")).toHaveTextContent("Copied link to this view."),
    );

    fireEvent.click(within(section).getByRole("button", { name: "Copy coordinates" }));
    await waitFor(() => expect(writeText).toHaveBeenLastCalledWith("51.5, -0.1"));
  });

  it("links to the kitchen sink, the API docs and the admin, in a new tab", async () => {
    setup();
    const dialog = await openPanel();
    const links = within(dialog).getByRole("region", { name: "Links" });
    const href = (name: string) => within(links).getByRole("link", { name }).getAttribute("href");
    expect(href("Design system components")).toBe("/dev/components");
    expect(href("API docs (Swagger)")).toBe("https://branch-toiletmap-server.example.dev/api/docs");
    expect(href("Admin")).toBe("https://branch-toiletmap-server.example.dev/admin");
    for (const link of within(links).getAllByRole("link")) {
      expect(link).toHaveAttribute("target", "_blank");
    }
  });
});

describe("DeveloperTools beside the map (768px and wider)", () => {
  it("is a non-modal dialog with no backdrop, so the map stays usable", async () => {
    stubWideScreen(true);
    const { map } = setup();
    fireEvent.click(button());
    const dialog = await screen.findByRole("dialog", { name: "Developer tools" });
    await waitFor(() => expect(dialog).toHaveClass("sheet--visible"));
    expect(dialog).not.toHaveAttribute("aria-modal");
    expect(document.querySelector(".sheet__overlay")).toBeNull();
    expect(dialog.contains(document.activeElement)).toBe(true);

    // The map moves while the panel is open; the Map section follows.
    const section = within(dialog).getByRole("region", { name: "Map" });
    act(() => map.moveTo(15, 52.2, 0.12));
    await waitFor(() => expect(section).toHaveTextContent("Zoom15"));

    // Escape inside closes it, and focus goes back to the button.
    fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
    await waitFor(() => expect(dialog).not.toHaveClass("sheet--visible"));
    expect(document.activeElement).toBe(button());
  });

  it("leaves focus on the map when Shift+D closes it from there", async () => {
    stubWideScreen(true);
    setup();
    const mapEl = document.body.appendChild(document.createElement("div"));
    mapEl.tabIndex = 0;
    try {
      fireEvent.click(button());
      const dialog = await screen.findByRole("dialog", { name: "Developer tools" });
      await waitFor(() => expect(dialog).toHaveClass("sheet--visible"));
      mapEl.focus();
      fireEvent.keyDown(mapEl, { key: "D", shiftKey: true });
      await waitFor(() => expect(dialog).not.toHaveClass("sheet--visible"));
      expect(document.activeElement).toBe(mapEl);
    } finally {
      mapEl.remove();
    }
  });

  it("is a modal dialog on a phone", async () => {
    stubWideScreen(false);
    setup();
    const dialog = await openPanel();
    expect(dialog).toHaveAttribute("aria-modal", "true");
  });
});
