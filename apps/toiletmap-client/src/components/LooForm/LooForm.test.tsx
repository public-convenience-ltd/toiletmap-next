import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { LooDetail } from "../../api/loos";
import { blankLoo } from "../../api/loos.testutil";
import {
  applyLocalMutation,
  type CompressedLoo,
  clearMapCache,
  loadMapCache,
  resetMapCacheForTests,
  saveSnapshot,
} from "../../api/mapCache";
import { WRITE_MESSAGES } from "../../api/writes";
import {
  jsonResponse,
  setSignedInCookie,
  stubFetch,
  stubLocalStorage,
} from "../../test/stubs.testutil";
import { nextTask } from "../../test/timers.testutil";
import { onTheWire } from "../../test/wire";
import { draftKey } from "./draft";
import LooForm, {
  ADD_MODERATOR_WILL_CHECK,
  ADDED_STRAIGHT_AWAY,
  EARLIER_CHANGE_WAITING,
  LIVE_STRAIGHT_AWAY,
  MESSAGES,
  MODERATOR_WILL_CHECK,
  NO_CHANGES_HINT,
  SIGN_IN_NEXT_TIME,
  SIGN_IN_TO_ADD_LIVE,
  SIGN_IN_TO_GO_LIVE,
} from "./LooForm";
import { formStateFromLoo } from "./payload";

const pendingKey = (looId: string) => `toiletmap-pending:${looId}`;
/** The edit form's notice that this visitor already has a change to the toilet waiting. */
const WAITING = "You have a change to this toilet waiting for review";

// The real cache module runs (against fake-indexeddb); this spy wraps it so tests can
// assert the read-your-writes call and simulate a cache failure.
vi.mock("../../api/mapCache", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/mapCache")>();
  return { ...actual, applyLocalMutation: vi.fn(actual.applyLocalMutation) };
});

const OTHER_ID = "fffffffffffffffffffffff1";

// Leaflet does not run in happy-dom, so the map picker is replaced with a stub that drives
// the same callbacks the real picker does (its own behaviour is tested in LocationPicker.test).
// Like the real one, its handle keeps a pending move when the form asks it to settle (Save),
// answers "unplaced" for a new toilet whose pin was never moved, or what `resolution` says.
type LatLngStub = { lat: number; lng: number };
const pickerProps = vi.hoisted(() => ({
  last: null as Record<string, unknown> | null,
  /** A move the stub reported as pending (not yet kept). */
  pending: null as { lat: number; lng: number } | null,
  /** Forces what resolve() answers (e.g. a blocked pin). */
  resolution: null as Record<string, unknown> | null,
  /** What the form last asked resolve() for. */
  resolveOptions: undefined as { save?: boolean } | undefined,
  placeHere: vi.fn(),
  focusMap: vi.fn(),
  fixIssue: vi.fn(),
}));
/** About 22 m north of the toilet's saved location (makeLoo). */
const NUDGED = { lat: 51.501435, lng: -0.141235 };
vi.mock("./LocationPicker", () => ({
  default: function LocationPickerStub(props: {
    location: LatLngStub | null;
    onChange: (lat: number, lng: number, source?: string) => void;
    onMovingChange?: (moving: boolean) => void;
    onPendingChange?: (
      pending: {
        location: LatLngStub;
        keepable: boolean;
        issue: string | null;
        checked: boolean;
      } | null,
    ) => void;
    onIssueChange?: (issue: string | null) => void;
    onEditExisting?: (id: string) => void;
    onRestoreExisting?: (id: string) => void;
    controllerRef?: { current: unknown };
  }) {
    pickerProps.last = props as unknown as Record<string, unknown>;
    const {
      location,
      onChange,
      onMovingChange,
      onPendingChange,
      onIssueChange,
      onEditExisting,
      onRestoreExisting,
      controllerRef,
    } = props;
    const keepPending = () => {
      const pending = pickerProps.pending;
      if (!pending) return null;
      pickerProps.pending = null;
      onChange(pending.lat, pending.lng, "auto");
      onPendingChange?.(null);
      return pending;
    };
    if (controllerRef) {
      controllerRef.current = {
        resolve: (options?: { save?: boolean }) => {
          pickerProps.resolveOptions = options;
          if (pickerProps.resolution) return Promise.resolve(pickerProps.resolution);
          const kept = keepPending();
          if (kept) return Promise.resolve({ kind: "ok", location: kept, source: "auto" });
          return Promise.resolve(
            location ? { kind: "ok", location, source: null } : { kind: "unplaced" },
          );
        },
        placeHere: () => {
          pickerProps.placeHere();
          onChange(51.5074, -0.1278, "confirmed");
          return { lat: 51.5074, lng: -0.1278 };
        },
        focusMap: pickerProps.focusMap,
        fixIssue: pickerProps.fixIssue,
      };
    }
    const reportPending = (at: LatLngStub, issue: string | null, checked = true) => {
      pickerProps.pending = at;
      onPendingChange?.({ location: at, keepable: issue === null, issue, checked });
    };
    return (
      <div data-testid="location-picker">
        <span data-testid="picker-location">
          {location ? `${location.lat},${location.lng}` : "none"}
        </span>
        <button type="button" onClick={() => onChange(51.5074, -0.1278)}>
          Stub: place pin
        </button>
        <button type="button" onClick={() => onChange(51.6, -0.2)}>
          Stub: move pin far
        </button>
        <button type="button" onClick={() => onMovingChange?.(true)}>
          Stub: start moving
        </button>
        <button type="button" onClick={() => reportPending(NUDGED, null)}>
          Stub: nudge pin
        </button>
        <button type="button" onClick={() => reportPending(NUDGED, null, false)}>
          Stub: nudge pin, not yet checked
        </button>
        <button type="button" onClick={() => onIssueChange?.(null)}>
          Stub: nothing blocks the pin
        </button>
        <button type="button" onClick={() => reportPending({ lat: 51.6, lng: -0.2 }, "bigMove")}>
          Stub: big move pending
        </button>
        <button type="button" onClick={() => keepPending()}>
          Stub: move on
        </button>
        <button type="button" onClick={() => onEditExisting?.("fffffffffffffffffffffff1")}>
          Stub: edit existing
        </button>
        <button type="button" onClick={() => onRestoreExisting?.("fffffffffffffffffffffff1")}>
          Stub: restore existing
        </button>
      </div>
    );
  },
}));

// The opening-hours widget has its own tests in the design system; here it is a stub that
// drives the same controlled value/onChange contract and mirrors its structure: `id` is on the
// first question's group (the mode radios), and the time inputs come after that group, the
// first invalid one marked `data-first-invalid-for="<id>"`.
vi.mock("toiletmap-design-system", async (importOriginal) => {
  const actual = await importOriginal<typeof import("toiletmap-design-system")>();
  type Hours = ([string, string] | [])[] | null;
  return {
    ...actual,
    OpeningHoursInput: ({
      value,
      onChange,
      error,
      id,
    }: {
      value: Hours;
      onChange: (v: Hours) => void;
      error?: string;
      id?: string;
    }) => (
      <div data-testid="opening-hours">
        <fieldset id={id} tabIndex={id ? -1 : undefined}>
          <legend>When is it open?</legend>
          <label>
            <input type="radio" checked={value === null} onChange={() => onChange(null)} />
            Don't know
          </label>
        </fieldset>
        <button
          type="button"
          onClick={() =>
            onChange(
              (value ?? Array.from({ length: 7 }, () => ["09:00", "17:00"])).map((day, i) =>
                i === 0 ? ["", "17:00"] : day,
              ) as Hours,
            )
          }
        >
          Stub: clear Monday opening
        </button>
        <button
          type="button"
          onClick={() => onChange(Array.from({ length: 7 }, () => ["00:00", "00:00"]) as Hours)}
        >
          Stub: open 24/7
        </button>
        {/* Stands in for the widget's time input, marked invalid alongside the error. */}
        <input
          aria-label="Monday opens"
          aria-invalid={error ? "true" : undefined}
          data-first-invalid-for={error && id ? id : undefined}
        />
        {error && <span>{error}</span>}
      </div>
    ),
  };
});

const LOO_ID = "0123456789abcdef01234567";
const BASE_UPDATED_AT = "2026-11-01T10:00:00.000Z";
const NEWER_UPDATED_AT = "2026-11-02T12:30:00.000Z";
const START_HREF = "http://localhost:3000/loos/edit";

const weekHours = (): ([string, string] | [])[] =>
  Array.from({ length: 7 }, () => ["09:00", "17:00"] as [string, string]);

const makeLoo = (overrides: Partial<LooDetail> = {}): LooDetail => ({
  ...blankLoo(LOO_ID),
  name: "High Street toilets",
  location: { lat: 51.501234567, lng: -0.141234567 },
  accessible: true,
  allGender: false,
  men: true,
  women: true,
  children: null,
  babyChange: true,
  radar: false,
  automatic: null,
  noPayment: true,
  paymentDetails: null,
  openingTimes: weekHours(),
  updatedAt: BASE_UPDATED_AT,
  notes: "Closed Sundays",
  active: true,
  removalReason: null,
  urinalOnly: null,
  ...overrides,
});

/** A row for some other toilet, which a save must never touch. */
const OTHER_ROW: CompressedLoo = ["fffffffffffffffffffffff0", "gcpvj0", 3];

let fetchMock: Mock<typeof fetch>;
let originalLocation: Location;
let locationStub: {
  href: string;
  pathname: string;
  search: string;
  replace: Mock<(url: string) => void>;
};

beforeEach(async () => {
  vi.mocked(applyLocalMutation).mockClear();
  pickerProps.last = null;
  pickerProps.pending = null;
  pickerProps.resolution = null;
  pickerProps.resolveOptions = undefined;
  pickerProps.placeHere.mockClear();
  pickerProps.focusMap.mockClear();
  pickerProps.fixIssue.mockClear();
  await clearMapCache();
  resetMapCacheForTests();
  sessionStorage.clear();
  stubLocalStorage();
  fetchMock = stubFetch();
  originalLocation = window.location;
  const stub = {
    href: START_HREF,
    pathname: `/loos/${LOO_ID}/edit`,
    search: "",
    replace: vi.fn((url: string) => {
      stub.href = url;
    }),
  };
  locationStub = stub;
  // Signed-in renders have a live session unless a test ends it.
  setSignedInCookie(true);
  Object.defineProperty(window, "location", {
    configurable: true,
    value: locationStub,
  });
});

afterEach(async () => {
  // A successful save keeps running after the test's last assertion: it patches the IndexedDB
  // cache (a macrotask in fake-indexeddb) and only then sets window.location.href. Without this
  // wait, that late redirect lands on the *next* test's location stub and fails it at random.
  // "Saving…" stays on the buttons until the submit handler has fully finished.
  await waitFor(() => expect(screen.queryByText("Saving…")).not.toBeInTheDocument());
  vi.unstubAllGlobals();
  setSignedInCookie(false);
  Object.defineProperty(window, "location", { configurable: true, value: originalLocation });
});

const renderEdit = (
  loo: LooDetail = makeLoo(),
  isAuthenticated = true,
  extra: {
    skipReview?: boolean;
    canWriteDirectly?: boolean;
    queueMode?: boolean;
    largeMovesDirect?: boolean;
  } = {},
) =>
  render(
    <LooForm
      mode="edit"
      initialData={loo}
      looId={loo.id}
      isAuthenticated={isAuthenticated}
      {...extra}
    />,
  );

const renderAdd = (isAuthenticated = true) =>
  render(<LooForm mode="add" initialData={null} isAuthenticated={isAuthenticated} />);

/** The parsed JSON body and init of the n-th fetch call. */
const request = (index = 0) => {
  const [url, init] = fetchMock.mock.calls[index];
  return {
    url: String(url),
    init: init as RequestInit,
    body: JSON.parse(String((init as RequestInit).body)) as Record<string, unknown>,
  };
};

