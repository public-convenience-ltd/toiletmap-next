import type { Page } from "@playwright/test";
import { reportLooViaApi } from "./support/api";
import { expect, test } from "./support/fixtures";
import { waitForIsland } from "./support/islands";
import { blockRemoteHosts } from "./support/network";

/**
 * The explorer page (/explorer, src/pages/explorer/index.astro): the overview, the toilet list
 * (ExplorerSearch) and coverage by area (AreaCoverage), against the real server.
 *
 * The list uses GET /api/loos/search: 25 a page is a light read, and anonymous answers are
 * cached for a minute, so each test searches with a name of its own.
 */

const list = (page: Page) => page.locator("[data-explorer-search]");
const searchBox = (page: Page) => page.getByRole("searchbox", { name: "Search by name or notes" });
const summary = (page: Page) => page.locator("[data-explorer-summary]");

/** Opens a page of the explorer and waits for the list's island to hydrate. */
async function openExplorer(page: Page, path = "/explorer") {
  const response = await page.goto(path);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Explore the data" })).toBeVisible();
  await waitForIsland(page, "[data-explorer-search]");
}

test.describe("explorer", () => {
  test("shows the overview, finds a toilet and filters by feature, all in the URL", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({ accessible: true, radar: true, noPayment: true }, "explorer");
    await openExplorer(page);

    // The overview and the areas came with the page.
    await expect(page.locator("[data-explorer-total]")).toHaveText(/^\d[\d,]*$/);
    await expect(page.getByRole("heading", { name: "Coverage by area" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Get the dataset" })).toHaveAttribute(
      "href",
      "/dataset",
    );

    // Typing searches once the visitor pauses.
    const searched = page.waitForResponse((r) => r.url().includes("/api/loos/search"));
    await searchBox(page).fill(loo.name ?? "");
    expect((await searched).status()).toBe(200);
    await expect(summary(page)).toHaveText("1 toilet");
    await expect(list(page).getByRole("link", { name: loo.name ?? "" })).toBeVisible();
    expect(new URL(page.url()).searchParams.get("q")).toBe(loo.name);

    // A feature it has keeps it; the address bar says so.
    await page.getByRole("checkbox", { name: "RADAR key" }).check();
    await expect(page).toHaveURL(/feature=radar/);
    await expect(summary(page)).toHaveText("1 toilet");

    // A reload shows the same list, from the URL alone.
    await page.reload();
    await expect(summary(page)).toHaveText("1 toilet");
    await expect(page.getByRole("checkbox", { name: "RADAR key" })).toBeChecked();
    await expect(searchBox(page)).toHaveValue(loo.name ?? "");

    // Each toilet links to its own page.
    await list(page)
      .getByRole("link", { name: loo.name ?? "" })
      .click();
    await expect(page).toHaveURL(new RegExp(`/loos/${loo.id}$`));
  });

  test("gives each feature's percentage of toilets for which we have data, and says Verified", async ({
    page,
  }, testInfo) => {
    await openExplorer(page);
    const overview = page.locator("[data-explorer-overview]");
    const meters = overview.getByRole("list", {
      name: "Toilets on the map: features and verification",
    });
    await expect(overview).toContainText("Percentages are of toilets for which we have data");

    // Five features, each "N% yes" (or a dash for no answers) and its counts by answer.
    // "<1%" and ">99%" are followed by their spoken form for screen readers, and what the
    // share is of is for screen readers only.
    await expect(meters.locator("[data-explorer-meter='feature']")).toHaveCount(5);
    const accessible = meters.getByRole("listitem").filter({ hasText: "Accessible" });
    await expect(accessible).toContainText(
      /(\d+%|<1%less than 1%|>99%more than 99%) yes, of toilets for which we have data|–No data/,
    );
    await expect(accessible).toContainText(
      /[\d,]+ yes · [\d,]+ no( · [\d,]+ not known)?$|^[^·]*[\d,]+ not known$/,
    );
    await expect(overview).not.toContainText(/under 1%|over 99%|few answers|answers for/i);
    // Verified is the last row, of all toilets.
    const verified = meters.locator("[data-explorer-meter='all']");
    await expect(verified).toContainText(
      /^Verified(\d+%|<1%less than 1%|>99%more than 99%|–)[\d,]+ of all [\d,]+ toilets, in the last 12 months$/,
    );
    await overview.getByText("How to read these figures").click();
    await expect(overview.locator("[data-explorer-overview-note]")).toContainText(
      `"Verified" means someone has clicked "Yes" to "Is this information correct?" on that toilet's page in the last 12 months.`,
    );
    await expect(page.locator("main")).not.toContainText(/\bchecked\b/i);
    await expect(page.getByRole("columnheader", { name: /Verified/ }).first()).toBeAttached();
    await expect(
      page.getByRole("columnheader", { name: "% yes, of toilets with data" }),
    ).toHaveAttribute("colspan", "3");

    // For review: the overview, and the area table sorted by a feature, at desktop and phone
    // widths (this spec runs on desktop only).
    const areas = page.locator("[data-explorer-areas]");
    await areas.scrollIntoViewIfNeeded(); // The table hydrates when it comes into view.
    await waitForIsland(page, "[data-explorer-areas]");
    await areas.getByRole("button", { name: /Baby changing/ }).click();
    await expect(areas.getByRole("columnheader", { name: /Baby changing/ })).toHaveAttribute(
      "aria-sort",
      "descending",
    );
    await page.setViewportSize({ width: 1280, height: 900 });
    await overview.screenshot({ path: testInfo.outputPath("explorer-overview-desktop.png") });
    await areas.screenshot({ path: testInfo.outputPath("explorer-areas-desktop.png") });
    await page.setViewportSize({ width: 390, height: 844 });
    await overview.screenshot({ path: testInfo.outputPath("explorer-overview-phone.png") });
    await areas.screenshot({ path: testInfo.outputPath("explorer-areas-phone.png") });
  });

  test("lists removed toilets on request, without their removal notes", async ({
    page,
    loos,
    apiToken,
  }) => {
    const loo = await loos.create({}, "explorer removed");
    const note = `Private removal note ${Math.random().toString(36).slice(2, 8)}`;
    await reportLooViaApi(apiToken, loo.id, { reason: "other", details: note });

    const name = encodeURIComponent(loo.name ?? "");
    const searched = page.waitForResponse((r) => r.url().includes("/api/loos/search"));
    await openExplorer(page, `/explorer?q=${name}`);
    // Removed toilets are left out by default (the page's own list).
    await expect(summary(page)).toHaveText("No toilets match.");

    await page.getByRole("combobox", { name: "Status" }).selectOption("removed");
    const response = await searched;
    const body = (await response.json()) as { data: Record<string, unknown>[] };
    expect(body.data).toHaveLength(1);
    expect(body.data[0]).not.toHaveProperty("removalReason");
    expect(JSON.stringify(body)).not.toContain(note);

    const row = list(page)
      .getByRole("row")
      .filter({ hasText: loo.name ?? "" });
    await expect(row).toContainText("Removed");
    await expect(page.locator("body")).not.toContainText(note);
  });

  test("works without JavaScript", async ({ browser, loos }) => {
    const loo = await loos.create({ babyChange: true }, "explorer no-js");
    const context = await browser.newContext({ javaScriptEnabled: false });
    await blockRemoteHosts(context);
    const page = await context.newPage();
    try {
      await page.goto("/explorer");
      await page.getByRole("searchbox", { name: "Search by name or notes" }).fill(loo.name ?? "");
      await page.getByRole("checkbox", { name: "Baby changing" }).check();
      await page.getByRole("button", { name: "Search" }).click();
      await expect(page).toHaveURL(/feature=baby-change/);
      await expect(page.locator("[data-explorer-summary]")).toHaveText("1 toilet");
      await expect(page.getByRole("link", { name: loo.name ?? "" })).toHaveAttribute(
        "href",
        `/loos/${loo.id}`,
      );
    } finally {
      await context.close();
    }
  });

  test("fits a 320px screen", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await openExplorer(page);
    // Only the page's own width: the area table scrolls sideways on purpose (checked below).
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow).toBe(0);
    // The area table scrolls in its own box, which keyboards can reach.
    const areas = page.getByRole("region", { name: "Coverage by area (scrolls sideways)" });
    await expect(areas).toHaveAttribute("tabindex", "0");
    await expect(page.getByRole("button", { name: "Search" })).toBeVisible();
  });

  test("old explorer links land on the new page", async ({ page }) => {
    await page.goto("/explorer/search?text=station&areaName=Leeds");
    await expect(page).toHaveURL(/\/explorer\?q=station&area=Leeds$/);
    await expect(page.getByRole("heading", { level: 1, name: "Explore the data" })).toBeVisible();
    await expect(searchBox(page)).toHaveValue("station");
  });
});
