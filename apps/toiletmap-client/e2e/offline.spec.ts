import type { Page } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import {
  closeButton,
  collapseDetails,
  deepLinkSpot,
  detailsPanel,
  detailsPanelHeading,
  mapCacheHas,
  markerWithTipAt,
  selectedMarker,
  syncUntil,
  waitForMap,
  waitForMapToSettle,
} from "./support/map";

/**
 * Toilets open with no connection: one opened before shows the details saved on the device
 * (and says so), one never opened shows the basic panel built from the map data, and the
 * details replace it once the connection is back. Desktop only (playwright.config.ts): it is
 * about data, not the screen.
 */

/** IndexedDB key of the saved details (src/api/constants.ts SAVED_LOO_DETAILS_KEY). */
const SAVED_DETAILS_KEY = "loo-details-v1";
/** LooMap messages.ts BASIC_OFFLINE_MESSAGE. */
const BASIC_OFFLINE_TEXT = "You're offline — full details aren't available";
/** How far east of A toilet B is: well clear of A's cluster radius at street zoom. */
const B_EAST_DEGREES = 0.006;

/** The ids whose details are saved in this browser (idb-keyval's default store). */
function savedDetailIds(page: Page): Promise<string[]> {
  return page.evaluate(
    (key) =>
      new Promise<string[]>((resolve, reject) => {
        const open = indexedDB.open("keyval-store");
        open.onupgradeneeded = () => open.result.createObjectStore("keyval");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db.transaction("keyval", "readonly").objectStore("keyval").get(key);
          request.onsuccess = () => {
            db.close();
            const entries = (request.result as { entries?: Record<string, unknown> } | undefined)
              ?.entries;
            resolve(Object.keys(entries ?? {}));
          };
          request.onerror = () => {
            db.close();
            reject(request.error);
          };
        };
      }),
    SAVED_DETAILS_KEY,
  );
}

/** The zoom the map last remembered (mapView.ts MAP_VIEW_STORAGE_KEY). */
const rememberedZoom = (page: Page) =>
  page.evaluate(() => {
    const raw = localStorage.getItem("toiletmap-map-view");
    return raw ? (JSON.parse(raw) as { zoom: number }).zoom : null;
  });

/** The selected marker's tip (bottom centre), once the map has stopped moving. */
async function selectedTip(page: Page) {
  await waitForMapToSettle(page.locator("#map"));
  const box = await selectedMarker(page).boundingBox();
  if (!box) throw new Error("no selected marker");
  return { x: box.x + box.width / 2, y: box.y + box.height };
}

test("toilets open offline: saved details, else the basic panel, replaced once back online", async ({
  page,
  context,
  loos,
}) => {
  const spot = deepLinkSpot();
  const a = await loos.create({ location: spot }, "offline saved");
  const b = await loos.create(
    {
      location: { lat: spot.lat, lng: Number((spot.lng + B_EAST_DEGREES).toFixed(6)) },
      accessible: true,
      babyChange: true,
      noPayment: true,
    },
    "offline basic",
  );

  // Open A, which saves its details on the device, and make sure the map has B too.
  await page.goto(`/loos/${a.id}`);
  await waitForMap(page);
  await expect(detailsPanelHeading(page)).toHaveText(a.name ?? "");
  await syncUntil(page, async () => {
    expect(await mapCacheHas(page, b.id)).toBe(true);
  });
  await expect.poll(() => savedDetailIds(page)).toContain(a.id);
  expect(await savedDetailIds(page)).not.toContain(b.id);
  // Collapsing can nudge the map: measure A after it, then close.
  await collapseDetails(page);
  const tipA = await selectedTip(page);
  await closeButton(page).click();
  await expect(detailsPanel(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  const zoom = await rememberedZoom(page);
  expect(zoom).not.toBeNull();

  // A new visit, then the connection goes. The map opens where it was left.
  await page.reload();
  await waitForMap(page);
  const markerA = await markerWithTipAt(page, tipA);
  await context.setOffline(true);

  // A: the details saved on the earlier visit, saying so.
  await markerA.dispatchEvent("click");
  await expect(detailsPanelHeading(page)).toHaveText(a.name ?? "");
  await expect(detailsPanel(page)).toContainText(
    /Offline — showing details saved on \d{1,2} [A-Z][a-z]+ \d{4}/,
  );

  // B: never opened, so only what the map data knows. A was revealed above the panel; B is
  // due east of it, so the same distance to the right at this zoom.
  const openA = await selectedTip(page);
  const dx = (B_EAST_DEGREES / 360) * 256 * 2 ** (zoom as number);
  await (await markerWithTipAt(page, { x: openA.x + dx, y: openA.y })).dispatchEvent("click");
  await expect(detailsPanelHeading(page)).toHaveText("Unnamed Toilet");
  await expect(page).toHaveURL(new RegExp(`/loos/${b.id}$`));
  const panel = detailsPanel(page);
  await expect(panel).toContainText(BASIC_OFFLINE_TEXT);
  await expect(panel.getByRole("button", { name: "Try again" })).toBeVisible();
  // Only the features its filter mask has, each a yes.
  await expect(panel.getByRole("listitem")).toHaveText([/Accessible/, /Baby changing/, /Free/]);
  await expect(panel.getByLabel("Available")).toHaveCount(3);
  await expect(panel.getByRole("link", { name: "Directions" })).toBeVisible();
  await expect(panel.getByText("Opening Hours")).toHaveCount(0);
  await expect(panel.getByText(/Unknown|Not known/)).toHaveCount(0);
  await expect(page.getByText("We couldn't load that toilet. Please try again.")).toHaveCount(0);

  // Back online: B's details replace the basic panel in place.
  await context.setOffline(false);
  await expect(detailsPanelHeading(page)).toHaveText(b.name ?? "");
  await expect(panel).not.toContainText(BASIC_OFFLINE_TEXT);
  await expect(page).toHaveURL(new RegExp(`/loos/${b.id}$`));
});
