import { render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLooDetailCache, type LooDetail } from "../../api/loos";
import { blankLoo } from "../../api/loos.testutil";
import { PENDING_KEY_PREFIX } from "../../api/reports";
import {
  jsonResponse,
  setSignedInCookie,
  stubFetch,
  stubLocalStorage,
} from "../../test/stubs.testutil";
import { onTheWire } from "../../test/wire";
import ReportProblem from "./ReportProblem";

const ID = "0123456789abcdef01234567";
const DUP = "fedcba9876543210fedcba98";
const UPDATED_AT = "2026-11-01T10:00:00.000Z";

const loo: LooDetail = {
  ...blankLoo(ID),
  name: "High Street toilets",
  location: { lat: 51.5, lng: -0.14 },
  accessible: null,
  allGender: null,
  men: null,
  women: null,
  children: null,
  babyChange: null,
  radar: null,
  automatic: null,
  noPayment: null,
  paymentDetails: null,
  openingTimes: null,
  updatedAt: UPDATED_AT,
  active: true,
};

type Route = (url: URL, init: RequestInit | undefined) => Response | Promise<Response> | undefined;
let routes: Route[] = [];
let fetchMock: ReturnType<typeof vi.fn>;

const posts = (action: string) =>
  fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith(`/${action}`))
    .map(([, init]) => JSON.parse((init as RequestInit).body as string));

beforeEach(() => {
  routes = [];
  stubLocalStorage();
  fetchMock = stubFetch(async (input, init) => {
    const url = new URL(String(input), "http://localhost");
    for (const route of routes) {
      const response = await route(url, init);
      if (response) return response;
    }
    throw new Error(`Unexpected fetch ${input}`);
  });
  clearLooDetailCache();
  history.replaceState(null, "", `/loos/${ID}/remove`);
  // Signed-in renders have a live session unless a test ends it.
  setSignedInCookie(true);
});

afterEach(() => {
  setSignedInCookie(false);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const onReport = (status: number, body: unknown) =>
  routes.push((url) =>
    url.pathname === `/api/loos/${ID}/report` ? jsonResponse(status, body) : undefined,
  );
const onRestore = (status: number, body: unknown) =>
  routes.push((url) =>
    url.pathname === `/api/loos/${ID}/restore` ? jsonResponse(status, body) : undefined,
  );
const onProximity = (status: number, body: unknown) =>
  routes.push((url) =>
    url.pathname === "/api/loos/proximity" ? jsonResponse(status, body) : undefined,
  );

const setup = (props: Partial<Parameters<typeof ReportProblem>[0]> = {}) => {
  const user = userEvent.setup();
  render(<ReportProblem loo={loo} isAuthenticated={false} {...props} />);
  return user;
};

/** The check step's send button: "Report it", or "Remove it from the map" when trusted. */
const submitButton = () =>
  screen.getByRole("button", { name: /^(Report it|Remove it from the map)$/ });

const choose = (user: ReturnType<typeof userEvent.setup>, label: RegExp | string) =>
  user.click(screen.getByRole("radio", { name: label }));

const continueToConfirm = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole("button", { name: "Continue" }));
  const heading = await screen.findByRole("heading", { name: "Check your report" });
  await waitFor(() => expect(heading).toHaveFocus());
};

