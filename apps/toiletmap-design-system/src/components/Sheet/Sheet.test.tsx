import { render } from "preact";
import { useState } from "preact/hooks";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Sheet from "./Sheet";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

const dialog = () => container.querySelector('[role="dialog"]') as HTMLElement;
const button = (name: string) =>
  Array.from(container.querySelectorAll("button")).find((b) => b.textContent === name) as
    | HTMLButtonElement
    | undefined;
const press = (target: Element, key: string, shiftKey = false) =>
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key, shiftKey, bubbles: true }));
  });

/** An opener button and a sheet with a heading and two buttons, like a real caller. */
function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  const close = () => {
    onClose?.();
    setOpen(false);
  };
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Sheet visible={open} side="right" onClose={close} aria-labelledby="sheet-title">
        <h2 id="sheet-title">Tools</h2>
        <button type="button" onClick={close}>
          Close
        </button>
        <button type="button">Last</button>
      </Sheet>
    </>
  );
}

describe("Sheet", () => {
  it("is a modal dialog named by its heading only while visible", () => {
    act(() => render(<Harness />, container));
    expect(dialog().getAttribute("aria-labelledby")).toBe("sheet-title");
    expect(dialog().hasAttribute("aria-modal")).toBe(false);
    expect(dialog().getAttribute("aria-hidden")).toBe("true");
    expect(dialog().inert).toBe(true);
    expect(dialog().className).toBe("sheet sheet--right");

    act(() => button("Open")?.click());
    expect(dialog().getAttribute("aria-modal")).toBe("true");
    expect(dialog().hasAttribute("aria-hidden")).toBe(false);
    expect(dialog().inert).toBe(false);
    expect(dialog().className).toBe("sheet sheet--right sheet--visible");
  });

  it("moves focus in on open and back to the opener on close", () => {
    act(() => render(<Harness />, container));
    const opener = button("Open") as HTMLButtonElement;
    opener.focus();
    act(() => opener.click());
    expect(document.activeElement).toBe(button("Close"));

    act(() => button("Close")?.click());
    expect(document.activeElement).toBe(opener);
  });

  it("closes on Escape, without the key reaching the page behind", () => {
    const onClose = vi.fn();
    const pageKeys = vi.fn();
    window.addEventListener("keydown", pageKeys);
    try {
      act(() => render(<Harness onClose={onClose} />, container));
      act(() => button("Open")?.click());
      press(button("Last") as HTMLElement, "Escape");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(pageKeys).not.toHaveBeenCalled();
      expect(dialog().hasAttribute("aria-modal")).toBe(false);
    } finally {
      window.removeEventListener("keydown", pageKeys);
    }
  });

  it("closes on an Escape pressed with focus on the page body", () => {
    const onClose = vi.fn();
    act(() => render(<Harness onClose={onClose} />, container));
    act(() => button("Open")?.click());
    (document.activeElement as HTMLElement).blur();
    press(document.body, "Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("leaves an Escape on the body to another modal open on top of it", () => {
    const onClose = vi.fn();
    act(() => render(<Harness onClose={onClose} />, container));
    act(() => button("Open")?.click());
    const other = document.createElement("div");
    other.setAttribute("aria-modal", "true");
    document.body.appendChild(other);
    try {
      (document.activeElement as HTMLElement).blur();
      press(document.body, "Escape");
      expect(onClose).not.toHaveBeenCalled();
    } finally {
      other.remove();
    }
  });

  it("keeps Tab inside while open", () => {
    act(() => render(<Harness />, container));
    act(() => button("Open")?.click());
    const last = button("Last") as HTMLButtonElement;
    last.focus();
    press(last, "Tab");
    expect(document.activeElement).toBe(button("Close"));
    press(button("Close") as HTMLElement, "Tab", true);
    expect(document.activeElement).toBe(last);
  });
});