const nameInput = () =>
  screen.getByRole("textbox", { name: /^What's it called\?/ }) as HTMLInputElement;
const notesInput = () =>
  screen.getByRole("textbox", {
    name: /^Anything else people should know\?/,
  }) as HTMLTextAreaElement;
const saveButton = () => screen.getByRole("button", { name: /^(save|no changes|add toilet)/i });
const facility = (label: string) => within(screen.getByRole("group", { name: label }));
const reviewSheet = () => screen.getByRole("dialog", { name: /^Check / });
/** "Confirm and save", or "Send for review" when the change is only queued. */
const CONFIRM_NAME = /^(Confirm and save|Send for review)$/;
const confirmButton = () => screen.getByRole("button", { name: CONFIRM_NAME });

type User = ReturnType<typeof userEvent.setup>;

const changeName = async (user: User, value: string) => {
  await user.clear(nameInput());
  await user.type(nameInput(), value);
};

/** Save through the review sheet. */
const saveAndConfirm = async (user: User) => {
  await user.click(saveButton());
  await user.click(await screen.findByRole("button", { name: CONFIRM_NAME }));
};

/** Text of each line of the review sheet. */
const reviewLines = () =>
  within(reviewSheet())
    .getAllByRole("listitem")
    .map((li) => li.textContent?.replace(/\s+/g, " ").trim());

const expectNoForbiddenKeys = (body: Record<string, unknown>) => {
  expect(body).not.toHaveProperty("active");
  expect(body).not.toHaveProperty("removalReason");
};

describe("LooForm (edit)", () => {
  it("disables Save until something changes, reviews it, then sends only the changed field", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Market Square toilets" })));
    renderEdit();

    expect(saveButton()).toHaveTextContent("No changes to save");
    expect(saveButton()).toBeDisabled();

    await changeName(user, "Market Square toilets");
    expect(saveButton()).toHaveTextContent("Save 1 change");
    expect(saveButton()).toBeEnabled();

    await user.click(saveButton());
    expect(reviewSheet()).toBeInTheDocument();
    expect(reviewLines()).toEqual(["Name: High Street toilets → changes to Market Square toilets"]);
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(confirmButton());

    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const { url, init, body } = request();
    expect(url).toBe(`/api/loos/${LOO_ID}`);
    expect(init.method).toBe("PUT");
    expect(body).toEqual({ name: "Market Square toilets", baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("never sends automatic, so an edit keeps the stored value (the form does not ask it)", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ automatic: true, name: "New" })));
    renderEdit(makeLoo({ automatic: true }));
    expect(screen.queryByText(/automatic/i)).toBeNull();

    await changeName(user, "New");
    await user.click(saveButton());
    expect(reviewLines()).toEqual(["Name: High Street toilets → changes to New"]);
    await user.click(confirmButton());

    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
    // PUT is partial: an omitted field is not written, so the stored `true` stays.
    expect(request().body).toEqual({ name: "New", baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("patches the cached map row, marked with the save's updatedAt, after a save", async () => {
    const user = userEvent.setup();
    const cursor = "2026-11-01T09:58:00.000Z";
    await saveSnapshot([[LOO_ID, "gcpuvp", 1], OTHER_ROW], cursor);
    const compressed: CompressedLoo = [LOO_ID, "gcpvhf", 5];
    fetchMock.mockResolvedValue(jsonResponse(200, { ...makeLoo({ name: "New" }), compressed }));
    renderEdit();

    await changeName(user, "New");
    await saveAndConfirm(user);

    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
    expect(applyLocalMutation).toHaveBeenCalledWith(LOO_ID, compressed, BASE_UPDATED_AT);
    const cached = await loadMapCache();
    expect(cached?.data).toEqual([compressed, OTHER_ROW]);
    // A local patch never moves the server cursor, and protects the row from older deltas.
    expect(cached?.cursor).toBe(cursor);
    expect(cached?.patched).toEqual({ [LOO_ID]: BASE_UPDATED_AT });
  });

  it("removes the toilet from the cached map when the save made it inactive", async () => {
    const user = userEvent.setup();
    await saveSnapshot([[LOO_ID, "gcpuvp", 1], OTHER_ROW], "2026-11-01T09:58:00.000Z");
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ...makeLoo({ name: "New", active: false }), compressed: null }),
    );
    renderEdit();

    await changeName(user, "New");
    await saveAndConfirm(user);

    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
    expect(applyLocalMutation).toHaveBeenCalledWith(LOO_ID, null, BASE_UPDATED_AT);
    expect((await loadMapCache())?.data).toEqual([OTHER_ROW]);
  });

  it.each([
    ["no compressed field", makeLoo({ name: "New" })],
    [
      "a row for another toilet",
      { ...makeLoo({ name: "New" }), compressed: ["someone-else", "x", 1] },
    ],
  ])("leaves the cached map alone when the response has %s", async (_label, responseBody) => {
    const user = userEvent.setup();
    const rows: CompressedLoo[] = [[LOO_ID, "gcpuvp", 1], OTHER_ROW];
    await saveSnapshot(rows, "2026-11-01T09:58:00.000Z");
    fetchMock.mockResolvedValue(jsonResponse(200, responseBody));

    renderEdit();
    await changeName(user, "New");
    await saveAndConfirm(user);
    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(applyLocalMutation).not.toHaveBeenCalled();
    expect((await loadMapCache())?.data).toEqual(rows);
  });

  it("still opens the toilet's page when the cache can't be updated", async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.mocked(applyLocalMutation).mockRejectedValueOnce(new Error("QuotaExceededError"));
    fetchMock.mockResolvedValue(
      jsonResponse(200, { ...makeLoo({ name: "New" }), compressed: [LOO_ID, "gcpvhf", 5] }),
    );
    renderEdit();

    await changeName(user, "New");
    await saveAndConfirm(user);

    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
    expect(applyLocalMutation).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    consoleError.mockRestore();
  });

  it("sends only the toggled facility", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ radar: true })));
    renderEdit();

    await user.click(facility("Does it need a RADAR key?").getByLabelText("Yes"));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    await saveAndConfirm(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({ radar: true, baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("sends children and allGender from the Accessibility and facilities question", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ children: true, allGender: true })));
    renderEdit();

    const facilities = within(screen.getByRole("region", { name: "Accessibility and facilities" }));
    await user.click(
      within(facilities.getByRole("group", { name: "Children's toilet" })).getByLabelText("Yes"),
    );
    await user.click(
      within(facilities.getByRole("group", { name: "Gender neutral" })).getByLabelText("Yes"),
    );
    await user.click(saveButton());
    expect(reviewLines()).toEqual([
      "Children's toilet: Don't know → changes to Yes",
      "Gender neutral: No → changes to Yes",
    ]);
    await user.click(confirmButton());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({
      children: true,
      allGender: true,
      baseUpdatedAt: BASE_UPDATED_AT,
    });
  });

  it("sends urinalOnly from the Accessibility and facilities question", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ urinalOnly: true })));
    renderEdit();

    const facilities = within(screen.getByRole("region", { name: "Accessibility and facilities" }));
    await user.click(
      within(facilities.getByRole("group", { name: "Urinal only" })).getByLabelText("Yes"),
    );
    await user.click(saveButton());
    expect(reviewLines()).toEqual(["Urinal only: Don't know → changes to Yes"]);
    await user.click(confirmButton());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({ urinalOnly: true, baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("sends null for a toilet facility set back to Don't know", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ accessible: null })));
    renderEdit();

    await user.click(
      facility("Is there a wheelchair-accessible toilet?").getByLabelText("Don't know"),
    );
    await saveAndConfirm(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({ accessible: null, baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("sends notes: null when the notes are cleared", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ notes: null })));
    renderEdit();

    await user.clear(notesInput());
    await user.click(saveButton());
    expect(reviewLines()).toEqual(["Notes: Closed Sundays → changes to Nothing"]);
    await user.click(confirmButton());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({ notes: null, baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("does not send openingTimes for a toilet with unknown hours when only the name changes", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(200, makeLoo({ openingTimes: null, name: "Renamed" })),
    );
    renderEdit(makeLoo({ openingTimes: null }));

    expect(
      within(screen.getByTestId("opening-hours")).getByRole("radio", { name: "Don't know" }),
    ).toBeChecked();
    await changeName(user, "Renamed");
    await saveAndConfirm(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { body } = request();
    expect(body).not.toHaveProperty("openingTimes");
    expect(body).toEqual({ name: "Renamed", baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("sends a moved pin as the new location, described as a distance and direction", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ location: { lat: 51.6, lng: -0.2 } })));
    renderEdit();

    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    await user.click(saveButton());
    expect(reviewLines()).toEqual([expect.stringMatching(/^Location: Moved 12 km north$/)]);
    await user.click(confirmButton());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({
      location: { lat: 51.6, lng: -0.2 },
      baseUpdatedAt: BASE_UPDATED_AT,
    });
  });

  it("passes the picker its mode, the original location and the toilet to exclude", () => {
    renderEdit();
    expect(pickerProps.last).toMatchObject({
      mode: "edit",
      excludeId: LOO_ID,
      originalLocation: { lat: 51.501234567, lng: -0.141234567 },
      blockedIssue: null,
    });
    expect(screen.queryByRole("textbox", { name: /latitude|longitude/i })).toBeNull();
  });

  it("tells the picker whether a moderator checks a big move on its own (for its sentence)", () => {
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    expect(pickerProps.last).toMatchObject({ moderatorChecksBigMove: true });
    cleanup();
    // Every change is checked: the save line says so, the picker only gives the distance.
    renderEdit(makeLoo(), false);
    expect(pickerProps.last).toMatchObject({ moderatorChecksBigMove: false });
    cleanup();
    // Big moves go live too: nothing for a moderator to check.
    renderEdit(makeLoo(), true, { canWriteDirectly: true, largeMovesDirect: true });
    expect(pickerProps.last).toMatchObject({ moderatorChecksBigMove: false });
  });

  it("opens the other toilet's edit page or restore flow from the picker's prompts", async () => {
    const user = userEvent.setup();
    renderEdit();

    await user.click(screen.getByRole("button", { name: "Stub: edit existing" }));
    expect(locationStub.href).toBe(`/loos/${OTHER_ID}/edit`);

    await user.click(screen.getByRole("button", { name: "Stub: restore existing" }));
    expect(locationStub.href).toBe(`/loos/${OTHER_ID}?restore=1`);
  });

  it("asks before the picker's prompts leave unsaved changes behind", async () => {
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");

    await user.click(screen.getByRole("button", { name: "Stub: edit existing" }));
    const dialog = screen.getByRole("alertdialog", { name: "Discard your changes?" });
    expect(locationStub.href).toBe(START_HREF);
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(nameInput()).toHaveValue("Renamed");
    expect(locationStub.href).toBe(START_HREF);

    await user.click(screen.getByRole("button", { name: "Stub: restore existing" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(locationStub.href).toBe(`/loos/${OTHER_ID}?restore=1`);
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
  });

  it.each([
    ["bigMove", "Choose “Use this location” to keep the move, or “Cancel move”."],
    ["jump", "Check the pin is on the entrance, then choose “Use this location”."],
    ["zoom", "Zoom in to place the pin."],
    ["duplicate", "Tell us if this is the same toilet as Station toilets."],
  ])(
    "won't save while the picker can't keep the pin (%s), and the error link fixes it",
    async (issue, message) => {
      const user = userEvent.setup();
      pickerProps.resolution = { kind: "blocked", issue, name: "Station toilets" };
      renderEdit();

      await changeName(user, "Renamed");
      await user.click(saveButton());

      const link = await screen.findByRole("link", { name: message });
      expect(link).toHaveAttribute("href", "#field-location");
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();

      await user.click(link);
      expect(pickerProps.fixIssue).toHaveBeenCalledWith(issue);
    },
  );

  it.each(["search", "gps", "coords"])("says the same for every jump (%s)", async (jump) => {
    const user = userEvent.setup();
    pickerProps.resolution = { kind: "blocked", issue: "jump", jump };
    renderEdit();
    await changeName(user, "Renamed");
    await user.click(saveButton());
    expect(
      await screen.findByRole("link", {
        name: "Check the pin is on the entrance, then choose “Use this location”.",
      }),
    ).toBeVisible();
  });

  it("clears the location error once the picker says nothing blocks the pin any more", async () => {
    const user = userEvent.setup();
    pickerProps.resolution = { kind: "blocked", issue: "zoom" };
    renderEdit();
    await changeName(user, "Renamed");
    await user.click(saveButton());
    expect(await screen.findByRole("link", { name: MESSAGES.locationZoom })).toBeVisible();
    // Summary only: the picker's Zoom in to place the pin button is the message in place.
    expect(screen.getAllByText(MESSAGES.locationZoom)).toHaveLength(1);
    expect(pickerProps.last).toMatchObject({ blockedIssue: "zoom" });

    // e.g. the error link zoomed the map in: the pin could be kept now.
    await user.click(screen.getByRole("button", { name: "Stub: nothing blocks the pin" }));
    expect(screen.queryByText(MESSAGES.locationZoom)).toBeNull();
    expect(screen.queryByText("There's a problem")).toBeNull();
  });

  it.each(["bigMove", "jump", "zoom", "duplicate"])(
    "never adds a second inline error for a picker issue (%s): the picker shows it",
    async (issue) => {
      const user = userEvent.setup();
      pickerProps.resolution = { kind: "blocked", issue, name: "Station toilets" };
      renderEdit();
      await changeName(user, "Renamed");
      await user.click(saveButton());
      await screen.findByText("There's a problem");
      expect(document.getElementById("error-location")).toBeNull();
      expect(document.getElementById("field-location")).not.toHaveAttribute("aria-describedby");
      // The picker is told, so its line (or question) becomes the inline error.
      expect(pickerProps.last).toMatchObject({ blockedIssue: issue });
    },
  );

  it("says a big move once: in the error summary, not again under the map", async () => {
    const user = userEvent.setup();
    pickerProps.resolution = { kind: "blocked", issue: "bigMove" };
    renderEdit();
    await changeName(user, "Renamed");
    await user.click(saveButton());
    const link = await screen.findByRole("link", { name: MESSAGES.locationBigMove });
    // The picker's own line is the message in place.
    expect(screen.getAllByText(MESSAGES.locationBigMove)).toHaveLength(1);
    expect(document.getElementById("field-location")).not.toHaveAttribute("aria-describedby");
    await user.click(link);
    expect(pickerProps.fixIssue).toHaveBeenCalledWith("bigMove");
  });

  it("lists every problem at once: a blocked pin and a missing name", async () => {
    const user = userEvent.setup();
    pickerProps.resolution = { kind: "blocked", issue: "bigMove" };
    renderEdit();
    await user.clear(nameInput());
    await user.click(saveButton());
    const summary = await screen.findByText("There's a problem");
    const links = within(summary.closest('[role="alert"]') as HTMLElement).getAllByRole("link");
    expect(links.map((a) => a.textContent)).toEqual([
      MESSAGES.nameRequired,
      MESSAGES.locationBigMove,
    ]);
  });

  it("on 409 lists the conflicting fields and resubmits the user's change against the latest version", async () => {
    const user = userEvent.setup();
    const current = makeLoo({
      name: "Renamed by someone else",
      notes: "Open Sundays since June",
      updatedAt: NEWER_UPDATED_AT,
    });
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, { error: "conflict", current }))
      .mockResolvedValueOnce(
        jsonResponse(200, { ...current, notes: "Closed Sundays, key at café" }),
      );
    renderEdit();

    await user.clear(notesInput());
    await user.type(notesInput(), "Closed Sundays, key at café");
    await saveAndConfirm(user);

    const banner = await screen.findByText(
      "This toilet was changed by someone else while you were editing.",
    );
    // The review sheet closes so the conflict can be dealt with.
    expect(screen.queryByRole("dialog")).toBeNull();
    const alert = banner.closest('[role="alert"]') as HTMLElement;
    expect(alert).not.toBeNull();
    const listed = within(alert)
      .getAllByRole("listitem")
      .map((li) => li.textContent);
    expect(listed).toEqual(["Notes"]);
    expect(locationStub.href).toBe(START_HREF);

    await user.click(screen.getByRole("button", { name: "Load latest and keep my changes" }));

    expect(
      screen.queryByText("This toilet was changed by someone else while you were editing."),
    ).not.toBeInTheDocument();
    // The other person's name change is now the baseline; the user's notes are kept.
    expect(nameInput()).toHaveValue("Renamed by someone else");
    expect(notesInput()).toHaveValue("Closed Sundays, key at café");
    expect(saveButton()).toHaveTextContent("Save 1 change");

    await saveAndConfirm(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(request(0).body).toEqual({
      notes: "Closed Sundays, key at café",
      baseUpdatedAt: BASE_UPDATED_AT,
    });
    expect(request(1).body).toEqual({
      notes: "Closed Sundays, key at café",
      baseUpdatedAt: NEWER_UPDATED_AT,
    });
    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
  });

  it("on 409 with no overlapping fields says the user's changes are unaffected", async () => {
    const user = userEvent.setup();
    const current = makeLoo({ notes: "Changed elsewhere", updatedAt: NEWER_UPDATED_AT });
    fetchMock.mockResolvedValueOnce(jsonResponse(409, { error: "conflict", current }));
    renderEdit();

    await changeName(user, "Mine");
    await saveAndConfirm(user);

    expect(
      await screen.findByText(
        "None of the fields you changed were affected. Your changes will be kept.",
      ),
    ).toBeInTheDocument();
  });

  it("on 409 where only automatic changed elsewhere, lists nothing and resaves the user's change", async () => {
    const user = userEvent.setup();
    const current = makeLoo({ automatic: true, updatedAt: NEWER_UPDATED_AT });
    fetchMock
      .mockResolvedValueOnce(jsonResponse(409, { error: "conflict", current }))
      .mockResolvedValueOnce(jsonResponse(200, { ...current, name: "Mine" }));
    renderEdit();

    await changeName(user, "Mine");
    await saveAndConfirm(user);

    const notice = await screen.findByText(
      "None of the fields you changed were affected. Your changes will be kept.",
    );
    expect(within(notice.closest('[role="alert"]') as HTMLElement).queryByRole("list")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Load latest and keep my changes" }));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    await saveAndConfirm(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    // Still no automatic: the other person's `true` is left as they saved it.
    expect(request(1).body).toEqual({ name: "Mine", baseUpdatedAt: NEWER_UPDATED_AT });
    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
  });

  it("on 202 shows the queued screen and remembers the suggestion in localStorage", async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-17T09:00:00.000Z") });
    // A reason changes nothing for someone told a moderator checks it.
    fetchMock.mockResolvedValue(
      jsonResponse(202, { queued: true, id: "pending-42", reason: "queue_mode" }),
    );
    renderEdit(makeLoo(), false);

    expect(screen.getByText(MODERATOR_WILL_CHECK)).toBeInTheDocument();
    await changeName(user, "Queued name");
    await saveAndConfirm(user);

    expect(
      await screen.findByText("Thanks — a moderator will review your suggestion"),
    ).toBeInTheDocument();
    // Told beforehand a moderator checks it: no reason, whatever the server says.
    expect(
      screen.getByText(/awaiting review by a moderator/).closest(".notice")?.classList,
    ).toContain("notice--success");
    // Focus moves to the confirmation so screen readers announce it.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByText("Thanks — a moderator will review your suggestion").closest("[tabindex]"),
      ),
    );
    expect(screen.getByRole("link", { name: "View this toilet" })).toHaveAttribute(
      "href",
      `/loos/${LOO_ID}`,
    );
    expect(screen.getByRole("link", { name: "Back to map" })).toHaveAttribute("href", "/");
    // The prompt is about their next changes: this one is queued whatever they do now. It says
    // "usually" (a blocked account, queue mode, a big move or the daily cap queue one too).
    expect(SIGN_IN_NEXT_TIME).toBe(
      "Sign in and your next changes will usually go live straight away",
    );
    expect(screen.getByRole("link", { name: SIGN_IN_NEXT_TIME })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${LOO_ID}`)}`,
    );
    // Signed out: nothing of theirs is listed on a contributions page.
    expect(screen.queryByRole("link", { name: "your contributions" })).toBeNull();
    // Only the sign-in prompt talks about going live.
    expect(screen.getAllByText(/go live/)).toHaveLength(1);
    expect(locationStub.href).toBe(START_HREF);
    // Nothing is live yet, so the map cache is not touched.
    expect(applyLocalMutation).not.toHaveBeenCalled();

    expect(JSON.parse(localStorage.getItem(`toiletmap-pending:${LOO_ID}`) ?? "null")).toEqual({
      kind: "edit",
      pendingId: "pending-42",
      at: "2026-11-17T09:00:00.000Z",
      // Signed out: only a signed-out visitor sees it.
      account: null,
    });
    // The draft is done with.
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
    vi.useRealTimers();
  });

  it("does not offer sign-in on the queued screen to a signed-in user", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-43" }));
    renderEdit(makeLoo(), true);

    await changeName(user, "Queued name");
    await saveAndConfirm(user);

    expect(
      await screen.findByText("Thanks — a moderator will review your suggestion"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Sign in/ })).toBeNull();
    // Signed in: the change waits on their contributions page.
    const follow = screen.getByRole("link", { name: "your contributions" });
    expect(follow).toHaveAttribute("href", "/contributions");
    expect(follow.closest("p")).toHaveTextContent(/^You can follow this in your contributions\.$/);
  });

  it("says the user already suggested changes when a recent marker of theirs exists", () => {
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: "a1",
      }),
    );
    render(
      <LooForm
        mode="edit"
        initialData={makeLoo()}
        looId={LOO_ID}
        isAuthenticated
        pendingAccount="a1"
      />,
    );
    // Short: a title, then that the form is the live toilet and anything sent is separate.
    const title = screen.getByRole("heading", { level: 2, name: WAITING });
    const notice = title.closest(".notice") as HTMLElement;
    expect(notice.classList).toContain("notice--info");
    expect(notice.classList).not.toContain("notice--compact");
    expect(notice).toHaveTextContent(
      /^You have a change to this toilet waiting for review\s*This form shows the toilet as it is on the map now\. Anything you send is reviewed separately\.$/,
    );
  });

  it("does not say a save is reviewed when the user's saves go live", () => {
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: "a1",
      }),
    );
    render(
      <LooForm
        mode="edit"
        initialData={makeLoo()}
        looId={LOO_ID}
        isAuthenticated
        canWriteDirectly
        pendingAccount="a1"
      />,
    );
    const title = screen.getByRole("heading", { level: 2, name: WAITING });
    expect(title.closest(".notice")).toHaveTextContent(
      /^You have a change to this toilet waiting for review\s*This form shows the toilet as it is on the map now\.$/,
    );
    expect(screen.getByText(LIVE_STRAIGHT_AWAY)).toBeInTheDocument();
  });

  it("puts what needs acting on before what is only information", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: null,
      }),
    );
    renderEdit(makeLoo(), false);
    await user.clear(nameInput());
    await user.click(saveButton());
    const summary = (await screen.findByText("There's a problem")).closest(".notice") as Element;
    const waiting = screen.getByRole("heading", { name: WAITING });
    expect(
      summary.compareDocumentPosition(waiting) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // The focus target for problems is still the summary.
    await waitFor(() => expect(document.activeElement).toBe(summary.closest("[tabindex]")));
  });

  it("says on the queued screen that the earlier change is still waiting too", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: null,
      }),
    );
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-2" }));
    renderEdit(makeLoo(), false);
    await changeName(user, "Second try");
    await saveAndConfirm(user);
    expect(await screen.findByText(/awaiting review by a moderator/)).toHaveTextContent(
      EARLIER_CHANGE_WAITING,
    );
  });

  it("says nothing of an earlier change once the toilet has changed since it", () => {
    const sentAt = Date.now();
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date(sentAt).toISOString(),
        account: null,
      }),
    );
    renderEdit(makeLoo({ updatedAt: new Date(sentAt + 60_000).toISOString() }), false);
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(localStorage.getItem(pendingKey(LOO_ID))).toBeNull();
  });

  it("says nothing of an earlier change when there is none", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-1" }));
    renderEdit(makeLoo(), false);
    expect(screen.queryByText(WAITING)).toBeNull();
    await changeName(user, "First try");
    await saveAndConfirm(user);
    await screen.findByText(/awaiting review by a moderator/);
    expect(screen.queryByText(/earlier change/)).toBeNull();
  });

  it("never says a change is waiting on the add form", () => {
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: null,
      }),
    );
    render(<LooForm mode="add" initialData={null} isAuthenticated={false} looId={LOO_ID} />);
    expect(screen.queryByText(WAITING)).toBeNull();
  });

  it("doesn't show a signed-in visitor's waiting change to a signed-out visitor", () => {
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: "a1",
      }),
    );
    renderEdit(makeLoo(), false);
    expect(screen.queryByText(WAITING)).toBeNull();
  });

  it("doesn't show another account's suggestion, and remembers a new one as this account's", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: "a1",
      }),
    );
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-b2" }));
    render(
      <LooForm
        mode="edit"
        initialData={makeLoo()}
        looId={LOO_ID}
        isAuthenticated
        pendingAccount="b2"
      />,
    );
    expect(screen.queryByText(WAITING)).toBeNull();

    await changeName(user, "Queued name");
    await saveAndConfirm(user);
    await screen.findByText("Thanks — a moderator will review your suggestion");
    expect(JSON.parse(localStorage.getItem(pendingKey(LOO_ID)) ?? "null")).toMatchObject({
      pendingId: "pending-b2",
      account: "b2",
    });
  });

  it("ignores an expired suggestion marker", () => {
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: "2020-01-01T00:00:00.000Z",
        account: null,
      }),
    );
    renderEdit();
    expect(screen.queryByText(WAITING)).toBeNull();
    expect(localStorage.getItem(pendingKey(LOO_ID))).toBeNull();
  });

  it("shows a message and does not redirect when the server reports nothing changed", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, { queued: false, unchanged: true }));
    renderEdit(makeLoo(), false);

    await changeName(user, "Same as stored");
    await saveAndConfirm(user);

    expect(
      await screen.findByText(/No changes were needed — this toilet already has these details/),
    ).toBeInTheDocument();
    expect(locationStub.href).toBe(START_HREF);
    expect(locationStub.href).not.toContain("undefined");
  });

  it("on 401 offers sign-in that returns to this page, and keeps the changes", async () => {
    // The session cookie is still there but the API refuses the token. A session that has
    // ended since the page loaded never gets this far (see the "session ended" tests).
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(401, { message: "Unauthorized" }));
    renderEdit();

    await changeName(user, "Needs auth");
    await saveAndConfirm(user);

    const link = await screen.findByRole("link", { name: "Sign in again" });
    expect(link).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${LOO_ID}/edit`)}`,
    );
    expect(screen.getByText("Your sign-in has expired")).toBeInTheDocument();
    expect(screen.getByText(/your changes are kept/)).toBeInTheDocument();
    expect(locationStub.href).toBe(START_HREF);
    expect(nameInput()).toHaveValue("Needs auth");
    const draft = JSON.parse(sessionStorage.getItem(draftKey(LOO_ID)) ?? "null");
    expect(draft?.form?.name).toBe("Needs auth");
  });

  describe("session ended since the page loaded", () => {
    it("sends nothing, asks to sign in again and keeps the changes", async () => {
      const user = userEvent.setup();
      renderEdit();
      await changeName(user, "After expiry");
      // The session cookies expire with the access token while the visitor is editing.
      setSignedInCookie(false);
      await saveAndConfirm(user);

      expect(await screen.findByText("Your sign-in has expired")).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
        "href",
        `/auth/login?returnTo=${encodeURIComponent(`/loos/${LOO_ID}/edit`)}`,
      );
      expect(screen.queryByText(/moderator will review/)).toBeNull();
      expect(nameInput()).toHaveValue("After expiry");
      const draft = JSON.parse(sessionStorage.getItem(draftKey(LOO_ID)) ?? "null");
      expect(draft?.form?.name).toBe("After expiry");
      expect(locationStub.href).toBe(START_HREF);
    });

    it("sends nothing when the review sheet is skipped either", async () => {
      const user = userEvent.setup();
      renderEdit(makeLoo(), true, { skipReview: true });
      await changeName(user, "After expiry");
      setSignedInCookie(false);
      await user.click(saveButton());

      expect(await screen.findByText("Your sign-in has expired")).toBeInTheDocument();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("sends as before while the session lasts", async () => {
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Still signed in" })));
      renderEdit(makeLoo(), true, { canWriteDirectly: true });
      await changeName(user, "Still signed in");
      await saveAndConfirm(user);

      await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Your sign-in has expired")).toBeNull();
    });

    it("sends as before for a visitor who was anonymous at page load", async () => {
      const user = userEvent.setup();
      setSignedInCookie(false);
      fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-anon" }));
      renderEdit(makeLoo(), false);
      await changeName(user, "Anonymous");
      await saveAndConfirm(user);

      expect(
        await screen.findByText("Thanks — a moderator will review your suggestion"),
      ).toBeInTheDocument();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Your sign-in has expired")).toBeNull();
    });
  });

  it("replaces the form in history after a save, so Back cannot return to it", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Saved" })));
    renderEdit();
    await changeName(user, "Saved");
    await saveAndConfirm(user);

    await waitFor(() => expect(locationStub.replace).toHaveBeenCalledTimes(1));
    expect(locationStub.replace).toHaveBeenCalledWith(`/loos/${LOO_ID}?saved=1`);
  });

  it("on 503 read_only says editing is paused and keeps the changes", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(503, { error: "read_only", message: "Editing the Toilet Map is paused." }),
    );
    renderEdit();

    await changeName(user, "While paused");
    await saveAndConfirm(user);

    expect(await screen.findByRole("heading", { name: "Editing is paused" })).toBeInTheDocument();
    expect(screen.getByText(/Your changes are still here/)).toBeInTheDocument();
    expect(locationStub.href).toBe(START_HREF);
    expect(nameInput()).toHaveValue("While paused");
  });

  it("on 429 says the site's own rate-limit message, not the server's, and keeps the changes", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(429, { message: "Too many requests, slow down" }));
    renderEdit();

    await changeName(user, "Too fast");
    await saveAndConfirm(user);

    const notice = await screen.findByText(WRITE_MESSAGES.rateLimited);
    await waitFor(() => expect(notice.closest("[tabindex]")).toHaveFocus());
    expect(screen.queryByText(/slow down/)).toBeNull();
    expect(locationStub.href).toBe(START_HREF);
    expect(nameInput()).toHaveValue("Too fast");
  });

  it("blocks submit and links the error summary to the opening hours", async () => {
    const user = userEvent.setup();
    renderEdit();

    await user.click(screen.getByRole("button", { name: "Stub: clear Monday opening" }));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    await user.click(saveButton());

    const link = await screen.findByRole("link", {
      name: "Enter both opening and closing times for Monday.",
    });
    expect(link).toHaveAttribute("href", "#field-openingTimes");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    // The summary takes focus so screen readers announce it.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByText("There's a problem").closest("[tabindex]"),
      ),
    );
    // Its link goes to the invalid time, not the first control in the hours question.
    fireEvent.click(link);
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Monday opens" }));
  });

  it("maps server validation issues onto fields, with links that focus them", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(400, {
        message: "Invalid upsert request body",
        issues: { _errors: [], name: { _errors: ["Too long"] } },
      }),
    );
    renderEdit();

    await changeName(user, "A very long name");
    await saveAndConfirm(user);

    const link = await screen.findByRole("link", { name: "Name: Too long" });
    expect(link).toHaveAttribute("href", "#field-name");
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    expect(nameInput().getAttribute("aria-describedby")).toContain("error-name");
    await user.click(link);
    expect(document.activeElement).toBe(nameInput());
  });

  it("never sends active or removalReason, even for a removed toilet", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo()));
    renderEdit(makeLoo({ active: false, removalReason: "Demolished" }));

    await changeName(user, "Back again");
    await user.clear(notesInput());
    await user.type(notesInput(), "Reopened");
    await user.click(facility("Baby changing").getByLabelText("No"));
    await user.click(
      within(screen.getByTestId("opening-hours")).getByRole("radio", { name: "Don't know" }),
    );
    expect(saveButton()).toHaveTextContent("Save 4 changes");
    await user.click(saveButton());
    expect(reviewLines()).toEqual([
      "Name: High Street toilets → changes to Back again",
      "Baby changing: Yes → changes to No",
      "Opening hours: Every day 9am–5pm → changes to Opening hours not known",
      "Notes: Closed Sundays → changes to Reopened",
    ]);
    await user.click(confirmButton());

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { body } = request();
    expectNoForbiddenKeys(body);
    expect(body).toEqual({
      name: "Back again",
      notes: "Reopened",
      babyChange: false,
      openingTimes: null,
      baseUpdatedAt: BASE_UPDATED_AT,
    });
  });

  it("calls the same-origin /api proxy with cookies and no Authorization header", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo()));
    renderEdit();

    await changeName(user, "Proxy check");
    await saveAndConfirm(user);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const { url, init } = request();
    expect(url.startsWith("/api/")).toBe(true);
    expect(url).not.toMatch(/^https?:/);
    expect(init.credentials).toBe("same-origin");
    const headers = new Headers(init.headers);
    expect(headers.has("Authorization")).toBe(false);
    expect(headers.get("Content-Type")).toBe("application/json");
    expect(onTheWire(fetchMock.mock.calls[0])).toEqual({
      url: `/api/loos/${LOO_ID}`,
      method: "PUT",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: `{"name":"Proxy check","baseUpdatedAt":"${BASE_UPDATED_AT}"}`,
      signal: false,
      otherOptions: [],
    });
  });
});

