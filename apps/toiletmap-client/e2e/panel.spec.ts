import type { Locator, Page, TestInfo } from "@playwright/test";
import { type OpeningTimes, reportLooViaApi } from "./support/api";
import { expect, test } from "./support/fixtures";
import { SAVED_BANNER_TEXT, toasts } from "./support/form";
import { expectNoHorizontalOverflow, isOnTop } from "./support/layout";
import {
  closeButton,
  collapseButton,
  collapseDetails,
  deepLinkSpot,
  detailsPanel,
  detailsPanelHeading,
  detailsToggle,
  drag,
  expandDetails,
  expectDetailsExpanded,
  markerWithTipAt,
  selectedMarker,
  waitForMap,
  waitForMapToSettle,
} from "./support/map";

/**
 * The details panel, as on the original site: a white strip along the bottom of the map at
 * every width. A marker tap (or a /loos/:id deep link) opens it expanded: a Close button that
 * collapses it, then the details in columns that scroll inside at most 350px. Collapsed, it is
 * the name, a Close button that closes it, and Directions and Details. The selected marker is
 * kept clear of the panel and of the map's buttons, which sit above it.
 */

type Box = { x: number; y: number; width: number; height: number };

const OPEN_ALL_DAY: OpeningTimes = Array.from({ length: 7 }, () => ["00:00", "00:00"]);
/** Weekdays 9–5, weekends 10–4: not one sentence, so the details show a week table. */
const WEEKDAYS_AND_WEEKENDS: OpeningTimes = [
  ...Array.from({ length: 5 }, (): [string, string] => ["09:00", "17:00"]),
  ["10:00", "16:00"],
  ["10:00", "16:00"],
];
const LONG_NOTES = Array.from(
  { length: 8 },
  (_, i) => `Line ${i + 1}: the entrance is round the back, past the bike racks and the café.`,
).join("\n");

/** The expanded details' height cap (.container in ToiletDetailsPanel.module.css). */
const DETAILS_CAP = 350;

/**
 * A phone on its side (at most 500px tall): the map is a short strip there, so the expanded
 * panel covers most of it and the marker is only kept clear once it is collapsed.
 */
const isShort = (page: Page) => (page.viewportSize()?.height ?? 720) <= 500;

const intersects = (a: Box, b: Box) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

/** The box of a locator once it has stopped moving. */
async function settledBox(locator: Locator): Promise<Box> {
  let last: Box | null = null;
  let box: Box | null = null;
  await expect
    .poll(
      async () => {
        last = box;
        box = await locator.boundingBox();
        return (
          !!box &&
          !!last &&
          Math.abs(box.y - last.y) < 0.5 &&
          Math.abs(box.height - last.height) < 0.5 &&
          Math.abs(box.x - last.x) < 0.5
        );
      },
      { intervals: [100], message: "the panel should stop moving" },
    )
    .toBe(true);
  return box as unknown as Box;
}

interface Occlusion {
  marker: Box | null;
  map: Box;
  /** Everything floating over the map: the panel and each visible map control. */
  covers: { what: string; box: Box }[];
}

/** Measures the selected marker against the panel and the floating map controls. */
function measureOcclusion(page: Page): Promise<Occlusion> {
  return page.evaluate(() => {
    const toBox = (r: DOMRect) => ({ x: r.left, y: r.top, width: r.width, height: r.height });
    const svg = document.querySelector("#map .loo-marker svg[height='44']");
    const map = document.querySelector("#map");
    if (!map) throw new Error("no map");
    const covers: { what: string; box: { x: number; y: number; width: number; height: number } }[] =
      [];
    const candidates = [
      ...document.querySelectorAll(".toilet-panel, [data-map-control], .map-chrome-top > *"),
    ];
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      // Empty or visually hidden (the freshness notice when there is none).
      if (r.width <= 1 || r.height <= 1) continue;
      const style = getComputedStyle(el);
      if (style.visibility === "hidden" || style.display === "none") continue;
      covers.push({
        what: `${el.tagName.toLowerCase()}.${[...el.classList].join(".")}`,
        box: toBox(r),
      });
    }
    return {
      marker: svg ? toBox(svg.getBoundingClientRect()) : null,
      map: toBox(map.getBoundingClientRect()),
      covers,
    };
  });
}

/**
 * The selected marker is drawn inside the map and its box touches neither the panel nor any
 * floating control. Retried until the map has finished panning (a reveal follows the panel's
 * layout report, which arrives after it renders).
 */
