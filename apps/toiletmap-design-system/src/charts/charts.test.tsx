import { type ComponentChild, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import ChartFigure from "./ChartFigure";
import ChartLegend from "./ChartLegend";
import ProportionBar from "./ProportionBar";
import { ProportionList, ProportionRow } from "./ProportionList";
import Sparkline from "./Sparkline";
import StatTile from "./StatTile";

let container: HTMLElement;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
});

afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

const show = (node: ComponentChild) => {
  act(() => render(node, container));
  return container;
};

/** Each drawn segment's role, x and width, as the SVG attributes say them. */
const segments = (root: ParentNode = container) =>
  [...root.querySelectorAll(".chart-bar__segment")].map((rect) => ({
    role: [...rect.classList].find((name) => name.startsWith("chart-bar__segment--"))?.slice(20),
    x: rect.getAttribute("x"),
    width: rect.getAttribute("width"),
  }));

// Realistic figures: Gender neutral among 16,176 toilets on the map, and verified recently.
const GENDER_NEUTRAL = { yes: 1896, no: 2268, unknown: 12012, active: 16176 };

describe("ProportionBar", () => {
  it("draws a yes/no bar that fills the whole, with a gap between the two", () => {
    show(
      <ProportionBar
        segments={[
          { role: "yes", value: GENDER_NEUTRAL.yes },
          { role: "no", value: GENDER_NEUTRAL.no },
        ]}
      />,
    );
    // 1,896 and 2,268 of 4,164, in the 99.4% left after the 0.6% gap.
    expect(segments()).toEqual([
      { role: "yes", x: "0%", width: "45.26%" },
      { role: "no", x: "45.86%", width: "54.14%" },
    ]);
    expect(container.querySelector(".chart-bar__track")).toBeNull();
    expect(container.querySelector(".chart-bar__gap")).not.toBeNull();
  });

  it("draws a meter with the rest of the total as an outlined track", () => {
    show(<ProportionBar segments={[{ role: "part", value: 1467 }]} total={16176} />);
    expect(segments()).toEqual([{ role: "part", x: "0%", width: "9.069%" }]);
    const track = container.querySelector(".chart-bar__track");
    expect(track?.getAttribute("width")).toBe("100%");
    // The track is drawn first, so the segments sit on it.
    expect(container.querySelector("svg")?.firstElementChild).toBe(track);
    expect(container.querySelector(".chart-bar__gap")).toBeNull();
  });

  it("can show yes and no on a track: answers among all toilets", () => {
    show(
      <ProportionBar
        segments={[
          { role: "yes", value: GENDER_NEUTRAL.yes },
          { role: "no", value: GENDER_NEUTRAL.no },
        ]}
        total={GENDER_NEUTRAL.active}
      />,
    );
    expect(segments().map(({ role }) => role)).toEqual(["yes", "no"]);
    expect(container.querySelector(".chart-bar__track")).not.toBeNull();
  });

  it("keeps a tiny value visible and leaves a zero value out", () => {
    show(
      <ProportionBar
        segments={[
          { role: "yes", value: 0 },
          { role: "no", value: 1 },
        ]}
        total={16176}
      />,
    );
    expect(segments()).toEqual([{ role: "no", x: "0%", width: "1%" }]);
  });

  it("draws an empty track for nothing", () => {
    show(<ProportionBar segments={[{ role: "part", value: 0 }]} total={0} />);
    expect(segments()).toEqual([]);
    expect(container.querySelector(".chart-bar__track")).not.toBeNull();
  });

  it("is hidden from assistive technology unless it is given a label", () => {
    show(<ProportionBar segments={[{ role: "part", value: 1 }]} total={2} />);
    let svg = container.querySelector("svg");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
    expect(svg?.getAttribute("focusable")).toBe("false");
    expect(svg?.hasAttribute("role")).toBe(false);

    show(<ProportionBar segments={[{ role: "part", value: 1 }]} total={2} label="Half" />);
    svg = container.querySelector("svg");
    expect(svg?.hasAttribute("aria-hidden")).toBe(false);
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toBe("Half");
  });
});

