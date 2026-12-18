import type { Locator, Page, TestInfo } from "@playwright/test";
import { authedTest, expect, test } from "./support/fixtures";
import { box, looForm, SAVED_BANNER_TEXT, toasts } from "./support/form";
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
 * by pixel (see screenshots.spec.ts); what can be said without pixels is asserted instead: a
 * dismiss button's size and line, a map toast's place, and that answering "Yes" moves nothing
 * (its thanks is a toast; the button shows a tick for a while).
 */

/** How long "Yes" shows its tick: VERIFIED_TICK_MS in src/components/ToiletDetailsPanel/index.tsx. */
const VERIFIED_TICK_MS = 3_000;

type Box = Awaited<ReturnType<typeof box>>;

/** Two boxes the same to within 1px (sub-pixel layout). */
function expectSameBox(actual: Box, expected: Box, what: string) {
  for (const side of ["x", "y", "width", "height"] as const) {
    expect(Math.abs(actual[side] - expected[side]), `${what}: ${side}`).toBeLessThanOrEqual(1);
  }
}

/** Two elements that don't overlap. */
async function expectApart(a: Locator, b: Locator) {
  const [p, q] = await Promise.all([box(a), box(b)]);
  const overlap =
    p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
  expect(overlap, "the toast is clear of what it would cover").toBe(false);
}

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

