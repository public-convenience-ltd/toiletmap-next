import { clear, set } from "idb-keyval";
import { afterEach, describe, expect, it } from "vitest";
import { MAP_CACHE_KEY } from "../../api/constants";
import {
  formatAge,
  formatBytes,
  formatCoord,
  formatSyncTime,
  isDeveloperToolsShortcut,
  readCacheStats,
} from "./stats";

const keyOn = (target: EventTarget, init: KeyboardEventInit) => {
  const event = new KeyboardEvent("keydown", { bubbles: true, ...init });
  let seen: KeyboardEvent | null = null;
  const listener = (e: Event) => {
    seen = e as KeyboardEvent;
  };
  window.addEventListener("keydown", listener);
  target.dispatchEvent(event);
  window.removeEventListener("keydown", listener);
  if (!seen) throw new Error("no keydown reached the window");
  return seen as KeyboardEvent;
};

describe("isDeveloperToolsShortcut", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("is Shift+D on the page or a button", () => {
    expect(isDeveloperToolsShortcut(keyOn(document.body, { key: "D", shiftKey: true }))).toBe(true);
    const button = document.body.appendChild(document.createElement("button"));
    expect(
      isDeveloperToolsShortcut(keyOn(button, { key: "D", code: "KeyD", shiftKey: true })),
    ).toBe(true);
  });

  it("is not D alone, or Shift+D with another modifier, or a held key", () => {
    for (const init of [
      { key: "d" },
      { key: "D", shiftKey: true, ctrlKey: true },
      { key: "D", shiftKey: true, metaKey: true },
      { key: "D", shiftKey: true, altKey: true },
      { key: "D", shiftKey: true, repeat: true },
      { key: "E", shiftKey: true },
    ]) {
      expect(isDeveloperToolsShortcut(keyOn(document.body, init)), JSON.stringify(init)).toBe(
        false,
      );
    }
  });

  it("follows the letter, not where the key is", () => {
    const on = (init: KeyboardEventInit) =>
      isDeveloperToolsShortcut(keyOn(document.body, { shiftKey: true, ...init }));
    // Dvorak: the physical D key types E, and D is on the physical H key.
    expect(on({ key: "E", code: "KeyD" })).toBe(false);
    expect(on({ key: "D", code: "KeyH" })).toBe(true);
    // Caps Lock on: Shift gives a small d.
    expect(on({ key: "d", code: "KeyD" })).toBe(true);
    // A layout with no Latin letters (Russian): the physical D key still counts.
    expect(on({ key: "В", code: "KeyD" })).toBe(true);
    expect(on({ key: "Е", code: "KeyT" })).toBe(false);
  });

  it("is a capital D in a text field, not the shortcut", () => {
    const fields = [
      Object.assign(document.createElement("input"), { type: "text" }),
      Object.assign(document.createElement("input"), { type: "search" }),
      document.createElement("textarea"),
    ];
    for (const field of fields) {
      document.body.appendChild(field);
      expect(isDeveloperToolsShortcut(keyOn(field, { key: "D", shiftKey: true }))).toBe(false);
    }
    const checkbox = document.body.appendChild(
      Object.assign(document.createElement("input"), { type: "checkbox" }),
    );
    expect(isDeveloperToolsShortcut(keyOn(checkbox, { key: "D", shiftKey: true }))).toBe(true);
  });
});

describe("formatting", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(18 * 1024)).toBe("18 KB");
    expect(formatBytes(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });

  it("formats ages and sync times", () => {
    const now = Date.UTC(2026, 11, 6, 12, 0, 0);
    expect(formatAge(now - 2_000, now)).toBe("just now");
    expect(formatAge(now - 45_000, now)).toBe("45 s ago");
    expect(formatAge(now - 3 * 60_000, now)).toBe("3 min ago");
    expect(formatAge(now - 2 * 3_600_000, now)).toBe("2 h ago");
    expect(formatSyncTime(null, now)).toBe("Never");
    expect(formatSyncTime("not a date", now)).toBe("Never");
    expect(formatSyncTime(now - 3 * 60_000, now)).toMatch(/^\d\d:\d\d:\d\d \(3 min ago\)$/);
  });

  it("formats coordinates to 6 places without trailing zeros", () => {
    expect(formatCoord(51.5)).toBe("51.5");
    expect(formatCoord(-0.123456789)).toBe("-0.123457");
  });
});

describe("readCacheStats", () => {
  afterEach(async () => {
    await clear();
  });

  it("is empty with nothing stored", async () => {
    expect(await readCacheStats()).toEqual({ entries: 0, bytes: 0, dataset: null });
  });

  it("reads the dataset record and counts every key", async () => {
    await set(MAP_CACHE_KEY, {
      schemaVersion: 2,
      cursor: "2026-12-06T12:00:00.000Z",
      data: [
        ["aaa", "gcpvj", 1],
        ["bbb", "gcpvk", 0],
      ],
      rev: 7,
      syncedAt: 1_765_000_000_000,
      patched: { aaa: "2026-12-06T12:01:00.000Z" },
    });
    await set("something-else", { x: 1 });
    const stats = await readCacheStats();
    expect(stats.entries).toBe(2);
    expect(stats.bytes).toBeGreaterThan(50);
    expect(stats.dataset).toEqual({
      rows: 2,
      cursor: "2026-12-06T12:00:00.000Z",
      rev: 7,
      schemaVersion: 2,
      syncedAt: 1_765_000_000_000,
      patched: 1,
    });
  });
});
