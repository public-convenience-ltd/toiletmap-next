/** The toast after an edit is saved and live (LooForm's redirect to `/loos/:id?saved=1`). */
export const SAVED_MESSAGE = "Thanks — your changes are live.";
/** The toast after a new toilet is saved (`/loos/:id?saved=added`). */
export const ADDED_MESSAGE = "Thanks — the toilet is now on the map.";
/** The toast when the server says a `/loos/:id` link's toilet doesn't exist (a 404). */
export const NOT_FOUND_MESSAGE = "We couldn't find that toilet. It may have been removed.";
/** The toast when a toilet's details couldn't be fetched (offline, a server error). */
export const LOAD_FAILED_MESSAGE = "We couldn't load that toilet. Please try again.";
/** The id of that toast: a newer failure replaces it, and opening a toilet dismisses it. */
export const LOAD_FAILED_TOAST_ID = "loo-load-failed";
/**
 * The notice in a toilet's basic panel (what the map data knows of it), shown when its details
 * couldn't be loaded and none are saved on the device: offline, or after any other failure.
 */
export const BASIC_OFFLINE_MESSAGE = "You're offline — full details aren't available";
export const BASIC_FAILED_MESSAGE = "Couldn't load the full details";
/** The basic panel's button that asks for the details again. */
export const TRY_AGAIN_LABEL = "Try again";
/** The map's notice while its first data downloads and there is nothing on it yet. */
export const LOADING_MESSAGE = "Loading toilets…";
/** The map's empty state, with nothing in view. */
export const EMPTY_MESSAGE = "No toilets here yet. Zoom out to see more, or add one.";
/** The map's empty state when filters hide everything in view. */
export const EMPTY_FILTERED_MESSAGE = "No toilets here match your filters.";
