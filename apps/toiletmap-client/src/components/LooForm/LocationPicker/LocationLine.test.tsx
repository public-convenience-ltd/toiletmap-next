import { render } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import LocationLine from "./LocationLine";
import { GEO_BLOCKED, INSTRUCTION, type Line } from "./line";

const show = (line: Line, busy = false) =>
  render(<LocationLine line={line} busy={busy} />).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("LocationLine", () => {
  it("is plain text, dimmed while the map moves", () => {
    expect(show({ text: INSTRUCTION, tone: "plain" })).toMatchInlineSnapshot(
      `"<div id="location-line" data-tone="plain" class="_line_4ddc4d"><p class="_lineText_4ddc4d">Move the map until the pin is on the toilet's entrance.</p></div>"`,
    );
    expect(show({ text: INSTRUCTION, tone: "plain" }, true)).toMatchInlineSnapshot(
      `"<div id="location-line" data-tone="plain" data-busy="true" class="_line_4ddc4d"><p class="_lineText_4ddc4d">Move the map until the pin is on the toilet's entrance.</p></div>"`,
    );
  });

  it("is a compact warning", () => {
    expect(
      show({ text: "Moved 30 m north. Check the pin.", tone: "warning" }),
    ).toMatchInlineSnapshot(
      `"<div id="location-line" data-tone="warning" class="_line_4ddc4d"><div class="notice notice--warning notice--compact"><span aria-hidden="true" class="notice__icon notice__disc"><span data-glyph="!" class="notice__glyph"></span></span><div class="notice__body"><div class="notice__content">Moved 30 m north. Check the pin.</div></div></div></div>"`,
    );
  });

  it("carries the location's error id when Save was blocked by it", () => {
    expect(show({ text: "Moved 80 m north. Do this.", tone: "error" })).toMatchInlineSnapshot(
      `"<div id="location-line" data-tone="error" class="_line_4ddc4d"><div class="notice notice--error notice--compact"><span aria-hidden="true" class="notice__icon notice__disc"><span class="icon"><svg fill="currentColor" aria-hidden="true" class="small"><use href="/sprites/solid.svg#xmark"></use></svg></span></span><div class="notice__body"><div class="notice__content"><span id="error-location">Moved 80 m north. Do this.</span></div></div></div></div>"`,
    );
  });

  it("is an alert, without the error id, for a geolocation error", () => {
    expect(show({ text: GEO_BLOCKED, tone: "error", alert: true })).toMatchInlineSnapshot(
      `"<div id="location-line" data-tone="error" class="_line_4ddc4d"><div role="alert" class="notice notice--error notice--compact"><span aria-hidden="true" class="notice__icon notice__disc"><span class="icon"><svg fill="currentColor" aria-hidden="true" class="small"><use href="/sprites/solid.svg#xmark"></use></svg></span></span><div class="notice__body"><div class="notice__content">Location access is blocked. Allow it in your browser settings, or move the map.</div></div></div></div>"`,
    );
  });
});
