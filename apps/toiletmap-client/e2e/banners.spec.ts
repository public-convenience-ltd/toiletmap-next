import type { Locator, Page, TestInfo } from "@playwright/test";
import { expect, test } from "./support/fixtures";
import { looForm, SAVED_BANNER_TEXT, toasts } from "./support/form";
import { waitForIsland } from "./support/islands";
import {
  collapseDetails,
  detailsPanel,
  detailsPanelHeading,
  expectDetailsExpanded,
  firstUnobscuredMarker,
  waitForMap,
  waitForMapToSettle,
} from "./support/map";

/**
 * Screenshots of every kind of banner (the design system's Notice and Toast) where the site
 * shows them, for reviewing their look and placement. Saved to
 * test-results/screenshots/<project>/banners-*.png (CI's "ui-screenshots" artifact): the whole
 * viewport, and a close-up of the banner with a margin round it ("-zoom"). Not compared pixel
 * by pixel (see screenshots.spec.ts).
 */

const dir = (testInfo: TestInfo) => `test-results/screenshots/${testInfo.project.name}`;

/** Lets entrance animations finish, as screenshots.spec.ts does. */
const settle = (page: Page) =>
  page.evaluate(async () => {
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
    const finite = document
      .getAnimations()
      .filter(
        (animation) => animation.effect?.getComputedTiming().endTime !== Number.POSITIVE_INFINITY,
      );
    await Promise.all(finite.map((animation) => animation.finished.catch(() => undefined)));
  });

/** The viewport, then (with `zoom`) the banner and 24px round it, clamped to the viewport. */
async function shot(page: Page, testInfo: TestInfo, name: string, zoom?: Locator) {
  await settle(page);
  const options = { animations: "disabled", caret: "hide" } as const;
  await page.screenshot({ ...options, path: `${dir(testInfo)}/banners-${name}.png` });
  if (!zoom) return;
  const b = await zoom.boundingBox();
  const view = page.viewportSize();
  if (!b || !view) return;
  const margin = 24;
  const x = Math.max(0, b.x - margin);
  const y = Math.max(0, b.y - margin);
  const clip = {
    x,
    y,
    width: Math.min(view.width, b.x + b.width + margin) - x,
    height: Math.min(view.height, b.y + b.height + margin) - y,
  };
  if (clip.width <= 0 || clip.height <= 0) return;
  await page.screenshot({ ...options, clip, path: `${dir(testInfo)}/banners-${name}-zoom.png` });
}

/** Somewhere with no toilets at all: the North Sea (as in layout.spec.ts). */
const EMPTY_VIEW = { lat: 54.8, lng: 3.5, zoom: 15 };

const openEmptyView = (page: Page) =>
  page.addInitScript((view) => {
    localStorage.setItem("toiletmap-map-view", JSON.stringify(view));
  }, EMPTY_VIEW);

/** A notched phone: the insets emulation doesn't give, stubbed where the DS defines them. */
const stubInsets = (page: Page, insets: Record<"top" | "right" | "bottom" | "left", string>) =>
  page.evaluate((values) => {
    for (const [side, value] of Object.entries(values)) {
      document.documentElement.style.setProperty(`--safe-${side}`, value);
    }
  }, insets);

const isLandscape = (page: Page) => {
  const view = page.viewportSize();
  return !!view && view.width > view.height;
};

const NOTCH = (page: Page) =>
  isLandscape(page)
    ? { top: "0px", right: "47px", bottom: "21px", left: "47px" }
    : { top: "47px", right: "0px", bottom: "34px", left: "0px" };

