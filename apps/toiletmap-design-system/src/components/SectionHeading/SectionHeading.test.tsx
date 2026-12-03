import { createRef, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import DisclosureButton from "../DisclosureButton/DisclosureButton";
import SectionHeading from "./SectionHeading";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

describe("SectionHeading", () => {
  it("is an h3 by default, or the level given", () => {
    act(() => render(<SectionHeading id="h">Facilities</SectionHeading>, container));
    expect(container.querySelector("h3.section-heading#h")?.textContent).toBe("Facilities");
    act(() => render(<SectionHeading level={2}>Hours</SectionHeading>, container));
    expect(container.querySelector("h2.section-heading")).not.toBeNull();
  });
});

describe("DisclosureButton", () => {
  it("reports its state and what it controls, and toggles", () => {
    const seen: boolean[] = [];
    const ref = createRef<HTMLButtonElement>();
    act(() =>
      render(
        <DisclosureButton
          ref={ref}
          expanded={false}
          controls="more"
          onToggle={(next) => seen.push(next)}
        >
          Show more
        </DisclosureButton>,
        container,
      ),
    );
    const button = container.querySelector("button") as HTMLButtonElement;
    expect(ref.current).toBe(button);
    expect(button.type).toBe("button");
    expect(button.className).toBe("button button--tertiary disclosure-button");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(button.getAttribute("aria-controls")).toBe("more");
    act(() => button.click());
    expect(seen).toEqual([true]);
  });

  it("can be a secondary pill", () => {
    act(() =>
      render(
        <DisclosureButton expanded variant="secondary">
          Details
        </DisclosureButton>,
        container,
      ),
    );
    const button = container.querySelector("button") as HTMLButtonElement;
    expect(button.classList.contains("button--secondary")).toBe(true);
    expect(button.getAttribute("aria-expanded")).toBe("true");
  });
});