async function expectSelectedMarkerClear(page: Page, when: string) {
  await expect(async () => {
    await waitForMapToSettle(page.locator("#map"));
    const { marker, map, covers } = await measureOcclusion(page);
    expect(marker, `${when}: the selected marker is drawn`).not.toBeNull();
    const m = marker as Box;
    expect(m.y, `${when}: marker inside the map (top)`).toBeGreaterThanOrEqual(map.y);
    expect(m.x, `${when}: marker inside the map (left)`).toBeGreaterThanOrEqual(map.x);
    expect(m.x + m.width, `${when}: marker inside the map (right)`).toBeLessThanOrEqual(
      map.x + map.width,
    );
    expect(m.y + m.height, `${when}: marker inside the map (bottom)`).toBeLessThanOrEqual(
      map.y + map.height,
    );
    const hidden = covers.filter((c) => intersects(m, c.box)).map((c) => c.what);
    expect(hidden, `${when}: the selected marker is covered by`).toEqual([]);
  }).toPass({ timeout: 10_000, intervals: [200, 400, 800] });
}

/**
 * Drags the map by (dx, dy) from `from`, waiting for Leaflet's inertia to die down first. A
 * drag that would take the pointer off the map (and possibly off the screen) is made as a few
 * shorter drags from the same point: on a phone a deep-linked marker sits above the expanded
 * panel, high on the map, so dragging it down to the bottom edge is a long way.
 */
async function dragMap(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  const map = (await page.locator("#map").boundingBox()) as Box;
  const inMap = (x: number, y: number) =>
    x >= map.x + 8 && x <= map.x + map.width - 8 && y >= map.y + 8 && y <= map.y + map.height - 8;
  let pieces = 1;
  while (pieces < 4 && !inMap(from.x + dx / pieces, from.y + dy / pieces)) pieces += 1;
  for (let i = 0; i < pieces; i += 1) {
    await drag(page, from, { x: dx / pieces, y: dy / pieces });
    await waitForMapToSettle(page.locator("#map"));
  }
}

/** Taps (touch projects) or clicks a locator: a real hit-tested user action. */
async function tapOrClick(locator: Locator, testInfo: TestInfo) {
  if (testInfo.project.use.hasTouch) await locator.tap();
  else await locator.click();
}

/** The expanded details (what the expanded panel's Close controls): the scrolling columns. */
async function detailsRegion(page: Page): Promise<Locator> {
  const id = await collapseButton(page).getAttribute("aria-controls");
  expect(id, "the expanded panel's Close names what it controls").toBeTruthy();
  return page.locator(`[id="${id}"]`);
}