describe("LooForm: a pending move", () => {
  it("counts as a change and arms the unsaved-changes warning and the draft", async () => {
    const user = userEvent.setup();
    renderEdit();
    expect(saveButton()).toHaveTextContent("No changes to save");
    const fire = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(fire()).toBe(false);

    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    expect(saveButton()).toBeEnabled();
    expect(fire()).toBe(true);
    const draft = JSON.parse(sessionStorage.getItem(draftKey(LOO_ID)) ?? "null");
    expect(draft?.form.location).toEqual(NUDGED);

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    const dialog = screen.getByRole("alertdialog", { name: "Discard your changes?" });
    expect(within(dialog).getByText("You've made 1 change that haven't been saved.")).toBeVisible();
  });

  it("a big move counts and warns, but is never put in the draft unconfirmed", async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.click(screen.getByRole("button", { name: "Stub: big move pending" }));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
  });

  it("isn't put in the draft before its duplicate check is done", async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin, not yet checked" }));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    // A restored location isn't checked again, so an unchecked spot never reaches the draft.
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    expect(JSON.parse(sessionStorage.getItem(draftKey(LOO_ID)) ?? "null")?.form.location).toEqual(
      NUDGED,
    );
  });

  it("anonymous: Save keeps it, and the review sheet lists the move", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-1" }));
    renderEdit(makeLoo(), false);
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    await user.click(saveButton());

    expect(await screen.findByRole("dialog", { name: "Check your changes" })).toBeVisible();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(reviewLines()).toEqual(["Location: Moved 22 m north"]);
    await user.click(confirmButton());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({ location: NUDGED, baseUpdatedAt: BASE_UPDATED_AT });
  });
});

