import { render } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { BRAND_PINK, PIN_PATH } from "../../LooMap/looIcon";
import CentrePin from "./CentrePin";

const show = (hollow: boolean) => render(<CentrePin hollow={hollow} />).container;

describe("CentrePin", () => {
  it("is the solid map pin, with a dot under its point, hidden from screen readers", () => {
    const pin = show(false);
    const [icon, dot] = [...pin.children];
    expect(icon.getAttribute("aria-hidden")).toBe("true");
    expect(icon.hasAttribute("data-hollow")).toBe(false);
    expect(icon.querySelector("path")?.getAttribute("d")).toBe(PIN_PATH);
    expect(icon.querySelector("path")?.getAttribute("fill")).toBe(BRAND_PINK);
    expect(dot.getAttribute("aria-hidden")).toBe("true");
    expect(dot.childElementCount).toBe(0);
  });

  it("is a dashed outline while the map is too far out", () => {
    const icon = show(true).firstElementChild as HTMLElement;
    expect(icon.dataset.hollow).toBe("true");
    const path = icon.querySelector("path");
    expect(path?.getAttribute("d")).toBe(PIN_PATH);
    expect(path?.getAttribute("stroke")).toBe(BRAND_PINK);
    expect(path?.getAttribute("stroke-dasharray")).toBeTruthy();
  });
});
