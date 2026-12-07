import type { Page } from "@playwright/test";
import { deleteFeedback, type FeedbackRow, getFeedbackContaining } from "./support/db";
import { CLIENT_URL } from "./support/env";
import { expect, test } from "./support/fixtures";

/**
 * The message form (components/Feedback) on the contact page (/contact, src/pages/contact.astro)
 * and on /feedback (src/pages/feedback.astro): a message goes through the client's /api proxy to
 * the server's POST /api/feedback and is stored in public.feedback. "Report a problem → Something
 * else" opens /feedback about one toilet. Without JavaScript the form posts to /feedback, which
 * also shows the sent page; any other visit to /feedback is redirected to /contact.
 */

/** A unique marker per message, so a spec only ever finds (and deletes) its own rows. */
const marker = (label: string) =>
  `[e2e ${process.env.E2E_RUN_ID ?? "local"}] ${label} ${Math.random().toString(36).slice(2, 10)}`;

/** Rows to delete after each test: feedback has no name prefix for the e2e sweep. */
let created: string[] = [];

test.afterEach(async () => {
  const rows = (await Promise.all(created.map((m) => getFeedbackContaining(m)))).flat();
  await deleteFeedback(rows.map((r) => r.id));
  created = [];
});

const stored = async (text: string): Promise<FeedbackRow[]> => {
  await expect.poll(async () => (await getFeedbackContaining(text)).length).toBe(1);
  return getFeedbackContaining(text);
};

const form = (page: Page) => ({
  message: page.getByRole("textbox", { name: "Your message" }),
  email: page.getByRole("textbox", { name: "Email address (optional)" }),
  send: page.getByRole("button", { name: "Send feedback" }),
  thanks: page.getByText("Thank you, your message has been sent"),
  summary: page.getByRole("heading", { name: "There's a problem" }),
});

/** Waits for the form's island to hydrate (astro-island drops `ssr` once it has mounted). */
const hydrated = (page: Page) =>
  expect(page.locator("astro-island:has(form[action='/feedback'])")).not.toHaveAttribute("ssr", "");

/** Opens the contact page and waits for the form to hydrate. */
async function openContact(page: Page) {
  const response = await page.goto("/contact");
  expect(response?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1, name: "Contact us" })).toBeVisible();
  await hydrated(page);
  return form(page);
}

