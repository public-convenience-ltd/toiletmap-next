import { render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import KeyValueList from "./KeyValueList";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

describe("KeyValueList", () => {
  it("renders each fact as a term and its value, leaving out empty ones", () => {
    act(() =>
      render(
        <KeyValueList
          items={[
            { key: "why", label: "Reason", value: "Closed for good" },
            { key: "none", label: "Empty", value: "" },
            { key: "null", label: "Null", value: null },
            { key: "dup", label: "Duplicate of", value: <a href="/loos/abc">Another toilet</a> },
          ]}
        />,
        container,
      ),
    );
    const dl = container.querySelector("dl.key-value-list--stacked");
    expect(dl).not.toBeNull();
    expect([...container.querySelectorAll("dt")].map((dt) => dt.textContent)).toEqual([
      "Reason",
      "Duplicate of",
    ]);
    expect(container.querySelector("dd a")?.getAttribute("href")).toBe("/loos/abc");
  });

  it("renders nothing when every value is empty", () => {
    act(() => render(<KeyValueList items={[{ key: "a", label: "A", value: null }]} />, container));
    expect(container.innerHTML).toBe("");
  });

  it("can lay out label and value inline", () => {
    act(() =>
      render(
        <KeyValueList layout="inline" items={[{ key: "a", label: "A", value: "1" }]} />,
        container,
      ),
    );
    expect(container.querySelector(".key-value-list--inline")).not.toBeNull();
  });
});
