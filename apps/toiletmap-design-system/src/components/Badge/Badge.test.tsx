import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Badge from "./Badge";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

describe("Badge", () => {
  it("is a solid neutral pill by default", () => {
    act(() => render(<Badge>Removed</Badge>, container));
    expect(container.querySelector("span")?.className).toBe("badge badge--neutral");
  });

  it("takes a tone, the subtle variant and a decorative icon", () => {
    act(() =>
      render(
        <Badge tone="success" variant="subtle" icon="clock" class="extra">
          Open · closes 6pm
        </Badge>,
        container,
      ),
    );
    const badge = container.querySelector(".badge") as HTMLElement;
    expect(badge.className).toBe("badge badge--success badge--subtle extra");
    expect(badge.textContent).toBe("Open · closes 6pm");
    const svg = badge.querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.querySelector("use")?.getAttribute("href")).toBe("/sprites/solid.svg#clock");
  });
});
