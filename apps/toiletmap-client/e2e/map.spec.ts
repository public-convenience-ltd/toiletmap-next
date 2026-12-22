import { getLoo } from "./support/api";
import { expect, test } from "./support/fixtures";
import { box } from "./support/form";
import { isOnTop } from "./support/layout";
import {
  closeCollapsedWithEscape,
  collapseDetailsWithEscape,
  deepLinkSpot,
  detailsPanelHeading,
  firstUnobscuredMarker,
  markerAt,
  remembersViewAt,
  waitForMap,
  waitForMapToSettle,
} from "./support/map";

/**
 * Ported from legacy cypress/e2e/{desktop,mobile}/index.cy.ts: the map renders
 * markers, a marker opens the details panel, and deep links work. Also the map's place
 * search and filters.
 */

/**
 * A random spot in the English Channel, for a test that counts the markers around it: no
 * seed rows, and away from the other fixtures (support/api.ts, deepLinkSpot).
 */
const seaSpot = () => ({
  lat: Number((49.9 + Math.random() * 0.2).toFixed(6)),
  lng: Number((-4.0 + Math.random() * 1.0).toFixed(6)),
});

test.describe("map", () => {
  test("a place search moves the map there; a filter hides the toilets without that feature", {
    tag: "@desktop",
  }, async ({ page, loos }) => {
    const spot = seaSpot();
    // About 450 m apart: two markers either side of the place, never one cluster at zoom 15.
    await loos.create({ location: spot, accessible: true }, "map search accessible");
    await loos.create(
      { location: { lat: spot.lat + 0.004, lng: spot.lng }, accessible: false },
      "map search other",
    );
    const place = { lat: spot.lat + 0.002, lng: spot.lng };
    // Never the real geocoder: one place, with the attribution Nominatim's results carry.
    const searches: URL[] = [];
    await page.route(/\/api\/geocode(\?|$)/, (route) => {
      searches.push(new URL(route.request().url()));
      return route.fulfill({
        json: {
          results: [{ label: "Testport, Devon, England", ...place, kind: "place" }],
          attribution: "© OpenStreetMap contributors",
        },
      });
    });

    await page.goto("/");
    await waitForMap(page);
    const searchbox = page.getByRole("searchbox", { name: "Search for a location" });
    await searchbox.fill("Testport");
    // A place name is only looked up on Enter (no autocomplete from Nominatim).
    await searchbox.press("Enter");
    const suggestion = page
      .getByRole("list", { name: "Location suggestions" })
      .getByRole("button", { name: "Testport, Devon, England" });
    await expect(suggestion).toBeVisible();
    await expect(page.getByText(/^Search results © OpenStreetMap contributors/)).toBeVisible();
    expect(searches.map((url) => url.searchParams.get("mode"))).toEqual([null]);
    await suggestion.click();

    // The map is centred on the place: the view it remembers, where the header's "Add a
    // toilet" opens the add form on a wide screen, follows its centre.
    await expect.poll(() => remembersViewAt(page, place)).toBe(true);
    const markers = page.locator("#map .loo-marker");
    await expect(markers).toHaveCount(2);

    // Accessible only: the other toilet (north of the place) goes.
    await page.getByRole("button", { name: "Filters", exact: true }).click();
    // Automatic is stored but not offered as a filter.
    await expect(page.getByRole("button", { name: "Accessible", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Automatic", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Accessible", exact: true }).click();
    await expect(page.getByRole("button", { name: "Filters (1 active)" })).toBeVisible();
    await expect(markers).toHaveCount(1);
    const map = await box(page.locator("#map"));
    const kept = await box(markers.first());
    expect(kept.y + kept.height, "the accessible toilet, south of the place").toBeGreaterThan(
      map.y + map.height / 2,
    );

    await page.getByRole("button", { name: "Reset filters" }).click();
    await expect(markers).toHaveCount(2);
  });

  test("home page renders the map with markers or clusters", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveTitle("Find public toilets near you – Toilet Map");
    await waitForMap(page);
    await expect(page.locator("#map .loo-marker, #map .marker-cluster").first()).toBeVisible();
  });

  test("a first visit whose map data fails to load says so, and Retry brings the toilets", {
    tag: "@desktop",
  }, async ({ page }) => {
    // A new context: nothing saved, so the map has only the dump to show.
    await page.route(/\/api\/loos\/(updates|dump)(\?|$)/, (route) =>
      route.fulfill({ status: 503, json: { message: "unavailable" } }),
    );
    await page.goto("/");
    await waitForMap(page);
    const notice = page.locator(".map-freshness-notice");
    await expect(notice).toContainText("Couldn't load toilets");
    await expect(notice).not.toContainText("saved data");
    const markers = page.locator("#map .loo-marker, #map .marker-cluster");
    await expect(markers).toHaveCount(0);

    await page.unrouteAll();
    await notice.getByRole("button", { name: "Retry" }).click();
    await expect(markers.first()).toBeVisible();
    await expect(notice).toHaveText("");
  });

  test("/loos/:id deep link opens the details panel; Escape collapses, then closes it; a marker reopens it", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({ location: deepLinkSpot() }, "map deep link");

    await page.goto(`/loos/${loo.id}`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");

    // The selected toilet's marker is drawn highlighted (taller icon).
    const highlighted = page.locator("#map .loo-marker svg[height='44']");
    await expect(highlighted).toHaveCount(1);

    // It opens expanded: Escape collapses it first, then closes it. Collapsing can nudge the
    // map (the marker is kept clear of the smaller panel), so measure the marker after it.
    await collapseDetailsWithEscape(page);
    await waitForMapToSettle(page.locator("#map"));
    const box = await highlighted.boundingBox();
    if (!box) throw new Error("highlighted marker has no bounding box");
    await closeCollapsedWithEscape(page);
    await expect(page).toHaveURL(/\/$/);

    // The deep link left the marker clear of the floating controls (see the test below), so
    // a real (hit-tested) click reopens it. Both icons are anchored at the pin's tip, so the
    // plain marker sits where the highlighted one did.
    // Wait for the plain marker to be drawn there and the map to stop moving first, then
    // click it where it is now (a click measured too early could miss it in WebKit).
    await waitForMapToSettle(page.locator("#map"));
    const plain = await markerAt(page, box);
    await expect(async () => {
      const now = await plain.boundingBox();
      if (!now) throw new Error("the plain marker has no bounding box");
      await page.mouse.click(now.x + now.width / 2, now.y + now.height - 12);
      await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "", { timeout: 2_000 });
    }).toPass({ timeout: 10_000 });
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}$`));
  });

  test("clicking a marker opens the panel for that toilet", async ({ page }) => {
    await page.goto("/");
    await waitForMap(page);
    // Relies on the (read-only) seed rows in central London, the default view.
    const marker = await firstUnobscuredMarker(page);
    await marker.click();

    await expect(page).toHaveURL(/\/loos\/[0-9a-f]{24}$/);
    const id = new URL(page.url()).pathname.split("/").pop() ?? "";
    const loo = await getLoo(id);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "Unnamed Toilet");
  });

  // The map pans the selected marker clear of the details panel and the floating controls
  // (LooMap revealSelected).
  test("deep-linked toilet's marker is not hidden behind the map controls", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({ location: deepLinkSpot() }, "map marker visible");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    const marker = page.locator("#map .loo-marker svg[height='44']");
    await expect(marker).toHaveCount(1);
    await waitForMapToSettle(page.locator("#map"));
    await expect(marker).toBeInViewport();
    expect(
      await isOnTop(page.locator("#map .loo-marker:has(svg[height='44'])"), { x: 0.5, y: 1 / 3 }),
      "the selected marker should not be covered by other UI",
    ).toBe(true);
  });
});
