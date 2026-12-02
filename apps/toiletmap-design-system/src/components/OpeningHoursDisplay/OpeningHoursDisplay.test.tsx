import type { OpeningTimes } from "@toiletmap/opening-hours";
import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import OpeningHoursDisplay, { groupWeek } from "./OpeningHoursDisplay";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

const WEEK: OpeningTimes = [
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["10:00", "16:00"],
  [],
];

const text = (selector: string) =>
  [...container.querySelectorAll(selector)].map((el) => el.textContent?.replace(/\s+/g, " "));

describe("groupWeek", () => {
  it("groups consecutive days with the same hours", () => {
    expect(groupWeek(WEEK).map(({ start, end }) => [start, end])).toEqual([
      [0, 4],
      [5, 5],
      [6, 6],
    ]);
  });
});

describe("OpeningHoursDisplay", () => {
  it("says when the hours aren't known", () => {
    act(() =>
      render(
        <OpeningHoursDisplay
          hours={null}
          empty={
            <>
              Hours not known. <a href="/edit">Add them</a>
            </>
          }
        />,
        container,
      ),
    );
    expect(text(".opening-hours-display__empty")).toEqual(["Hours not known. Add them"]);
    expect(container.querySelector("table")).toBeNull();
  });

  it("is one sentence when every day is the same", () => {
    const allDay = Array.from({ length: 7 }, (): [string, string] => ["00:00", "00:00"]);
    act(() => render(<OpeningHoursDisplay hours={allDay} today={2} />, container));
    expect(text(".opening-hours-display__summary")).toEqual(["Open 24 hours, every day"]);
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector('[aria-current="date"]')).toBeNull();
  });

  it("shows today first, then the grouped week, with closed days marked", () => {
    act(() => render(<OpeningHoursDisplay hours={WEEK} today={6} />, container));
    expect(text(".opening-hours-display__today")).toEqual(["Today Closed"]);
    expect(text(".opening-hours-display__group")).toEqual([
      "Mon–Fri9am–5pm",
      "Sat10am–4pm",
      "SunClosed",
    ]);
    const closed = [...container.querySelectorAll(".opening-hours-display__group")].map((li) =>
      li.hasAttribute("data-closed"),
    );
    expect(closed).toEqual([false, false, true]);
  });

  it("shows the full table on request, with today's row marked", () => {
    act(() => render(<OpeningHoursDisplay hours={WEEK} today={1} />, container));
    const toggle = container.querySelector("button") as HTMLButtonElement;
    expect(toggle.textContent).toBe("Show every day");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelector("table")).toBeNull();

    act(() => toggle.click());
    const table = container.querySelector("table") as HTMLTableElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-controls")).toBe(table.id);
    expect(table.querySelectorAll("tr")).toHaveLength(7);
    const current = table.querySelector('[aria-current="date"]');
    expect(current?.querySelector("th")?.textContent).toBe("Tuesday (today)");
  });

  it("marks no day as today when today isn't known (another time zone)", () => {
    act(() => render(<OpeningHoursDisplay hours={WEEK} today={null} />, container));
    expect(container.querySelector(".opening-hours-display__today")).toBeNull();
    act(() => (container.querySelector("button") as HTMLButtonElement).click());
    expect(container.querySelector('[aria-current="date"]')).toBeNull();
  });
});