test.describe("details panel", () => {
  test("a marker tap opens the panel expanded, with the marker in view and the map still usable", async ({
    page,
    loos,
  }, testInfo) => {
    const loo = await loos.create(
      { location: deepLinkSpot(), openingTimes: OPEN_ALL_DAY, accessible: true },
      "panel tap",
    );
    await page.goto(`/loos/${loo.id}`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    if (!isShort(page)) await expectSelectedMarkerClear(page, "deep link");

    // Close it (Close collapses, then Close closes), then move the toilet to the bottom of the
    // map, where the panel will open, so the tap has to bring the marker back into view. Both
    // icons are anchored at the pin's tip, so the plain marker's tip is where the selected
    // one's was. Collapsing can nudge the map, so measure the marker after it.
    await collapseDetails(page);
    await waitForMapToSettle(page.locator("#map"));
    const before = (await selectedMarker(page).boundingBox()) as Box;
    const tip = { x: before.x + before.width / 2, y: before.y + before.height };
    await closeButton(page).click();
    await expect(detailsPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
    await markerWithTipAt(page, tip);
    const map = (await page.locator("#map").boundingBox()) as Box;
    const target = { x: map.x + map.width / 3, y: map.y + map.height - 40 };
    const grab = { x: map.x + map.width / 2 + 70, y: map.y + map.height / 2 + 30 };
    await dragMap(page, grab, target.x - tip.x, target.y - tip.y);
    const moved = await markerWithTipAt(page, {
      x: tip.x + (target.x - tip.x),
      y: tip.y + (target.y - tip.y),
    });

    await tapOrClick(moved, testInfo);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}$`));
    // Focus goes to the heading, which names the region.
    await expect(detailsPanelHeading(page)).toBeFocused();
    await expect(page.getByRole("region", { name: loo.name ?? "" })).toBeVisible();

    // Expanded: Close (which collapses) and the details in the original's columns.
    await expectDetailsExpanded(page);
    await expect(detailsPanel(page).getByRole("heading", { level: 3 })).toHaveText([
      "Features",
      "Opening Hours",
    ]);
    await expect(detailsPanel(page).getByRole("link", { name: "Directions" })).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Yes, this information is correct" }),
    ).toHaveCount(1);

    // A strip across the bottom of the map.
    const panel = await settledBox(detailsPanel(page));
    expect(Math.round(panel.x)).toBe(Math.round(map.x));
    expect(Math.round(panel.width)).toBe(Math.round(map.width));
    expect(Math.round(panel.y + panel.height)).toBe(Math.round(map.y + map.height));
    // The marker is panned clear of the expanded panel from the start.
    if (!isShort(page)) await expectSelectedMarkerClear(page, "after the tap");

    // The map stays usable above the panel: the free area is the map, and drags pan it.
    const search = (await page.locator("search").boundingBox()) as Box;
    const free = { x: map.x + 30, y: (search.y + search.height + panel.y) / 2 };
    const hit = await page.evaluate(
      ({ x, y }) => !!document.elementFromPoint(x, y)?.closest("#map"),
      free,
    );
    expect(hit, "the map is uncovered above the panel").toBe(true);
    const pane = page.locator("#map .leaflet-map-pane");
    const transform = await pane.evaluate((el) => (el as HTMLElement).style.transform);
    await dragMap(page, free, 0, isShort(page) ? 8 : 40);
    await expect
      .poll(() => pane.evaluate((el) => (el as HTMLElement).style.transform))
      .not.toBe(transform);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);

    // Close collapses it to the name, Directions and Details.
    await collapseDetails(page);
    await expect(detailsToggle(page)).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Yes, this information is correct" }),
    ).toHaveCount(0);
    const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
    const collapsed = await settledBox(detailsPanel(page));
    expect(Math.round(collapsed.y + collapsed.height)).toBe(Math.round(map.y + map.height));
    if (!isShort(page)) {
      // The original's collapsed panel took about 44% of a 390×667 screen, with a two-line
      // name and the buttons stacked.
      expect(collapsed.height, "collapsed, it takes at most 45% of the screen").toBeLessThanOrEqual(
        viewport.height * 0.45,
      );
    }
    await expectSelectedMarkerClear(page, "collapsed");

    // And Details expands it again, focusing its Close.
    await expandDetails(page);
    await expect(collapseButton(page)).toBeFocused();
    await expect(
      page.getByRole("button", { name: "Yes, this information is correct" }),
    ).toHaveCount(1);
    if (!isShort(page)) await expectSelectedMarkerClear(page, "expanded again");
  });

  test("the details scroll inside their cap; Escape collapses, then closes; Close collapses, then closes", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create(
      {
        location: deepLinkSpot(),
        notes: LONG_NOTES,
        openingTimes: WEEKDAYS_AND_WEEKENDS,
        accessible: true,
        babyChange: false,
        men: null,
        noPayment: false,
        paymentDetails: "20p",
      },
      "panel expand",
    );
    await page.goto(`/loos/${loo.id}`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toBeFocused();
    // A deep link opens expanded too, its marker clear of the expanded panel.
    await expectDetailsExpanded(page);
    if (!isShort(page)) await expectSelectedMarkerClear(page, "deep link");

    // The details scroll inside their capped columns, not the page.
    const details = await detailsRegion(page);
    const overflow = await details.evaluate((el) => ({
      overflowY: getComputedStyle(el).overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
    }));
    expect(overflow.overflowY).toBe("auto");
    expect(overflow.clientHeight).toBeLessThanOrEqual(DETAILS_CAP);
    expect(overflow.scrollHeight, "long notes overflow the capped details").toBeGreaterThan(
      overflow.clientHeight,
    );
    await details.evaluate((el) => {
      el.scrollTop = 120;
    });
    await expect.poll(() => details.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
    expect(await page.evaluate(() => document.scrollingElement?.scrollTop ?? 0)).toBe(0);
    // Close stays put above them.
    await expect(collapseButton(page)).toBeInViewport();
    await collapseButton(page).click({ trial: true });

    // Escape inside the panel collapses it first...
    await collapseButton(page).focus();
    await page.keyboard.press("Escape");
    await expect(detailsToggle(page)).toHaveAttribute("aria-expanded", "false");
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}$`));
    // ...and focus stays in the panel, on Details.
    await expect(detailsToggle(page)).toBeFocused();

    // Escape in the search box belongs to the search box, not the panel.
    await page.getByRole("searchbox", { name: "Search for a location" }).focus();
    await page.keyboard.press("Escape");
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    // A second Escape from inside the panel closes it; focus returns to the toilet's marker.
    await detailsPanelHeading(page).focus();
    await page.keyboard.press("Escape");
    await expect(detailsPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
    // The panel hands focus to the map as it closes; the map moves it on to the marker.
    await expect
      .poll(() => page.evaluate(() => !!document.activeElement?.closest(".loo-marker")), {
        message: "focus is back on the marker that opened the panel",
      })
      .toBe(true);

    // The buttons do the same: Close collapses the expanded panel, Close then closes it.
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);
    await collapseButton(page).click();
    await expect(detailsPanel(page)).toHaveAttribute("data-state", "peek");
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}$`));
    await closeButton(page).click();
    await expect(detailsPanel(page)).toHaveCount(0);
    await expect(page).toHaveURL(/\/$/);
  });

  test("a map dragged off the open toilet stays put when the panel collapses and closes", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create(
      { location: deepLinkSpot(), openingTimes: OPEN_ALL_DAY },
      "panel moved away",
    );
    await page.goto(`/loos/${loo.id}`);
    await waitForMap(page);
    await expectDetailsExpanded(page);
    const mapElement = page.locator("#map");
    await waitForMapToSettle(mapElement);

    // Drag the map sideways, from the free area above the panel, until the marker is off it.
    const map = (await mapElement.boundingBox()) as Box;
    const search = (await page.locator("search").boundingBox()) as Box;
    const panel = await settledBox(detailsPanel(page));
    const free = { x: map.x + 30, y: (search.y + search.height + panel.y) / 2 };
    await dragMap(page, free, map.width - 60, 0);
    const pane = page.locator("#map .leaflet-map-pane");
    const paneAt = () => pane.evaluate((el) => (el as HTMLElement).style.transform);
    const dragged = await paneAt();
    const expectMapUnmoved = async (when: string) => {
      await waitForMapToSettle(mapElement);
      expect(await paneAt(), `${when}: the map is where the drag left it`).toBe(dragged);
    };
    const { marker } = await measureOcclusion(page);
    expect(marker, "the selected marker is drawn").not.toBeNull();
    expect((marker as Box).x, "the marker is off the map").toBeGreaterThanOrEqual(
      map.x + map.width,
    );

    // The drag left focus on the map: Escape there collapses the panel...
    await page.keyboard.press("Escape");
    await expect(detailsPanel(page)).toHaveAttribute("data-state", "peek");
    await settledBox(detailsPanel(page));
    await expectMapUnmoved("collapsed");

    // ...and closes it. The marker is out of view, so focus stays on the map.
    await page.keyboard.press("Escape");
    await expect(detailsPanel(page)).toHaveCount(0);
    await expectMapUnmoved("closed");
    await expect(mapElement).toBeFocused();
  });

  test("the verify, edit and report actions are reachable in the details", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({ location: deepLinkSpot(), notes: LONG_NOTES }, "panel actions");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    // The panel opens expanded: the actions are in its details straight away.
    await expectDetailsExpanded(page);

    const panel = detailsPanel(page);
    await expect(panel.getByText("Is this information correct?")).toBeVisible();
    const actions = [
      panel.getByRole("button", { name: "Yes, this information is correct" }),
      panel.getByRole("link", { name: "Edit", exact: true }),
      panel.getByRole("link", { name: "Report a problem" }),
      panel.getByRole("link", { name: "edit this toilet" }),
    ];
    for (const action of actions) {
      await action.scrollIntoViewIfNeeded();
      await expect(action).toBeInViewport();
      // Hit-tested: nothing (the map controls, the panel's edge) covers it.
      await action.click({ trial: true });
    }
    await expect(actions[1]).toHaveAttribute("href", `/loos/${loo.id}/edit`);
    await expect(actions[2]).toHaveAttribute("href", `/loos/${loo.id}/remove`);
    await expect(actions[3]).toHaveAttribute("href", `/loos/${loo.id}/edit`);
  });

  test("the features say who the toilets are for, then the known facilities, and ask for the rest", async ({
    page,
    loos,
    apiToken,
  }) => {
    const groups = async (loo: { id: string; name: string | null }) => {
      await page.goto(`/loos/${loo.id}`);
      await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
      return detailsPanel(page);
    };

    // Women only, a known no, and two unknown answers (RADAR key, Children's toilet).
    const women = await loos.create(
      { women: true, men: false, accessible: true, babyChange: false, noPayment: true },
      "panel groups",
    );
    let panel = await groups(women);
    await expect(panel.getByRole("heading", { level: 3 })).toHaveText([
      "These toilets are for…",
      "Features",
      "Opening Hours",
    ]);
    await expect(panel.getByText("Women only", { exact: true })).toBeVisible();
    const features = panel
      .getByRole("heading", { name: "Features" })
      .locator("xpath=following-sibling::ul[1]")
      .getByRole("listitem");
    await expect(features).toHaveText([/^Accessible/, /^Baby changing/, /^Free/]);
    await expect(features.nth(1).getByLabel("Unavailable")).toBeVisible();
    await expect(panel.getByLabel("Unknown")).toHaveCount(0);
    await expect(panel.getByText("Know more? Add details")).toBeVisible();
    await expect(panel.getByRole("link", { name: "Add details" })).toHaveAttribute(
      "href",
      `/loos/${women.id}/edit`,
    );

    // Every answer known; urinal only for men: one phrase, no Urinal only row, nothing to ask.
    const known = {
      women: false,
      men: true,
      urinalOnly: true,
      allGender: false,
      accessible: false,
      children: false,
      babyChange: false,
      noPayment: true,
    };
    const urinal = await loos.create(known, "panel urinal");
    panel = await groups(urinal);
    await expect(panel.getByText("Men (urinal only)", { exact: true })).toBeVisible();
    await expect(panel.getByRole("listitem").filter({ hasText: "Urinal only" })).toHaveCount(0);
    await expect(panel.getByText(/Know more\?/)).toHaveCount(0);

    // Removed: no features, and no Add details (there is no edit).
    await reportLooViaApi(apiToken, urinal.id, { reason: "permanently_closed" });
    panel = await groups(urinal);
    await expect(panel.getByText(/^Removed from the map/)).toBeVisible();
    await expect(panel.getByRole("heading", { name: "Features" })).toHaveCount(0);
    await expect(panel.getByRole("heading", { name: "These toilets are for…" })).toHaveCount(0);
    await expect(panel.getByText(/Know more\?/)).toHaveCount(0);
  });

  // The links themselves are pinned in ToiletDetailsPanel.test.tsx; what only a browser shows
  // is that a real iPhone's user agent gets Apple Maps.
  test("Directions opens walking directions in Apple Maps on an iPhone", {
    tag: "@iphone",
  }, async ({ page, loos }) => {
    const location = deepLinkSpot();
    const loo = await loos.create({ location }, "panel directions");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    const link = detailsPanel(page).getByRole("link", { name: "Directions" });
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", /noopener/);
    const href = new URL((await link.getAttribute("href")) ?? "");
    expect(`${href.origin}${href.pathname}`).toBe("https://maps.apple.com/");
    expect(href.searchParams.get("daddr")).toBe(`${location.lat},${location.lng}`);
    expect(href.searchParams.get("dirflg")).toBe("w");
  });

  // A short landscape screen is covered below.
  test("the panel spans the bottom of the map, with the map's buttons and attribution above it", {
    tag: "@not-landscape",
  }, async ({ page, loos }) => {
    const loo = await loos.create({ location: deepLinkSpot(), notes: LONG_NOTES }, "panel strip");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    const map = (await page.locator("#map").boundingBox()) as Box;
    const search = (await page.locator("search").boundingBox()) as Box;
    // It opens expanded; then collapsed.
    for (const state of ["expanded", "collapsed"] as const) {
      if (state === "expanded") await expectDetailsExpanded(page);
      else await collapseDetails(page);
      const panel = await settledBox(detailsPanel(page));
      expect(Math.round(panel.width), `${state}: the map's full width`).toBe(Math.round(map.width));
      expect(Math.round(panel.y + panel.height), `${state}: along its bottom`).toBe(
        Math.round(map.y + map.height),
      );
      expect(intersects(panel, search), `${state}: clear of the search bar`).toBe(false);
      for (const control of [
        page.getByRole("link", { name: "Add a toilet here" }),
        page.getByRole("button", { name: "Zoom in" }),
        page.locator(".leaflet-control-attribution"),
      ]) {
        if (!(await control.isVisible())) continue;
        const box = (await control.boundingBox()) as Box;
        expect(box.y + box.height, `${state}: above the panel`).toBeLessThanOrEqual(panel.y + 1);
        await control.click({ trial: true });
      }
      await expectSelectedMarkerClear(page, state);
    }
  });

  test("search suggestions and the filters open over the expanded panel, not under it", {
    tag: "@desktop",
  }, async ({ page, loos }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Never the real geocoder: eight places, so the list reaches its full height.
    await page.route(/\/api\/geocode(\?|$)/, (route) =>
      route.fulfill({
        json: {
          results: Array.from({ length: 8 }, (_, i) => ({
            label: `Place ${i + 1}, Somewhere, England`,
            lat: 51.5 + i / 100,
            lng: -0.1,
            kind: "place",
          })),
          attribution: "© OpenStreetMap contributors",
        },
      }),
    );
    const loo = await loos.create(
      { location: deepLinkSpot(), accessible: true },
      "panel under search",
    );
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);

    /** Whether the middle of the element, scrolled into view, is what the pointer would hit. */
    const onTop = async (locator: Locator) => {
      await locator.evaluate((el) => el.scrollIntoView({ block: "nearest" }));
      return isOnTop(locator);
    };

    const searchbox = page.getByRole("searchbox", { name: "Search for a location" });
    await searchbox.fill("Somewhere");
    await searchbox.press("Enter");
    const suggestions = page
      .getByRole("list", { name: "Location suggestions" })
      .getByRole("button");
    await expect(suggestions).toHaveCount(8);
    expect(await onTop(suggestions.last()), "the last suggestion is above the panel").toBe(true);

    await page.getByRole("button", { name: /^Filters/ }).click();
    const accessible = page.getByRole("button", { name: "Accessible", exact: true });
    await accessible.click();
    const reset = page.getByRole("button", { name: "Reset filters" });
    await expect(reset).toBeVisible();
    await expectDetailsExpanded(page);
    expect(await onTop(reset), "Reset filters is above the panel").toBe(true);
    await reset.click();
  });

  test("on a landscape phone a toilet with notices keeps Directions reachable and its marker clear", {
    tag: "@landscape",
  }, async ({ page, loos }) => {
    const loo = await loos.create(
      { location: deepLinkSpot(), notes: LONG_NOTES, openingTimes: WEEKDAYS_AND_WEEKENDS },
      "panel landscape notices",
    );
    // A notice below the name (a pending suggestion remembered in this browser), and the
    // "your changes are live" toast (?saved=1), which is outside the panel.
    await page.addInitScript(({ key, entry }) => localStorage.setItem(key, entry), {
      key: `toiletmap-pending:${loo.id}`,
      // `account: null`: made signed out, as this visitor is.
      entry: JSON.stringify({
        kind: "edit",
        pendingId: "",
        at: new Date().toISOString(),
        account: null,
      }),
    });
    await page.goto(`/loos/${loo.id}?saved=1`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    const panel = detailsPanel(page);
    await expect(toasts(page).getByText(SAVED_BANNER_TEXT)).toBeVisible();
    await expect(panel.getByText(SAVED_BANNER_TEXT)).toHaveCount(0);
    await expect(panel.getByText(/You suggested a change to this toilet/)).toBeAttached();

    const directions = panel.getByRole("link", { name: "Directions" });
    // It opens expanded; then collapsed.
    for (const state of ["expanded", "collapsed"] as const) {
      if (state === "expanded") {
        await expectDetailsExpanded(page);
        // The details below don't take its place: scroll to the bottom, then back up to it.
        const details = await detailsRegion(page);
        await details.evaluate((el) => {
          el.scrollTop = el.scrollHeight;
        });
      } else {
        await collapseDetails(page);
      }
      await directions.scrollIntoViewIfNeeded();
      await expect(directions, `${state}: Directions is on screen`).toBeInViewport();
      const box = (await panel.boundingBox()) as Box;
      const link = (await directions.boundingBox()) as Box;
      expect(link.y, `${state}: Directions is inside the panel (top)`).toBeGreaterThanOrEqual(
        box.y - 1,
      );
      expect(
        link.y + link.height,
        `${state}: Directions is inside the panel (bottom)`,
      ).toBeLessThanOrEqual(box.y + box.height + 1);
      await directions.click({ trial: true });
      if (state === "collapsed") await expectSelectedMarkerClear(page, `landscape ${state}`);
      await expectNoHorizontalOverflow(page);
    }
  });
});
