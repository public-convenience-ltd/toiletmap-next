import { render } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import NearbyKey from "./NearbyKey";

const show = (active: number, removed: number) =>
  render(<NearbyKey shown={{ active, removed }} />).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("NearbyKey", () => {
  it("names only the kinds of dot on the map", () => {
    expect(show(3, 0)).toMatchInlineSnapshot(
      `"<span class="_mapKey_4ddc4d" aria-hidden="true"><span class="_mapKeyItem_4ddc4d"><span class="_mapKeyDot_4ddc4d"></span>Other toilets</span></span>"`,
    );
    expect(show(0, 1)).toMatchInlineSnapshot(
      `"<span class="_mapKey_4ddc4d" aria-hidden="true"><span class="_mapKeyItem_4ddc4d"><span class="_mapKeyDot_4ddc4d _mapKeyDotRemoved_4ddc4d"></span>Removed</span></span>"`,
    );
    expect(show(2, 1)).toMatchInlineSnapshot(
      `"<span class="_mapKey_4ddc4d" aria-hidden="true"><span class="_mapKeyItem_4ddc4d"><span class="_mapKeyDot_4ddc4d"></span>Other toilets</span><span class="_mapKeyItem_4ddc4d"><span class="_mapKeyDot_4ddc4d _mapKeyDotRemoved_4ddc4d"></span>Removed</span></span>"`,
    );
  });
});
