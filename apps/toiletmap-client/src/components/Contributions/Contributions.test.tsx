import { render, screen, within } from "@testing-library/preact";
import type { ContributionsResponse } from "@toiletmap/api-contract";
import { describe, expect, it } from "vitest";
import Contributions from "./Contributions";

const NONE: ContributionsResponse = {
  summary: { added: 0, edited: 0, removed: 0, restored: 0, confirmed: 0 },
  awaiting: [],
  changes: [],
  nextBefore: null,
};

const LOO = "0123456789abcdef01234567";
const OTHER = "bbbbbbbbbbbbbbbbbbbbbbbb";

const FILLED: ContributionsResponse = {
  summary: { added: 1, edited: 4, removed: 0, restored: 0, confirmed: 2 },
  awaiting: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      type: "update",
      looId: LOO,
      name: "Station",
      submittedAt: "2026-12-01T10:31:00.000Z",
      fields: ["notes", "openingTimes", "areaId", "babyChange"],
    },
    {
      id: "22222222-2222-4222-8222-222222222222",
      type: "create",
      looId: null,
      name: "New one",
      submittedAt: "2026-12-02T09:00:00.000Z",
      fields: ["name", "location"],
    },
    {
      id: "33333333-3333-4333-8333-333333333333",
      type: "remove",
      looId: OTHER,
      name: null,
      submittedAt: "2026-12-03T09:00:00.000Z",
      fields: [],
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      type: "restore",
      looId: OTHER,
      name: "Kiosk",
      submittedAt: "2026-06-03T09:00:00.000Z",
      fields: [],
    },
  ],
  changes: [
    { looId: LOO, name: "Station", kind: "confirmed", at: "2026-12-04T12:00:00.000Z" },
    { looId: OTHER, name: null, kind: "edited", at: "2026-12-03T12:00:00.000Z" },
    { looId: LOO, name: "Station", kind: "added", at: "2026-11-01T08:05:00.000Z" },
  ],
  nextBefore: "1234",
};

const FOOTNOTE =
  "This page lists changes you make on this version of the Toilet Map while signed in. Changes you made before it launched are still on the map, but aren't listed here.";

const section = (name: string) => {
  const heading = screen.getByRole("heading", { level: 2, name });
  const next = heading.nextElementSibling;
  if (!next) throw new Error(`nothing after ${name}`);
  return next as HTMLElement;
};

const items = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) => item.textContent);

describe("Contributions", () => {
  it("lists the summary, the waiting changes and the changes on the map, in that order", () => {
    const { container } = render(<Contributions contributions={FILLED} paged={false} />);

    // A kind with no changes is left out.
    const summary = container.firstElementChild as HTMLElement;
    expect(summary.tagName).toBe("UL");
    expect(items(summary)).toEqual(["Toilets added: 1", "Edits: 4", "Details confirmed: 2"]);

    expect(
      screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent),
    ).toEqual(["Waiting for review", "On the map"]);

    // Dates in Europe/London, as the details panel shows them (BST in June).
    expect(items(section("Waiting for review"))).toEqual([
      "Edit: Station (Notes, Opening hours, Baby changing), sent 01/12/2026, 10:31 AM",
      "New toilet: New one, sent 02/12/2026, 09:00 AM",
      "Report: Unnamed Toilet, sent 03/12/2026, 09:00 AM",
      "Request to put back: Kiosk, sent 03/06/2026, 10:00 AM",
    ]);
    const waiting = section("Waiting for review");
    expect(within(waiting).getByRole("link", { name: "Station" })).toHaveAttribute(
      "href",
      `/loos/${LOO}`,
    );
    // A new toilet has no page yet.
    expect(within(waiting).queryByRole("link", { name: "New one" })).toBeNull();
    expect(within(waiting).getByRole("link", { name: "Kiosk" })).toHaveAttribute(
      "href",
      `/loos/${OTHER}`,
    );

    const onMap = section("On the map");
    expect(items(onMap)).toEqual([
      "Confirmed: Station, 04/12/2026, 12:00 PM",
      "Edited: Unnamed Toilet, 03/12/2026, 12:00 PM",
      "Added: Station, 01/11/2026, 08:05 AM",
    ]);
    expect(within(onMap).getByRole("link", { name: "Unnamed Toilet" })).toHaveAttribute(
      "href",
      `/loos/${OTHER}`,
    );
    expect(onMap.querySelector("time")).toHaveAttribute("datetime", "2026-12-04T12:00:00.000Z");

    // The next page is a plain link, so it works without JavaScript.
    expect(screen.getByRole("link", { name: "Older changes" })).toHaveAttribute(
      "href",
      "/contributions?before=1234",
    );
    expect(container.lastElementChild).toHaveTextContent(FOOTNOTE);
  });

  it("says when nothing is waiting and nothing is on the map yet, with a way to add a toilet", () => {
    const { container } = render(<Contributions contributions={NONE} paged={false} />);
    expect(container.querySelector("ul")).toBeNull();
    expect(section("Waiting for review")).toHaveTextContent("Nothing is waiting for review.");
    expect(section("On the map")).toHaveTextContent("No changes listed yet. Add a toilet");
    expect(screen.getByRole("link", { name: "Add a toilet" })).toHaveAttribute("href", "/loos/add");
    expect(screen.queryByRole("link", { name: "Older changes" })).toBeNull();
    expect(container.lastElementChild).toHaveTextContent(FOOTNOTE);
  });

  it("past the last change of a later page, says there are no older ones", () => {
    render(<Contributions contributions={NONE} paged />);
    expect(section("On the map")).toHaveTextContent("No older changes.");
    expect(screen.queryByText(/No changes listed yet/)).toBeNull();
  });

  it("names a kind or type a newer server adds without failing", () => {
    render(
      <Contributions
        contributions={{
          ...NONE,
          awaiting: [
            { ...(FILLED.awaiting[2] as ContributionsResponse["awaiting"][number]), type: "merge" },
          ],
          changes: [
            { looId: LOO, name: "Station", kind: "merged", at: "2026-12-04T12:00:00.000Z" },
          ],
        }}
        paged={false}
      />,
    );
    expect(items(section("Waiting for review"))[0]).toMatch(/^Change: /);
    expect(items(section("On the map"))[0]).toMatch(/^Changed: /);
  });

  it("never says or implies that a change was rejected or an account blocked", () => {
    for (const contributions of [NONE, FILLED]) {
      const { container, unmount } = render(
        <Contributions contributions={contributions} paged={false} />,
      );
      expect(container.textContent).not.toMatch(
        /reject|declin|refus|not accepted|unsuccessful|denied|block|suspend|ban/i,
      );
      unmount();
    }
  });
});
