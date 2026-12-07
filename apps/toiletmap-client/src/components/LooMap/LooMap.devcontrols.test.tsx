/**
 * The developer tools (button, Shift+D shortcut and panel, all in ../DeveloperTools) are
 * loaded only where they show, so a production page never fetches their code. The module's
 * mock records when it is first imported: with a static import that would be as soon as
 * LooMap itself loads.
 *
 * Its own file: once a test has loaded the module, it stays loaded for the rest of the file.
 */
import { fireEvent, render, screen } from "@testing-library/preact";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeveloperToolsProps } from "../DeveloperTools";
import LooMap from "./index";
import type { MapDataState } from "./useMapData";

const loaded = vi.hoisted(() => [] as string[]);
const received = vi.hoisted(() => ({ props: null as unknown }));

vi.mock("../DeveloperTools", () => {
  loaded.push("DeveloperTools");
  return {
    default: (props: unknown) => {
      received.props = props;
      return (
        <button type="button" aria-label="Developer tools">
          tools
        </button>
      );
    },
  };
});

const fakeMap = vi.hoisted(() => {
  const m: Record<string, unknown> = {
    getZoom: () => 13,
    getCenter: () => ({ lat: 51.5, lng: -0.1 }),
    getBounds: () => ({ contains: () => true }),
    remove: () => undefined,
    on: () => m,
  };
  m.setView = () => m;
  return m;
});
vi.mock("leaflet", () => ({
  default: {
    map: () => fakeMap,
    tileLayer: () => ({ addTo: () => undefined }),
  },
}));
vi.mock("./MapMarkers", () => ({ default: () => null }));
vi.mock("./UserLocationMarker", () => ({ default: () => null }));
vi.mock("../MapControlsPanel", () => ({ default: () => null }));
vi.mock("../ToiletDetailsPanel", () => ({ default: () => null }));
vi.mock("./useMapData", () => ({
  useMapData: (): MapDataState => ({
    data: [],
    loading: false,
    status: "ok",
    lastSyncedAt: Date.now(),
    version: 1,
    lastChange: null,
    refresh: () => undefined,
  }),
}));
vi.mock("../../api/loos", () => ({
  getLooById: vi.fn(async () => null),
  getLooDetail: vi.fn(async () => ({ loo: null, fresh: false })),
  peekLooDetail: vi.fn(() => null),
}));

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("LooMap developer tools", () => {
  it("never loads them in a production build, and Shift+D does nothing", async () => {
    vi.stubEnv("DEV", false);
    render(<LooMap apiUrl="" environment="production" />);
    fireEvent.keyDown(window, { key: "D", code: "KeyD", shiftKey: true });
    // Give any dynamic import a chance to start.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(loaded).toEqual([]);
    expect(screen.queryByRole("button", { name: "Developer tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "Developer tools" })).not.toBeInTheDocument();
  });

  it("never loads them when the environment is unknown", async () => {
    vi.stubEnv("DEV", false);
    render(<LooMap apiUrl="" environment="staging" />);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(loaded).toEqual([]);
    expect(screen.queryByRole("button", { name: "Developer tools" })).not.toBeInTheDocument();
  });

  it("loads them on preview, with what the page knows", async () => {
    vi.stubEnv("DEV", false);
    const developer = {
      environment: "preview",
      serverUrl: "https://x-toiletmap-server.example",
      signedIn: true,
    };
    render(<LooMap apiUrl="" environment="preview" developer={developer} canWriteDirectly />);
    expect(await screen.findByRole("button", { name: "Developer tools" })).toBeInTheDocument();
    expect(loaded).toEqual(["DeveloperTools"]);
    const props = received.props as DeveloperToolsProps;
    expect(props.developer).toEqual(developer);
    expect(props.environment).toBe("preview");
    expect(props.canWriteDirectly).toBe(true);
    expect(props.mapData).toMatchObject({ count: 0, status: "ok", version: 1 });
    expect(typeof props.mapData.refresh).toBe("function");
  });
});