test.describe("feedback", () => {
  test("sends a message from the contact page through the /api proxy, with the email", async ({
    page,
  }) => {
    const text = marker("contact page");
    created.push(text);
    const f = await openContact(page);

    // The CMS text comes first: fixing a toilet, then the email address, then the form.
    const emailUs = page.getByRole("heading", { level: 2, name: "Email us" });
    await expect(emailUs).toHaveAttribute("id", "email-us");
    await expect(
      // Typographic apostrophe from the Markdown.
      page.getByRole("heading", { level: 2, name: /^Is a toilet.s information wrong\?$/ }),
    ).toBeVisible();
    await expect(page.getByRole("link", { name: "gbtoiletmap@gmail.com" })).toHaveAttribute(
      "href",
      "mailto:gbtoiletmap@gmail.com",
    );
    // How the email is used is said up front.
    await expect(page.getByText(/never shared or posted to our team chat/)).toBeVisible();

    await f.message.fill(`${text}: please add more toilets near the beach`);
    await f.email.fill("e2e-feedback@example.com");
    const post = page.waitForRequest(
      (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/feedback",
    );
    await f.send.click();
    const request = await post;
    // Same-origin, through the client's proxy.
    expect(new URL(request.url()).origin).toBe(new URL(CLIENT_URL).origin);
    await expect(f.thanks).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the map" })).toBeVisible();
    await expect(page).toHaveTitle(/^Message sent: Contact us/);
    // The rest of the page stays: someone may still want the email address.
    await expect(emailUs).toBeVisible();
    await expect(page.getByRole("link", { name: "Send another message" })).toHaveAttribute(
      "href",
      "/contact#send-a-message",
    );

    const [row] = await stored(text);
    // Recorded as before the pages were combined, so the admin inbox reads the same.
    expect(row).toMatchObject({
      feedback_text: `${text}: please add more toilets near the beach`,
      email: "e2e-feedback@example.com",
      route: "/feedback",
    });

    // "Send another message" shows an empty form again, on the same page.
    await page.getByRole("link", { name: "Send another message" }).click();
    await expect(f.message).toBeFocused();
    await expect(f.message).toHaveValue("");
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page).toHaveTitle(/^Contact us/);
  });

  test("checks the message before sending and links the error summary to it", async ({ page }) => {
    const f = await openContact(page);
    let posted = false;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/feedback") posted = true;
    });
    await f.email.fill("not-an-email");
    await f.send.click();
    await expect(f.summary).toBeVisible();
    const summaryBox = page.locator("div[tabindex='-1']", { has: f.summary });
    await expect(summaryBox).toBeFocused();
    await page.getByRole("link", { name: "Enter your message." }).click();
    await expect(f.message).toBeFocused();
    await expect(f.message).toHaveAttribute("aria-invalid", "true");
    await expect(f.email).toHaveAttribute("aria-invalid", "true");
    expect(posted).toBe(false);
  });

  test("'Report a problem → Something else' sends a message about that toilet", async ({
    page,
    loos,
  }) => {
    const loo = await loos.create({}, "feedback about a toilet");
    await page.goto(`/loos/${loo.id}/remove`);
    await expect(page.getByRole("group", { name: "What's wrong with this toilet?" })).toBeVisible();
    await page.getByText("Something else", { exact: true }).click();
    await page.getByRole("link", { name: "Send us a message" }).click();
    await expect(page).toHaveURL(new RegExp(`/feedback\\?loo=${loo.id}$`));

    const f = form(page);
    await expect(page.getByText(`Your message will be about ${loo.name}.`)).toBeVisible();
    await expect(page.getByRole("link", { name: "View the toilet" })).toHaveAttribute(
      "href",
      `/loos/${loo.id}`,
    );
    await hydrated(page);
    // The intro names the details panel's buttons as they are.
    await expect(page.getByText(/choose Edit, or Report a problem if it has closed/)).toBeVisible();

    const text = marker("about a toilet");
    created.push(text);
    await f.message.fill(`${text}: the sign says it's open 24 hours but it isn't`);
    await f.send.click();
    await expect(f.thanks).toBeVisible();
    await expect(page.getByRole("link", { name: "Back to the toilet" })).toHaveAttribute(
      "href",
      `/loos/${loo.id}`,
    );

    const [row] = await stored(text);
    expect(row).toMatchObject({ route: `/loos/${loo.id}`, email: null });
  });

  test("one 'Contact us' link in the header and the footer; /feedback redirects", async ({
    page,
  }) => {
    await openContact(page);
    await expect(
      page.locator("footer").getByRole("link", { name: "Contact us", exact: true }),
    ).toHaveAttribute("href", "/contact");
    await expect(page.locator("footer").getByRole("link", { name: "Feedback" })).toHaveCount(0);
    await expect(page.locator("header").locator("a[href='/feedback']")).toHaveCount(0);

    // Old links and bookmarks: a plain visit to /feedback lands on the contact page.
    const response = await page.goto("/feedback");
    expect(response?.request().redirectedFrom()?.url()).toMatch(/\/feedback$/);
    await expect(page).toHaveURL(/\/contact$/);
    await expect(page.getByRole("heading", { level: 1, name: "Contact us" })).toBeVisible();
  });
});

test.describe("feedback without JavaScript", () => {
  test("the contact page's form posts to /feedback, which validates, sends and thanks", async ({
    browser,
  }) => {
    const context = await browser.newContext({ baseURL: CLIENT_URL, javaScriptEnabled: false });
    try {
      const page = await context.newPage();
      await page.goto("/contact");
      const f = form(page);
      await expect(page.locator("form[action='/feedback']")).toHaveCount(1);

      // Empty: the server answers with the form again, the errors and an "Error:" title.
      await f.send.click();
      await expect(f.summary).toBeVisible();
      await expect(page).toHaveTitle(/^Error: /);
      await expect(page.getByRole("link", { name: "Enter your message." })).toHaveAttribute(
        "href",
        "#feedback-text",
      );

      const text = marker("no javascript");
      created.push(text);
      await f.message.fill(`${text}: works without scripts`);
      await f.send.click();
      // Post/redirect/get, so a reload doesn't send it twice.
      await expect(page).toHaveURL(/\/feedback\?sent=1$/);
      await expect(f.thanks).toBeVisible();

      const [row] = await stored(text);
      expect(row).toMatchObject({ route: "/feedback", email: null });
    } finally {
      await context.close();
    }
  });
});