describe("ProportionRow and ProportionList", () => {
  it("puts the caller's name, figure and details around a hidden bar", () => {
    show(
      <ProportionList aria-label="Features">
        <ProportionRow
          name="Gender neutral"
          figure="46%"
          segments={[
            { role: "yes", value: GENDER_NEUTRAL.yes },
            { role: "no", value: GENDER_NEUTRAL.no },
          ]}
        >
          <p>1,896 yes, 2,268 no</p>
        </ProportionRow>
        <ProportionRow name="Verified" figure="9%" segments={[{ role: "part", value: 1467 }]} />
      </ProportionList>,
    );
    const list = container.querySelector("ul.chart-list");
    expect(list?.getAttribute("aria-label")).toBe("Features");
    const rows = [...container.querySelectorAll("li.chart-row")];
    expect(rows).toHaveLength(2);
    expect(rows[0].querySelector(".chart-row__name")?.textContent).toBe("Gender neutral");
    expect(rows[0].querySelector(".chart-row__figure")?.textContent).toBe("46%");
    expect(rows[0].querySelector(".chart-row__details")?.textContent).toBe("1,896 yes, 2,268 no");
    expect(rows[0].querySelector("svg.chart-bar.chart-row__bar")?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    // The row's text is the name, the figure and the details: nothing from the drawing.
    expect(rows[0].textContent).toBe("Gender neutral46%1,896 yes, 2,268 no");
    expect(rows[1].querySelector(".chart-row__details")).toBeNull();
  });

  it("stands alone as a div", () => {
    show(<ProportionRow as="div" name="N" segments={[]} />);
    expect(container.firstElementChild?.tagName).toBe("DIV");
    expect(container.querySelector(".chart-row__figure")).toBeNull();
  });
});

describe("ChartLegend", () => {
  it("names each colour with a hidden swatch drawn like the bar", () => {
    show(
      <ChartLegend
        items={[
          { role: "yes", label: "Yes" },
          { role: "no", label: "No" },
          { role: "empty", label: "No answer yet" },
        ]}
      />,
    );
    const items = [...container.querySelectorAll(".chart-legend__item")];
    expect(items.map((item) => item.textContent)).toEqual(["Yes", "No", "No answer yet"]);
    expect(items.map((item) => item.querySelector("rect")?.getAttribute("class"))).toEqual([
      "chart-bar__segment chart-bar__segment--yes",
      "chart-bar__segment chart-bar__segment--no",
      "chart-bar__track",
    ]);
    for (const item of items) {
      expect(item.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    }
  });
});

describe("StatTile", () => {
  it("shows a label, a value and an optional meta line", () => {
    show(
      <StatTile label="On the map" value="16,176" meta="1,467 verified in the last year">
        <ProportionBar segments={[{ role: "part", value: 1467 }]} total={16176} />
      </StatTile>,
    );
    expect(container.querySelector(".stat-tile__label")?.textContent).toBe("On the map");
    expect(container.querySelector(".stat-tile__value")?.textContent).toBe("16,176");
    expect(container.querySelector(".stat-tile__meta")?.textContent).toBe(
      "1,467 verified in the last year",
    );
    expect(container.querySelector(".stat-tile > svg.chart-bar")).not.toBeNull();

    show(<StatTile label="L" value={0} />);
    expect(container.querySelector(".stat-tile__value")?.textContent).toBe("0");
    expect(container.querySelector(".stat-tile__meta")).toBeNull();
  });
});

describe("Sparkline", () => {
  const d = () => container.querySelector("path")?.getAttribute("d");

  it("draws the values oldest first, lowest at the bottom", () => {
    show(<Sparkline values={[10, 20, 15]} />);
    // x from 0 to 100; y from 22 (lowest) to 2 (highest).
    expect(d()).toBe("M0 22 L50 2 L100 12");
    const svg = container.querySelector("svg");
    expect(svg?.getAttribute("viewBox")).toBe("0 0 100 24");
    expect(svg?.getAttribute("preserveAspectRatio")).toBe("none");
    expect(svg?.getAttribute("aria-hidden")).toBe("true");
  });

  it("breaks the line on a missing day", () => {
    show(<Sparkline values={[1, 2, null, 3, 4]} min={0} max={4} />);
    expect(d()).toBe("M0 17 L25 12 M75 7 L100 2");
  });

  it("draws one value as a dot in the middle, and nothing for no values", () => {
    show(<Sparkline values={[5]} />);
    expect(d()).toBe("M50 12 h0");
    show(<Sparkline values={[null, null]} label="No figures yet" />);
    expect(container.querySelector("path")).toBeNull();
    expect(container.querySelector("svg")?.getAttribute("aria-label")).toBe("No figures yet");
  });
});

describe("ChartFigure", () => {
  it("gives the chart a heading, a summary, disclosures and its date", () => {
    show(
      <ChartFigure
        title="Gender neutral toilets"
        headingLevel={2}
        summary="46% of the toilets we have an answer for are gender neutral."
        howToRead={<p>Navy is yes, grey is no.</p>}
        table={
          <table>
            <tbody>
              <tr>
                <td>1,896</td>
              </tr>
            </tbody>
          </table>
        }
        source="Toilet Map data."
        figuresFrom="2026-12-18T00:17:00.000Z"
      >
        <ProportionBar segments={[{ role: "yes", value: 1 }]} />
      </ChartFigure>,
    );
    const figure = container.querySelector("figure.chart-figure");
    expect(figure?.querySelector("figcaption h2.chart-figure__title")?.textContent).toBe(
      "Gender neutral toilets",
    );
    expect(figure?.querySelector(".chart-figure__summary")?.textContent).toContain("46%");
    const summaries = [...container.querySelectorAll("details > summary")].map(
      (summary) => summary.textContent,
    );
    expect(summaries).toEqual(["How to read this chart", "Show as a table"]);
    // Closed until opened: no script.
    for (const details of container.querySelectorAll("details")) {
      expect(details.hasAttribute("open")).toBe(false);
    }
    expect(container.querySelector(".chart-figure__source")?.textContent).toBe(
      "Toilet Map data. Figures from 18 Dec 2026.",
    );
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-12-18T00:17:00.000Z",
    );
  });

  it("leaves out what it is not given", () => {
    show(
      <ChartFigure title="T">
        <p>Chart</p>
      </ChartFigure>,
    );
    expect(container.querySelector("h3.chart-figure__title")).not.toBeNull();
    expect(container.querySelector(".chart-figure__summary")).toBeNull();
    expect(container.querySelector("details")).toBeNull();
    expect(container.querySelector(".chart-figure__source")).toBeNull();

    show(
      <ChartFigure title="T" figuresFrom="not a date" tableLabel="Figures" table={<p>x</p>}>
        <p>Chart</p>
      </ChartFigure>,
    );
    expect(container.querySelector(".chart-figure__source")).toBeNull();
    expect(container.querySelector("summary")?.textContent).toBe("Figures");
  });
});

describe("every chart component", () => {
  it("renders no inline style and no script, so it fits a strict Content-Security-Policy", () => {
    show(
      <div>
        <ChartFigure
          title="T"
          summary="S"
          table={<p>t</p>}
          howToRead={<p>h</p>}
          figuresFrom={new Date()}
        >
          <ChartLegend
            items={[
              { role: "yes", label: "Y" },
              { role: "empty", label: "E" },
            ]}
          />
          <ProportionList>
            <ProportionRow
              name="N"
              figure="1%"
              segments={[
                { role: "yes", value: 1 },
                { role: "no", value: 99 },
              ]}
            />
            <ProportionRow name="M" segments={[{ role: "part", value: 5 }]} total={10} />
          </ProportionList>
          <StatTile label="L" value="V" meta="M">
            <Sparkline values={[1, null, 3]} />
          </StatTile>
        </ChartFigure>
      </div>,
    );
    const html = container.innerHTML;
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/<script/);
    expect(html).not.toMatch(/\son[a-z]+=/);
  });
});
