import { render } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import NearbyKey from "./NearbyKey";

const show = (active: number, removed: number) =>
  render(<NearbyKey shown={{ active, removed }} />).container.firstElementChild as HTMLElement;

describe("NearbyKey", () => {
  it("names only the kinds of dot on the map, out of screen readers' way", () => {
    const items = (key: HTMLElement) => [...key.children].map((item) => item.textContent);
    expect(items(show(3, 0))).toEqual(["Other toilets"]);
    expect(items(show(0, 1))).toEqual(["Removed"]);
    expect(items(show(2, 1))).toEqual(["Other toilets", "Removed"]);
    expect(show(2, 1).getAttribute("aria-hidden")).toBe("true");
  });

  it("draws the removed dot differently from the others", () => {
    const [other, removed] = [...show(2, 1).querySelectorAll("span > span > span")];
    expect(other.className).not.toBe(removed.className);
    expect(removed.className).toContain(other.className);
  });
});
