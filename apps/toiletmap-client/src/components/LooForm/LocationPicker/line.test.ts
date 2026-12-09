import { describe, expect, it } from "vitest";
import {
  BIG_MOVE_ACTION,
  GEO_BLOCKED,
  GEO_FAILED,
  GEO_UNAVAILABLE,
  geolocationErrorMessage,
  INSTRUCTION,
  JUMP_ACTION,
  JUMP_ADD,
  jumpAddAnnouncement,
  type LineState,
  lineFor,
} from "./line";
import { describeMove } from "./move";

const SAVED = { lat: 51.5, lng: -0.12 };
const M_PER_DEG_LAT = 111_195;
/** A move `north` metres north (negative: south) and `east` metres east of the saved spot. */
const moved = (north: number, east = 0) =>
  describeMove(SAVED, {
    lat: SAVED.lat + north / M_PER_DEG_LAT,
    lng: SAVED.lng + east / (M_PER_DEG_LAT * Math.cos((SAVED.lat * Math.PI) / 180)),
  });

const edit = (over: Partial<LineState> = {}): LineState => ({
  mode: "edit",
  moving: true,
  move: moved(0),
  placedBy: null,
  jump: null,
  approximate: null,
  geoError: null,
  canWriteDirectly: true,
  blocked: false,
  promptOpen: false,
  ...over,
});
const add = (over: Partial<LineState> = {}): LineState =>
  edit({ mode: "add", move: null, ...over });

const BIG_TRUSTED = "Moved 128 m south, so a moderator will check it before it goes live.";

describe("lineFor: editing", () => {
  it.each<[string, LineState, ReturnType<typeof lineFor>]>([
    ["02 locked at the saved spot: no line", edit({ moving: false }), null],
    ["04 Change location, unmoved", edit(), { text: INSTRUCTION, tone: "plain" }],
    ["06 a small move", edit({ move: moved(22) }), { text: "Moved 22 m north.", tone: "plain" }],
    [
      "07 a small move kept, locked",
      edit({ moving: false, move: moved(22) }),
      { text: "Moved 22 m north.", tone: "plain" },
    ],
    [
      "11 a big move (signed in): the moderator sentence, plain (no box without a problem)",
      edit({ move: moved(-128) }),
      { text: BIG_TRUSTED, tone: "plain" },
    ],
    [
      "11 a big move (anonymous): only the distance (every change of theirs is checked), plain",
      edit({ move: moved(-128), canWriteDirectly: false }),
      { text: "Moved 128 m south.", tone: "plain" },
    ],
    [
      "12 Save blocked by a big move: the distance and what to do, as the error",
      edit({ move: moved(-128), blocked: true }),
      { text: `Moved 128 m south. ${BIG_MOVE_ACTION}`, tone: "error" },
    ],
    [
      "12 Save blocked by a big move (anonymous): the same error",
      edit({ move: moved(-128), blocked: true, canWriteDirectly: false }),
      { text: `Moved 128 m south. ${BIG_MOVE_ACTION}`, tone: "error" },
    ],
    [
      "13 a big move kept, locked: plain",
      edit({ moving: false, move: moved(-128) }),
      { text: BIG_TRUSTED, tone: "plain" },
    ],
    [
      "21 a jump within 50 m",
      edit({ move: moved(0, 40), jump: "search" }),
      { text: "Moved 40 m east. Check the pin is on the entrance.", tone: "plain" },
    ],
    [
      "22 Save blocked by a jump: the distance and what to do",
      edit({ move: moved(0, 40), jump: "coords", blocked: true }),
      { text: `Moved 40 m east. ${JUMP_ACTION}`, tone: "error" },
    ],
    [
      "23 a jump over 50 m: the big-move wording replaces it",
      edit({ move: moved(-128), jump: "search" }),
      { text: BIG_TRUSTED, tone: "plain" },
    ],
    [
      "45 a jump with the duplicate question open: just the distance (the question is the step)",
      edit({ move: moved(0, 34), jump: "gps", promptOpen: true }),
      { text: "Moved 34 m east.", tone: "plain" },
    ],
    [
      "43 a rough fix",
      edit({ move: moved(0, 30), jump: "gps", approximate: 400 }),
      {
        text: "Moved 30 m east. Your location is only accurate to about 400 m, so check the pin.",
        tone: "warning",
      },
    ],
    [
      "a rough fix over 50 m",
      edit({ move: moved(-128), jump: "gps", approximate: 400 }),
      { text: `${BIG_TRUSTED} Your location is only accurate to about 400 m.`, tone: "warning" },
    ],
    [
      "geolocation refused: the error, read out at once",
      edit({ move: moved(22), geoError: GEO_BLOCKED }),
      { text: GEO_BLOCKED, tone: "error", alert: true },
    ],
  ])("%s", (_name, state, expected) => {
    expect(lineFor(state)).toEqual(expected);
  });

  it("never says the saved location twice: no 'from the saved location', no question", () => {
    for (const north of [22, -128]) {
      for (const moving of [true, false]) {
        const text = lineFor(edit({ moving, move: moved(north) }))?.text ?? "";
        expect(text).not.toMatch(/saved|same toilet|This is where/);
        expect(text.match(/Moved/g)).toHaveLength(1);
      }
    }
  });

  it("uses the picker's distance format (under 1 m, km)", () => {
    expect(lineFor(edit({ move: moved(0.8) }))?.text).toBe("Moved under 1 m north.");
    expect(lineFor(edit({ move: moved(1000), canWriteDirectly: false }))?.text).toBe(
      "Moved 1 km north.",
    );
  });

  it("says nothing about a geolocation error once the map is locked", () => {
    expect(lineFor(edit({ moving: false, geoError: GEO_FAILED }))).toBeNull();
  });
});

