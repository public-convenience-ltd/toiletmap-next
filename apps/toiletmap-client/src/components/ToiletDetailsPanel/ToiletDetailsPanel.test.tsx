import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { decodeGeohash } from "@toiletmap/api-contract/geohash";
import { FILTER_BITS } from "@toiletmap/api-contract/limits";
import { toast } from "toiletmap-design-system";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLooDetailCache, type LooDetail } from "../../api/loos";
import { blankLoo } from "../../api/loos.testutil";
import { PENDING_KEY_PREFIX, PENDING_TTL_MS } from "../../api/reports";
import {
  jsonResponse,
  setSignedInCookie,
  stubFetch,
  stubLocalStorage,
} from "../../test/stubs.testutil";
import { BASIC_OFFLINE_MESSAGE } from "../LooMap/messages";
import { basicToilet } from "../LooMap/selection";
import ToiletDetailsPanel, {
  type PanelControl,
  PENDING_MESSAGE,
  REMOVED_MESSAGE,
  RESTORE_BUTTON_LABEL,
  RESTORE_NOW_BUTTON_LABEL,
  RESTORE_QUEUED_MESSAGE,
  RESTORE_SIGN_IN_LABEL,
  RESTORED_MESSAGE,
  removalSummary,
  SEE_CONTRIBUTIONS_LABEL,
  type ToiletDetailsPanelProps,
  UNNAMED_TOILET,
  VERIFIED_MESSAGE,
  VERIFIED_TICK_MS,
  VERIFY_LABEL,
  VERIFY_QUESTION,
} from "./index";

const ID = "0123456789abcdef01234567";
const DUP = "fedcba9876543210fedcba98";

const toilet: LooDetail = {
  ...blankLoo(ID),
  name: "High Street toilets",
  location: { lat: 51.5, lng: -0.14 },
  accessible: true,
  allGender: null,
  men: true,
  women: true,
  children: null,
  babyChange: false,
  radar: null,
  automatic: null,
  noPayment: true,
  paymentDetails: null,
  openingTimes: null,
  updatedAt: "2026-11-01T10:00:00.000Z",
  active: true,
};

const removedToilet: LooDetail = {
  ...toilet,
  active: false,
  removalCategory: "permanently_closed",
  removalReason: "Demolished in October",
  updatedAt: "2026-11-02T10:00:00.000Z",
};

const weekdays: LooDetail["openingTimes"] = [
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["09:00", "17:00"],
  ["10:00", "16:00"],
  [],
];

const noop = () => undefined;

/** Text without the icons' (aria-hidden) SVG titles. */
const visibleText = (el: Element | null | undefined) => {
  if (!el) return "";
  const copy = el.cloneNode(true) as Element;
  for (const svg of Array.from(copy.querySelectorAll("svg"))) svg.remove();
  return copy.textContent ?? "";
};
const editLinks = () => screen.queryAllByRole("link", { name: /edit/i });
const restoreButton = () =>
  screen.getByRole("button", { name: /^It's still here — (ask to restore|restore it)$/ });
const VERIFY_PROMPT = VERIFY_QUESTION;
/** The collapsed panel's Details button, which expands it. */
const detailsToggle = () => screen.getByRole("button", { name: "Details" });
/** The expanded panel's Close button, which collapses it. */
const collapseButton = () => screen.getByRole("button", { name: "Close", expanded: true });
/** The collapsed panel's Close button, which closes it. */
const closeButton = () => screen.getByRole("button", { name: "Close", expanded: undefined });

/** Desktop (card) or mobile (sheet): stubs the ≥768px media query. */
function setViewport(kind: "card" | "sheet") {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("min-width: 768px") ? kind === "card" : false,
      media: query,
      addEventListener: noop,
      removeEventListener: noop,
    })),
  );
}

let fetchMock: ReturnType<typeof vi.fn>;

/** Renders the panel as it opens: expanded. */
const renderExpanded = (props: Partial<ToiletDetailsPanelProps> = {}) =>
  render(<ToiletDetailsPanel toilet={toilet} onClose={noop} {...props} />);

/** Renders the panel, then collapses it with the expanded panel's Close button. */
const renderCollapsed = (props: Partial<ToiletDetailsPanelProps> = {}) => {
  const result = renderExpanded(props);
  fireEvent.click(collapseButton());
  expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
  return result;
};

beforeEach(() => {
  stubLocalStorage();
  fetchMock = stubFetch();
  setViewport("card");
  clearLooDetailCache();
  history.replaceState(null, "", "/");
  // Signed-in renders have a live session unless a test ends it.
  setSignedInCookie(true);
});

