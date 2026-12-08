import { render } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import CentrePin from "./CentrePin";

const show = (hollow: boolean) => render(<CentrePin hollow={hollow} />).container.innerHTML;

// The markup is pinned whole: moving it out of LocationPicker.tsx changed none of it.
describe("CentrePin", () => {
  it("is the solid map pin, with a dot under its point", () => {
    expect(show(false)).toMatchInlineSnapshot(
      `"<span class="_centrePin_4ddc4d" aria-hidden="true"><span class="_centrePinIcon_4ddc4d"><svg viewBox="-1 -1 21 33" height="33" width="21" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M10 0C4.47632 0 0 4.47529 0 10C0 19.5501 10 32 10 32C10 32 20 19.5501 20 10C20 4.47529 15.5237 0 10 0Z" fill="#ED3D62" stroke="white"></path><circle cx="10" cy="10" r="5" fill="white"></circle></svg></span></span><span class="_centreDot_4ddc4d" aria-hidden="true"></span>"`,
    );
  });

  it("is an outline while the map is too far out", () => {
    expect(show(true)).toMatchInlineSnapshot(
      `"<span class="_centrePin_4ddc4d _centrePinHollow_4ddc4d" aria-hidden="true" data-hollow="true"><span class="_centrePinIcon_4ddc4d"><svg viewBox="-1 -1 21 33" height="33" width="21" xmlns="http://www.w3.org/2000/svg" aria-hidden="true" focusable="false"><path d="M10 0C4.47632 0 0 4.47529 0 10C0 19.5501 10 32 10 32C10 32 20 19.5501 20 10C20 4.47529 15.5237 0 10 0Z" fill="white" fill-opacity="0.85" stroke="#ED3D62" stroke-width="2" stroke-dasharray="3 2"></path><circle cx="10" cy="10" r="4" fill="none" stroke="#ED3D62" stroke-width="1.5"></circle></svg></span></span><span class="_centreDot_4ddc4d" aria-hidden="true"></span>"`,
    );
  });
});
