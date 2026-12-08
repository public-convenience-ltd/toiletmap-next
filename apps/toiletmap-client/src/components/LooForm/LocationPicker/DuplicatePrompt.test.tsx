import { fireEvent, render, screen } from "@testing-library/preact";
import { describe, expect, it, vi } from "vitest";
import DuplicatePrompt, { type DuplicatePromptProps } from "./DuplicatePrompt";
import type { NearbyMatch } from "./nearby";

const ACTIVE: NearbyMatch = {
  kind: "active",
  loo: { id: "abc/1", name: "Station toilets", active: true, location: { lat: 51.5, lng: -0.1 } },
  distance: 12.4,
};
const REMOVED: NearbyMatch = {
  kind: "removed",
  loo: { id: "gone", name: null, active: false, location: { lat: 51.5, lng: -0.1 } },
  distance: 8,
};

const show = (props: Partial<DuplicatePromptProps> = {}) =>
  render(
    <DuplicatePrompt
      match={ACTIVE}
      blocked={false}
      labelId="p-prompt"
      onNotTheSame={vi.fn()}
      {...props}
    />,
  ).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("DuplicatePrompt", () => {
  it("asks about an active toilet, linking to its edit page", () => {
    expect(show()).toMatchInlineSnapshot(
      `"<fieldset aria-labelledby="p-prompt" tabindex="-1" data-focus="prompt" class="_prompt_4ddc4d"><div class="notice notice--info notice--compact"><span aria-hidden="true" class="notice__icon notice__disc"><span data-glyph="i" class="notice__glyph"></span></span><div class="notice__body"><p id="P0-0" class="notice__title"><span id="p-prompt">There's already a toilet 12 m away: <strong>Station toilets</strong>. Is it the same one?</span></p><div class="notice__actions"><a href="/loos/abc%2F1/edit" class="button">Edit that toilet</a><button type="button" class="button button--secondary">No, this is a different toilet</button></div></div></div></fieldset>"`,
    );
  });

  it("is the location's inline error when Save was blocked by it", () => {
    expect(show({ blocked: true })).toMatchInlineSnapshot(
      `"<fieldset id="error-location" aria-labelledby="p-prompt" tabindex="-1" data-focus="prompt" class="_prompt_4ddc4d"><div class="notice notice--error notice--compact"><span aria-hidden="true" class="notice__icon notice__disc"><span class="icon"><svg fill="currentColor" aria-hidden="true" class="small"><use href="/sprites/solid.svg#xmark"></use></svg></span></span><div class="notice__body"><p id="P0-0" class="notice__title"><span id="p-prompt">There's already a toilet 12 m away: <strong>Station toilets</strong>. Is it the same one?</span></p><div class="notice__actions"><a href="/loos/abc%2F1/edit" class="button">Edit that toilet</a><button type="button" class="button button--secondary">No, this is a different toilet</button></div></div></div></fieldset>"`,
    );
  });

  it("asks about a removed toilet, linking to its page", () => {
    expect(show({ match: REMOVED })).toMatchInlineSnapshot(
      `"<fieldset aria-labelledby="p-prompt" tabindex="-1" data-focus="prompt" class="_prompt_4ddc4d"><div class="notice notice--info notice--compact"><span aria-hidden="true" class="notice__icon notice__disc"><span data-glyph="i" class="notice__glyph"></span></span><div class="notice__body"><p id="P0-0" class="notice__title"><span id="p-prompt">A removed toilet was recorded 8 m away. Is this the same toilet, back again?</span></p><div class="notice__actions"><a href="/loos/gone" class="button">Restore it</a><button type="button" class="button button--secondary">No, this is a different toilet</button></div></div></div></fieldset>"`,
    );
  });

  it("uses the form's handlers when it has them", () => {
    const onEditExisting = vi.fn();
    const onRestoreExisting = vi.fn();
    const onNotTheSame = vi.fn();
    const { unmount } = render(
      <DuplicatePrompt
        match={ACTIVE}
        blocked={false}
        labelId="p-prompt"
        onEditExisting={onEditExisting}
        onRestoreExisting={onRestoreExisting}
        onNotTheSame={onNotTheSame}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Edit that toilet" }));
    fireEvent.click(screen.getByRole("button", { name: "No, this is a different toilet" }));
    expect(onEditExisting).toHaveBeenCalledWith("abc/1");
    expect(onNotTheSame).toHaveBeenCalledTimes(1);
    unmount();
    render(
      <DuplicatePrompt
        match={REMOVED}
        blocked={false}
        labelId="p-prompt"
        onRestoreExisting={onRestoreExisting}
        onNotTheSame={onNotTheSame}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Restore it" }));
    expect(onRestoreExisting).toHaveBeenCalledWith("gone");
  });
});