afterEach(() => {
  act(() => toast.clear());
  setSignedInCookie(false);
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ToiletDetailsPanel", () => {
  describe("expanded (how it opens)", () => {
    it("opens expanded: Close, then the heading column, features and opening hours", () => {
      renderExpanded();
      const region = screen.getByRole("region", { name: "High Street toilets" });
      expect(region).toHaveClass("toilet-panel");
      expect(region).toHaveAttribute("data-state", "expanded");
      expect(screen.getByRole("heading", { level: 2, name: "High Street toilets" })).toBeVisible();
      const close = collapseButton();
      expect(visibleText(close)).toBe("Close");
      expect(close).toHaveClass("button", "button--secondary");
      const details = document.getElementById(close.getAttribute("aria-controls") ?? "");
      expect(details).not.toBeNull();
      expect(
        within(details as HTMLElement)
          .getAllByRole("heading")
          .map((h) => h.textContent),
      ).toEqual(["High Street toilets", "These toilets are for…", "Features", "Opening Hours"]);
      expect(details).toContainElement(screen.getByRole("link", { name: /directions/i }));
      expect(details).toContainElement(screen.getByText(VERIFY_PROMPT));
      // No Details button while expanded, and no notices by default.
      expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
      expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
      expect(screen.queryAllByRole("status").map((el) => el.textContent)).toEqual([""]);
    });

    it("names an unnamed toilet as the original site did", () => {
      renderExpanded({ toilet: { ...toilet, name: "  " } });
      expect(screen.getByRole("heading", { level: 2, name: UNNAMED_TOILET })).toBeInTheDocument();
      expect(UNNAMED_TOILET).toBe("Unnamed Toilet");
    });

    it("shows the distance beside the name when the viewer's location is known", () => {
      const { rerender } = render(
        <ToiletDetailsPanel
          toilet={toilet}
          onClose={noop}
          userLocation={{ lat: 51.5, lng: -0.145 }}
        />,
      );
      const distance = screen.getByText("346m");
      expect(distance.parentElement).toContainElement(screen.getByRole("heading", { level: 2 }));
      rerender(<ToiletDetailsPanel toilet={toilet} onClose={noop} userLocation={null} />);
      expect(screen.queryByText("346m")).not.toBeInTheDocument();
    });

    it("keeps four columns, the Fee and Notes one empty for a free toilet with no notes", () => {
      renderExpanded();
      const details = document.getElementById(
        collapseButton().getAttribute("aria-controls") ?? "",
      ) as HTMLElement;
      const columns = Array.from(details.children);
      expect(columns).toHaveLength(4);
      // As on the original site: the grid keeps the place, so Opening Hours stays fourth.
      expect(columns[2]).toBeEmptyDOMElement();
      expect(columns[3]).toContainElement(screen.getByRole("heading", { name: "Opening Hours" }));
    });

    describe("directions", () => {
      const stubPlatform = (userAgent: string, platform: string) => {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
        vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      };

      it("is a primary button opening Apple Maps on an iPhone, in a new tab", () => {
        stubPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone");
        renderExpanded();
        const link = screen.getByRole("link", { name: /directions/i });
        expect(link).toHaveAttribute("href", "https://maps.apple.com/?daddr=51.5,-0.14&dirflg=w");
        expect(link).toHaveAttribute("target", "_blank");
        expect(link).toHaveAttribute("rel", "noopener noreferrer");
        expect(link).toHaveClass("button");
        expect(link).not.toHaveClass("button--secondary");
        expect(link.querySelector("use")).toHaveAttribute(
          "href",
          "/sprites/solid.svg#diamond-turn-right",
        );
      });

      it("opens Google Maps on Android", () => {
        stubPlatform("Mozilla/5.0 (Linux; Android 15; Pixel 7)", "Linux armv81");
        renderExpanded();
        expect(screen.getByRole("link", { name: /directions/i })).toHaveAttribute(
          "href",
          "https://www.google.com/maps/dir/?api=1&destination=51.5,-0.14&travelmode=walking",
        );
      });

      it("is left out for a toilet with no location", () => {
        renderExpanded({ toilet: { ...toilet, location: null } });
        expect(screen.queryByRole("link", { name: /directions/i })).not.toBeInTheDocument();
      });
    });

    describe("Is this information correct?", () => {
      it("asks with a primary Yes, then No? and a secondary Edit link", () => {
        renderExpanded();
        const yes = screen.getByRole("button", { name: VERIFY_LABEL });
        expect(visibleText(yes)).toBe("Yes");
        expect(yes).toHaveClass("button");
        expect(yes).not.toHaveClass("button--secondary");
        const edit = screen.getByRole("link", { name: "Edit" });
        expect(edit).toHaveAttribute("href", `/loos/${ID}/edit`);
        expect(edit).toHaveClass("button", "button--secondary");
        expect(edit.querySelector("use")).toHaveAttribute(
          "href",
          "/sprites/solid.svg#pen-to-square",
        );
        expect(edit.parentElement).toHaveTextContent(/^No\?/);
      });

      it("disables Yes with a spinner while sending", async () => {
        const user = userEvent.setup();
        let answer: (response: Response) => void = noop;
        fetchMock.mockReturnValue(new Promise<Response>((resolve) => (answer = resolve)));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));
        const yes = screen.getByRole("button", { name: VERIFY_LABEL });
        expect(yes).toBeDisabled();
        expect(yes.querySelector("use")).toHaveAttribute("href", "/sprites/solid.svg#spinner");
        answer(jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }));
        await waitFor(() => expect(yes).toBeEnabled());
      });
    });

    describe("last verified or updated", () => {
      it("falls back to the last update when never verified", () => {
        renderExpanded();
        expect(screen.getByText("Last updated: 01/11/2026, 10:00 AM")).toBeInTheDocument();
      });

      it("shows the verified date when it is more recent than the last update", () => {
        renderExpanded({ toilet: { ...toilet, verifiedAt: "2026-11-05T10:00:00.000Z" } });
        expect(screen.getByText("Last verified: 05/11/2026, 10:00 AM")).toBeInTheDocument();
        expect(screen.queryByText(/^Last updated/)).toBeNull();
      });

      it("counts an update within a minute of the verification as verified", () => {
        renderExpanded({
          toilet: {
            ...toilet,
            verifiedAt: "2026-11-01T09:59:30.000Z",
            updatedAt: "2026-11-01T10:00:00.000Z",
          },
        });
        expect(screen.getByText("Last verified: 01/11/2026, 09:59 AM")).toBeInTheDocument();
      });

      it("shows a later edit instead of an older verification, in London time", () => {
        renderExpanded({
          toilet: {
            ...toilet,
            verifiedAt: "2025-10-05T10:00:00.000Z",
            updatedAt: "2026-07-01T21:15:00.000Z",
          },
        });
        expect(screen.getByText("Last updated: 01/07/2026, 10:15 PM")).toBeInTheDocument();
        expect(screen.queryByText(/^Last verified/)).toBeNull();
      });

      it("is plain text, followed on the same line by a Report a problem link", () => {
        renderExpanded();
        const date = screen.getByText(/^Last updated:/);
        expect(date.querySelector("a")).toBeNull();
        const report = screen.getByRole("link", { name: "Report a problem" });
        expect(report).toHaveAttribute("href", `/loos/${ID}/remove`);
        // One line, so the heading column fits in its 350px as the original's did.
        expect(date.parentElement).toBe(report.parentElement);
        expect(date.parentElement?.tagName).toBe("P");
      });
    });

    describe("features", () => {
      const rows = () =>
        within(screen.getByRole("heading", { name: "Features" }).nextElementSibling as HTMLElement)
          .getAllByRole("listitem")
          .map((item) => {
            const [label, value] = Array.from(item.children);
            return [
              label.textContent,
              label.querySelector("use")?.getAttribute("href")?.replace("/sprites/solid.svg#", ""),
              within(value as HTMLElement)
                .getByRole("img")
                .getAttribute("aria-label"),
              value.querySelector("use")?.getAttribute("href")?.replace("/sprites/solid.svg#", ""),
            ];
          });
      const whoFor = () =>
        screen.queryByRole("heading", { level: 3, name: "These toilets are for…" })
          ?.nextElementSibling?.textContent ?? null;
      const known: LooDetail = {
        ...toilet,
        radar: true,
        allGender: false,
        children: false,
        urinalOnly: false,
        automatic: true,
        noPayment: false,
      };
      const addDetails = () => screen.queryByRole("link", { name: "Add details" });

      it("says who the toilets are for, then lists the known features: icon and label, then a named tick or cross", () => {
        renderExpanded({ toilet: known });
        const column = screen.getByRole("heading", { name: "Features" }).parentElement;
        expect(
          within(column as HTMLElement)
            .getAllByRole("heading", { level: 3 })
            .map((h) => h.textContent),
        ).toEqual(["These toilets are for…", "Features"]);
        expect(whoFor()).toBe("Everyone");
        expect(rows()).toEqual([
          ["Accessible", "wheelchair-move", "Available", "check"],
          ["RADAR key", "key", "Available", "check"],
          ["Gender neutral", "toilet", "Unavailable", "xmark"],
          ["Children's toilet", "child", "Unavailable", "xmark"],
          ["Baby changing", "baby", "Unavailable", "xmark"],
          // No Urinal only row when it is a no.
          // No Automatic row, though this toilet is automatic: the site does not show it.
          ["Free", "sterling-sign", "Unavailable", "xmark"],
        ]);
        // Every answer is known: nothing to ask for.
        expect(addDetails()).toBeNull();
        expect(screen.queryByText(/Know more\?/)).toBeNull();
      });

      it.each([
        [{ women: true, men: false }, "Women only"],
        [{ women: false, men: true }, "Men only"],
        [{ women: true, men: null }, "Women"],
        [{ women: null, men: true }, "Men"],
        [{ women: null, men: null, allGender: true }, "Everyone"],
      ] as const)("%o: for %s", (change, phrase) => {
        renderExpanded({ toilet: { ...known, ...change } });
        expect(whoFor()).toBe(phrase);
      });

      it.each([
        [{ women: true, men: false }, ["person-dress"]],
        [{ women: false, men: true }, ["person"]],
        [{ women: false, men: true, urinalOnly: true }, ["person", "urinal"]],
        // For everyone, or the other side unknown: no sign.
        [{ women: true, men: true }, []],
        [{ women: true, men: null }, []],
        [{ women: null, men: true }, []],
      ] as const)("%o: signs %j", (change, icons) => {
        renderExpanded({ toilet: { ...known, ...change } });
        const phrase = screen.getByRole("heading", { name: "These toilets are for…" })
          .nextElementSibling as HTMLElement;
        expect(
          Array.from(phrase.querySelectorAll("use")).map((use) =>
            use.getAttribute("href")?.replace("/sprites/solid.svg#", ""),
          ),
        ).toEqual(icons);
      });

      it("folds Urinal only into Men (urinal only)", () => {
        renderExpanded({ toilet: { ...known, women: false, urinalOnly: true } });
        expect(whoFor()).toBe("Men (urinal only)");
        // Nor the rows that make no sense for urinals.
        expect(rows().map(([label]) => label)).toEqual(["Accessible", "RADAR key", "Free"]);
      });

      it("ticks a contradictory Urinal only in its own row", () => {
        renderExpanded({ toilet: { ...known, urinalOnly: true } });
        expect(whoFor()).toBe("Everyone");
        expect(rows()).toContainEqual(["Urinal only", "urinal", "Available", "check"]);
      });

      it("leaves out who it is for when that can't be told, and asks for it", () => {
        renderExpanded({ toilet: { ...known, women: null, men: null } });
        expect(
          screen.queryByRole("heading", { name: "These toilets are for…" }),
        ).not.toBeInTheDocument();
        expect(screen.getByRole("heading", { level: 3, name: "Features" })).toBeInTheDocument();
        expect(addDetails()).toHaveAttribute("href", `/loos/${ID}/edit`);
      });

      it("shows RADAR key only for an accessible toilet, and only when known", () => {
        const { unmount } = renderExpanded({ toilet: { ...known, accessible: false } });
        expect(rows().map(([label]) => label)).not.toContain("RADAR key");
        unmount();
        renderExpanded({ toilet: { ...known, radar: null } });
        expect(rows().map(([label]) => label)).not.toContain("RADAR key");
        expect(addDetails()).toBeInTheDocument();
      });

      it("gives unknown answers (null or missing) no row, and offers to add them", () => {
        // A missing answer is off the contract (the API always sends the field), as an
        // older server might answer.
        const { urinalOnly: _omitted, ...older } = known;
        renderExpanded({ toilet: { ...older, children: null } as LooDetail });
        const labels = rows().map(([label]) => label);
        expect(labels).not.toContain("Urinal only");
        expect(labels).not.toContain("Children's toilet");
        expect(
          within(screen.getByRole("region", { name: "High Street toilets" })).queryByLabelText(
            "Unknown",
          ),
        ).toBeNull();
        expect(document.querySelector('[data-value="unknown"]')).toBeNull();
        // One line under the lists, to the edit page.
        const link = addDetails() as HTMLElement;
        expect(link).toHaveAttribute("href", `/loos/${ID}/edit`);
        expect(link.parentElement?.textContent).toBe("Know more? Add details");
        expect(link.parentElement?.previousElementSibling?.tagName).toBe("UL");
      });

      it("shows the Know more line alone when no answer is known", () => {
        const none = Object.fromEntries(
          [
            "women",
            "men",
            "accessible",
            "allGender",
            "children",
            "babyChange",
            "urinalOnly",
            "noPayment",
            "radar",
          ].map((key) => [key, null]),
        );
        renderExpanded({ toilet: { ...known, ...none } });
        expect(screen.queryByRole("heading", { name: "Features" })).toBeNull();
        expect(screen.queryByRole("heading", { name: "These toilets are for…" })).toBeNull();
        expect(addDetails()).toBeInTheDocument();
      });

      it("colours the cross apart from the tick", () => {
        renderExpanded({ toilet: known });
        const values = Array.from(document.querySelectorAll("[data-value]")).map((el) =>
          el.getAttribute("data-value"),
        );
        expect(new Set(values)).toEqual(new Set(["yes", "no"]));
      });
    });

    describe("fee and notes", () => {
      it("shows the fee only for a toilet known to charge", () => {
        const { unmount } = renderExpanded({
          toilet: { ...toilet, noPayment: false, paymentDetails: "20p" },
        });
        expect(screen.getByRole("heading", { name: "Fee" }).nextElementSibling).toHaveTextContent(
          "20p",
        );
        unmount();
        renderExpanded({ toilet: { ...toilet, noPayment: false, paymentDetails: null } });
        expect(screen.getByRole("heading", { name: "Fee" }).nextElementSibling).toHaveTextContent(
          "Unknown",
        );
      });

      it.each([true, null])("has no fee when noPayment is %s", (noPayment) => {
        renderExpanded({ toilet: { ...toilet, noPayment } });
        expect(screen.queryByRole("heading", { name: "Fee" })).toBeNull();
      });

      it("shows notes with their line breaks", () => {
        renderExpanded({ toilet: { ...toilet, notes: "Round the back.\nAsk at the bar." } });
        const notes = screen.getByRole("heading", { name: "Notes" }).nextElementSibling;
        expect(notes?.textContent).toBe("Round the back.\nAsk at the bar.");
        expect(notes).toHaveClass(/notes/);
      });

      it("leaves out empty notes", () => {
        renderExpanded({ toilet: { ...toilet, notes: "   " } });
        expect(screen.queryByRole("heading", { name: "Notes" })).toBeNull();
      });
    });

    describe("opening hours", () => {
      const hourRows = (_container?: Element) =>
        Array.from(
          (
            screen.getByRole("heading", { name: "Opening Hours" }).parentElement as HTMLElement
          ).querySelectorAll("li"),
        ).map((li) => Array.from(li.children).map((c) => c.textContent));

      it("lists Monday to Sunday with the legacy labels, today highlighted (London)", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        // Tuesday 17 Nov 2026, 10:30 in London (GMT).
        vi.setSystemTime(new Date("2026-11-17T10:30:00Z"));
        const { container } = renderExpanded({
          toilet: {
            ...toilet,
            openingTimes: [
              ["07:30", "20:30"],
              ["00:00", "00:00"],
              ["09:00", "17:00"],
              ["09:00", "17:00"],
              ["09:00", "17:00"],
              ["10:00", "16:00"],
              [],
            ],
          },
        });
        expect(hourRows(container)).toEqual([
          ["Monday", "07:30 - 20:30"],
          ["Tuesday", "24 Hours"],
          ["Wednesday", "09:00 - 17:00"],
          ["Thursday", "09:00 - 17:00"],
          ["Friday", "09:00 - 17:00"],
          ["Saturday", "10:00 - 16:00"],
          ["Sunday", "Closed"],
        ]);
        const today = container.querySelectorAll('li[aria-current="date"]');
        expect(today).toHaveLength(1);
        expect(today[0].textContent).toContain("Tuesday");
        expect(today[0]).toHaveClass(/today/);
      });

      it("uses the London day near midnight UTC in summer", () => {
        vi.useFakeTimers({ toFake: ["Date"] });
        // 23:30 UTC on Monday 6 July 2026 is 00:30 on Tuesday in London (BST).
        vi.setSystemTime(new Date("2026-07-06T23:30:00Z"));
        const { container } = renderExpanded({ toilet: { ...toilet, openingTimes: weekdays } });
        expect(container.querySelector('li[aria-current="date"]')?.textContent).toContain(
          "Tuesday",
        );
      });

      it("says Unknown for every day when the hours aren't known", () => {
        const { container } = renderExpanded();
        expect(hourRows(container).map(([, label]) => label)).toEqual(Array(7).fill("Unknown"));
      });

      it("warns that hours vary, with a link to edit, then Back to top", () => {
        renderExpanded({ toilet: { ...toilet, openingTimes: weekdays } });
        const warning = screen.getByText(/^Hours may vary with national holidays/);
        expect(warning).toHaveTextContent(
          "Hours may vary with national holidays or seasonal changes. If you know these hours to be out of date please edit this toilet.",
        );
        expect(within(warning).getByRole("link", { name: "edit this toilet" })).toHaveAttribute(
          "href",
          `/loos/${ID}/edit`,
        );
        expect(screen.getByRole("link", { name: "Back to top" })).toBeInTheDocument();
      });

      it("Back to top returns to the heading without changing the address", async () => {
        const user = userEvent.setup();
        renderExpanded();
        const back = screen.getByRole("link", { name: "Back to top" });
        back.focus();
        await user.click(back);
        expect(screen.getByRole("heading", { level: 2 })).toHaveFocus();
        expect(location.hash).toBe("");
      });
    });
  });

  describe("collapse, expand and close", () => {
    it("the expanded panel's Close collapses it to the title and two buttons", async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderExpanded({ onClose });
      await user.click(collapseButton());
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByRole("region", { name: "High Street toilets" })).toHaveAttribute(
        "data-state",
        "peek",
      );
      expect(screen.getByRole("heading", { level: 2, name: "High Street toilets" })).toBeVisible();
      expect(screen.queryByText(VERIFY_PROMPT)).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Opening Hours" })).not.toBeInTheDocument();
      const directions = screen.getByRole("link", { name: /directions/i });
      const details = detailsToggle();
      expect(details).toHaveAttribute("aria-expanded", "false");
      expect(details).toHaveClass("button", "button--secondary");
      expect(details.querySelector("use")).toHaveAttribute("href", "/sprites/solid.svg#list");
      expect(directions.parentElement).toBe(details.parentElement);
      // Focus moves to Details, which replaced the button that had it.
      expect(details).toHaveFocus();
    });

    it("the collapsed panel's Close closes it", async () => {
      const user = userEvent.setup();
      const onClose = vi.fn();
      renderCollapsed({ onClose });
      const close = closeButton();
      expect(close).not.toHaveAttribute("aria-expanded");
      expect(close).toHaveClass("button", "button--secondary");
      expect(visibleText(close)).toBe("Close");
      await user.click(close);
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("Details expands it again and focuses its Close button", async () => {
      const user = userEvent.setup();
      renderCollapsed();
      await user.click(detailsToggle());
      expect(collapseButton()).toHaveFocus();
      expect(screen.getByText(VERIFY_PROMPT)).toBeInTheDocument();
    });

    it("opens each toilet expanded, also after the last one was collapsed", async () => {
      const user = userEvent.setup();
      const other: LooDetail = { ...toilet, id: DUP, name: "Station toilets" };
      // LooMap keys the panel by toilet id, so switching toilets mounts a new one.
      const { rerender } = render(
        <ToiletDetailsPanel key={toilet.id} toilet={toilet} onClose={noop} />,
      );
      await user.click(collapseButton());
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      rerender(<ToiletDetailsPanel key={other.id} toilet={other} onClose={noop} />);
      expect(screen.getByRole("heading", { level: 2, name: "Station toilets" })).toBeVisible();
      expect(collapseButton()).toBeInTheDocument();
      expect(screen.getByText(VERIFY_PROMPT)).toBeInTheDocument();
    });

    it("Escape inside the panel collapses, then closes, and stays out of page handlers", () => {
      const onClose = vi.fn();
      const onWindowKey = vi.fn();
      window.addEventListener("keydown", onWindowKey);
      renderExpanded({ onClose });
      const heading = screen.getByRole("heading", { level: 2 });
      fireEvent.keyDown(heading, { key: "Escape" });
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(screen.getByRole("heading", { level: 2 }), { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      window.removeEventListener("keydown", onWindowKey);
      expect(onWindowKey).not.toHaveBeenCalled();
    });

    it("ignores Escape outside the panel", () => {
      const onClose = vi.fn();
      renderExpanded({ onClose });
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(collapseButton()).toBeInTheDocument();
    });

    it("Escape on the map collapses it first through controlRef, then lets the map close it", () => {
      const onClose = vi.fn();
      const controlRef: { current: PanelControl | null } = { current: null };
      const map = document.createElement("div");
      map.tabIndex = -1;
      document.body.appendChild(map);
      const { unmount } = renderExpanded({ onClose, controlRef });
      map.focus();
      let collapsed = false;
      act(() => {
        collapsed = controlRef.current?.collapse() ?? false;
      });
      expect(collapsed).toBe(true);
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      // Focus stays on the map, where Escape was pressed.
      expect(map).toHaveFocus();
      // Already collapsed: the map closes it.
      expect(controlRef.current?.collapse()).toBe(false);
      expect(onClose).not.toHaveBeenCalled();
      unmount();
      expect(controlRef.current).toBeNull();
      map.remove();
    });

    it("collapsing through controlRef with nothing focused moves focus to Details", () => {
      const controlRef: { current: PanelControl | null } = { current: null };
      renderExpanded({ controlRef });
      (document.activeElement as HTMLElement | null)?.blur();
      act(() => {
        controlRef.current?.collapse();
      });
      expect(detailsToggle()).toHaveFocus();
    });

    it("on a short screen puts the collapsed Close after Directions and Details", () => {
      vi.stubGlobal(
        "matchMedia",
        vi.fn((query: string) => ({
          matches: query === "(max-height: 500px)" || query.includes("min-width: 600px"),
          media: query,
          addEventListener: noop,
          removeEventListener: noop,
        })),
      );
      renderCollapsed();
      const close = closeButton();
      // The one-row layout shows Directions, Details, Close: the tab order follows.
      const order = close.compareDocumentPosition(detailsToggle());
      expect(order & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
      expect(close.parentElement).toBe(detailsToggle().parentElement?.parentElement);
    });

    it("moves focus to Details when collapsing from inside the details", () => {
      renderExpanded();
      const edit = screen.getByRole("link", { name: "Edit" });
      edit.focus();
      fireEvent.keyDown(edit, { key: "Escape" });
      expect(detailsToggle()).toHaveFocus();
    });
  });

  describe("focus", () => {
    it("moves focus to the heading on open", async () => {
      renderExpanded();
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());
    });

    it("returns focus to the opener on close", async () => {
      const user = userEvent.setup();
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      renderCollapsed({ returnFocusTo: opener });
      await user.click(closeButton());
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it("falls back to the search input, also when closed from outside", async () => {
      const search = document.createElement("input");
      search.type = "search";
      document.body.appendChild(search);
      const { unmount } = renderExpanded();
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());
      unmount();
      expect(search).toHaveFocus();
      search.remove();
    });
  });

  describe("notices and removed toilets", () => {
    it("shows the removed state in a badge and hides directions and edit actions", () => {
      renderExpanded({ removed: true });
      const badge = screen.getByText(new RegExp(REMOVED_MESSAGE));
      expect(badge).toHaveClass("badge", "badge--error");
      expect(badge).toHaveAttribute("role", "status");
      expect(screen.queryByRole("link", { name: /directions/i })).not.toBeInTheDocument();
      expect(editLinks()).toHaveLength(0);
      expect(screen.queryByRole("link", { name: /report a problem/i })).not.toBeInTheDocument();
      expect(screen.queryByText(VERIFY_PROMPT)).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Features" })).toBeNull();
      expect(screen.queryByRole("heading", { name: "These toilets are for…" })).toBeNull();
      // No edit, so no "Know more? Add details", though this toilet has unknown answers.
      expect(screen.queryByText(/Know more\?/)).toBeNull();
      expect(screen.queryByRole("heading", { name: "Opening Hours" })).toBeNull();
      // Their places stay (empty), so the heading column is as wide as any other toilet's.
      const details = document.getElementById(
        collapseButton().getAttribute("aria-controls") ?? "",
      ) as HTMLElement;
      expect(details.children).toHaveLength(4);
      // Without the removed record there's nothing to restore from here.
      expect(screen.queryByRole("button", { name: /ask to restore/i })).not.toBeInTheDocument();
      // Still closable.
      expect(collapseButton()).toBeInTheDocument();
    });

    it("shows the badge beside the name when collapsed, the restore button in place of Directions", () => {
      renderCollapsed({ toilet: removedToilet });
      const badge = screen.getByText(/^Removed from the map/);
      expect(badge.parentElement).toContainElement(screen.getByRole("heading", { level: 2 }));
      expect(restoreButton().closest("div")?.parentElement).toBe(detailsToggle().parentElement);
    });

    it("shows the map's offline notice below the name, without a second live region", () => {
      renderExpanded({ notice: "You're offline" });
      const notice = screen.getByText("You're offline").closest(".notice");
      expect(notice).toHaveClass("notice--warning");
      // The map's own copy is the live region; this one is hidden from screen readers.
      expect(notice?.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(notice?.closest('[role="status"], [role="alert"]')).toBeNull();
      // After the heading, where focus goes on open, so a screen reader reads on to it.
      const position = notice?.compareDocumentPosition(screen.getByRole("heading", { level: 2 }));
      expect((position ?? 0) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    });

    it("keeps the offline notice when collapsed", () => {
      renderCollapsed({ notice: "You're offline" });
      expect(screen.getByText("You're offline")).toBeInTheDocument();
    });

    describe("restore copy", () => {
      it("says a moderator will check first for someone who can't write directly", async () => {
        const user = userEvent.setup();
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        expect(restoreButton()).toHaveTextContent(RESTORE_BUTTON_LABEL);
        await user.click(restoreButton());
        expect(
          screen.getByText(
            "If High Street toilets is still here and open to the public, tell us and a moderator will check before it goes back on the map.",
          ),
        ).toBeInTheDocument();
      });

      it("says it goes back straight away for a signed-in user", async () => {
        const user = userEvent.setup();
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} canWriteDirectly />);
        // Not "ask to": a signed-in user's restore goes live at once.
        expect(restoreButton()).toHaveTextContent(RESTORE_NOW_BUTTON_LABEL);
        expect(screen.queryByRole("button", { name: /ask to restore/i })).toBeNull();
        await user.click(restoreButton());
        expect(
          screen.getByText(
            "If High Street toilets is still here and open to the public, it will go back on the map straight away.",
          ),
        ).toBeInTheDocument();
        expect(screen.queryByText(/moderator/)).toBeNull();
        // The server ignores details on a direct restore, so there is nothing to ask for.
        expect(screen.queryByLabelText("Anything we should know? (optional)")).toBeNull();
      });
    });

    describe("Is this information correct? Yes", () => {
      /** The tick "Yes" shows once sent (in the spinner's place). */
      const tick = () =>
        screen.getByRole("button", { name: VERIFY_LABEL }).querySelector('use[href$="#check"]');
      const toastMessages = () => toast.getAll().map((record) => record.message);

      it("verifies the toilet, says thanks in a toast and updates the date", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();

        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));

        expect(await screen.findByText("Last verified: 17/11/2026, 09:30 AM")).toBeInTheDocument();
        // One success toast (LooMap's region shows it), not a message in the block.
        expect(toast.getAll()).toMatchObject([{ tone: "success", message: VERIFIED_MESSAGE }]);
        expect(screen.queryByText(VERIFIED_MESSAGE)).not.toBeInTheDocument();
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`/api/loos/${ID}/verify`);
        expect(init.method).toBe("POST");
      });

      it("still verifies for a signed-out visitor", async () => {
        const user = userEvent.setup();
        setSignedInCookie(false);
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded({ signInRequired: true });

        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));

        expect(await screen.findByText("Last verified: 17/11/2026, 09:30 AM")).toBeInTheDocument();
        expect(fetchMock.mock.calls[0]?.[0]).toBe(`/api/loos/${ID}/verify`);
        // "No? Edit" and Edit still lead to the edit page, which shows the sign-in prompt.
        for (const link of editLinks()) expect(link).toHaveAttribute("href", `/loos/${ID}/edit`);
        expect(editLinks().length).toBeGreaterThan(0);
      });

      it("leaves the question, Yes and No? Edit where they were, with focus on Yes", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();
        const yes = screen.getByRole("button", { name: VERIFY_LABEL });
        await user.click(yes);
        await waitFor(() => expect(toastMessages()).toEqual([VERIFIED_MESSAGE]));

        expect(screen.getByText(VERIFY_QUESTION)).toBeInTheDocument();
        // The same button (never removed), still named for what it does.
        expect(screen.getByRole("button", { name: VERIFY_LABEL })).toBe(yes);
        expect(yes).toBeEnabled();
        const edit = screen.getByRole("link", { name: "Edit" });
        expect(edit).toHaveAttribute("href", `/loos/${ID}/edit`);
        expect(edit.parentElement).toHaveTextContent(/^No\?/);
        await waitFor(() => expect(yes).toHaveFocus());
      });

      it("shows a tick on Yes for VERIFIED_TICK_MS, then plain Yes again", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));
        await waitFor(() => expect(tick()).not.toBeNull());

        // A margin for the real time that passes too (shouldAdvanceTime).
        act(() => {
          vi.advanceTimersByTime(VERIFIED_TICK_MS - 500);
        });
        expect(tick()).not.toBeNull();
        act(() => {
          vi.advanceTimersByTime(500);
        });
        expect(tick()).toBeNull();
        expect(visibleText(screen.getByRole("button", { name: VERIFY_LABEL }))).toBe("Yes");
      });

      it("sends nothing for a press while the tick shows, and works again after it", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ["setTimeout", "clearTimeout"] });
        const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
        fetchMock.mockImplementation(async () =>
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();
        const yes = screen.getByRole("button", { name: VERIFY_LABEL });
        await user.click(yes);
        await waitFor(() => expect(tick()).not.toBeNull());

        await user.click(yes);
        expect(fetchMock).toHaveBeenCalledTimes(1);

        act(() => {
          vi.advanceTimersByTime(VERIFIED_TICK_MS);
        });
        await user.click(yes);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
      });

      it("shows an error under the question, above Yes and No? Edit, and keeps Yes", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(429, { message: "Too many requests" }));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));

        const error = await screen.findByText(/a lot in a short time/);
        const status = error.closest('[role="status"]');
        expect(error.closest(".notice")).toHaveClass("notice--error", "notice--compact");
        const question = screen.getByText(VERIFY_QUESTION);
        const yes = screen.getByRole("button", { name: VERIFY_LABEL });
        expect(yes).toBeEnabled();
        expect(question.compareDocumentPosition(status as Node)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        expect(status?.compareDocumentPosition(yes)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
        expect(screen.getByRole("link", { name: "Edit" }).parentElement).toHaveTextContent(/^No\?/);
        expect(toast.getAll()).toEqual([]);
      });

      it("keeps the verification across collapsing and expanding", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));
        await screen.findByText("Last verified: 17/11/2026, 09:30 AM");
        await user.click(collapseButton());
        await user.click(detailsToggle());
        expect(screen.getByText("Last verified: 17/11/2026, 09:30 AM")).toBeInTheDocument();
      });

      it("explains a rate limit and keeps the button", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(429, { message: "Too many requests" }));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));
        expect(await screen.findByText(/a lot in a short time/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: VERIFY_LABEL })).toBeEnabled();
      });

      it("says editing is paused when the server is read-only, and keeps the button", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(503, { error: "read_only" }));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));
        expect(await screen.findByText(/^Editing is paused\./)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: VERIFY_LABEL })).toBeEnabled();
      });

      it("says when the toilet has been removed meanwhile", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(409, { error: "removed" }));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: VERIFY_LABEL }));
        expect(await screen.findByText(`${REMOVED_MESSAGE}.`)).toBeInTheDocument();
      });
    });

    describe("removed toilets", () => {
      it("summarises the removal category and reason", () => {
        expect(removalSummary(removedToilet)).toBe(
          "Removed from the map: Permanently closed or demolished — Demolished in October",
        );
        expect(removalSummary({ ...removedToilet, removalCategory: null })).toBe(
          "Removed from the map — Demolished in October",
        );
        expect(removalSummary({ ...removedToilet, removalReason: null })).toBe(
          "Removed from the map: Permanently closed or demolished",
        );
        expect(
          removalSummary({ ...removedToilet, removalCategory: null, removalReason: " " }),
        ).toBe(null);
      });

      it("doesn't repeat a reason that only restates the category", () => {
        // The server's default sentence when a report had no details.
        expect(
          removalSummary({
            ...removedToilet,
            removalCategory: "not_public",
            removalReason: "Reported as not open to the public.",
          }),
        ).toBe("Removed from the map: Not open to the public");
        expect(
          removalSummary({
            ...removedToilet,
            removalCategory: "does_not_exist",
            removalReason: "Reported as not existing at this location.",
          }),
        ).toBe("Removed from the map: Doesn't exist");
        // Anything the reporter wrote is kept.
        expect(
          removalSummary({
            ...removedToilet,
            removalCategory: "not_public",
            removalReason: "Staff only since the refit",
          }),
        ).toBe("Removed from the map: Not open to the public — Staff only since the refit");
      });

      it("shows an inactive toilet as removed in a badge, with a restore action", () => {
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        const notice = screen.getByText(
          "Removed from the map: Permanently closed or demolished — Demolished in October",
        );
        expect(notice.closest('[role="status"]')).not.toBeNull();
        expect(screen.queryByRole("link", { name: /directions/i })).not.toBeInTheDocument();
        expect(editLinks()).toHaveLength(0);
        expect(screen.queryByRole("button", { name: VERIFY_LABEL })).not.toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: /it's still here — ask to restore/i }),
        ).toBeVisible();
      });

      it("has no edit links in its details either", () => {
        renderExpanded({ toilet: removedToilet });
        expect(editLinks()).toHaveLength(0);
        expect(screen.queryByText(VERIFY_PROMPT)).not.toBeInTheDocument();
      });

      it("falls back to the generic message without a recorded reason", () => {
        render(
          <ToiletDetailsPanel
            toilet={{ ...toilet, active: false, removalCategory: null, removalReason: null }}
            onClose={noop}
          />,
        );
        expect(screen.getByText(`${REMOVED_MESSAGE}.`)).toBeInTheDocument();
        expect(restoreButton()).toBeInTheDocument();
      });

      it("links to the toilet a duplicate was merged into", () => {
        render(
          <ToiletDetailsPanel
            toilet={{ ...removedToilet, removalCategory: "duplicate", duplicateOf: DUP }}
            onClose={noop}
          />,
        );
        expect(screen.getByRole("link", { name: "See the toilet it duplicates" })).toHaveAttribute(
          "href",
          `/loos/${DUP}`,
        );
      });
    });

    describe("restore", () => {
      const openPrompt = async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(restoreButton());
        const heading = screen.getByRole("heading", { name: "Is it still here?" });
        await waitFor(() => expect(heading).toHaveFocus());
      };

      it("asks in a modal dialog, even from a collapsed panel", async () => {
        const user = userEvent.setup();
        renderCollapsed({ toilet: removedToilet });
        await openPrompt(user);
        const dialog = screen.getByRole("alertdialog", { name: "Is it still here?" });
        expect(dialog).toHaveAttribute("aria-modal", "true");
        expect(within(dialog).getByRole("button", { name: "Restore it" })).toBeInTheDocument();
        // The panel behind is left as it was.
        expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      });

      it("restores the toilet and updates the panel on 200", async () => {
        const user = userEvent.setup();
        const restored = { ...toilet, updatedAt: "2026-11-17T10:00:00.000Z" };
        fetchMock.mockResolvedValue(
          jsonResponse(200, { ...restored, compressed: [ID, "gcpvj0", 1] }),
        );
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);

        await openPrompt(user);
        await user.type(screen.getByLabelText("Anything we should know? (optional)"), "Open today");
        await user.click(screen.getByRole("button", { name: "Restore it" }));

        expect(await screen.findByText(RESTORED_MESSAGE)).toBeInTheDocument();
        await waitFor(() =>
          expect(screen.getByText(RESTORED_MESSAGE).closest('[role="status"]')).toHaveFocus(),
        );
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`/api/loos/${ID}/restore`);
        expect(JSON.parse(init.body as string)).toEqual({
          details: "Open today",
          baseUpdatedAt: removedToilet.updatedAt,
        });
        expect(screen.queryByText(/Removed from the map/)).not.toBeInTheDocument();
        expect(screen.getByRole("link", { name: /directions/i })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: VERIFY_LABEL })).toBeInTheDocument();
      });

      it("says a moderator will review on 202 and remembers the suggestion", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-9" }));
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);

        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Restore it" }));

        expect(await screen.findByText(RESTORE_QUEUED_MESSAGE)).toBeInTheDocument();
        const stored = JSON.parse(localStorage.getItem(`${PENDING_KEY_PREFIX}${ID}`) ?? "null");
        expect(stored).toMatchObject({ kind: "restore", pendingId: "pending-9" });
        // Still removed until a moderator acts; no second restore button.
        expect(screen.getByText(/Removed from the map/)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /ask to restore/i })).not.toBeInTheDocument();
      });

      it("says why a moderator checks a restore expected to apply that is queued", async () => {
        // The API queues a restore from an account it can't confirm, with no reason.
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-blocked" }));
        render(
          <ToiletDetailsPanel
            toilet={removedToilet}
            onClose={noop}
            canWriteDirectly
            pendingAccount="a1"
          />,
        );

        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Restore it" }));

        const explanation = await screen.findByText(
          "We couldn't confirm your account just now, so the toilet will go back on the map if a moderator approves your request.",
        );
        // Not a success: it is not what the visitor was told.
        expect(explanation.closest(".notice")?.classList).toContain("notice--info");
        expect(screen.queryByText(RESTORE_QUEUED_MESSAGE)).not.toBeInTheDocument();
        expect(
          JSON.parse(localStorage.getItem(`${PENDING_KEY_PREFIX}${ID}`) ?? "null"),
        ).toMatchObject({ kind: "restore", account: "a1" });
        expect(screen.getByText(/Removed from the map/)).toBeInTheDocument();
        // No second restore button, under either label.
        expect(
          screen.queryByRole("button", { name: /^It's still here — (ask to restore|restore it)$/ }),
        ).not.toBeInTheDocument();
      });

      // The prompt opens only for someone signed in at load, whether their restore applies at
      // once or is checked by a moderator.
      it.each([
        ["applies at once", true],
        ["is checked by a moderator", false],
      ])(
        "sends nothing and asks to sign in again when the session has ended since load (restore %s)",
        async (_label, canWriteDirectly) => {
          const user = userEvent.setup();
          fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-1" }));
          render(
            <ToiletDetailsPanel
              toilet={removedToilet}
              onClose={noop}
              canWriteDirectly={canWriteDirectly}
            />,
          );

          await openPrompt(user);
          setSignedInCookie(false);
          await user.click(screen.getByRole("button", { name: "Restore it" }));

          const link = await screen.findByRole("link", { name: "Sign in again" });
          expect(screen.getByRole("alertdialog", { name: "Is it still here?" })).toContainElement(
            link,
          );
          expect(link).toHaveAttribute(
            "href",
            `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}?restore=1`)}`,
          );
          expect(fetchMock).not.toHaveBeenCalled();
          expect(screen.queryByText(RESTORE_QUEUED_MESSAGE)).toBeNull();
        },
      );

      it("keeps the prompt open with an error when the request fails", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(500, { message: "Database unavailable" }));
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Restore it" }));
        // The error is in the dialog, which stays open so it can be tried again.
        const error = await screen.findByText("Database unavailable");
        const dialog = screen.getByRole("alertdialog", { name: "Is it still here?" });
        expect(dialog).toContainElement(error);
        expect(error.closest('[role="alert"]')).not.toBeNull();
        await waitFor(() =>
          expect(screen.getByRole("button", { name: "Restore it" })).not.toHaveAttribute(
            "aria-disabled",
          ),
        );
      });

      it("offers a reload on a conflict", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(409, { error: "conflict", current: toilet }));
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Restore it" }));
        expect(await screen.findByText(/Someone else changed this toilet/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
      });

      it("can be cancelled, returning focus to its trigger", async () => {
        const user = userEvent.setup();
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Cancel" }));
        expect(
          screen.queryByRole("heading", { name: "Is it still here?" }),
        ).not.toBeInTheDocument();
        await waitFor(() => expect(restoreButton()).toHaveFocus());
        expect(fetchMock).not.toHaveBeenCalled();
      });

      it("opens the prompt from ?restore=1 and strips the parameter", async () => {
        history.replaceState(null, "", `/loos/${ID}?restore=1&x=2`);
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        const heading = await screen.findByRole("heading", { name: "Is it still here?" });
        await waitFor(() => expect(heading).toHaveFocus());
        expect(`${location.pathname}${location.search}`).toBe(`/loos/${ID}?x=2`);
      });

      it("ignores ?restore=1 for a toilet that is on the map", () => {
        history.replaceState(null, "", `/loos/${ID}?restore=1`);
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(
          screen.queryByRole("heading", { name: "Is it still here?" }),
        ).not.toBeInTheDocument();
        // Open as always, just without the prompt.
        expect(collapseButton()).toHaveAttribute("aria-expanded", "true");
        expect(location.search).toBe("");
      });

      describe("when the visitor is signed out", () => {
        const signInHref = `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}?restore=1`)}`;

        it("links to sign in, back to the restore prompt, instead of a restore button", () => {
          render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} signInRequired />);
          expect(screen.getByRole("link", { name: RESTORE_SIGN_IN_LABEL })).toHaveAttribute(
            "href",
            signInHref,
          );
          expect(
            screen.queryByRole("button", { name: /^It's still here/ }),
          ).not.toBeInTheDocument();
          expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
        });

        it("does not open the prompt from ?restore=1, and strips it", () => {
          history.replaceState(null, "", `/loos/${ID}?restore=1`);
          render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} signInRequired />);
          expect(
            screen.queryByRole("heading", { name: "Is it still here?" }),
          ).not.toBeInTheDocument();
          expect(screen.getByRole("link", { name: RESTORE_SIGN_IN_LABEL })).toBeInTheDocument();
          expect(location.search).toBe("");
        });
      });

      it("says the sign-in has expired when a restore is refused for want of an account", async () => {
        // Signed in at load, but the server saw no account (401 sign_in_required).
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(
          jsonResponse(401, { error: "sign_in_required", message: "Sign in" }),
        );
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} pendingAccount="a1" />);

        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Restore it" }));

        expect(await screen.findByText(/Your sign-in has expired/)).toBeInTheDocument();
        expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
          "href",
          `/auth/login?returnTo=${encodeURIComponent(`/loos/${ID}?restore=1`)}`,
        );
        expect(screen.queryByText(RESTORE_QUEUED_MESSAGE)).toBeNull();
      });
    });

    describe("pending suggestion", () => {
      it("shows the awaiting-review notice for a recent suggestion", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${ID}`,
          JSON.stringify({
            kind: "edit",
            pendingId: "p1",
            at: new Date().toISOString(),
            account: null,
          }),
        );
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.getByText(PENDING_MESSAGE).closest('[role="status"]')).not.toBeNull();
        // Signed out: there is no contributions page to send them to.
        expect(screen.queryByRole("link", { name: SEE_CONTRIBUTIONS_LABEL })).toBeNull();
      });

      it("ignores a suggestion older than 30 days", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${ID}`,
          JSON.stringify({
            kind: "edit",
            pendingId: "p1",
            at: new Date(Date.now() - PENDING_TTL_MS - 1000).toISOString(),
            account: null,
          }),
        );
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
      });

      it("shows a suggestion only to the account that made it", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${ID}`,
          JSON.stringify({
            kind: "edit",
            pendingId: "p1",
            at: new Date().toISOString(),
            account: "a1",
          }),
        );
        const { unmount } = render(
          <ToiletDetailsPanel toilet={toilet} onClose={noop} pendingAccount="b2" />,
        );
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
        unmount();
        const signedOut = render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
        signedOut.unmount();
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} pendingAccount="a1" />);
        expect(screen.getByText(PENDING_MESSAGE)).toBeInTheDocument();
        // Signed in: the notice links to where the change is listed.
        expect(screen.getByRole("link", { name: SEE_CONTRIBUTIONS_LABEL })).toHaveAttribute(
          "href",
          "/contributions",
        );
      });

      it("drops the notice once the toilet has changed since the suggestion", () => {
        const sentAt = Date.now();
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${ID}`,
          JSON.stringify({
            kind: "edit",
            pendingId: "p1",
            at: new Date(sentAt).toISOString(),
            account: null,
          }),
        );
        // Cached detail from before the suggestion, then fresher detail for the open panel.
        const { rerender } = render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.getByText(PENDING_MESSAGE)).toBeInTheDocument();
        const changed = { ...toilet, updatedAt: new Date(sentAt + 60_000).toISOString() };
        rerender(<ToiletDetailsPanel toilet={changed} onClose={noop} />);
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
        expect(localStorage.getItem(`${PENDING_KEY_PREFIX}${ID}`)).toBeNull();
      });

      it("ignores suggestions for other toilets", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${DUP}`,
          JSON.stringify({
            kind: "edit",
            pendingId: "p1",
            at: new Date().toISOString(),
            account: null,
          }),
        );
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
      });
    });
  });

  describe("a basic toilet (only what the map data knows)", () => {
    // Free, accessible and RADAR key: the bits FILTER_BITS gives them.
    const basic = basicToilet([ID, "gcpvj0", 0b101001]);
    const { latitude, longitude } = decodeGeohash("gcpvj0");
    const renderBasic = (props: Partial<ToiletDetailsPanelProps> = {}) =>
      render(
        <ToiletDetailsPanel
          toilet={basic}
          onClose={noop}
          notice={BASIC_OFFLINE_MESSAGE}
          onRetry={noop}
          {...props}
        />,
      );
    const panel = () => screen.getByRole("region", { name: UNNAMED_TOILET });

    /** Nothing that would need the details is shown, not even as unknown. */
    const expectNothingFromTheDetails = () => {
      for (const text of [
        "Opening Hours",
        "Fee",
        "Notes",
        VERIFY_QUESTION,
        /Last (verified|updated)/,
        "Report a problem",
        "Unknown",
        "Not known",
        /Know more/,
      ]) {
        expect(within(panel()).queryByText(text)).not.toBeInTheDocument();
      }
      expect(within(panel()).queryByLabelText("Unavailable")).not.toBeInTheDocument();
      expect(within(panel()).queryByLabelText("Unknown")).not.toBeInTheDocument();
      expect(editLinks()).toHaveLength(0);
    };

    it("shows the name for a toilet with no name, the notice with Try again, the set features and Directions", async () => {
      const user = userEvent.setup();
      const onRetry = vi.fn();
      renderBasic({ onRetry });
      expect(panel()).toHaveAttribute("data-state", "expanded");
      expect(screen.getByRole("heading", { level: 2, name: UNNAMED_TOILET })).toBeVisible();
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());

      const notice = screen.getByText(BASIC_OFFLINE_MESSAGE).closest(".notice");
      expect(notice).toHaveClass("notice--warning");
      // Shown here; the map's live region announces it (as for the map's own notice).
      expect(notice).not.toHaveAttribute("role");
      await user.click(within(notice as HTMLElement).getByRole("button", { name: "Try again" }));
      expect(onRetry).toHaveBeenCalledTimes(1);

      expect(screen.getByRole("heading", { level: 3, name: "Features" })).toBeInTheDocument();
      // No Gender neutral bit: who it is for can't be told.
      expect(screen.queryByRole("heading", { name: "These toilets are for…" })).toBeNull();
      const rows = within(panel()).getAllByRole("listitem");
      expect(rows.map(visibleText)).toEqual(["Accessible", "RADAR key", "Free"]);
      for (const row of rows) expect(within(row).getByLabelText("Available")).toBeInTheDocument();

      expect(screen.getByRole("link", { name: /directions/i }).getAttribute("href")).toContain(
        `${latitude},${longitude}`,
      );
      expectNothingFromTheDetails();
    });

    it("says it is for everyone when the mask says Gender neutral, as the details would", () => {
      renderBasic({ toilet: basicToilet([ID, "gcpvj0", FILTER_BITS.ALL_GENDER]) });
      expect(
        within(panel())
          .getAllByRole("heading", { level: 3 })
          .map((h) => h.textContent),
      ).toEqual(["These toilets are for…", "Features"]);
      expect(
        screen.getByRole("heading", { name: "These toilets are for…" }).nextElementSibling,
      ).toHaveTextContent("Everyone");
      expect(within(panel()).getAllByRole("listitem").map(visibleText)).toEqual(["Gender neutral"]);
      expectNothingFromTheDetails();
    });

    it("says nothing about features when the mask has none", () => {
      renderBasic({ toilet: basicToilet([ID, "gcpvj0", 0]) });
      expect(screen.queryByRole("heading", { name: "Features" })).not.toBeInTheDocument();
      expect(within(panel()).queryAllByRole("listitem")).toHaveLength(0);
      expect(screen.getByRole("link", { name: /directions/i })).toBeInTheDocument();
      expectNothingFromTheDetails();
    });

    it("collapses to the name, the notice, Directions and Details", () => {
      renderBasic();
      fireEvent.click(collapseButton());
      expect(panel()).toHaveAttribute("data-state", "peek");
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByText(BASIC_OFFLINE_MESSAGE)).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
      expect(screen.getByRole("link", { name: /directions/i })).toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: "Features" })).not.toBeInTheDocument();
      expectNothingFromTheDetails();
    });

    it("shows Try again as busy while it runs, and ignores more presses", async () => {
      const user = userEvent.setup();
      const onRetry = vi.fn();
      renderBasic({ onRetry, retrying: true });
      const button = screen.getByRole("button", { name: "Try again" });
      expect(button).toHaveAttribute("aria-busy", "true");
      await user.click(button);
      expect(onRetry).not.toHaveBeenCalled();
    });

    it("is replaced in place by the details, keeping the panel as it was and focus in it", async () => {
      const user = userEvent.setup();
      const onLayoutChange = vi.fn();
      const { rerender } = renderBasic({ onLayoutChange });
      fireEvent.click(collapseButton());
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(screen.getByRole("button", { name: "Try again" })).toHaveFocus();
      const section = panel();

      rerender(
        <ToiletDetailsPanel toilet={toilet} onClose={noop} onLayoutChange={onLayoutChange} />,
      );
      // The same panel, still collapsed, now with the details.
      const region = screen.getByRole("region", { name: "High Street toilets" });
      expect(region).toBe(section);
      expect(region).toHaveAttribute("data-state", "peek");
      expect(screen.queryByText(BASIC_OFFLINE_MESSAGE)).not.toBeInTheDocument();
      // Focus was on Try again, which has gone: it moves to the new heading.
      await waitFor(() =>
        expect(
          screen.getByRole("heading", { level: 2, name: "High Street toilets" }),
        ).toHaveFocus(),
      );
    });

    it("leaves focus outside the panel where it is when the details arrive", async () => {
      const outside = document.createElement("button");
      document.body.appendChild(outside);
      const { rerender } = renderBasic();
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());
      outside.focus();
      rerender(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      await screen.findByRole("heading", { level: 2, name: "High Street toilets" });
      await act(async () => {
        await Promise.resolve();
      });
      expect(outside).toHaveFocus();
      outside.remove();
    });
  });
});