test.describe("banner screenshots @screenshots", () => {
  test("map: the saved toast over an open panel", async ({ page, loos }, testInfo) => {
    const loo = await loos.create({}, "banner saved toast");
    await page.goto(`/loos/${loo.id}?saved=1`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    const toast = toasts(page).locator(".toast").first();
    await expect(toast).toContainText(SAVED_BANNER_TEXT);
    await waitForMapToSettle(page.locator("#map"));
    await shot(page, testInfo, "01-map-saved-toast", toast);
  });

  test("map: a warning toast with no panel, then with notch insets", async ({ page }, testInfo) => {
    await page.goto("/");
    await waitForMap(page);
    // The toilet's details answer 404: the map says it wasn't found.
    await page.route(
      (url) => /^\/api\/loos\/[0-9a-f]{24}$/.test(url.pathname),
      (route) => route.fulfill({ status: 404, json: { message: "not found" } }),
    );
    const marker = await firstUnobscuredMarker(page);
    await marker.click();
    const toast = toasts(page).locator(".toast").first();
    await expect(toast).toContainText("We couldn't find that toilet.");
    await waitForMapToSettle(page.locator("#map"));
    await shot(page, testInfo, "02-map-warning-toast", toast);

    await stubInsets(page, NOTCH(page));
    await waitForMapToSettle(page.locator("#map"));
    await expect(toast).toBeVisible();
    await shot(page, testInfo, "03-map-warning-toast-notch", toast);
  });

  test("map: the empty state", async ({ page }, testInfo) => {
    await openEmptyView(page);
    await page.goto("/");
    await waitForMap(page);
    const notice = page.locator(".map-empty-notice .notice");
    await expect(notice).toContainText("No toilets here yet.");
    await shot(page, testInfo, "04-map-empty-notice", notice);
  });

  test("map: a failed first load, with Retry", async ({ page }, testInfo) => {
    await openEmptyView(page);
    await page.route(/\/api\/loos\/(updates|dump)(\?|$)/, (route) =>
      route.fulfill({ status: 503, json: { message: "unavailable" } }),
    );
    await page.goto("/");
    await waitForMap(page);
    const notice = page.locator(".map-freshness-notice .notice");
    await expect(notice).toContainText(/^Couldn't load toilets/);
    await shot(page, testInfo, "05-map-freshness-notice", notice);
  });

  test("panel: the verify confirmation", async ({ page, loos }, testInfo) => {
    const loo = await loos.create({}, "banner verify");
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);
    await page.getByRole("button", { name: "Yes, this information is correct" }).click();
    const notice = detailsPanel(page).locator(".notice--success");
    await expect(notice).toContainText("Thanks!");
    // The verify block: the question, "No? Edit", the message and the line after it.
    const block = page
      .locator(".toilet-panel p")
      .filter({ hasText: "Is this information correct?" });
    await block.scrollIntoViewIfNeeded();
    await notice.scrollIntoViewIfNeeded();
    await waitForMapToSettle(page.locator("#map"));
    await shot(page, testInfo, "06-panel-verified", notice.locator("xpath=../.."));
  });

  test("panel: a verify error", async ({ page, loos }, testInfo) => {
    const loo = await loos.create({}, "banner verify error");
    await page.route(/\/api\/loos\/[0-9a-f]{24}\/verify$/, (route) =>
      route.fulfill({ status: 500, json: { message: "error" } }),
    );
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);
    await page.getByRole("button", { name: "Yes, this information is correct" }).click();
    const notice = detailsPanel(page).locator(".notice--error");
    await expect(notice).toBeVisible();
    await notice.scrollIntoViewIfNeeded();
    await waitForMapToSettle(page.locator("#map"));
    await shot(page, testInfo, "07-panel-verify-error", notice.locator("xpath=../.."));
  });

  test("panel: a pending suggestion and the freshness notice, expanded and collapsed", async ({
    page,
    loos,
  }, testInfo) => {
    const loo = await loos.create({}, "banner panel notices");
    // A suggestion remembered in this browser (as in panel.spec.ts) and a failed map sync.
    await page.addInitScript(({ key, entry }) => localStorage.setItem(key, entry), {
      key: `toiletmap-pending:${loo.id}`,
      entry: JSON.stringify({
        kind: "edit",
        pendingId: "",
        at: new Date().toISOString(),
        account: null,
      }),
    });
    await page.route(/\/api\/loos\/(updates|dump)(\?|$)/, (route) =>
      route.fulfill({ status: 503, json: { message: "unavailable" } }),
    );
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);
    const panel = detailsPanel(page);
    await expect(panel.getByText(/You suggested a change to this toilet/)).toBeVisible();
    await expect(panel.getByText(/^Couldn't load toilets/)).toBeVisible();
    const notices = panel.locator(".notice").first().locator("xpath=..");
    await waitForMapToSettle(page.locator("#map"));
    await shot(page, testInfo, "08-panel-notices-expanded", notices);

    await collapseDetails(page);
    await waitForMapToSettle(page.locator("#map"));
    await shot(page, testInfo, "09-panel-notices-collapsed", panel);
  });

  test("add form: the error summary", { tag: "@not-landscape" }, async ({ page }, testInfo) => {
    await page.goto("/loos/add");
    const form = looForm(page);
    await expect(form.heading).toHaveText("Add a toilet");
    await form.name.fill("Banner screenshot");
    await form.save.click();
    const summary = page.locator(".notice--error").first();
    await expect(summary).toContainText("There's a problem");
    await shot(page, testInfo, "10-add-form-error", summary);
    const info = page.locator(".notice--info").first();
    if (await info.isVisible()) {
      await info.scrollIntoViewIfNeeded();
      await shot(page, testInfo, "11-add-form-info", info);
    }
  });

  test("feedback: the error summary", { tag: "@not-landscape" }, async ({ page }, testInfo) => {
    await page.goto("/feedback");
    await waitForIsland(page, "form[action='/feedback']");
    const info = page.locator(".notice").first();
    if (await info.isVisible()) await shot(page, testInfo, "12-feedback-info", info);
    await page.getByRole("button", { name: "Send feedback" }).click();
    const summary = page.locator(".notice--error").first();
    await expect(summary).toBeVisible();
    await shot(page, testInfo, "13-feedback-error", summary);
  });

  test(
    "design system: every notice and toast",
    { tag: "@not-landscape" },
    async ({ page }, testInfo) => {
      await page.goto("/dev/components");
      await waitForIsland(page, "#notice-title");
      const notices = page.locator('section[aria-labelledby="notice-title"]');
      await notices.scrollIntoViewIfNeeded();
      await settle(page);
      await notices.screenshot({
        path: `${dir(testInfo)}/banners-14-ds-notices.png`,
        animations: "disabled",
        caret: "hide",
      });

      await page.getByRole("button", { name: "Toast with an action" }).click();
      await page.getByRole("button", { name: "Sticky warning toast" }).click();
      const list = page.getByRole("list", { name: "Notifications" });
      await expect(list.locator(".toast")).toHaveCount(2);
      // Keep the pointer off the toasts (hover would pause them and show the hover state).
      await page.mouse.move(0, 0);
      await shot(page, testInfo, "15-ds-toasts-bottom", list);
      await page.getByRole("button", { name: /^Move toasts to the top/ }).click();
      await shot(page, testInfo, "16-ds-toasts-top", list);
      // The dismiss button with keyboard focus.
      await list.getByRole("button", { name: "Dismiss" }).first().focus();
      await shot(page, testInfo, "17-ds-toast-dismiss-focus", list);
    },
  );
});
