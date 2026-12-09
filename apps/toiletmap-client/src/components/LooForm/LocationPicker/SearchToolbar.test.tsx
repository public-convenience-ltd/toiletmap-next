import { fireEvent, render, screen } from "@testing-library/preact";
import { createRef } from "preact";
import { describe, expect, it, vi } from "vitest";
import SearchToolbar, { type SearchToolbarProps } from "./SearchToolbar";

const RESULT = { label: "High Street, Testville", lat: 51.5, lng: -0.12, kind: "place" as const };

const fakeSearch = (overrides: Partial<SearchToolbarProps["search"]> = {}) => ({
  query: "",
  isSearching: false,
  noResults: false,
  failed: false,
  awaitingSubmit: false,
  suggestions: [],
  attribution: null,
  handleSearchInput: vi.fn(),
  handleSuggestionSelect: vi.fn(),
  searchNow: vi.fn(),
  dismiss: vi.fn(),
  ...overrides,
});

const props = (overrides: Partial<SearchToolbarProps> = {}): SearchToolbarProps => ({
  ids: { search: "p-search", searchStatus: "p-search-status" },
  search: fakeSearch(),
  searchRef: createRef(),
  searchOpen: false,
  selectSuggestion: vi.fn(),
  canLocate: true,
  locating: false,
  locateMe: vi.fn(),
  ...overrides,
});
const show = (overrides: Partial<SearchToolbarProps> = {}) =>
  render(<SearchToolbar {...props(overrides)} />).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("SearchToolbar", () => {
  it("is the search box and Use my location", () => {
    expect(show()).toMatchInlineSnapshot(
      `"<div class="_toolbar_4ddc4d"><label for="p-search" class="_label_4ddc4d">Search for a place</label><div class="_searchRow_4ddc4d"><div class="_search_4ddc4d"><input id="p-search" type="search" placeholder="Place or postcode" autocomplete="off" aria-describedby="p-search-status" class="input _input_4ddc4d"><p id="p-search-status" role="status" aria-live="polite" class="_searchStatus_4ddc4d"></p></div><button type="button" aria-label="Use my location" title="Use my location" class="_locate_4ddc4d"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"></circle><circle cx="12" cy="12" r="2.5" fill="currentColor"></circle><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button></div></div>"`,
    );
  });

  it("has no Use my location without geolocation, and says when it is finding you", () => {
    expect(show({ canLocate: false })).toMatchInlineSnapshot(
      `"<div class="_toolbar_4ddc4d"><label for="p-search" class="_label_4ddc4d">Search for a place</label><div class="_searchRow_4ddc4d"><div class="_search_4ddc4d"><input id="p-search" type="search" placeholder="Place or postcode" autocomplete="off" aria-describedby="p-search-status" class="input _input_4ddc4d"><p id="p-search-status" role="status" aria-live="polite" class="_searchStatus_4ddc4d"></p></div></div></div>"`,
    );
    expect(show({ locating: true })).toMatchInlineSnapshot(
      `"<div class="_toolbar_4ddc4d"><label for="p-search" class="_label_4ddc4d">Search for a place</label><div class="_searchRow_4ddc4d"><div class="_search_4ddc4d"><input id="p-search" type="search" placeholder="Place or postcode" autocomplete="off" aria-describedby="p-search-status" class="input _input_4ddc4d"><p id="p-search-status" role="status" aria-live="polite" class="_searchStatus_4ddc4d"></p></div><button type="button" aria-disabled="true" aria-label="Finding you…" title="Use my location" class="_locate_4ddc4d"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"></circle><circle cx="12" cy="12" r="2.5" fill="currentColor"></circle><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button></div></div>"`,
    );
  });

  it("lists the results with their attribution", () => {
    expect(
      show({
        search: fakeSearch({
          query: "High",
          suggestions: [RESULT],
          attribution: "Data © OpenStreetMap contributors",
        }),
        searchOpen: true,
      }),
    ).toMatchInlineSnapshot(
      `"<div class="_toolbar_4ddc4d"><label for="p-search" class="_label_4ddc4d">Search for a place</label><div class="_searchRow_4ddc4d"><div class="_search_4ddc4d"><input id="p-search" type="search" placeholder="Place or postcode" autocomplete="off" aria-describedby="p-search-status" class="input _input_4ddc4d"><p id="p-search-status" role="status" aria-live="polite" class="_searchStatus_4ddc4d"></p><div class="_suggestions_4ddc4d"><ul aria-label="Search results" class="_suggestionList_4ddc4d"><li><button type="button" class="_suggestion_4ddc4d">High Street, Testville</button></li></ul><p class="_searchAttribution_4ddc4d">Search results © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap</a> contributors (ODbL)</p></div></div><button type="button" aria-label="Use my location" title="Use my location" class="_locate_4ddc4d"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2"></circle><circle cx="12" cy="12" r="2.5" fill="currentColor"></circle><path d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4" stroke="currentColor" stroke-width="2" stroke-linecap="round"></path></svg></button></div></div>"`,
    );
  });

  it("says what the search is doing", () => {
    const status = (overrides: Partial<SearchToolbarProps["search"]>) => {
      const { unmount } = render(<SearchToolbar {...props({ search: fakeSearch(overrides) })} />);
      const text = screen.getByRole("status").textContent;
      unmount();
      return text;
    };
    expect(status({ isSearching: true })).toBe("Searching…");
    expect(status({ noResults: true })).toBe(
      "No places found. Search covers Great Britain only. Elsewhere, move the map or enter coordinates.",
    );
    expect(status({ failed: true })).toBe(
      "Place search isn't working right now. Try again in a moment.",
    );
    expect(status({ awaitingSubmit: true })).toBe("Press Enter to search for places.");
  });

  it("Enter picks the first result, or searches now; Escape closes the results", () => {
    const withResult = props({ search: fakeSearch({ suggestions: [RESULT] }), searchOpen: true });
    const { unmount } = render(<SearchToolbar {...withResult} />);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    expect(withResult.selectSuggestion).toHaveBeenCalledWith(RESULT);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    expect(withResult.search.dismiss).toHaveBeenCalledTimes(1);
    unmount();
    const empty = props();
    render(<SearchToolbar {...empty} />);
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Enter" });
    expect(empty.search.searchNow).toHaveBeenCalledTimes(1);
    expect(empty.selectSuggestion).not.toHaveBeenCalled();
  });

  it("focus leaving the box and its results closes them; moving within them does not", () => {
    const given = props({ search: fakeSearch({ suggestions: [RESULT] }), searchOpen: true });
    render(<SearchToolbar {...given} />);
    const box = screen.getByRole("searchbox");
    // Into a result: still inside the search box's area.
    fireEvent.focusOut(box, {
      relatedTarget: screen.getByRole("button", { name: "High Street, Testville" }),
    });
    // Nowhere (the window lost focus): nothing to compare, so the results stay.
    fireEvent.focusOut(box, { relatedTarget: null });
    expect(given.search.dismiss).not.toHaveBeenCalled();
    // On to Use my location, outside the box: the results close.
    fireEvent.focusOut(box, {
      relatedTarget: screen.getByRole("button", { name: "Use my location" }),
    });
    expect(given.search.dismiss).toHaveBeenCalledTimes(1);
  });
});