describe("lineFor: adding", () => {
  it.each<[string, LineState, ReturnType<typeof lineFor>]>([
    ["02 not placed", add(), { text: INSTRUCTION, tone: "plain" }],
    ["05 placed by panning: no line", add({ placedBy: "pan" }), null],
    ["07 locked: no line", add({ moving: false, placedBy: "pan" }), null],
    ["11 placed by a search", add({ placedBy: "search" }), { text: JUMP_ADD, tone: "plain" }],
    ["12 placed by Use my location", add({ placedBy: "gps" }), { text: JUMP_ADD, tone: "plain" }],
    ["15 placed by coordinates", add({ placedBy: "coords" }), { text: JUMP_ADD, tone: "plain" }],
    [
      "16 placed by a jump, with the duplicate question open: no line",
      add({ placedBy: "search", promptOpen: true }),
      null,
    ],
    [
      "13 a rough fix",
      add({ approximate: 400 }),
      {
        text: "Your location is only accurate to about 400 m. Move the map until the pin is on the entrance.",
        tone: "warning",
      },
    ],
    [
      "location unavailable",
      add({ geoError: GEO_UNAVAILABLE }),
      { text: GEO_UNAVAILABLE, tone: "error", alert: true },
    ],
  ])("%s", (_name, state, expected) => {
    expect(lineFor(state)).toEqual(expected);
  });

  it("never shows a visible 'Pin placed.' on its own", () => {
    for (const placedBy of [null, "pan", "search", "gps", "coords"] as const) {
      for (const moving of [true, false]) {
        expect(lineFor(add({ placedBy, moving }))?.text).not.toBe("Pin placed.");
      }
    }
  });
});

describe("blocked Save: the inline error says what to do, in the summary's words", () => {
  it("names the buttons the summary names", () => {
    expect(BIG_MOVE_ACTION).toBe("Choose “Use this location” to keep the move, or “Cancel move”.");
    expect(JUMP_ACTION).toBe("Check the pin is on the entrance, then choose “Use this location”.");
  });

  it("drops the moderator clause while blocked (it comes back once the move is kept)", () => {
    const text = lineFor(edit({ move: moved(-128), blocked: true }))?.text ?? "";
    expect(text).not.toMatch(/moderator/);
    expect(lineFor(edit({ moving: false, move: moved(-128) }))?.text).toBe(BIG_TRUSTED);
  });
});

describe("jumpAddAnnouncement", () => {
  it("says where, with the line's check", () => {
    expect(jumpAddAnnouncement("High Street")).toBe(
      "Pin placed at High Street. Check it's on the entrance.",
    );
    expect(JUMP_ADD).toBe("Pin placed. Check it's on the entrance.");
  });
});

describe("geolocationErrorMessage", () => {
  it("says access is blocked for code 1, and that it couldn't find you otherwise", () => {
    expect(geolocationErrorMessage({ code: 1 })).toBe(GEO_BLOCKED);
    expect(geolocationErrorMessage({ code: 2 })).toBe(GEO_UNAVAILABLE);
    expect(geolocationErrorMessage({ code: 3 })).toBe(GEO_UNAVAILABLE);
    expect(geolocationErrorMessage({})).toBe(GEO_UNAVAILABLE);
  });
});
