import { fireEvent, render, screen, within } from "@testing-library/preact";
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
const show = (overrides: Partial<SearchToolbarProps> = {}) => {
  const { container } = render(<SearchToolbar {...props(overrides)} />);
  const view = within(container as HTMLElement);
  return { view, box: view.getByRole("searchbox") };
};

// Typing, Enter, Escape and the status messages are covered by LocationPicker.test.tsx.
describe("SearchToolbar", () => {
  it("is the search box, described by its status, and Use my location", () => {
    const { view, box } = show();
    expect(view.getByRole("searchbox", { name: "Search for a place" })).toBe(box);
    expect(box.id).toBe("p-search");
    expect(box.getAttribute("aria-describedby")).toBe("p-search-status");
    const status = view.getByRole("status");
    expect(status.id).toBe("p-search-status");
    expect(status.textContent).toBe("");
    expect(view.queryByRole("list", { name: "Search results" })).toBeNull();
    const locate = view.getByRole("button", { name: "Use my location" });
    expect(locate.hasAttribute("aria-disabled")).toBe(false);
  });

  it("has no Use my location without geolocation, and says when it is finding you", () => {
    expect(show({ canLocate: false }).view.queryByRole("button")).toBeNull();
    const finding = show({ locating: true }).view.getByRole("button", { name: "Finding you…" });
    // aria-disabled, not disabled: focus stays on it.
    expect(finding.getAttribute("aria-disabled")).toBe("true");
    expect(finding.hasAttribute("disabled")).toBe(false);
  });

  it("lists the results with their attribution", () => {
    const { view } = show({
      search: fakeSearch({
        query: "High",
        suggestions: [RESULT],
        attribution: "Data © OpenStreetMap contributors",
      }),
      searchOpen: true,
    });
    const list = view.getByRole("list", { name: "Search results" });
    expect(
      within(list)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["High Street, Testville"]);
    expect(view.getByRole("link", { name: "OpenStreetMap" }).getAttribute("href")).toBe(
      "https://www.openstreetmap.org/copyright",
    );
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