describe("LooForm: the review sheet is the one confirmation for a move", () => {
  const renderTrusted = () => renderEdit(makeLoo(), true, { canWriteDirectly: true });

  it("a move kept automatically goes straight to the review sheet, which lists it", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ location: NUDGED })));
    renderTrusted();
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    await user.click(screen.getByRole("button", { name: "Stub: move on" }));
    expect(saveButton()).toHaveTextContent("Save 1 change");
    await user.click(saveButton());

    // No "Save the new location?" dialog first.
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(await screen.findByRole("dialog", { name: "Check your changes" })).toBeVisible();
    expect(reviewLines()).toEqual(["Location: Moved 22 m north"]);
    // A small move goes live like any other change.
    expect(
      within(reviewSheet()).getByText("Your change will go live straight away."),
    ).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();

    await user.click(confirmButton());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({ location: NUDGED, baseUpdatedAt: BASE_UPDATED_AT });
  });

  it("a move and one other change reach the sheet with one Save press", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Renamed", location: NUDGED })));
    renderTrusted();
    await changeName(user, "Renamed");
    // Still pending in the picker: Save keeps it (asking the picker to settle for Save).
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    expect(saveButton()).toHaveTextContent("Save 2 changes");
    await user.click(saveButton());
    expect(pickerProps.resolveOptions).toEqual({ save: true });

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByText("There's a problem")).toBeNull();
    expect(await screen.findByRole("dialog", { name: "Check your changes" })).toBeVisible();
    expect(reviewLines()).toEqual([
      "Name: High Street toilets → changes to Renamed",
      "Location: Moved 22 m north",
    ]);
    await user.click(confirmButton());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toEqual({
      name: "Renamed",
      location: NUDGED,
      baseUpdatedAt: BASE_UPDATED_AT,
    });
  });

  it("'Back to editing' keeps the move, which Reset to original location (in the picker) undoes", async () => {
    const user = userEvent.setup();
    renderTrusted();
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    await user.click(saveButton());
    await user.click(await screen.findByRole("button", { name: "Back to editing" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("picker-location")).toHaveTextContent(`${NUDGED.lat},${NUDGED.lng}`);
  });

  it("a signed-in user's move over 50 m: the sheet says a moderator checks it", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-move" }));
    renderTrusted();
    await changeName(user, "Renamed");
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    await user.click(saveButton());

    const sheet = await screen.findByRole("dialog", { name: "Check your changes" });
    expect(reviewLines()).toContainEqual(expect.stringMatching(/^Location: Moved \d+(\.\d)? km/));
    expect(within(sheet).queryByText("Your change will go live straight away.")).toBeNull();
    // The name change waits too: the server queues the whole edit with the move.
    expect(
      within(sheet).getByText(
        "A moderator will check your changes, including the new location, before they appear on the map.",
      ),
    ).toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Send for review" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Confirm and save" })).toBeNull();
  });

  it("a move over 50 m by someone whose big moves go live: the sheet, button and save line say so", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Renamed" })));
    renderEdit(makeLoo(), true, { canWriteDirectly: true, largeMovesDirect: true });
    await changeName(user, "Renamed");
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    // The save line still says it goes live, and is the Save button's description.
    expect(screen.getAllByText(LIVE_STRAIGHT_AWAY)).toHaveLength(1);
    expect(saveButton()).toHaveAccessibleDescription(LIVE_STRAIGHT_AWAY);
    await user.click(saveButton());

    const sheet = await screen.findByRole("dialog", { name: "Check your changes" });
    expect(reviewLines()).toContainEqual(expect.stringMatching(/^Location: Moved \d+(\.\d)? km/));
    expect(within(sheet).getByText(LIVE_STRAIGHT_AWAY)).toBeInTheDocument();
    expect(within(sheet).queryByText(/moderator/)).toBeNull();
    expect(within(sheet).getByRole("button", { name: "Confirm and save" })).toBeInTheDocument();
    expect(within(sheet).queryByRole("button", { name: "Send for review" })).toBeNull();
  });

  it("a big move goes live but the server queues it anyway: the result says why", async () => {
    // Told it would go live (an answer from before something changed): the queued screen
    // gives the server's reason rather than pretend it was expected.
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(202, { queued: true, id: "pending-move", reason: "large_move" }),
    );
    renderEdit(makeLoo(), true, { canWriteDirectly: true, largeMovesDirect: true });
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    await saveAndConfirm(user);
    expect(await screen.findByText(/^Because the toilet moved more than 50 m/)).toBeInTheDocument();
  });

  it("a signed-in user's queued move over 50 m: the result says what they were told", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(202, { queued: true, id: "pending-move", reason: "large_move" }),
    );
    renderTrusted();
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    await saveAndConfirm(user);
    expect(
      (await screen.findByText(/awaiting review by a moderator/)).closest(".notice")?.classList,
    ).toContain("notice--success");
    expect(screen.queryByText(/Because the toilet moved/)).toBeNull();
  });

  it("isn't different for anonymous users: the review sheet lists the move", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), false);
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    await user.click(screen.getByRole("button", { name: "Stub: move on" }));
    await user.click(saveButton());
    expect(await screen.findByRole("dialog", { name: "Check your changes" })).toBeVisible();
    expect(reviewLines()).toEqual(["Location: Moved 22 m north"]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("doesn't keep a 'never confirmed' flag in the draft any more", async () => {
    const user = userEvent.setup();
    renderTrusted();
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    await user.click(screen.getByRole("button", { name: "Stub: move on" }));
    const stored = JSON.parse(sessionStorage.getItem(draftKey(LOO_ID)) ?? "null");
    expect(stored).toMatchObject({ form: { location: NUDGED } });
    expect(stored).not.toHaveProperty("locationUnconfirmed");
  });
});

