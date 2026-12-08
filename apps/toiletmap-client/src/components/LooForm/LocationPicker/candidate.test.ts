import { describe, expect, it } from "vitest";
import { assessCandidate, type Candidate, candidateIssue, MIN_CONFIRM_ZOOM } from "./candidate";

const ORIGIN = { lat: 51.5, lng: -0.12 };
const M_PER_DEG_LAT = 111_195;
const north = (metres: number) => ({ lat: ORIGIN.lat + metres / M_PER_DEG_LAT, lng: ORIGIN.lng });

const base = {
  at: north(20),
  zoom: MIN_CONFIRM_ZOOM,
  current: null,
  original: null,
  placed: false,
  jump: false,
  promptOpen: false,
};

describe("assessCandidate", () => {
  it("is 'same' at the form's location (within 0.5 m)", () => {
    expect(assessCandidate({ ...base, current: north(20.3) })).toEqual({ kind: "same" });
  });

  it("adding: unplaced until the pin is placed, and always at a rough fix", () => {
    expect(assessCandidate(base)).toEqual({ kind: "unplaced" });
    expect(assessCandidate({ ...base, placed: true })).toEqual({
      kind: "move",
      move: null,
      issue: null,
    });
    // A rough fix leaves the pin unplaced even where an earlier spot was kept.
    expect(assessCandidate({ ...base, current: ORIGIN, placed: true, approximate: true })).toEqual({
      kind: "unplaced",
    });
  });

  it("adding: blocked by the zoom, then by an open duplicate question", () => {
    const placed = { ...base, placed: true };
    expect(assessCandidate({ ...placed, zoom: MIN_CONFIRM_ZOOM - 1 })).toMatchObject({
      issue: "zoom",
    });
    expect(assessCandidate({ ...placed, promptOpen: true })).toMatchObject({ issue: "duplicate" });
  });

  it("editing: back at the saved spot is safe at any zoom", () => {
    const candidate = assessCandidate({
      ...base,
      at: ORIGIN,
      current: north(20),
      original: ORIGIN,
      zoom: 3,
      jump: true,
    });
    expect(candidate).toMatchObject({ kind: "move", issue: null, move: { unmoved: true } });
  });

  it("editing: zoom, then a big move, then the question, then a jump", () => {
    const edit = { ...base, current: ORIGIN, original: ORIGIN };
    const issue = (args: Partial<typeof edit> & { at?: typeof ORIGIN }) =>
      (assessCandidate({ ...edit, ...args }) as Extract<Candidate, { kind: "move" }>).issue;
    expect(issue({ at: north(80), zoom: MIN_CONFIRM_ZOOM - 1, promptOpen: true })).toBe("zoom");
    expect(issue({ at: north(80), promptOpen: true, jump: true })).toBe("bigMove");
    expect(issue({ promptOpen: true, jump: true })).toBe("duplicate");
    expect(issue({ jump: true })).toBe("jump");
    expect(issue({})).toBeNull();
  });
});

describe("candidateIssue", () => {
  it("is a move's own issue, and nothing for 'same'", () => {
    expect(candidateIssue({ kind: "move", move: null, issue: "bigMove" }, 3, true)).toBe("bigMove");
    expect(candidateIssue({ kind: "same" }, 3, true)).toBeNull();
  });

  it("blocks an unplaced pin by the zoom, then by an open question", () => {
    const unplaced: Candidate = { kind: "unplaced" };
    expect(candidateIssue(unplaced, MIN_CONFIRM_ZOOM - 1, true)).toBe("zoom");
    expect(candidateIssue(unplaced, MIN_CONFIRM_ZOOM, true)).toBe("duplicate");
    expect(candidateIssue(unplaced, MIN_CONFIRM_ZOOM, false)).toBeNull();
  });
});
