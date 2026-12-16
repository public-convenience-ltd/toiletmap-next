import { render } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { LINE_ID, LOCATION_ERROR_ID } from "./ids";
import LocationLine from "./LocationLine";
import { GEO_BLOCKED, INSTRUCTION, type Line } from "./line";

const show = (line: Line, busy = false) => {
  const { container } = render(<LocationLine line={line} busy={busy} />);
  return container.firstElementChild as HTMLElement;
};

describe("LocationLine", () => {
  it("is plain text with its tone, dimmed while the map moves", () => {
    const line = show({ text: INSTRUCTION, tone: "plain" });
    expect(line.id).toBe(LINE_ID);
    expect(line.dataset.tone).toBe("plain");
    expect(line.dataset.busy).toBeUndefined();
    expect(line.querySelector("p")?.textContent).toBe(INSTRUCTION);
    expect(line.querySelector(".notice")).toBeNull();
    expect(show({ text: INSTRUCTION, tone: "plain" }, true).dataset.busy).toBe("true");
  });

  it("is a default-size warning Notice that is not announced", () => {
    const line = show({ text: "Moved 30 m north. Check the pin.", tone: "warning" });
    const notice = line.querySelector(".notice");
    expect(notice?.classList).toContain("notice--warning");
    expect(notice?.classList).not.toContain("notice--compact");
    expect(notice?.hasAttribute("role")).toBe(false);
    expect(notice?.textContent).toBe("Moved 30 m north. Check the pin.");
    expect(line.querySelector(`#${LOCATION_ERROR_ID}`)).toBeNull();
  });

  it("carries the location's error id when Save was blocked by it", () => {
    const line = show({ text: "Moved 80 m north. Do this.", tone: "error" });
    expect(line.querySelector(".notice")?.classList).toContain("notice--error");
    expect(line.querySelector(".notice")?.hasAttribute("role")).toBe(false);
    expect(line.querySelector(`#${LOCATION_ERROR_ID}`)?.textContent).toBe(
      "Moved 80 m north. Do this.",
    );
  });

  it("is an alert, without the error id, for a geolocation error", () => {
    const line = show({ text: GEO_BLOCKED, tone: "error", alert: true });
    expect(line.querySelector(".notice")?.getAttribute("role")).toBe("alert");
    expect(line.querySelector(".notice")?.textContent).toBe(GEO_BLOCKED);
    expect(line.querySelector(`#${LOCATION_ERROR_ID}`)).toBeNull();
  });
});
