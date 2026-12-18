import { e2eName, getLoo, randomFixtureLocation, stable } from "./support/api";
import { getPendingChangesForLoo } from "./support/db";
import { CLIENT_URL } from "./support/env";
import { expect, test } from "./support/fixtures";
import { jsonBody, looForm, nextSave, openEditForm, QUESTIONS } from "./support/form";

/**
 * Logged-out suggestions are queued for moderation (pending_change, the API answers 202)
 * instead of being applied: an edit queues only the changed field, and a new toilet waits
 * off the map until a moderator approves it.
 */
test.describe("anonymous edits", () => {
  // Anonymous changes are allowed only while contributor_access is `anonymous`
  // (support/contributorAccess.ts); the default refuses them.
  test.use({ contributorAccess: "anonymous" });

  test("a logged-out edit is queued for review with only the changed field", async ({
    page,
    context,
    loos,
  }) => {
    const loo = await loos.create(
      { notes: "Original notes", accessible: true, noPayment: true },
      "anonymous edit",
    );
    const before = await getLoo(loo.id);

    const form = await openEditForm(page, loo.id);
    expect((await context.cookies()).map((c) => c.name)).not.toContain("access_token");
    // Says the change will be checked, with a way to sign in, as the Save button's description.
    const status = page
      .locator("p")
      .filter({ hasText: "A moderator will check your change before it appears." });
    await expect(status).toBeVisible();
    await expect(
      status.getByRole("link", { name: "Sign in to keep track of your changes" }),
    ).toBeVisible();
    await expect(form.save).toHaveAccessibleDescription(/^A moderator will check your change/);

    await form.notes.fill("Suggested by a passer-by");
    const put = nextSave(page, "PUT");
    await form.submit();
    const request = await put;
    // Sent to the client's own /api proxy, never straight to toiletmap-server.
    expect(new URL(request.url()).origin).toBe(new URL(CLIENT_URL).origin);
    expect(Object.keys(jsonBody(request)).sort()).toEqual(["baseUpdatedAt", "notes"]);

    await expect(page.getByText("awaiting review by a moderator")).toBeVisible();
    await expect(page.getByRole("link", { name: "View this toilet" })).toHaveAttribute(
      "href",
      `/loos/${loo.id}`,
    );

    const pending = await getPendingChangesForLoo(loo.id);
    for (const row of pending) loos.trackPendingChange(row.id);
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({ type: "update", status: "pending" });
    expect(pending[0]?.payload).toEqual({ notes: "Suggested by a passer-by" });
    expect(pending[0]?.base_updated_at?.toISOString()).toBe(before.updatedAt);

    // The toilet itself is untouched until a moderator approves.
    expect(stable(await getLoo(loo.id))).toEqual(stable(before));
  });

  test("a logged-out new toilet is queued for review, not put on the map", async ({
    page,
    loos,
  }) => {
    const target = randomFixtureLocation();
    await page.goto(`/loos/add?lat=${target.lat}&lng=${target.lng}&zoom=18`);
    const form = looForm(page);
    await expect(form.heading).toHaveText("Add a toilet");
    await form.picker.useLocation.click();
    await expect(form.picker.changeLocation).toBeVisible();
    const name = e2eName("anonymous add");
    await form.name.fill(name);
    await form.facility(QUESTIONS.babyChange, "Yes").click();

    const answer = page.waitForResponse(
      (res) => res.request().method() === "POST" && new URL(res.url()).pathname === "/api/loos",
    );
    await form.save.click();
    await expect(form.review).toBeVisible();
    // A moderator checks it first, and the sheet says so.
    await expect(form.confirm).toHaveText("Send for review");
    await form.confirm.click();
    const response = await answer;
    expect(response.status()).toBe(202);
    const queued = (await response.json()) as { queued?: boolean; id?: string };
    if (queued.id) loos.trackPendingChange(queued.id);
    expect(queued).toMatchObject({ queued: true, id: expect.any(String) });
    expect(jsonBody(response.request())).toMatchObject({ name, babyChange: true });

    // The queued screen, with nothing to open: the toilet doesn't exist until it is approved.
    await expect(page.getByText("Thanks — a moderator will review your suggestion")).toBeVisible();
    await expect(page.getByRole("link", { name: "View this toilet" })).toHaveCount(0);
    await expect(page).toHaveURL(/\/loos\/add(\?|$)/);
  });
});