describe("ReportProblem — step 1", () => {
  it("asks what's wrong with every reason in a labelled group", () => {
    setup();
    expect(
      screen.getByRole("heading", { level: 1, name: "Report a problem with High Street toilets" }),
    ).toBeInTheDocument();
    const group = screen.getByRole("group", { name: "What's wrong with this toilet?" });
    expect(
      within(group)
        .getAllByRole("radio")
        .map((r) => r.closest("label")?.textContent),
    ).toEqual([
      "It's permanently closed or demolished",
      "It's in the wrong place on the map",
      "It doesn't exist",
      "It's temporarily closed",
      "It's not open to the public (customers only)",
      "It's a duplicate of another toilet",
      "Something else",
    ]);
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("href", `/loos/${ID}`);
  });

  it("requires a choice and focuses the first option", async () => {
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getAllByText("Choose what's wrong with this toilet.")).toHaveLength(2);
    expect(screen.getAllByRole("radio")[0]).toHaveFocus();
    expect(screen.queryByRole("heading", { name: "Check your report" })).not.toBeInTheDocument();
  });

  it("lists the problems in an error summary, as the add and edit forms do, linked to their fields", async () => {
    const user = setup();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = screen.getByRole("heading", { name: "There's a problem" }).closest(".notice");
    expect(summary).toHaveClass("notice--error");
    const link = within(summary as HTMLElement).getByRole("link", {
      name: "Choose what's wrong with this toilet.",
    });
    expect(link).toHaveAttribute("href", "#report-choice");
    screen.getByRole("button", { name: "Continue" }).focus();
    await user.click(link);
    expect(screen.getAllByRole("radio")[0]).toHaveFocus();

    // Fixed: the summary goes once Continue passes.
    await choose(user, "It doesn't exist");
    await user.type(
      screen.getByLabelText("Anything else we should know? (optional)"),
      "The building is a shop now",
    );
    await continueToConfirm(user);
    expect(screen.queryByText("There's a problem")).not.toBeInTheDocument();
  });

  it("puts the primary action first on both steps", async () => {
    const user = setup();
    await choose(user, "It doesn't exist");
    const names = (el: HTMLElement) =>
      Array.from(el.querySelectorAll("a, button"), (b) => b.textContent?.trim());
    const formActions = screen.getByRole("button", { name: "Continue" })
      .parentElement as HTMLElement;
    expect(names(formActions)).toEqual(["Continue", "Cancel"]);
    await continueToConfirm(user);
    expect(names(submitButton().parentElement as HTMLElement)).toEqual(["Report it", "Back"]);
  });

  it("names what a signed-in report does: 'Remove it from the map'", async () => {
    const user = setup({ isAuthenticated: true, canWriteDirectly: true });
    await choose(user, "It doesn't exist");
    await continueToConfirm(user);
    const button = screen.getByRole("button", { name: "Remove it from the map" });
    expect(button).toHaveClass("button--destructive");
    expect(screen.queryByRole("button", { name: "Report it" })).not.toBeInTheDocument();
  });

  it("sends temporarily closed toilets to the hours and notes edit instead", async () => {
    const user = setup();
    await choose(user, "It's temporarily closed");
    expect(screen.getByText(/Temporarily closed toilets stay on the map/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /update opening hours or notes/i })).toHaveAttribute(
      "href",
      `/loos/${ID}/edit#hours`,
    );
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/anything else/i)).not.toBeInTheDocument();
  });

  it("explains customers-only toilets and links to the notes edit", async () => {
    const user = setup();
    await choose(user, /not open to the public/);
    expect(screen.getByRole("link", { name: "add a note" })).toHaveAttribute(
      "href",
      `/loos/${ID}/edit#notes`,
    );
    // Still reportable when there's no public access at all.
    expect(screen.getByRole("button", { name: "Continue" })).toBeInTheDocument();
  });

  it("sends a toilet in the wrong place to move its pin, not to be removed", async () => {
    const user = setup();
    await choose(user, "It's in the wrong place on the map");
    expect(screen.getByRole("heading", { name: "You know where it is" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Move the pin" })).toHaveAttribute(
      "href",
      `/loos/${ID}/edit#location`,
    );
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/anything else/i)).not.toBeInTheDocument();
  });

  it("sends a toilet in the wrong place, when unsure where, to a message about this toilet", async () => {
    const user = setup();
    await choose(user, "It's in the wrong place on the map");
    expect(
      screen.getByRole("heading", { name: "You're not sure where it is" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Send us a message" })).toHaveAttribute(
      "href",
      `/feedback?loo=${ID}&topic=location`,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("turns a wrong-place report into 'It doesn't exist' when there's no toilet near the pin", async () => {
    onReport(202, { queued: true, id: "p-dne" });
    const user = setup();
    await choose(user, "It's in the wrong place on the map");
    expect(
      screen.getByRole("heading", { name: "There's no toilet near the pin" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Report that it doesn't exist" }));
    const radio = screen.getByRole("radio", { name: "It doesn't exist" });
    expect(radio).toBeChecked();
    expect(radio).toHaveFocus();
    expect(screen.queryByRole("link", { name: "Move the pin" })).not.toBeInTheDocument();
    await continueToConfirm(user);
    await user.click(submitButton());
    await screen.findByRole("heading", { name: /moderator will review/ });
    expect(posts("report")).toEqual([{ reason: "does_not_exist", baseUpdatedAt: UPDATED_AT }]);
  });

  it("reports a toilet that doesn't exist as does_not_exist", async () => {
    onReport(202, { queued: true, id: "p-dne" });
    const user = setup();
    await choose(user, "It doesn't exist");
    expect(screen.queryByRole("link", { name: "Move the pin" })).not.toBeInTheDocument();
    await continueToConfirm(user);
    expect(screen.getByText("Problem").nextElementSibling).toHaveTextContent("It doesn't exist");
    await user.click(submitButton());
    await screen.findByRole("heading", { name: /moderator will review/ });
    expect(posts("report")).toEqual([{ reason: "does_not_exist", baseUpdatedAt: UPDATED_AT }]);
  });

  it("sends 'Something else' to the feedback page, about this toilet, instead of reporting it", async () => {
    const user = setup();
    await choose(user, "Something else");
    expect(screen.getByRole("link", { name: "Send us a message" })).toHaveAttribute(
      "href",
      `/feedback?loo=${ID}`,
    );
    expect(screen.getByText(/the toilet stays on the map/)).toBeInTheDocument();
    // Not a report: no details box and no Continue, only Cancel.
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Continue" })).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Cancel" })).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("makes details optional for the other reasons", async () => {
    const user = setup();
    await choose(user, /permanently closed/);
    expect(screen.getByLabelText("Anything else we should know? (optional)")).not.toBeRequired();
    await continueToConfirm(user);
  });
});

describe("ReportProblem — duplicates", () => {
  const nearby = {
    data: [
      {
        id: DUP,
        name: "Station toilets",
        distance: 23.4,
        active: true,
        // About 23 m north of the reported toilet (51.5, -0.14).
        location: { lat: 51.50021, lng: -0.14 },
      },
      { id: ID, name: "Self", distance: 0, active: true },
      { id: "aaaaaaaaaaaaaaaaaaaaaaaa", name: null, distance: 61, active: true },
    ],
  };

  it("lists nearby toilets and requires one to be picked", async () => {
    onProximity(200, nearby);
    onReport(202, { queued: true, id: "p1" });
    const user = setup();
    await choose(user, /duplicate/);

    const group = await screen.findByRole("group", { name: "Which toilet is it a duplicate of?" });
    const options = await within(group).findAllByRole("radio");
    // Which way it is tells unnamed toilets apart; without a location only the distance shows.
    expect(options.map((o) => o.closest("label")?.textContent)).toEqual([
      "Station toilets23 m north",
      "Unnamed toilet61 m away",
    ]);
    const view = within(group).getByRole("link", { name: /^View Station toilets/ });
    expect(view).toHaveAttribute("href", `/loos/${DUP}`);
    expect(view).toHaveAttribute("target", "_blank");
    expect(view).toHaveAccessibleName("View Station toilets (opens in a new tab)");
    const proximity = new URL(fetchMock.mock.calls[0][0] as string, "http://localhost");
    expect(proximity.searchParams.get("radius")).toBe("100");
    expect(proximity.searchParams.get("exclude")).toBe(ID);
    expect(onTheWire(fetchMock.mock.calls[0])).toEqual({
      url: `/api/loos/proximity?lat=51.5&lng=-0.14&radius=100&exclude=${ID}`,
      method: "GET",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      body: null,
      signal: false,
      otherOptions: [],
    });

    await user.click(screen.getByRole("button", { name: "Continue" }));
    // Inline, and in the error summary.
    expect(screen.getAllByText("Choose the toilet this one duplicates.")).toHaveLength(2);
    expect(options[0]).toHaveFocus();

    await user.click(within(group).getByRole("radio", { name: /Station toilets/ }));
    await continueToConfirm(user);
    expect(screen.getByText("Duplicate of").nextElementSibling).toHaveTextContent(
      "Station toilets (23 m north)",
    );

    await user.click(submitButton());
    await screen.findByRole("heading", { name: /moderator will review/ });
    expect(posts("report")).toEqual([
      { reason: "duplicate", duplicateOf: DUP, baseUpdatedAt: UPDATED_AT },
    ]);
  });

  it("says when there are no other toilets nearby", async () => {
    onProximity(200, { data: [{ id: ID, name: "Self", distance: 0, active: true }] });
    const user = setup();
    await choose(user, /duplicate/);
    expect(await screen.findByText(/no other toilets within 100 m/)).toBeInTheDocument();
  });

  it("can retry when nearby toilets fail to load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    let calls = 0;
    routes.push((url) => {
      if (url.pathname !== "/api/loos/proximity") return undefined;
      calls += 1;
      return calls === 1 ? jsonResponse(500, {}) : jsonResponse(200, nearby);
    });
    const user = setup();
    await choose(user, /duplicate/);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("radio", { name: /Station toilets/ })).toBeInTheDocument();
  });
});

describe("ReportProblem — confirm and submit", () => {
  it("tells a trusted user the toilet is removed straight away, and can go back", async () => {
    const user = setup({ isAuthenticated: true, canWriteDirectly: true });
    await choose(user, /permanently closed/);
    await user.type(screen.getByLabelText(/anything else/i), "Knocked down last week");
    await continueToConfirm(user);

    expect(
      screen.getByText(
        "High Street toilets will be removed from the map straight away. You can undo this on the next screen.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/moderator/)).toBeNull();
    expect(screen.getByText("Problem").nextElementSibling).toHaveTextContent(
      "It's permanently closed or demolished",
    );
    expect(screen.getByText("Knocked down last week")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("radio", { name: /permanently closed/ })).toBeChecked();
    expect(screen.getByLabelText(/anything else/i)).toHaveValue("Knocked down last week");
  });

  it("tells a signed-in user in queue mode that moderators are checking every change", async () => {
    const user = setup({ isAuthenticated: true, canWriteDirectly: false, queueMode: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    expect(
      screen.getByText(
        "Moderators are checking every change at the moment, so the toilet will come off the map if a moderator approves your report.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/straight away/)).toBeNull();
    expect(submitButton()).toHaveTextContent("Report it");
  });

  it.each([
    ["anonymous users", { isAuthenticated: false }],
    [
      "signed-in users whose session has expired",
      { isAuthenticated: true, canWriteDirectly: false },
    ],
  ])("tells %s a moderator checks first", async (_label, props) => {
    const user = setup(props);
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    expect(
      screen.getByText(
        "A moderator will check your report before High Street toilets is removed from the map.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/straight away/)).toBeNull();
  });

  it("removes the toilet on 200 and offers Undo", async () => {
    onReport(200, {
      ...loo,
      active: false,
      updatedAt: "2026-11-17T10:00:00.000Z",
      compressed: null,
    });
    onRestore(200, {
      ...loo,
      updatedAt: "2026-11-17T10:01:00.000Z",
      compressed: [ID, "gcpvj0", 1],
    });
    const user = setup({ isAuthenticated: true });
    await choose(user, /permanently closed/);
    await user.type(screen.getByLabelText(/anything else/i), "Gone");
    await continueToConfirm(user);
    await user.click(submitButton());

    const heading = await screen.findByRole("heading", { name: "Removed — thanks." });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(posts("report")).toEqual([
      { reason: "permanently_closed", details: "Gone", baseUpdatedAt: UPDATED_AT },
    ]);
    expect(screen.getByRole("link", { name: "Back to map" })).toHaveAttribute("href", "/");

    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(await screen.findByText(/High Street toilets is back on the map/)).toBeInTheDocument();
    // The heading follows the undo, so the page never says "Removed" and "back" at once.
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Undone — it's back on the map",
    );
    expect(screen.queryByText("Removed — thanks.")).toBeNull();
    expect(posts("restore")).toEqual([
      {
        details: "Undone straight after reporting it by mistake.",
        baseUpdatedAt: "2026-11-17T10:00:00.000Z",
      },
    ]);
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("keeps Undo available when undoing fails", async () => {
    onReport(200, { ...loo, active: false, compressed: null });
    onRestore(500, { message: "Try later" });
    const user = setup({ isAuthenticated: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("Try later")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled();
  });

  it("thanks the user on 202 and remembers the pending report", async () => {
    onReport(202, { queued: true, id: "pending-7" });
    const user = setup();
    await choose(user, /not open to the public/);
    await continueToConfirm(user);
    await user.click(submitButton());

    expect(
      await screen.findByRole("heading", { name: "Thanks — a moderator will review your report" }),
    ).toBeInTheDocument();
    expect(posts("report")[0]).toMatchObject({ reason: "not_public" });
    expect(JSON.parse(localStorage.getItem(`${PENDING_KEY_PREFIX}${ID}`) ?? "null")).toMatchObject({
      kind: "remove",
      pendingId: "pending-7",
      account: null,
    });
    // Told beforehand a moderator checks it: the same wording as ever, no reason.
    expect(
      screen.getByText(
        "High Street toilets stays on the map unless a moderator approves your report.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to the toilet" })).toHaveAttribute(
      "href",
      `/loos/${ID}`,
    );
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}/remove`)}`,
    );
    // Signing in no longer promises that reports go live.
    expect(screen.getByText(/to keep track of your contributions/)).toBeInTheDocument();
    expect(screen.queryByText(/go live/)).toBeNull();
    // Signed out: nothing of theirs is listed on a contributions page.
    expect(screen.queryByRole("link", { name: "your contributions" })).toBeNull();
  });

  it("says why when the server queues a report it was expected to apply", async () => {
    onReport(202, { queued: true, id: "pending-mode", reason: "queue_mode" });
    const user = setup({ isAuthenticated: true, canWriteDirectly: true, pendingAccount: "a1" });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    expect(
      await screen.findByText("Thanks — a moderator will review your report"),
    ).toBeInTheDocument();
    const explanation = screen.getByText(
      "Moderators are checking every change at the moment, so the toilet will come off the map if a moderator approves your report.",
    );
    expect(explanation.closest(".notice")?.classList).toContain("notice--info");
    expect(screen.queryByText(/stays on the map unless/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
    expect(screen.queryByText(/straight away/)).toBeNull();
    // Signed in: the report waits on their contributions page, and no sign-in is offered.
    const follow = screen.getByRole("link", { name: "your contributions" });
    expect(follow).toHaveAttribute("href", "/contributions");
    expect(follow.closest("p")).toHaveTextContent(/^You can follow this in your contributions\.$/);
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(JSON.parse(localStorage.getItem(`${PENDING_KEY_PREFIX}${ID}`) ?? "null")).toMatchObject({
      kind: "remove",
      account: "a1",
    });
  });

  it("says 'Undo requested', and why a moderator checks it, when the undo is queued", async () => {
    onReport(200, { ...loo, active: false, compressed: null });
    onRestore(202, { queued: true, id: "pending-undo", reason: "daily_cap" });
    const user = setup({ isAuthenticated: true, canWriteDirectly: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    const explanation = await screen.findByText(
      "You've removed, restored or moved a lot of toilets recently, so the toilet will go back on the map if a moderator approves your request.",
    );
    expect(explanation.closest(".notice")?.classList).toContain("notice--info");
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Undo requested");
  });

  it("says when the toilet was already removed", async () => {
    onReport(409, { error: "already_removed" });
    const user = setup();
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    expect(
      await screen.findByRole("heading", { name: "It's already been removed" }),
    ).toBeInTheDocument();
  });

  it("asks for a reload after a conflict", async () => {
    onReport(409, { error: "conflict", current: { ...loo, name: "Renamed" } });
    const user = setup();
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    expect(
      await screen.findByRole("heading", { name: "This toilet has just been changed" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload page" })).toBeInTheDocument();
  });

  it("stays on the confirm step with a focused error when sending fails", async () => {
    onReport(500, { message: "Database unavailable" });
    const user = setup();
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    const error = await screen.findByText("Database unavailable");
    await waitFor(() => expect(error.closest("[tabindex]")).toHaveFocus());
    expect(submitButton()).toBeEnabled();
  });

  it("says editing is paused when the server is read-only, and keeps the report to retry", async () => {
    onReport(503, { error: "read_only", message: "Editing the Toilet Map is paused." });
    const user = setup({ isAuthenticated: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    expect(await screen.findByRole("heading", { name: "Editing is paused" })).toBeInTheDocument();
    expect(
      screen.getByText(/switched off for a short while\. Nothing was saved;/),
    ).toBeInTheDocument();
    expect(submitButton()).toBeEnabled();
  });

  it("explains rate limits and expired sign-ins", async () => {
    onReport(429, {});
    const user = setup({ isAuthenticated: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    expect(await screen.findByText(/a lot of reports in a short time/)).toBeInTheDocument();

    routes = [];
    onReport(401, {});
    await user.click(submitButton());
    expect(await screen.findByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}/remove`)}`,
    );
  });
});

describe("ReportProblem — session ended since the page loaded", () => {
  it("sends no report and asks the visitor to sign in again", async () => {
    onReport(202, { queued: true, id: "pending-anon" });
    const user = setup({ isAuthenticated: true, canWriteDirectly: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    setSignedInCookie(false);
    await user.click(submitButton());

    expect(await screen.findByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}/remove`)}`,
    );
    expect(posts("report")).toEqual([]);
    expect(submitButton()).toBeEnabled();
  });

  it("sends no undo either", async () => {
    onReport(200, { ...loo, active: false, compressed: null });
    onRestore(202, { queued: true, id: "pending-anon" });
    const user = setup({ isAuthenticated: true, canWriteDirectly: true });
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());
    await screen.findByRole("heading", { name: "Removed — thanks." });
    setSignedInCookie(false);
    await user.click(screen.getByRole("button", { name: "Undo" }));

    expect(await screen.findByText(/couldn't undo that/)).toBeInTheDocument();
    // Signing in again returns to the toilet with its restore prompt open.
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}?restore=1`)}`,
    );
    expect(posts("restore")).toEqual([]);
  });

  it("still sends an anonymous visitor's report", async () => {
    onReport(202, { queued: true, id: "pending-anon" });
    setSignedInCookie(false);
    const user = setup();
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());

    expect(
      await screen.findByRole("heading", { name: "Thanks — a moderator will review your report" }),
    ).toBeInTheDocument();
    expect(posts("report")).toHaveLength(1);
  });
});

describe("ReportProblem — 401 sign_in_required (contributing needs an account)", () => {
  it("asks a signed-out visitor to sign in, back to this page", async () => {
    onReport(401, { error: "sign_in_required" });
    setSignedInCookie(false);
    const user = setup();
    await choose(user, /permanently closed/);
    await continueToConfirm(user);
    await user.click(submitButton());

    expect(await screen.findByText(/You need to sign in to do that/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in" })).toHaveAttribute(
      "href",
      `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}/remove`)}`,
    );
    expect(submitButton()).toBeEnabled();
  });
});

describe("ReportProblem — already removed", () => {
  it("doesn't offer to report a removed toilet again and links to restore it", () => {
    setup({ loo: { ...loo, active: false } });
    expect(
      screen.getByRole("heading", {
        name: "High Street toilets has already been removed from the map",
      }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("radio")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: /ask to restore it/ })).toHaveAttribute(
      "href",
      `/loos/${ID}?restore=1`,
    );
  });

  it("offers a signed-in user to restore it themselves, not to ask", () => {
    setup({ loo: { ...loo, active: false }, isAuthenticated: true, canWriteDirectly: true });
    expect(screen.getByRole("link", { name: "It's still here — restore it" })).toHaveAttribute(
      "href",
      `/loos/${ID}?restore=1`,
    );
    expect(screen.queryByRole("link", { name: /ask to restore/ })).toBeNull();
  });
});
