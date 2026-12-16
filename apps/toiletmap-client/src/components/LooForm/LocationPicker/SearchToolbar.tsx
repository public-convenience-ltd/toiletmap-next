import type { RefObject } from "preact";
import { InputField } from "toiletmap-design-system";
import type { usePlaceSearch } from "../../../hooks/usePlaceSearch";
import PlaceSearchAttribution from "../../PlaceSearchAttribution";
import styles from "./LocationPicker.module.css";

type PlaceSearch = ReturnType<typeof usePlaceSearch>;

export interface SearchToolbarProps {
  ids: { search: string; searchStatus: string };
  /** The picker's place search (its box, results and status). */
  search: PlaceSearch;
  /** The search box and its results: a tap outside them closes the results. */
  searchRef: RefObject<HTMLDivElement>;
  /** There are results to show. */
  searchOpen: boolean;
  selectSuggestion: (s: PlaceSearch["suggestions"][number]) => void;
  /** The browser can give the device's location: "Use my location" is shown. */
  canLocate: boolean;
  /** "Use my location" is waiting for a fix. */
  locating: boolean;
  locateMe: () => void;
}

/** A crosshair: "Use my location" beside the search box. */
const LocateIcon = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false">
    <circle cx="12" cy="12" r="7" fill="none" stroke="currentColor" stroke-width="2" />
    <circle cx="12" cy="12" r="2.5" fill="currentColor" />
    <path
      d="M12 1.5v4M12 18.5v4M1.5 12h4M18.5 12h4"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
    />
  </svg>
);

/** Above the moving map: place search and "Use my location". */
export default function SearchToolbar({
  ids,
  search,
  searchRef,
  searchOpen,
  selectSuggestion,
  canLocate,
  locating,
  locateMe,
}: SearchToolbarProps) {
  return (
    <div class={styles.toolbar}>
      <label class={styles.label} for={ids.search}>
        Search for a place
      </label>
      <div class={styles.searchRow}>
        <div
          class={styles.search}
          ref={searchRef}
          onFocusOut={(e) => {
            // Tabbing out of the search box (and its results) closes them.
            const next = e.relatedTarget;
            if (next instanceof Node && !searchRef.current?.contains(next)) search.dismiss();
          }}
        >
          <InputField
            id={ids.search}
            type="search"
            class={styles.input}
            // Place search (/api/geocode) only covers Great Britain (the no-results message
            // says so); the map is worldwide.
            placeholder="Place or postcode"
            value={search.query}
            autoComplete="off"
            aria-describedby={ids.searchStatus}
            onInput={(e) => search.handleSearchInput((e.target as HTMLInputElement).value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                // Never submit the surrounding form from here. The keyboard's Go / Search
                // key picks the first result, or searches now if there are none yet.
                e.preventDefault();
                const first = search.suggestions[0];
                if (first) selectSuggestion(first);
                else search.searchNow();
              } else if (e.key === "Escape" && searchOpen) {
                e.preventDefault();
                search.dismiss();
              }
            }}
          />
          <p id={ids.searchStatus} class={styles.searchStatus} role="status" aria-live="polite">
            {search.isSearching
              ? "Searching…"
              : search.noResults
                ? "No places found. Search covers Great Britain only. Elsewhere, move the map or enter coordinates."
                : search.failed
                  ? "Place search isn't working right now. Try again in a moment."
                  : search.awaitingSubmit
                    ? "Press Enter to search for places."
                    : ""}
          </p>
          {searchOpen && (
            <div class={styles.suggestions}>
              <ul class={styles.suggestionList} aria-label="Search results">
                {search.suggestions.map((s) => (
                  <li key={`${s.label}@${s.lat},${s.lng}`}>
                    <button
                      type="button"
                      class={styles.suggestion}
                      onClick={() => selectSuggestion(s)}
                    >
                      {s.label}
                    </button>
                  </li>
                ))}
              </ul>
              <PlaceSearchAttribution
                attribution={search.attribution}
                class={styles.searchAttribution}
              />
            </div>
          )}
        </div>
        {canLocate && (
          // In the search box's row: one compact line above the map, so on a phone the map
          // and "Use this location" fit on screen together. aria-disabled, not disabled,
          // while locating: focus stays on it.
          <button
            type="button"
            class={styles.locate}
            onClick={locateMe}
            aria-disabled={locating ? "true" : undefined}
            aria-label={locating ? "Finding you…" : "Use my location"}
            title="Use my location"
          >
            <LocateIcon />
          </button>
        )}
      </div>
    </div>
  );
}
