import { render, screen } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import PlaceSearchAttribution from "./index";

// Nominatim's usage policy: results that come with an attribution show it (AGENTS.md).
describe("PlaceSearchAttribution", () => {
  it("shows an attribution that isn't OpenStreetMap's as it was sent", () => {
    const attribution = "Results © Example Geocoder";
    const { container } = render(
      <PlaceSearchAttribution attribution={attribution} class="credit" />,
    );
    const credit = screen.getByText(attribution);
    expect(credit.tagName).toBe("P");
    expect(credit).toHaveClass("credit");
    expect(container.querySelector("a")).toBeNull();
  });

  it("credits OpenStreetMap with a link to its copyright page", () => {
    const { container } = render(
      <PlaceSearchAttribution attribution="Data © OpenStreetMap contributors, ODbL 1.0. https://osm.org/copyright" />,
    );
    expect(container).toHaveTextContent("Search results © OpenStreetMap contributors (ODbL)");
    const link = screen.getByRole("link", { name: "OpenStreetMap" });
    expect(link).toHaveAttribute("href", "https://www.openstreetmap.org/copyright");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it.each([null, ""])("renders nothing without an attribution (%j)", (attribution) => {
    const { container } = render(<PlaceSearchAttribution attribution={attribution} />);
    expect(container).toBeEmptyDOMElement();
  });
});