describe("LooForm layout", () => {
  it("asks the seven questions in order, as labelled regions", () => {
    renderEdit();
    const titles = screen
      .getAllByRole("region")
      .map((region) => region.getAttribute("aria-labelledby"))
      .map((id) => document.getElementById(id ?? "")?.textContent?.replace(/^\d+/, ""));
    expect(titles).toEqual([
      "What's it called?",
      "Where is it?",
      "Who can use it?",
      "Accessibility and facilities",
      "Payment",
      "When is it open?",
      "Anything else people should know?",
    ]);
    expect(
      screen.getByTestId("opening-hours").contains(document.getElementById("field-openingTimes")),
    ).toBe(true);
  });

  it("asks Gender neutral and Children's toilet with the facilities, not with who can use it", () => {
    renderEdit();
    const questions = (name: string) =>
      within(screen.getByRole("region", { name }))
        .getAllByRole("group")
        .map((group) => group.querySelector("legend")?.textContent);
    expect(questions("Who can use it?")).toEqual(["Women", "Men"]);
    expect(questions("Accessibility and facilities")).toEqual([
      "Is there a wheelchair-accessible toilet?",
      "Does it need a RADAR key?",
      "Baby changing",
      "Children's toilet",
      "Gender neutral",
      "Urinal only",
    ]);
    // Automatic is stored but not asked anywhere.
    expect(screen.queryByText(/automatic/i)).toBeNull();
    expect(
      within(screen.getByRole("region", { name: "Payment" })).getByRole("group", {
        name: "Is it free to use?",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "For example: how to find it, if it's part of a community toilet scheme, if there's a Changing Places toilet, or if it's closed for repairs.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/customers only/)).toBeNull();
  });

  it("asks for payment details only when the toilet isn't free", async () => {
    const user = userEvent.setup();
    renderEdit();
    const question = "How much does it cost, and how can people pay?";
    expect(screen.queryByLabelText(question)).toBeNull();
    await user.click(facility("Is it free to use?").getByLabelText("No"));
    expect(screen.getByLabelText(question)).toHaveAttribute("id", "field-paymentDetails");
  });
});

describe("LooForm deep links", () => {
  it.each([
    ["hours", "opening-hours"],
    ["notes", null],
  ])("focuses the #%s question on load", async (hash, testId) => {
    Object.assign(locationStub, { hash: `#${hash}` });
    renderEdit();
    const section = document.getElementById(hash);
    expect(section?.tagName).toBe("SECTION");
    await waitFor(() => {
      const active = document.activeElement as HTMLElement;
      if (testId) expect(screen.getByTestId(testId).contains(active)).toBe(true);
      else expect(active).toBe(notesInput());
    });
  });

  it("focuses the location question for #location", async () => {
    Object.assign(locationStub, { hash: "#location" });
    renderEdit();
    await waitFor(() =>
      expect(document.getElementById("field-location")?.contains(document.activeElement)).toBe(
        true,
      ),
    );
  });

  it("ignores unknown hashes", async () => {
    Object.assign(locationStub, { hash: "#constructor" });
    renderEdit();
    // A known hash is focused on a 0 ms timer from the mount effect: let one run first.
    await nextTask();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("LooForm review sheet", () => {
  it("goes back to editing without saving, keeping the changes", async () => {
    const user = userEvent.setup();
    renderEdit();

    await changeName(user, "Renamed");
    await user.click(saveButton());
    // Save first lets the picker settle, so the sheet (and its focus) follow a moment later.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(reviewSheet()).getByRole("heading", { name: "Check your changes" }),
      ),
    );
    await user.click(screen.getByRole("button", { name: "Back to editing" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(nameInput()).toHaveValue("Renamed");
    expect(fetchMock).not.toHaveBeenCalled();
    // Focus returns to where it was.
    expect(document.activeElement).toBe(saveButton());
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");
    await user.click(saveButton());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("describes yes/no answers and opening hours in plain language", async () => {
    const user = userEvent.setup();
    renderEdit();

    await user.click(facility("Women").getByLabelText("Don't know"));
    await user.click(facility("Is there a wheelchair-accessible toilet?").getByLabelText("No"));
    await user.click(screen.getByRole("button", { name: "Stub: open 24/7" }));
    await user.click(saveButton());

    expect(reviewLines()).toEqual([
      "Women: Yes → changes to Don't know",
      "Wheelchair accessible: Yes → changes to No",
      "Opening hours: Every day 9am–5pm → changes to Open 24 hours, every day",
    ]);
    expect(within(reviewSheet()).getByText("You're changing 3 things:")).toBeInTheDocument();
  });

  it("tells anonymous users a moderator will check, and is shown even if skipReview is set", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), false, { skipReview: true });
    await changeName(user, "Renamed");
    await user.click(saveButton());
    expect(
      within(reviewSheet()).getByText(
        "A moderator will check your change before it appears on the map.",
      ),
    ).toBeInTheDocument();
  });

  it("tells a signed-in user whose session has expired a moderator will check, too", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: false });
    expect(screen.getByText(MODERATOR_WILL_CHECK)).toBeInTheDocument();
    await changeName(user, "Renamed");
    await user.click(saveButton());
    expect(
      within(reviewSheet()).getByText(
        "A moderator will check your change before it appears on the map.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/go live/)).toBeNull();
  });

  it("tells a signed-in user in queue mode that moderators are checking every change", async () => {
    const user = userEvent.setup();
    const QUEUE_MODE =
      "Moderators are checking every change at the moment, so your change will appear on the map if a moderator approves it.";
    fetchMock.mockResolvedValue(
      jsonResponse(202, { queued: true, id: "pending-q", reason: "queue_mode" }),
    );
    renderEdit(makeLoo(), true, { canWriteDirectly: false, queueMode: true });
    expect(screen.getByText(QUEUE_MODE)).toBeInTheDocument();
    expect(screen.queryByText(MODERATOR_WILL_CHECK)).toBeNull();
    await changeName(user, "Renamed");
    await user.click(saveButton());
    // The sheet says the same, and sends for review.
    expect(within(reviewSheet()).getByText(QUEUE_MODE)).toBeInTheDocument();
    expect(within(reviewSheet()).getByRole("button", { name: "Send for review" })).toBeVisible();
    expect(screen.queryByText(/go live/)).toBeNull();
    await user.click(confirmButton());
    // Told beforehand: the result says what it always has, with no explanation again.
    expect(
      (await screen.findByText(/awaiting review by a moderator/)).closest(".notice")?.classList,
    ).toContain("notice--success");
  });

  it("says the queue-mode sentence on the add form too", () => {
    render(<LooForm mode="add" initialData={null} isAuthenticated queueMode />);
    expect(
      screen.getByText(
        "Moderators are checking every change at the moment, so the new toilet will appear on the map if a moderator approves it.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(ADD_MODERATOR_WILL_CHECK)).toBeNull();
  });

  it("tells a signed-in user their change goes live straight away", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    await changeName(user, "Renamed");
    expect(screen.getByText(LIVE_STRAIGHT_AWAY)).toBeInTheDocument();
    await user.click(saveButton());
    expect(
      within(reviewSheet()).getByText("Your change will go live straight away."),
    ).toBeInTheDocument();
    expect(screen.queryByText(/moderator/)).toBeNull();
  });

  it.each([
    [
      "large_move",
      "Because the toilet moved more than 50 m, your change will appear on the map if a moderator approves it.",
    ],
    [
      "daily_cap",
      "You've removed, restored or moved a lot of toilets recently, so your change will appear on the map if a moderator approves it.",
    ],
    [
      "queue_mode",
      "Moderators are checking every change at the moment, so your change will appear on the map if a moderator approves it.",
    ],
    // No reason: an account the server couldn't confirm (or won't say more about).
    [
      undefined,
      "We couldn't confirm your account just now, so your change will appear on the map if a moderator approves it.",
    ],
  ])(
    "says why when the server queues (%s) a save it was expected to apply",
    async (reason, why) => {
      // An ended session is not sent at all: see the "session ended" tests.
      const user = userEvent.setup();
      fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-1", reason }));
      renderEdit(makeLoo(), true, { canWriteDirectly: true });
      await changeName(user, "Renamed");
      expect(screen.getByText(LIVE_STRAIGHT_AWAY)).toBeInTheDocument();
      await saveAndConfirm(user);

      expect(
        await screen.findByText("Thanks — a moderator will review your suggestion"),
      ).toBeInTheDocument();
      // In place of the usual line, and not as a success: it isn't what they were told.
      expect(screen.getByText(why).closest(".notice")?.classList).toContain("notice--info");
      expect(screen.queryByText(/awaiting review/)).toBeNull();
      expect(screen.queryByText(/go live/)).toBeNull();
      // Already signed in: no sign-in prompt.
      expect(screen.queryByRole("link", { name: /Sign in/ })).toBeNull();
      expect(locationStub.href).toBe(START_HREF);
      expect(applyLocalMutation).not.toHaveBeenCalled();
    },
  );

  it("can be skipped for signed-in users", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Renamed" })));
    renderEdit(makeLoo(), true, { skipReview: true });
    await changeName(user, "Renamed");
    await user.click(saveButton());
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
  });

  it("lists the answered questions for a new toilet", async () => {
    const user = userEvent.setup();
    renderAdd();
    await user.type(nameInput(), "Brand new toilet");
    await user.click(screen.getByRole("button", { name: "Stub: place pin" }));
    await user.click(facility("Is there a wheelchair-accessible toilet?").getByLabelText("Yes"));
    await user.click(saveButton());

    expect(
      within(reviewSheet()).getByRole("heading", { name: "Check the new toilet" }),
    ).toBeVisible();
    expect(reviewLines()).toEqual([
      // No location line: the pin is where the toilet is, with nothing more to say.
      "Name: Brand new toilet",
      "Wheelchair accessible: Yes",
    ]);
  });
});

/** The sticky bar with Cancel and Save. */
const actionBar = () => saveButton().closest("[data-action-bar]") as HTMLElement;
/** The "goes live / a moderator will check" line beside the Save button. */
const saveNotice = () => {
  const text = screen.getByText(
    /^(Your change will go live|A moderator will check|The toilet will go on the map)/,
  );
  return text.closest("p") as HTMLElement;
};

describe("LooForm save notice", () => {
  it("tells a signed-in user once, as plain text by the Save button, that their change goes live", () => {
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    expect(screen.getAllByText(LIVE_STRAIGHT_AWAY)).toHaveLength(1);
    expect(screen.queryByText(MODERATOR_WILL_CHECK)).toBeNull();
    const line = saveNotice();
    // Not a banner: plain text after the questions, just before the bar that holds Save.
    expect(line.closest(".notice")).toBeNull();
    expect(
      nameInput().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      line.compareDocumentPosition(actionBar()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(actionBar()).not.toContainElement(line);
    expect(within(line).queryByRole("link")).toBeNull();
    // It is the Save button's description, with the hint for why Save is disabled.
    expect(saveButton().getAttribute("aria-describedby")?.split(" ")).toEqual([
      line.id,
      "save-hint",
    ]);
    expect(saveButton()).toHaveAccessibleDescription(`${LIVE_STRAIGHT_AWAY} ${NO_CHANGES_HINT}`);
  });

  it("tells a signed-in user whose session has expired a moderator will check, without a sign-in link", () => {
    renderEdit(makeLoo(), true, { canWriteDirectly: false });
    expect(screen.getAllByText(MODERATOR_WILL_CHECK)).toHaveLength(1);
    expect(screen.queryByText(LIVE_STRAIGHT_AWAY)).toBeNull();
    expect(within(saveNotice()).queryByRole("link")).toBeNull();
  });

  it("tells anonymous users their change will be reviewed, with a sign-in link back here", () => {
    locationStub.pathname = "/loos/add";
    locationStub.search = "?lat=51.5&lng=-0.1&zoom=17";
    renderAdd(false);
    // A new toilet, not "your change".
    expect(screen.getAllByText(ADD_MODERATOR_WILL_CHECK)).toHaveLength(1);
    expect(screen.queryByText(MODERATOR_WILL_CHECK)).toBeNull();
    const line = saveNotice();
    expect(line.closest(".notice")).toBeNull();
    // Signing in usually makes a save go live (never promised: queue mode, a blocked account, a
    // big move or the daily cap still queue one), said in the add form's words.
    expect(SIGN_IN_TO_ADD_LIVE).toBe(
      "Sign in and the toilets you add will usually go on the map straight away",
    );
    expect(line).toHaveTextContent(`${ADD_MODERATOR_WILL_CHECK} ${SIGN_IN_TO_ADD_LIVE}.`);
    expect(within(line).getByRole("link", { name: SIGN_IN_TO_ADD_LIVE })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent("/loos/add?lat=51.5&lng=-0.1&zoom=17")}`,
    );
    expect(screen.getAllByRole("link", { name: /^Sign in/ })).toHaveLength(1);
    // (jsdom's description puts a space after the link, before the full stop.)
    expect(saveButton().getAttribute("aria-describedby")).toBe(line.id);
    expect(saveButton()).toHaveAccessibleDescription(
      new RegExp(`^${ADD_MODERATOR_WILL_CHECK} ${SIGN_IN_TO_ADD_LIVE} ?\\.$`),
    );
  });

  it("tells anonymous editors that signing in usually makes a change go live", () => {
    renderEdit(makeLoo(), false);
    expect(SIGN_IN_TO_GO_LIVE).toBe("Sign in and your changes will usually go live straight away");
    const line = saveNotice();
    expect(line).toHaveTextContent(`${MODERATOR_WILL_CHECK} ${SIGN_IN_TO_GO_LIVE}.`);
    expect(within(line).getByRole("link", { name: SIGN_IN_TO_GO_LIVE })).toBeInTheDocument();
  });

  it("is not said again while the review sheet says it", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    await changeName(user, "Renamed");
    await user.click(saveButton());
    expect(within(reviewSheet()).getByText(LIVE_STRAIGHT_AWAY)).toBeInTheDocument();
    expect(screen.getAllByText(LIVE_STRAIGHT_AWAY)).toHaveLength(1);
    expect(saveButton()).not.toHaveAttribute("aria-describedby");
  });

  it("keeps the notices at the top of the form one size: none is compact", async () => {
    const user = userEvent.setup();
    localStorage.setItem(
      pendingKey(LOO_ID),
      JSON.stringify({
        kind: "edit",
        pendingId: "p1",
        at: new Date().toISOString(),
        account: null,
      }),
    );
    renderEdit(makeLoo(), false);
    await user.clear(nameInput());
    await user.click(saveButton());
    const summary = (await screen.findByText("There's a problem")).closest(".notice");
    const waiting = screen.getByRole("heading", { name: WAITING }).closest(".notice");
    // The banners above the questions (error summary, alerts, draft conflict, waiting change,
    // restored draft), not the location picker's own notices inside its question card.
    const firstQuestion = nameInput().closest("section") as HTMLElement;
    const top = Array.from(document.querySelectorAll(".notice")).filter(
      (el) => el.compareDocumentPosition(firstQuestion) & Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(top).toEqual(expect.arrayContaining([summary, waiting]));
    for (const notice of top) expect(notice.classList).not.toContain("notice--compact");
  });

  it("tells a signed-in user adding a toilet it goes on the map straight away", () => {
    render(<LooForm mode="add" initialData={null} isAuthenticated canWriteDirectly />);
    expect(screen.getAllByText(ADDED_STRAIGHT_AWAY)).toHaveLength(1);
    expect(screen.queryByText(LIVE_STRAIGHT_AWAY)).toBeNull();
  });

  it("stays put as the form changes", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    await changeName(user, "Renamed");
    expect(screen.getAllByText(LIVE_STRAIGHT_AWAY)).toHaveLength(1);
  });

  it("says nothing once a big move is kept: the line under the map says a moderator checks it", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    expect(screen.queryByText(LIVE_STRAIGHT_AWAY)).toBeNull();
    expect(screen.queryByText(MODERATOR_WILL_CHECK)).toBeNull();
    expect(saveButton()).not.toHaveAttribute("aria-describedby");
  });

  it("still says a big move goes live when the user's big moves do", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: true, largeMovesDirect: true });
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    expect(screen.getAllByText(LIVE_STRAIGHT_AWAY)).toHaveLength(1);
  });

  it.each([
    ["signed out", false],
    ["signed in, changes checked", true],
  ] as const)(
    "never promises a big move goes live when nothing else does (%s)",
    async (_, isAuthenticated) => {
      // The flag only matters for someone whose changes go live at all.
      const user = userEvent.setup();
      renderEdit(makeLoo(), isAuthenticated, { canWriteDirectly: false, largeMovesDirect: true });
      await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
      expect(screen.getAllByText(MODERATOR_WILL_CHECK)).toHaveLength(1);
      expect(screen.queryByText(LIVE_STRAIGHT_AWAY)).toBeNull();
    },
  );
});

describe("LooForm sticky action bar", () => {
  it("is one row: a Cancel link and the Save button, with no status line", () => {
    renderEdit(makeLoo(), false);
    const bar = actionBar();
    const inner = bar.firstElementChild as HTMLElement;
    const visible = Array.from(inner.children).filter((el) => el.id !== "save-hint");
    expect(visible).toEqual([screen.getByRole("link", { name: "Cancel" }), saveButton()]);
    expect(within(bar).queryByText(MODERATOR_WILL_CHECK)).toBeNull();
    expect(within(bar).queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(within(bar).queryByRole("paragraph")).toBeNull();
  });

  it("counts changes and disables saving when there are none", async () => {
    const user = userEvent.setup();
    renderEdit(makeLoo(), true, { canWriteDirectly: true });
    expect(saveButton()).toBeDisabled();
    expect(saveButton()).toHaveAccessibleName("No changes to save");
    // The hint is the disabled button's description (after what Save does), not a line of its own.
    expect(saveButton()).toHaveAccessibleDescription(`${LIVE_STRAIGHT_AWAY} ${NO_CHANGES_HINT}`);

    await changeName(user, "Renamed");
    await user.click(facility("Men").getByLabelText("No"));
    expect(saveButton()).toHaveTextContent("Save 2 changes");
    expect(saveButton()).toBeEnabled();
    expect(saveButton()).toHaveAccessibleDescription(LIVE_STRAIGHT_AWAY);
    expect(screen.queryByText(NO_CHANGES_HINT)).toBeNull();

    await changeName(user, "High Street toilets");
    expect(saveButton()).toHaveTextContent("Save 1 change");
  });

  it("offers Add toilet once something has been entered", async () => {
    const user = userEvent.setup();
    renderAdd();
    expect(saveButton()).toHaveTextContent("Add toilet");
    expect(saveButton()).toBeDisabled();
    // No "change any answer" hint on the add form: only what Save will do.
    expect(saveButton()).toHaveAccessibleDescription(ADD_MODERATOR_WILL_CHECK);
    await user.type(nameInput(), "X");
    expect(saveButton()).toBeEnabled();
  });
});

describe("LooForm action bar and the on-screen keyboard", () => {
  /** A touch screen (or not) whose visual viewport the test can shrink, like a keyboard does. */
  const stubDevice = (coarse: boolean) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)" ? coarse : false,
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    const viewport = new EventTarget() as EventTarget & { height: number; scale: number };
    viewport.height = window.innerHeight;
    viewport.scale = 1;
    vi.stubGlobal("visualViewport", viewport);
    return (height: number) => {
      viewport.height = height;
      viewport.dispatchEvent(new Event("resize"));
    };
  };
  const keyboardUp = () => Math.round(window.innerHeight * 0.55);

  it("slides away while typing on a touch screen, and comes back when the keyboard goes", () => {
    const resize = stubDevice(true);
    renderEdit();
    expect(actionBar()).not.toHaveAttribute("data-hidden");

    act(() => nameInput().focus());
    act(() => resize(keyboardUp()));
    expect(actionBar()).toHaveAttribute("data-hidden", "true");
    // Still in the page (CSS hides it, not aria-hidden or inert), so Enter still submits.
    expect(saveButton()).toBeInTheDocument();
    expect(actionBar()).not.toHaveAttribute("aria-hidden");
    expect(actionBar()).not.toHaveAttribute("inert");

    act(() => resize(window.innerHeight));
    expect(actionBar()).not.toHaveAttribute("data-hidden");

    act(() => notesInput().focus());
    act(() => resize(keyboardUp()));
    expect(actionBar()).toHaveAttribute("data-hidden", "true");
    act(() => notesInput().blur());
    expect(actionBar()).not.toHaveAttribute("data-hidden");
  });

  it("comes back as soon as focus moves into the bar", () => {
    const resize = stubDevice(true);
    renderEdit();
    act(() => nameInput().focus());
    act(() => resize(keyboardUp()));
    expect(actionBar()).toHaveAttribute("data-hidden", "true");
    act(() => screen.getByRole("link", { name: "Cancel" }).focus());
    expect(actionBar()).not.toHaveAttribute("data-hidden");
  });

  it("is never hidden with a mouse or trackpad", async () => {
    const resize = stubDevice(false);
    const user = userEvent.setup();
    renderEdit();
    await user.click(nameInput());
    act(() => resize(keyboardUp()));
    await user.type(nameInput(), " more");
    expect(actionBar()).not.toHaveAttribute("data-hidden");
  });

  it("is not hidden for checkboxes and radios, only text fields", () => {
    const resize = stubDevice(true);
    renderEdit();
    act(() => facility("Men").getByLabelText("No").focus());
    act(() => resize(keyboardUp()));
    expect(actionBar()).not.toHaveAttribute("data-hidden");
  });

  it("Enter in a text field still submits while the bar is hidden", async () => {
    const resize = stubDevice(true);
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");
    act(() => resize(keyboardUp()));
    expect(actionBar()).toHaveAttribute("data-hidden", "true");
    expect(document.activeElement).toBe(nameInput());
    await user.keyboard("{Enter}");
    expect(reviewSheet()).toBeVisible();
  });
});

describe("LooForm: report a problem from the edit form", () => {
  const reportLink = () => screen.getByRole("link", { name: "Report a problem" });

  it("links an active toilet's edit form to its report page, below the last question", () => {
    renderEdit();
    const link = reportLink();
    expect(link).toHaveAttribute("href", `/loos/${LOO_ID}/remove`);
    expect(link.closest("p")).toHaveTextContent(
      "Has it closed, or is it a duplicate? Report a problem",
    );
    // After the notes question, before the sticky Save bar.
    const notes = notesInput();
    const bar = document.querySelector("[data-action-bar]") as HTMLElement;
    expect(notes.compareDocumentPosition(link) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(link.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("link", { name: "Restore it" })).toBeNull();
  });

  it("offers Restore it instead for a toilet that is already removed", () => {
    renderEdit(makeLoo({ active: false, removalReason: "Demolished" }));
    const link = screen.getByRole("link", { name: "Restore it" });
    expect(link).toHaveAttribute("href", `/loos/${LOO_ID}?restore=1`);
    expect(link.closest("p")).toHaveTextContent("This toilet is marked as removed. Restore it");
    expect(screen.queryByRole("link", { name: "Report a problem" })).toBeNull();
  });

  it("shows the same link to someone who isn't signed in", () => {
    renderEdit(makeLoo(), false);
    expect(reportLink()).toHaveAttribute("href", `/loos/${LOO_ID}/remove`);
  });

  it("is never on the add form", () => {
    renderAdd();
    expect(screen.queryByRole("link", { name: "Report a problem" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Restore it" })).toBeNull();
    expect(screen.queryByText(/Has it closed/)).toBeNull();
  });

  it("goes straight there while nothing has changed", async () => {
    const user = userEvent.setup();
    renderEdit();
    await user.click(reportLink());
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(locationStub.href).toBe(`/loos/${LOO_ID}/remove`);
  });

  it("asks once about unsaved changes, like the form's other links", async () => {
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");

    await user.click(reportLink());
    const dialog = screen.getByRole("alertdialog", { name: "Discard your changes?" });
    expect(locationStub.href).toBe(START_HREF);
    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(nameInput()).toHaveValue("Renamed");
    expect(sessionStorage.getItem(draftKey(LOO_ID))).not.toBeNull();
    expect(locationStub.href).toBe(START_HREF);

    await user.click(reportLink());
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(locationStub.href).toBe(`/loos/${LOO_ID}/remove`);
    // Leaving through the dialog doesn't also raise the browser's own prompt.
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it("leaves a new-tab click to the browser", async () => {
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    reportLink().dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(nameInput()).toHaveValue("Renamed");
  });
});

describe("LooForm unsaved changes", () => {
  it("Cancel is a plain link back to the toilet while nothing has changed", async () => {
    const user = userEvent.setup();
    renderEdit();
    const cancel = screen.getByRole("link", { name: "Cancel" });
    expect(cancel).toHaveAttribute("href", `/loos/${LOO_ID}`);
    const click = new MouseEvent("click", { bubbles: true, cancelable: true });
    cancel.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await user.tab();
  });

  it("Cancel with changes asks before discarding them", async () => {
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");
    expect(sessionStorage.getItem(draftKey(LOO_ID))).not.toBeNull();

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    const dialog = screen.getByRole("alertdialog", { name: "Discard your changes?" });
    expect(within(dialog).getByText("You've made 1 change that haven't been saved.")).toBeVisible();
    expect(document.activeElement).toBe(
      within(dialog).getByRole("button", { name: "Keep editing" }),
    );
    expect(locationStub.href).toBe(START_HREF);

    await user.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(nameInput()).toHaveValue("Renamed");

    await user.click(screen.getByRole("link", { name: "Cancel" }));
    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    expect(locationStub.href).toBe(`/loos/${LOO_ID}`);
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
  });

  it("Cancel leaves a new-tab click to the browser, even with changes", async () => {
    const user = userEvent.setup();
    renderEdit();
    await changeName(user, "Renamed");
    const click = new MouseEvent("click", { bubbles: true, cancelable: true, metaKey: true });
    screen.getByRole("link", { name: "Cancel" }).dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(nameInput()).toHaveValue("Renamed");
  });

  it("warns on beforeunload only while there are unsaved changes", async () => {
    const user = userEvent.setup();
    const addSpy = vi.spyOn(window, "addEventListener");
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "Renamed" })));
    renderEdit();

    const fire = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };

    expect(addSpy.mock.calls.some(([type]) => String(type) === "beforeunload")).toBe(false);
    expect(fire()).toBe(false);

    await changeName(user, "Renamed");
    expect(addSpy.mock.calls.some(([type]) => String(type) === "beforeunload")).toBe(true);
    expect(fire()).toBe(true);

    // A successful save navigates away without a prompt.
    await saveAndConfirm(user);
    await waitFor(() => expect(locationStub.href).toBe(`/loos/${LOO_ID}?saved=1`));
    expect(fire()).toBe(false);
    addSpy.mockRestore();
  });
});

describe("LooForm drafts", () => {
  it("autosaves to sessionStorage and restores on the next load, with a Discard option", async () => {
    const user = userEvent.setup();
    const first = renderEdit();
    await changeName(user, "Draft name");
    await user.click(facility("Children's toilet").getByLabelText("Yes"));
    first.unmount();

    const stored = JSON.parse(sessionStorage.getItem(`loo-draft:${LOO_ID}`) ?? "null");
    expect(stored.form).toMatchObject({ name: "Draft name", children: "true" });

    renderEdit();
    expect(screen.getByText(/Restored your unsaved changes/)).toBeInTheDocument();
    expect(nameInput()).toHaveValue("Draft name");
    expect(saveButton()).toHaveTextContent("Save 2 changes");

    await user.click(screen.getByRole("button", { name: "Discard" }));
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    expect(nameInput()).toHaveValue("High Street toilets");
    expect(saveButton()).toBeDisabled();
    expect(sessionStorage.getItem(`loo-draft:${LOO_ID}`)).toBeNull();
  });

  it("re-applies only the draft's changes on top of a newer version of the toilet", () => {
    const old = makeLoo();
    const initialForm = formStateFromLoo(old, "edit");
    sessionStorage.setItem(
      draftKey(LOO_ID),
      JSON.stringify({
        v: 1,
        initialForm,
        form: { ...initialForm, name: "Mine" },
        baseUpdatedAt: BASE_UPDATED_AT,
        savedAt: new Date().toISOString(),
      }),
    );
    renderEdit(makeLoo({ notes: "Updated elsewhere", updatedAt: NEWER_UPDATED_AT }));

    expect(nameInput()).toHaveValue("Mine");
    expect(notesInput()).toHaveValue("Updated elsewhere");
    expect(saveButton()).toHaveTextContent("Save 1 change");
  });

  it("never overwrites a field someone else changed since the draft, and lets the user choose", async () => {
    const user = userEvent.setup();
    const initialForm = formStateFromLoo(makeLoo(), "edit");
    sessionStorage.setItem(
      draftKey(LOO_ID),
      JSON.stringify({
        v: 1,
        initialForm,
        form: { ...initialForm, name: "My name", women: "false" },
        baseUpdatedAt: BASE_UPDATED_AT,
        savedAt: new Date().toISOString(),
      }),
    );
    fetchMock.mockResolvedValue(jsonResponse(200, makeLoo({ name: "My name" })));
    renderEdit(makeLoo({ name: "Their newer name", updatedAt: NEWER_UPDATED_AT }));

    // The newer server value is kept; the non-overlapping change is restored.
    expect(nameInput()).toHaveValue("Their newer name");
    expect(facility("Women").getByLabelText("No")).toBeChecked();
    expect(saveButton()).toHaveTextContent("Save 1 change");
    const banner = screen
      .getByText("This toilet was changed by someone else while you were editing.")
      .closest('[role="alert"]') as HTMLElement;
    expect(
      within(banner)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Name"]);

    await user.click(within(banner).getByRole("button", { name: "Use my changes instead" }));
    expect(nameInput()).toHaveValue("My name");
    expect(saveButton()).toHaveTextContent("Save 2 changes");
    expect(
      screen.queryByText("This toilet was changed by someone else while you were editing."),
    ).toBeNull();

    await saveAndConfirm(user);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    // Sent against the version the user has now seen.
    expect(request().body).toEqual({
      name: "My name",
      women: false,
      baseUpdatedAt: NEWER_UPDATED_AT,
    });
  });

  it("can keep the other person's version of a conflicting field", async () => {
    const user = userEvent.setup();
    const initialForm = formStateFromLoo(makeLoo(), "edit");
    sessionStorage.setItem(
      draftKey(LOO_ID),
      JSON.stringify({
        v: 1,
        initialForm,
        form: { ...initialForm, name: "My name" },
        baseUpdatedAt: BASE_UPDATED_AT,
        savedAt: new Date().toISOString(),
      }),
    );
    renderEdit(makeLoo({ name: "Their newer name", updatedAt: NEWER_UPDATED_AT }));
    await user.click(screen.getByRole("button", { name: "Keep their version" }));
    expect(nameInput()).toHaveValue("Their newer name");
    expect(saveButton()).toBeDisabled();
  });

  it("keeps the user's own value for an unresolved conflict across a reload", async () => {
    const user = userEvent.setup();
    const initialForm = formStateFromLoo(makeLoo(), "edit");
    sessionStorage.setItem(
      draftKey(LOO_ID),
      JSON.stringify({
        v: 1,
        initialForm,
        form: { ...initialForm, name: "My name", women: "false" },
        baseUpdatedAt: BASE_UPDATED_AT,
        savedAt: new Date().toISOString(),
      }),
    );
    const newer = makeLoo({ name: "Their newer name", updatedAt: NEWER_UPDATED_AT });
    const first = renderEdit(newer);
    expect(nameInput()).toHaveValue("Their newer name");
    first.unmount();

    // Reloaded before choosing: the conflict is asked about again, with the user's value kept.
    renderEdit(newer);
    expect(nameInput()).toHaveValue("Their newer name");
    expect(facility("Women").getByLabelText("No")).toBeChecked();
    const banner = screen
      .getByText("This toilet was changed by someone else while you were editing.")
      .closest('[role="alert"]') as HTMLElement;
    expect(
      within(banner)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Name"]);
    await user.click(within(banner).getByRole("button", { name: "Use my changes instead" }));
    expect(nameInput()).toHaveValue("My name");
    expect(saveButton()).toHaveTextContent("Save 2 changes");
  });

  it("keeps a draft whose only change is an unresolved conflict, until the user chooses", async () => {
    const user = userEvent.setup();
    const initialForm = formStateFromLoo(makeLoo(), "edit");
    sessionStorage.setItem(
      draftKey(LOO_ID),
      JSON.stringify({
        v: 1,
        initialForm,
        form: { ...initialForm, name: "My name" },
        baseUpdatedAt: BASE_UPDATED_AT,
        savedAt: new Date().toISOString(),
      }),
    );
    const newer = makeLoo({ name: "Their newer name", updatedAt: NEWER_UPDATED_AT });
    renderEdit(newer).unmount();
    expect(JSON.parse(sessionStorage.getItem(draftKey(LOO_ID)) ?? "null")?.form?.name).toBe(
      "My name",
    );

    renderEdit(newer);
    await user.click(screen.getByRole("button", { name: "Keep their version" }));
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
  });

  it("drops a draft older than a day", () => {
    const initialForm = formStateFromLoo(makeLoo(), "edit");
    sessionStorage.setItem(
      draftKey(LOO_ID),
      JSON.stringify({
        v: 1,
        initialForm,
        form: { ...initialForm, name: "Stale" },
        baseUpdatedAt: BASE_UPDATED_AT,
        savedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
      }),
    );
    renderEdit();
    expect(nameInput()).toHaveValue("High Street toilets");
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    expect(sessionStorage.getItem(draftKey(LOO_ID))).toBeNull();
  });

  it("opens a new toilet where ?lat&lng asked, not at an old draft's pin", () => {
    const empty = formStateFromLoo(null, "add");
    sessionStorage.setItem(
      draftKey(null),
      JSON.stringify({
        v: 1,
        initialForm: empty,
        form: { ...empty, name: "Half-added", location: { lat: 51.6, lng: -0.2 } },
        savedAt: new Date().toISOString(),
      }),
    );
    render(
      <LooForm mode="add" isAuthenticated initialView={{ lat: 51.5, lng: -0.12, zoom: 18 }} />,
    );
    expect(screen.getByTestId("picker-location")).toHaveTextContent("none");
    expect(nameInput()).toHaveValue("Half-added");
    expect(screen.getByText(/The map is where you asked/)).toBeInTheDocument();
  });

  it("keeps a new toilet's draft pin when the page was opened at that same spot", () => {
    const empty = formStateFromLoo(null, "add");
    sessionStorage.setItem(
      draftKey(null),
      JSON.stringify({
        v: 1,
        initialForm: empty,
        form: { ...empty, name: "Half-added", location: { lat: 51.5, lng: -0.12 } },
        savedAt: new Date().toISOString(),
      }),
    );
    locationStub.search = "?lat=51.5&lng=-0.12&zoom=18";
    renderAdd();
    expect(screen.getByTestId("picker-location")).toHaveTextContent("51.5,-0.12");
  });

  it("keeps a new toilet's own pin when it comes back to the ?lat&lng the draft began at", async () => {
    const user = userEvent.setup();
    locationStub.pathname = "/loos/add";
    locationStub.search = "?lat=51.5&lng=-0.12&zoom=18";
    const first = renderAdd();
    await user.type(nameInput(), "Half-added");
    await user.click(screen.getByRole("button", { name: "Stub: move pin far" }));
    first.unmount();

    // Back from signing in (or reloaded): same page, so the pin the user placed stays.
    const second = renderAdd();
    expect(screen.getByTestId("picker-location")).toHaveTextContent("51.6,-0.2");
    expect(screen.queryByText(/The map is where you asked/)).toBeNull();
    second.unmount();

    // Opened at a different spot, the map goes there instead.
    locationStub.search = "?lat=51.4&lng=-0.3&zoom=18";
    renderAdd();
    expect(screen.getByTestId("picker-location")).toHaveTextContent("none");
    expect(nameInput()).toHaveValue("Half-added");
  });

  it("ignores a corrupt draft", () => {
    sessionStorage.setItem(draftKey(LOO_ID), "{not json");
    renderEdit();
    expect(screen.queryByText(/Restored your unsaved changes/)).toBeNull();
    expect(nameInput()).toHaveValue("High Street toilets");
  });

  it("keeps a new toilet's draft under loo-draft:new and clears it after saving", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(201, { ...makeLoo(), id: "fedcba9876543210fedcba98" }),
    );
    const first = renderAdd();
    await user.type(nameInput(), "New one");
    await user.click(screen.getByRole("button", { name: "Stub: place pin" }));
    first.unmount();
    expect(sessionStorage.getItem("loo-draft:new")).not.toBeNull();

    renderAdd();
    expect(nameInput()).toHaveValue("New one");
    expect(screen.getByTestId("picker-location")).toHaveTextContent("51.5074,-0.1278");
    await saveAndConfirm(user);
    await waitFor(() =>
      expect(locationStub.href).toBe("/loos/fedcba9876543210fedcba98?saved=added"),
    );
    expect(sessionStorage.getItem("loo-draft:new")).toBeNull();
  });
});

describe("LooForm (add)", () => {
  it("asks 'Is the pin on the toilet?' when the map was never moved: Move the map", async () => {
    const user = userEvent.setup();
    renderAdd();

    await user.type(nameInput(), "Brand new toilet");
    await user.click(saveButton());

    const dialog = await screen.findByRole("alertdialog", { name: "Is the pin on the toilet?" });
    expect(dialog).toHaveAccessibleDescription(
      "You haven't moved the map, so the pin is where the map opened.",
    );
    // The DS order (primary first in the DOM, on the right or on top), and the safe answer,
    // Move the map, has focus.
    const buttons = within(dialog).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual([
      "",
      "Yes, it's on the toilet",
      "Move the map",
    ]);
    expect(buttons[0]).toHaveAccessibleName("Close");
    const moveTheMap = within(dialog).getByRole("button", { name: "Move the map" });
    await waitFor(() => expect(moveTheMap).toHaveFocus());
    expect(screen.queryByText("There's a problem")).toBeNull();

    await user.click(moveTheMap);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(pickerProps.focusMap).toHaveBeenCalled();
    expect(pickerProps.placeHere).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("after a rough 'Use my location' fix, says where the pin is instead", async () => {
    const user = userEvent.setup();
    pickerProps.resolution = { kind: "unplaced", accuracy: 120 };
    renderAdd();
    await user.type(nameInput(), "Brand new toilet");
    await user.click(saveButton());
    const dialog = await screen.findByRole("alertdialog", { name: "Is the pin on the toilet?" });
    expect(dialog).toHaveAccessibleDescription("The pin is only at your approximate location.");
  });

  it("'Yes, it's on the toilet' keeps the pin where the map opened and carries on", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(201, { ...makeLoo(), id: "fedcba9876543210fedcba98" }),
    );
    renderAdd();
    await user.type(nameInput(), "Brand new toilet");
    await user.click(saveButton());
    await user.click(await screen.findByRole("button", { name: "Yes, it's on the toilet" }));

    expect(pickerProps.placeHere).toHaveBeenCalled();
    expect(await screen.findByRole("dialog", { name: "Check the new toilet" })).toBeVisible();
    await user.click(confirmButton());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toMatchObject({ location: { lat: 51.5074, lng: -0.1278 } });
  });

  it("a pin placed by moving the map saves with no extra step (legacy-style add)", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(201, { ...makeLoo(), id: "fedcba9876543210fedcba98" }),
    );
    renderAdd();
    await user.click(screen.getByRole("button", { name: "Stub: nudge pin" }));
    await user.type(nameInput(), "Brand new toilet");
    await saveAndConfirm(user);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(request().body).toMatchObject({ name: "Brand new toilet", location: NUDGED });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("blocks Add toilet while the pin is too far out, with a link that zooms in", async () => {
    const user = userEvent.setup();
    pickerProps.resolution = { kind: "blocked", issue: "zoom" };
    renderAdd();
    await user.type(nameInput(), "Brand new toilet");
    await user.click(saveButton());
    await user.click(await screen.findByRole("link", { name: MESSAGES.locationZoom }));
    expect(pickerProps.fixIssue).toHaveBeenCalledWith("zoom");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("gives a single location instruction, from the picker", () => {
    renderAdd();
    const question = screen.getByRole("region", { name: /Where is it\?/ });
    expect(within(question).queryByText(/entrance/)).toBeNull();
  });

  it("adds no hint of its own to the edit form's location either (the picker says it)", () => {
    renderEdit();
    const question = screen.getByRole("region", { name: /Where is it\?/ });
    expect(within(question).queryByText(/Only move the pin/)).toBeNull();
    expect(question.querySelector("[id$='-hint']")).toBeNull();
  });

  it("requires a name before submitting", async () => {
    const user = userEvent.setup();
    renderAdd();

    await user.click(screen.getByRole("button", { name: "Stub: place pin" }));
    await user.click(saveButton());

    const link = screen.getByRole("link", { name: MESSAGES.nameRequired });
    expect(link).toHaveAttribute("href", "#field-name");
    expect(nameInput()).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(link);
    expect(document.activeElement).toBe(nameInput());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("POSTs the new toilet without baseUpdatedAt or active, then opens its page", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(
      jsonResponse(201, { ...makeLoo(), id: "fedcba9876543210fedcba98" }),
    );
    renderAdd();

    expect(pickerProps.last).toMatchObject({ mode: "add", originalLocation: null });
    expect(saveButton()).toHaveTextContent("Add toilet");
    await user.type(nameInput(), "Brand new toilet");
    await user.click(screen.getByRole("button", { name: "Stub: place pin" }));
    expect(screen.getByTestId("picker-location")).toHaveTextContent("51.5074,-0.1278");
    await user.click(facility("Is there a wheelchair-accessible toilet?").getByLabelText("Yes"));
    await saveAndConfirm(user);

    await waitFor(() =>
      expect(locationStub.href).toBe("/loos/fedcba9876543210fedcba98?saved=added"),
    );
    const { url, init, body } = request();
    expect(url).toBe("/api/loos");
    expect(init.method).toBe("POST");
    expect(init.credentials).toBe("same-origin");
    expect(onTheWire(fetchMock.mock.calls[0])).toEqual({
      url: "/api/loos",
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Brand new toilet",
        location: { lat: 51.5074, lng: -0.1278 },
        accessible: true,
        allGender: null,
        men: null,
        women: null,
        children: null,
        urinalOnly: null,
        babyChange: null,
        radar: null,
        noPayment: null,
      }),
      signal: false,
      otherOptions: [],
    });
    expect(body).not.toHaveProperty("baseUpdatedAt");
    // A new toilet is created with no automatic value (the form does not ask it).
    expect(body).not.toHaveProperty("automatic");
    expectNoForbiddenKeys(body);
    expect(body).toMatchObject({
      name: "Brand new toilet",
      location: { lat: 51.5074, lng: -0.1278 },
      accessible: true,
      radar: null,
      urinalOnly: null,
    });
    // Opening hours default to "Don't know", so none are sent.
    expect(body).not.toHaveProperty("openingTimes");
  });

  it("passes the initial map view to the picker", () => {
    render(
      <LooForm
        mode="add"
        isAuthenticated={true}
        initialView={{ lat: 51.5, lng: -0.12, zoom: 18 }}
      />,
    );
    expect(pickerProps.last).toMatchObject({ initialView: { lat: 51.5, lng: -0.12, zoom: 18 } });
  });

  it("adds the new toilet to the cached map so it shows on the next map load", async () => {
    const user = userEvent.setup();
    const newId = "fedcba9876543210fedcba98";
    const compressed: CompressedLoo = [newId, "gcpvj0", 1];
    await saveSnapshot([OTHER_ROW], "2026-11-01T09:58:00.000Z");
    fetchMock.mockResolvedValue(jsonResponse(201, { ...makeLoo(), id: newId, compressed }));
    renderAdd();

    await user.type(nameInput(), "Brand new toilet");
    await user.click(screen.getByRole("button", { name: "Stub: place pin" }));
    await saveAndConfirm(user);

    await waitFor(() => expect(locationStub.href).toBe(`/loos/${newId}?saved=added`));
    expect(applyLocalMutation).toHaveBeenCalledWith(newId, compressed, BASE_UPDATED_AT);
    expect((await loadMapCache())?.data).toEqual([OTHER_ROW, compressed]);
  });

  it("stores no pending notice for a queued new toilet", async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-new" }));
    renderAdd(false);

    await user.type(nameInput(), "Suggested toilet");
    await user.click(screen.getByRole("button", { name: "Stub: place pin" }));
    await saveAndConfirm(user);

    expect(
      await screen.findByText("Thanks — a moderator will review your suggestion"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "View this toilet" })).toBeNull();
    expect(Object.keys(localStorage).filter((key) => key.startsWith("toiletmap-pending:"))).toEqual(
      [],
    );
  });
});