/** A point on the map clear of the panel and its controls, for the pointer while shots are taken. */
async function offThePanel(page: Page): Promise<[number, number]> {
  const map = await box(page.locator("#map"));
  return [map.x + 2, map.y + 2];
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

/**
 * The dismiss (×) button of a notice or toast: at least the minimum touch target, inside its
 * plate, and centred on the first line of text (to within 2px: a title's line is a little
 * shorter than the body's).
 */
async function expectDismissOnFirstLine(notice: Locator) {
  const geometry = await notice.evaluate((el) => {
    const plate = el.closest(".notice") ?? el;
    const button = plate.querySelector(".notice__dismiss");
    const first = plate.querySelector(".notice__title, .notice__content");
    if (!button || !first) throw new Error("no dismiss button or text");
    const tapMin = Number.parseFloat(
      getComputedStyle(document.documentElement).getPropertyValue("--tap-min"),
    );
    const line = Number.parseFloat(getComputedStyle(first).lineHeight);
    const b = button.getBoundingClientRect();
    const p = plate.getBoundingClientRect();
    const t = first.getBoundingClientRect();
    return {
      tapMin,
      width: b.width,
      height: b.height,
      inside: b.top >= p.top && b.bottom <= p.bottom && b.right <= p.right,
      offCentre: Math.abs(b.top + b.height / 2 - (t.top + line / 2)),
    };
  });
  expect(geometry.width, "the dismiss button's width").toBeGreaterThanOrEqual(geometry.tapMin);
  expect(geometry.height, "the dismiss button's height").toBeGreaterThanOrEqual(geometry.tapMin);
  expect(geometry.inside, "the dismiss button is inside its plate").toBe(true);
  expect(geometry.offCentre, "the dismiss button is centred on the first line").toBeLessThanOrEqual(
    2,
  );
}

/**
 * A map toast: below the header (the top of the map), inside the viewport and its side insets,
 * and, from 768px with no panel open, below the search bar and centred in the map.
 */
async function expectMapToastPlaced(toast: Locator, { panelOpen = false } = {}) {
  const geometry = await toast.evaluate((el) => {
    const read = (name: string) =>
      Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
    const t = el.getBoundingClientRect();
    const map = document.querySelector("#map")?.getBoundingClientRect();
    const search = document
      .querySelector('search[aria-label="Map search and filters"]')
      ?.getBoundingClientRect();
    if (!map || !search) throw new Error("map chrome not found");
    return {
      top: t.top,
      left: t.left,
      right: t.right,
      centre: t.left + t.width / 2,
      mapTop: map.top,
      mapCentre: map.left + map.width / 2,
      searchBottom: search.bottom,
      safeLeft: read("--safe-left"),
      safeRight: read("--safe-right"),
      viewportWidth: document.documentElement.clientWidth,
    };
  });
  expect(geometry.top, "the toast is below the header").toBeGreaterThanOrEqual(geometry.mapTop);
  expect(geometry.left, "clear of the left inset").toBeGreaterThanOrEqual(geometry.safeLeft);
  expect(geometry.right, "clear of the right inset").toBeLessThanOrEqual(
    geometry.viewportWidth - geometry.safeRight,
  );
  if (!panelOpen && geometry.viewportWidth >= 768) {
    expect(geometry.top, "below the search bar").toBeGreaterThanOrEqual(geometry.searchBottom);
    expect(
      Math.abs(geometry.centre - geometry.mapCentre),
      "centred in the map",
    ).toBeLessThanOrEqual(1);
  }
}

test.describe("banner screenshots @screenshots", () => {
  test("map: the saved toast over an open panel", async ({ page, loos }, testInfo) => {
    const loo = await loos.create({}, "banner saved toast");
    await page.goto(`/loos/${loo.id}?saved=1`);
    await waitForMap(page);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    const toast = toasts(page).locator(".toast").first();
    await expect(toast).toContainText(SAVED_BANNER_TEXT);
    await waitForMapToSettle(page.locator("#map"));
    await expectMapToastPlaced(toast, { panelOpen: true });
    await expectDismissOnFirstLine(toast);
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
    // The pointer on its text pauses its timer for the rest of the test.
    await toast.getByText("We couldn't find that toilet.").hover();
    await waitForMapToSettle(page.locator("#map"));
    await expectMapToastPlaced(toast);
    await expectDismissOnFirstLine(toast);
    await shot(page, testInfo, "02-map-warning-toast", toast);

    await stubInsets(page, NOTCH(page));
    await waitForMapToSettle(page.locator("#map"));
    await expect(toast).toBeVisible();
    // The header grows by the top inset and the toasts move with it.
    await expect(() => expectMapToastPlaced(toast)).toPass();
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
    const panel = detailsPanel(page);
    const yes = panel.getByRole("button", { name: "Yes, this information is correct" });
    await yes.scrollIntoViewIfNeeded();
    await waitForMapToSettle(page.locator("#map"));
    const before = await box(yes);
    await page.mouse.click(before.x + before.width / 2, before.y + before.height / 2);
    // The thanks is a toast; "Yes" shows a tick for a while and stays as it was, so nothing
    // moves under the pointer that pressed it.
    const tick = yes.locator('.icon:has(use[href$="#check"])');
    await expect(tick).toBeVisible();
    expectSameBox(await box(yes), before, "Yes with its tick");
    const toast = toasts(page).locator(".toast").filter({ hasText: "Thanks!" });
    await expect(toast).toBeVisible();
    // The pointer onto the toast's text: off "Yes", and the toast's timer pauses meanwhile.
    await toast.getByText("Thanks!").hover();
    await shot(page, testInfo, "06-panel-verified", yes.locator("xpath=../.."));
    expect(await tick.isVisible(), "the tick was up for the screenshot").toBe(true);

    const question = panel.getByText("Is this information correct?");
    const edit = panel.getByRole("link", { name: "Edit", exact: true });
    await expect(question).toBeVisible();
    await expect(panel.getByText(/No\?/)).toBeVisible();
    await expect(edit).toBeVisible();
    await expectMapToastPlaced(toast, { panelOpen: true });
    // On a landscape phone the sheet leaves only the search bar's strip of map, so the toast
    // sits on the sheet's top edge; there it must still leave the question and its buttons.
    for (const target of isLandscape(page) ? [question, yes, edit] : [panel]) {
      await expectApart(toast, target);
    }

    await expect(tick, "the tick goes").toHaveCount(0, { timeout: VERIFIED_TICK_MS + 2_000 });
    expectSameBox(await box(yes), before, "Yes after its tick");
    await expect(yes).toBeEnabled();
  });

  test("panel: a verify error", async ({ page, loos }, testInfo) => {
    const loo = await loos.create({}, "banner verify error");
    await page.route(/\/api\/loos\/[0-9a-f]{24}\/verify$/, (route) =>
      route.fulfill({ status: 500, json: { message: "error" } }),
    );
    await page.goto(`/loos/${loo.id}`);
    await expect(detailsPanelHeading(page)).toHaveText(loo.name ?? "");
    await expectDetailsExpanded(page);
    const yesButton = page.getByRole("button", { name: "Yes, this information is correct" });
    await yesButton.click();
    const notice = detailsPanel(page).locator(".notice--error");
    await expect(notice).toBeVisible();
    await page.mouse.move(...(await offThePanel(page)));
    // Yes in view brings the error above it (a short panel scrolls).
    await yesButton.scrollIntoViewIfNeeded();
    await waitForMapToSettle(page.locator("#map"));
    // The question, the error under it, then Yes (to try again) and No? Edit.
    const [q, m, yes] = await Promise.all([
      box(detailsPanel(page).getByText("Is this information correct?")),
      box(notice),
      box(yesButton),
    ]);
    expect(m.y, "the error is below the question").toBeGreaterThanOrEqual(q.y + q.height);
    expect(yes.y, "Yes is below the error").toBeGreaterThanOrEqual(m.y + m.height);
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
      // Every tone and both sizes, with a title or without.
      const dismissible = notices.locator(".notice:has(> .notice__dismiss)");
      expect(await dismissible.count()).toBeGreaterThan(0);
      for (const notice of await dismissible.all()) await expectDismissOnFirstLine(notice);

      await page.getByRole("button", { name: "Toast with an action" }).click();
      await page.getByRole("button", { name: "Sticky warning toast" }).click();
      const list = page.getByRole("list", { name: "Notifications" });
      await expect(list.locator(".toast")).toHaveCount(2);
      // Keep the pointer off the toasts (hover would pause them and show the hover state).
      await page.mouse.move(0, 0);
      await shot(page, testInfo, "15-ds-toasts-bottom", list);
      await page.getByRole("button", { name: /^Move toasts to the top/ }).click();
      await shot(page, testInfo, "16-ds-toasts-top", list);
      for (const toast of await list.locator(".toast").all()) await expectDismissOnFirstLine(toast);
      // The dismiss button with keyboard focus (a key press, so :focus-visible applies).
      const dismiss = list.getByRole("button", { name: "Dismiss" }).first();
      await dismiss.focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Tab");
      await expect(dismiss).toBeFocused();
      await shot(page, testInfo, "17-ds-toast-dismiss-focus", list);
    },
  );
});

// Signed in: signed out, while contributing needs an account, /loos/add is the sign-in prompt.
authedTest.describe("banner screenshots, signed in @screenshots", () => {
  authedTest(
    "add form: the error summary",
    { tag: "@not-landscape" },
    async ({ page }, testInfo) => {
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
    },
  );
});
