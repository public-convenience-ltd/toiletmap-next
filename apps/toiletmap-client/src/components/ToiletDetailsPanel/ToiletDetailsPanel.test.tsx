import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearLooDetailCache, type LooDetail, primeLooDetail } from "../../api/loos";
import { PENDING_KEY_PREFIX, PENDING_TTL_MS } from "../../api/reports";
import ToiletDetailsPanel, {
  PENDING_MESSAGE,
  REMOVED_MESSAGE,
  RESTORE_BUTTON_LABEL,
  RESTORE_NOW_BUTTON_LABEL,
  RESTORE_QUEUED_MESSAGE,
  RESTORED_MESSAGE,
  SUGGEST_EDIT_LABEL,
  type ToiletDetailsPanelProps,
  UNNAMED_TOILET,
  VERIFIED_MESSAGE,
  VERIFY_LABEL,
} from "./index";

const ID = "0123456789abcdef01234567";
const DUP = "fedcba9876543210fedcba98";

const toilet: LooDetail = {
  id: ID,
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
/** The freshness line says "Checked …", with this exact date on hover. */
const expectCheckedOn = (date: string) => {
  const badge = screen.getByTestId("freshness");
  expect(badge).toHaveTextContent(/^Checked /);
  expect(badge.querySelector("time")).toHaveAttribute("title", date);
};
const editLinks = () => screen.queryAllByRole("link", { name: /edit/i });
const restoreButton = () =>
  screen.getByRole("button", { name: /^It's still here — (ask to restore|restore it)$/ });
const verifyButton = () => screen.getByRole("button", { name: VERIFY_LABEL });
const queryVerify = () => screen.queryByRole("button", { name: VERIFY_LABEL });
const detailsToggle = () => screen.getByRole("button", { name: "Details" });

/** Node's own (non-functional) localStorage shadows happy-dom's here, so use a memory one. */
function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => Array.from(map.keys())[index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      map.set(key, String(value));
    },
  };
}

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

const jsonResponse = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

let fetchMock: ReturnType<typeof vi.fn>;

/**
 * Renders the panel as it opens: expanded, with its details (where the Phase 3 actions live)
 * showing.
 */
const renderExpanded = (props: Partial<ToiletDetailsPanelProps> = {}) =>
  render(<ToiletDetailsPanel toilet={toilet} onClose={noop} {...props} />);

/** Renders the panel, then collapses it to the summary with the Details toggle. */
const renderCollapsed = (props: Partial<ToiletDetailsPanelProps> = {}) => {
  const result = renderExpanded(props);
  fireEvent.click(detailsToggle());
  expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
  return result;
};

beforeEach(() => {
  vi.stubGlobal("localStorage", memoryStorage());
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  setViewport("card");
  clearLooDetailCache();
  history.replaceState(null, "", "/");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ToiletDetailsPanel", () => {
  describe("summary", () => {
    it("opens expanded, the details below the summary, with no notices by default", () => {
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      expect(screen.getByRole("heading", { level: 2, name: "High Street toilets" })).toBeVisible();
      expect(screen.getByRole("link", { name: /directions/i })).toBeInTheDocument();
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByRole("region", { name: "High Street toilets" })).toHaveAttribute(
        "data-state",
        "expanded",
      );
      const details = document.getElementById(detailsToggle().getAttribute("aria-controls") ?? "");
      expect(details).toContainElement(screen.getByRole("button", { name: VERIFY_LABEL }));
      expect(details).toContainElement(screen.getByRole("heading", { name: /opening hours/i }));
      expect(screen.queryByText(new RegExp(REMOVED_MESSAGE))).not.toBeInTheDocument();
      expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
      // No notices in the summary; the details' only live region (for verifying) is empty.
      const statuses = screen.queryAllByRole("status");
      expect(statuses.filter((el) => !details?.contains(el))).toHaveLength(0);
      expect(statuses.map((el) => el.textContent)).toEqual([""]);
    });

    it("follows the information hierarchy: where, open now, essentials, actions, then the details", () => {
      render(
        <ToiletDetailsPanel
          toilet={{
            ...toilet,
            notes: "Round the back",
            area: [{ name: "Hackney", type: "borough" }],
          }}
          onClose={noop}
          userLocation={{ lat: 51.5, lng: -0.145 }}
        />,
      );
      const region = screen.getByRole("region", { name: "High Street toilets" });
      const order = [
        screen.getByRole("heading", { level: 2 }),
        screen.getByText("Hackney · 350 m away"),
        screen.getByTestId("open-now"),
        screen.getByRole("list", { name: "Essentials" }),
        screen.getByRole("link", { name: /directions/i }),
        screen.getByRole("button", { name: /share/i }),
        screen.getByRole("heading", { name: "Good to know" }),
        screen.getByRole("heading", { name: "Opening hours" }),
        screen.getByRole("heading", { name: "Facilities" }),
        screen.getByRole("heading", { name: "Is this right?" }),
      ];
      for (let i = 1; i < order.length; i++) {
        expect(
          order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING,
          `${order[i - 1].textContent} before ${order[i].textContent}`,
        ).toBeTruthy();
      }
      // The section headings, in order, and only these.
      expect(
        within(region)
          .getAllByRole("heading", { level: 3 })
          .map((h) => h.textContent),
      ).toEqual(["Good to know", "Opening hours", "Facilities", "Is this right?"]);
    });

    it("is a region named by its heading", () => {
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      const region = screen.getByRole("region", { name: "High Street toilets" });
      expect(region).toHaveClass("toilet-panel");
    });

    it("names an unnamed toilet", () => {
      render(<ToiletDetailsPanel toilet={{ ...toilet, name: "  " }} onClose={noop} />);
      expect(screen.getByRole("heading", { level: 2, name: UNNAMED_TOILET })).toBeInTheDocument();
    });

    it("shows cost and access in fixed slots, and the limits only when true", () => {
      const { rerender } = render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      const essentials = () =>
        within(screen.getByRole("list", { name: "Essentials" }))
          .getAllByRole("listitem")
          .map((item) => [
            item.textContent,
            item.querySelector("use")?.getAttribute("href")?.replace("/sprites/solid.svg#", ""),
          ]);
      expect(essentials()).toEqual([
        ["Free", "sterling-sign"],
        ["Wheelchair accessible", "wheelchair-move"],
      ]);
      rerender(
        <ToiletDetailsPanel
          toilet={{
            ...toilet,
            noPayment: null,
            accessible: null,
            radar: true,
            urinalOnly: true,
          }}
          onClose={noop}
        />,
      );
      expect(essentials()).toEqual([
        ["Cost not known", "sterling-sign"],
        ["Accessibility not known", "wheelchair-move"],
        ["Needs a RADAR key", "key"],
        ["Urinals only, no cubicles", "toilet"],
      ]);
      // The limits are in the warning tone.
      const radar = screen.getByText("Needs a RADAR key");
      expect(radar).toHaveClass("badge--warning");
    });

    it.each([
      [{ noPayment: true }, "Free"],
      [{ noPayment: false, paymentDetails: null }, "Paid"],
      [{ noPayment: false, paymentDetails: " 20p " }, "Paid: 20p"],
    ] as const)("shows payment %j in words, once", (fields, text) => {
      renderExpanded({ toilet: { ...toilet, ...fields } });
      expect(screen.getByTestId("payment")).toHaveTextContent(new RegExp(`^${text}$`));
      // Not repeated in the details.
      expect(screen.getAllByText(text)).toHaveLength(1);
    });

    it("leaves the essentials out for a removed toilet", () => {
      render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
      expect(screen.queryByRole("list", { name: "Essentials" })).toBeNull();
      expect(screen.queryByTestId("payment")).toBeNull();
    });

    it("keeps the essentials out of the actions' row", () => {
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      const actions = screen.getByRole("link", { name: /directions/i }).parentElement;
      expect(actions).not.toContainElement(screen.getByRole("list", { name: "Essentials" }));
      expect(actions).not.toContainElement(screen.getByTestId("open-now"));
    });

    it("shows the area and the distance when known", () => {
      const { rerender } = render(
        <ToiletDetailsPanel
          toilet={toilet}
          onClose={noop}
          userLocation={{ lat: 51.5, lng: -0.145 }}
        />,
      );
      expect(screen.getByText("350 m away")).toBeInTheDocument();
      rerender(<ToiletDetailsPanel toilet={toilet} onClose={noop} userLocation={null} />);
      expect(screen.queryByText(/away$/)).not.toBeInTheDocument();
      rerender(
        <ToiletDetailsPanel
          toilet={{ ...toilet, area: [{ name: "Camden", type: "borough" }] }}
          onClose={noop}
          userLocation={null}
        />,
      );
      expect(screen.getByText("Camden")).toBeInTheDocument();
    });

    it.each([
      ["Tuesday 10:30, open", "2026-11-17T10:30:00Z", weekdays, "Open · closes 5pm", "open"],
      ["Sunday, closed", "2026-11-22T12:00:00Z", weekdays, "Closed · opens 9am tomorrow", "closed"],
      [
        "Tuesday 08:00, opens later",
        "2026-11-17T08:00:00Z",
        weekdays,
        "Closed · opens 9am",
        "closed",
      ],
      [
        "open 24 hours",
        "2026-11-17T03:00:00Z",
        Array.from({ length: 7 }, () => ["00:00", "00:00"]),
        "Open 24 hours",
        "open",
      ],
      [
        "overnight, after midnight",
        "2026-11-18T01:00:00Z",
        Array.from({ length: 7 }, () => ["18:00", "02:00"]),
        "Open · closes 2am",
        "open",
      ],
      ["hours unknown", "2026-11-17T10:30:00Z", null, "Hours not known", "unknown"],
    ] as const)("status badge: %s", (_label, now, openingTimes, text, tone) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(now));
      render(
        <ToiletDetailsPanel
          toilet={{ ...toilet, openingTimes: openingTimes as LooDetail["openingTimes"] }}
          onClose={noop}
        />,
      );
      const badge = screen.getByTestId("open-now");
      expect(badge).toHaveTextContent(text);
      expect(badge).toHaveAttribute("data-tone", tone);
      expect(badge.querySelector("use")?.getAttribute("href")).toBe("/sprites/solid.svg#clock");
    });

    it("updates open now every minute", () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-11-17T16:59:30Z"));
      render(<ToiletDetailsPanel toilet={{ ...toilet, openingTimes: weekdays }} onClose={noop} />);
      expect(screen.getByTestId("open-now")).toHaveTextContent("Open · closes 5pm");
      act(() => {
        vi.advanceTimersByTime(60_000);
      });
      expect(screen.getByTestId("open-now")).toHaveTextContent("Closed · opens 9am tomorrow");
    });

    it("gives no open / closed verdict outside UK time, and marks no day as today", () => {
      render(
        <ToiletDetailsPanel
          toilet={{ ...toilet, location: { lat: 48.86, lng: 2.35 }, openingTimes: weekdays }}
          onClose={noop}
        />,
      );
      const badge = screen.getByTestId("open-now");
      expect(badge).toHaveTextContent(/^Hours in local time$/);
      expect(badge).toHaveAttribute("data-tone", "unknown");
      // The week is said once, under Opening hours, not in the badge as well.
      expect(screen.getAllByText(/Mon–Fri/)).toHaveLength(1);
      expect(badge).not.toHaveTextContent(/Mon/);
      expect(screen.queryByText(/^Today/)).toBeNull();
    });

    describe("directions", () => {
      const stubPlatform = (userAgent: string, platform: string) => {
        vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
        vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
      };

      it("opens Apple Maps on an iPhone, in a new tab", () => {
        stubPlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "iPhone");
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        const link = screen.getByRole("link", { name: /directions/i });
        expect(link).toHaveAttribute("href", "https://maps.apple.com/?daddr=51.5,-0.14&dirflg=w");
        expect(link).toHaveAttribute("target", "_blank");
        expect(link).toHaveAttribute("rel", "noopener noreferrer");
      });

      it("opens Google Maps on Android", () => {
        stubPlatform("Mozilla/5.0 (Linux; Android 15; Pixel 7)", "Linux armv81");
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.getByRole("link", { name: /directions/i })).toHaveAttribute(
          "href",
          "https://www.google.com/maps/dir/?api=1&destination=51.5,-0.14&travelmode=walking",
        );
      });

      it("is left out for a toilet with no location", () => {
        render(<ToiletDetailsPanel toilet={{ ...toilet, location: null }} onClose={noop} />);
        expect(screen.queryByRole("link", { name: /directions/i })).not.toBeInTheDocument();
      });
    });
  });

  describe("expand, collapse and close", () => {
    it("Details collapses the open panel to the summary, and expands it again", async () => {
      const user = userEvent.setup();
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      await user.click(detailsToggle());
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      expect(screen.getByRole("region", { name: "High Street toilets" })).toHaveAttribute(
        "data-state",
        "peek",
      );
      // The details aren't rendered while collapsed.
      expect(queryVerify()).not.toBeInTheDocument();
      expect(screen.queryByRole("heading", { name: /opening hours/i })).not.toBeInTheDocument();
      await user.click(detailsToggle());
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      const detailsId = detailsToggle().getAttribute("aria-controls");
      expect(detailsId).toBeTruthy();
      expect(document.getElementById(detailsId ?? "")).toContainElement(verifyButton());
    });

    it("opens each toilet expanded, also after the last one was collapsed", async () => {
      const user = userEvent.setup();
      const other: LooDetail = { ...toilet, id: DUP, name: "Station toilets" };
      // LooMap keys the panel by toilet id, so switching toilets mounts a new one.
      const { rerender } = render(
        <ToiletDetailsPanel key={toilet.id} toilet={toilet} onClose={noop} />,
      );
      await user.click(detailsToggle());
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      rerender(<ToiletDetailsPanel key={other.id} toilet={other} onClose={noop} />);
      expect(screen.getByRole("heading", { level: 2, name: "Station toilets" })).toBeVisible();
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      expect(verifyButton()).toBeInTheDocument();
      // And back again (Back/Forward): expanded again too.
      rerender(<ToiletDetailsPanel key={toilet.id} toilet={toilet} onClose={noop} />);
      expect(screen.getByRole("heading", { level: 2, name: "High Street toilets" })).toBeVisible();
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
    });

    it.each(["card", "sheet"] as const)(
      "the X closes in one tap, even with the details open (%s)",
      async (kind) => {
        setViewport(kind);
        const user = userEvent.setup();
        const onClose = vi.fn();
        renderExpanded({ onClose });
        expect(screen.queryByRole("button", { name: "Close details" })).toBeNull();
        await user.click(screen.getByRole("button", { name: "Close" }));
        expect(onClose).toHaveBeenCalledTimes(1);
      },
    );

    it("Escape inside the panel collapses, then closes, and stays out of page handlers", () => {
      const onClose = vi.fn();
      const onWindowKey = vi.fn();
      window.addEventListener("keydown", onWindowKey);
      renderExpanded({ onClose });
      const heading = screen.getByRole("heading", { level: 2 });
      fireEvent.keyDown(heading, { key: "Escape" });
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(heading, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      window.removeEventListener("keydown", onWindowKey);
      expect(onWindowKey).not.toHaveBeenCalled();
    });

    it("ignores Escape outside the panel", () => {
      const onClose = vi.fn();
      renderExpanded({ onClose });
      fireEvent.keyDown(document.body, { key: "Escape" });
      expect(onClose).not.toHaveBeenCalled();
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
    });

    it("keeps focus on the Details toggle when collapsing from inside the details", () => {
      renderExpanded();
      const edit = screen.getByRole("link", { name: /suggest an edit/i });
      edit.focus();
      fireEvent.keyDown(edit, { key: "Escape" });
      expect(detailsToggle()).toHaveFocus();
    });
  });

  describe("focus", () => {
    it("moves focus to the heading on open", async () => {
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());
    });

    it("returns focus to the opener on close", async () => {
      const user = userEvent.setup();
      const opener = document.createElement("button");
      document.body.appendChild(opener);
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} returnFocusTo={opener} />);
      await user.click(screen.getByRole("button", { name: "Close" }));
      expect(opener).toHaveFocus();
      opener.remove();
    });

    it("falls back to the search input, also when closed from outside", async () => {
      const search = document.createElement("input");
      search.type = "search";
      document.body.appendChild(search);
      const { unmount } = render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toHaveFocus());
      unmount();
      expect(search).toHaveFocus();
      search.remove();
    });
  });

  describe("mobile bottom sheet", () => {
    beforeEach(() => setViewport("sheet"));

    it("renders as a non-modal sheet that opens expanded, its handle toggling the details", async () => {
      const user = userEvent.setup();
      const { container } = render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      const region = screen.getByRole("region", { name: "High Street toilets" });
      expect(region).toHaveClass("bottom-sheet", "toilet-panel");
      expect(region).toHaveAttribute("data-state", "expanded");
      expect(container.querySelector('[aria-modal="true"]')).toBeNull();
      const handle = screen.getByRole("button", { name: "Toilet details" });
      expect(handle).toHaveAttribute("aria-expanded", "true");
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      expect(verifyButton()).toBeInTheDocument();

      await user.click(handle);
      expect(region).toHaveAttribute("data-state", "peek");
      expect(handle).toHaveAttribute("aria-expanded", "false");
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");
      expect(queryVerify()).not.toBeInTheDocument();

      await user.click(handle);
      expect(region).toHaveAttribute("data-state", "expanded");
      expect(handle).toHaveAttribute("aria-expanded", "true");
      expect(verifyButton()).toBeInTheDocument();
    });

    it("collapses when the handle is dragged down, and closes on a second drag", () => {
      const onClose = vi.fn();
      renderExpanded({ onClose });
      const region = screen.getByRole("region", { name: "High Street toilets" });
      const handle = screen.getByRole("button", { name: "Toilet details" });
      const dragDown = () => {
        fireEvent.pointerDown(handle, { button: 0, pointerId: 1, clientY: 100 });
        fireEvent.pointerMove(handle, { pointerId: 1, clientY: 200 });
        fireEvent.pointerUp(handle, { pointerId: 1, clientY: 200 });
      };
      dragDown();
      expect(region).toHaveAttribute("data-state", "peek");
      expect(onClose).not.toHaveBeenCalled();
      dragDown();
      expect(onClose).toHaveBeenCalledTimes(1);
    });

    it("pins only a compact header, a direct child of the scrolling body, while expanded", () => {
      const { container } = renderExpanded({
        toilet: { ...toilet, openingTimes: weekdays, noPayment: false, paymentDetails: "20p" },
      });
      const region = screen.getByRole("region", { name: "High Street toilets" });
      expect(region).toHaveAttribute("data-state", "expanded");
      const body = container.querySelector(".bottom-sheet__body") as HTMLElement;
      const heading = screen.getByRole("heading", { level: 2 });
      const children = Array.from(body.children);
      const header = children.find((child) => child.contains(heading)) as HTMLElement;
      expect(header).toBeDefined();
      // The name, the open-now line, Details (to collapse) and Close stay pinned...
      expect(header).toContainElement(screen.getByTestId("open-now"));
      // The open-now line spans the header below the name and buttons, not squeezed beside them.
      expect(screen.getByTestId("open-now").parentElement?.parentElement).toBe(header);
      expect(header).toContainElement(detailsToggle());
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      expect(header).toContainElement(screen.getByRole("button", { name: "Close" }));
      // ...the key features, payment and Directions scroll, first, just below it...
      const extras = header.nextElementSibling as HTMLElement;
      const directions = screen.getByRole("link", { name: /directions/i });
      for (const el of [
        directions,
        screen.getByTestId("payment"),
        screen.getByRole("list", { name: "Essentials" }),
      ]) {
        expect(header).not.toContainElement(el);
        expect(extras).toContainElement(el);
      }
      // ...followed by the details.
      expect(extras.nextElementSibling).toContainElement(verifyButton());
      expect(children.indexOf(extras)).toBe(children.indexOf(header) + 1);
    });

    it("keeps the whole summary together at peek", async () => {
      const user = userEvent.setup();
      renderExpanded();
      await user.click(screen.getByRole("button", { name: "Toilet details" }));
      const heading = screen.getByRole("heading", { level: 2 });
      const summary = heading.closest(".bottom-sheet__body > *") as HTMLElement;
      expect(summary).toContainElement(screen.getByRole("link", { name: /directions/i }));
      expect(summary).toContainElement(screen.getByRole("list", { name: "Essentials" }));
      expect(summary).toContainElement(screen.getByTestId("payment"));
      expect(summary).toContainElement(detailsToggle());
      expect(visibleText(detailsToggle()).trim()).toBe("Details");
    });

    it("moves focus with the Details toggle between the pinned header and the summary", async () => {
      const user = userEvent.setup();
      renderExpanded();
      const heading = screen.getByRole("heading", { level: 2 });
      const sheet = () => screen.getByRole("region", { name: "High Street toilets" });
      await user.click(detailsToggle());
      expect(sheet()).toHaveAttribute("data-state", "peek");
      // Collapsed, the toggle is the summary's text button: focus followed it there.
      expect(detailsToggle()).toHaveFocus();
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "false");

      await user.click(detailsToggle());
      expect(sheet()).toHaveAttribute("data-state", "expanded");
      expect(detailsToggle()).toHaveFocus();
      expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
      expect(detailsToggle()).toHaveAttribute("aria-controls");
      expect(
        document.getElementById(detailsToggle().getAttribute("aria-controls") ?? ""),
      ).toContainElement(verifyButton());

      // Escape on the pinned toggle collapses, keeping focus on the toggle.
      fireEvent.keyDown(detailsToggle(), { key: "Escape" });
      expect(sheet()).toHaveAttribute("data-state", "peek");
      await waitFor(() => expect(detailsToggle()).toHaveFocus());
      // The heading is the same element throughout (it names the region).
      expect(screen.getByRole("heading", { level: 2 })).toBe(heading);
    });

    it("pads the scroller by the pinned summary's height while expanded, following its size", async () => {
      const observers: Array<{ callback: ResizeObserverCallback; targets: Element[] }> = [];
      vi.stubGlobal(
        "ResizeObserver",
        class {
          targets: Element[] = [];
          constructor(callback: ResizeObserverCallback) {
            observers.push({ callback, targets: this.targets });
          }
          observe(el: Element) {
            this.targets.push(el);
          }
          unobserve() {
            // Not used.
          }
          disconnect() {
            this.targets.length = 0;
          }
        },
      );
      let summaryHeight = 132;
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (
        this: HTMLElement,
      ) {
        return this.contains(screen.queryByRole("heading", { level: 2 })) &&
          !this.classList.contains("bottom-sheet") &&
          !this.classList.contains("bottom-sheet__body")
          ? summaryHeight
          : 0;
      });
      const user = userEvent.setup();
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
      const region = screen.getByRole("region", { name: "High Street toilets" });
      // It opens expanded: the summary is pinned from the start.
      expect(region).toHaveAttribute("data-state", "expanded");
      expect(region.style.getPropertyValue("--panel-summary-height")).toBe("132px");

      // A notice or a wrapped name makes it taller: the padding follows.
      summaryHeight = 180;
      const summary = observers
        .flatMap((o) => o.targets)
        .find((t) => t.contains(region.querySelector("h2")));
      expect(summary).toBeDefined();
      for (const o of observers) o.callback([], {} as ResizeObserver);
      expect(region.style.getPropertyValue("--panel-summary-height")).toBe("180px");

      // At peek the summary isn't pinned: nothing to pad.
      await user.click(detailsToggle());
      expect(region).toHaveAttribute("data-state", "peek");
      expect(region.style.getPropertyValue("--panel-summary-height")).toBe("");

      await user.click(detailsToggle());
      expect(region.style.getPropertyValue("--panel-summary-height")).toBe("180px");
    });

    it("Escape collapses expanded → peek → closes", () => {
      const onClose = vi.fn();
      renderExpanded({ onClose });
      const heading = screen.getByRole("heading", { level: 2 });
      fireEvent.keyDown(heading, { key: "Escape" });
      expect(screen.getByRole("region")).toHaveAttribute("data-state", "peek");
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.keyDown(heading, { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  describe("Phase 3 behaviour", () => {
    it("shows the removed state and hides directions and edit actions", () => {
      renderExpanded({ removed: true });
      const status = screen.getByText(new RegExp(REMOVED_MESSAGE)).closest('[role="status"]');
      expect(status).not.toBeNull();
      expect(status).toHaveClass("notice--warning");
      expect(screen.queryByRole("link", { name: /directions/i })).not.toBeInTheDocument();
      expect(editLinks()).toHaveLength(0);
      expect(screen.queryByRole("link", { name: /report a problem/i })).not.toBeInTheDocument();
      expect(queryVerify()).not.toBeInTheDocument();
      expect(screen.queryByTestId("open-now")).not.toBeInTheDocument();
      // Without the removed record there's nothing to restore from here.
      expect(screen.queryByRole("button", { name: /ask to restore/i })).not.toBeInTheDocument();
      // Still closable.
      expect(screen.getByRole("button", { name: /close/i })).toBeInTheDocument();
    });

    it("shows the map's offline notice in the summary, without a second live region", () => {
      render(<ToiletDetailsPanel toilet={toilet} onClose={noop} notice="You're offline" />);
      const notice = screen.getByText("You're offline").closest(".notice");
      expect(notice).toHaveClass("notice--warning");
      // The map's own copy is the live region; this one is hidden from screen readers.
      expect(notice?.closest('[aria-hidden="true"]')).not.toBeNull();
      expect(notice?.closest('[role="status"], [role="alert"]')).toBeNull();
    });

    it("links to suggest an edit and to report a problem", () => {
      renderExpanded();
      expect(screen.getByRole("link", { name: /suggest an edit/i })).toHaveAttribute(
        "href",
        `/loos/${ID}/edit`,
      );
      expect(screen.getByRole("link", { name: /report a problem/i })).toHaveAttribute(
        "href",
        `/loos/${ID}/remove`,
      );
    });

    describe("is this right?", () => {
      const freshnessBadge = () => screen.getByTestId("freshness");
      beforeEach(() => {
        vi.useFakeTimers({ toFake: ["Date"] });
        vi.setSystemTime(new Date("2026-12-02T12:00:00Z"));
      });

      it("falls back to the last update when never verified, with the exact date on hover", () => {
        renderExpanded();
        expect(visibleText(freshnessBadge())).toBe("Updated 1 month ago, on 1 November 2026");
        const time = freshnessBadge().querySelector("time");
        expect(time).toHaveAttribute("title", "1 November 2026");
        expect(time).toHaveAttribute("datetime", toilet.updatedAt);
        expect(freshnessBadge()).not.toHaveAttribute("data-stale");
      });

      it("says Checked when the verification is more recent than the last update", () => {
        renderExpanded({ toilet: { ...toilet, verifiedAt: "2026-11-30T10:00:00.000Z" } });
        expect(freshnessBadge()).toHaveTextContent(/^Checked 2 days ago/);
      });

      it("shows a later edit instead of an older verification", () => {
        renderExpanded({ toilet: { ...toilet, verifiedAt: "2025-10-05T10:00:00.000Z" } });
        expect(freshnessBadge()).toHaveTextContent(/^Updated 1 month ago/);
      });

      it("is in the warning tone after 12 months", () => {
        renderExpanded({ toilet: { ...toilet, updatedAt: "2024-10-01T10:00:00.000Z" } });
        expect(freshnessBadge()).toHaveTextContent(/^Updated 2 years ago/);
        expect(freshnessBadge()).toHaveClass("badge--warning");
        expect(freshnessBadge()).toHaveAttribute("data-stale");
      });
    });

    it("offers [Yes, it's still here] and [No, suggest an edit] as secondary buttons, so Directions is the one primary action", () => {
      const { container } = renderExpanded();
      const yes = verifyButton();
      const edit = screen.getByRole("link", { name: SUGGEST_EDIT_LABEL });
      expect(visibleText(yes)).toBe(VERIFY_LABEL);
      expect(yes).toHaveClass("button", "button--secondary");
      expect(edit).toHaveClass("button", "button--secondary");
      expect(edit.parentElement).toBe(yes.parentElement);
      const primary = Array.from(container.querySelectorAll(".button")).filter(
        (el) => !el.matches(".button--secondary, .button--tertiary"),
      );
      expect(primary.map((el) => visibleText(el).trim())).toEqual(["Directions"]);
    });

    it("offers Report a problem as a link-style button below", () => {
      renderExpanded();
      const report = screen.getByRole("link", { name: "Report a problem" });
      expect(report).toHaveClass("button", "button--tertiary");
      expect(
        verifyButton().compareDocumentPosition(report) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it("has no second, tiny edit link under the hours", () => {
      renderExpanded({ toilet: { ...toilet, openingTimes: weekdays } });
      expect(screen.getByText("Hours may vary on bank holidays.").querySelector("a")).toBeNull();
      expect(screen.queryByRole("link", { name: "Edit this toilet" })).toBeNull();
      expect(screen.getAllByRole("link", { name: /edit/i })).toHaveLength(1);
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

    describe("Yes, it's still here", () => {
      it("verifies the toilet, says thanks and updates the date", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();

        await user.click(screen.getByRole("button", { name: "Yes, it's still here" }));

        const thanks = await screen.findByText(VERIFIED_MESSAGE);
        expect(thanks.closest('[role="status"]')).not.toBeNull();
        // The shared success Notice, not bespoke green text.
        expect(thanks.closest(".notice")).toHaveClass("notice--success", "notice--compact");
        expectCheckedOn("17 November 2026");
        expect(
          screen.queryByRole("button", { name: "Yes, it's still here" }),
        ).not.toBeInTheDocument();
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe(`/api/loos/${ID}/verify`);
        expect(init.method).toBe("POST");
      });

      it("keeps the verification across collapsing and expanding", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(
          jsonResponse(200, { id: ID, verifiedAt: "2026-11-17T09:30:00.000Z" }),
        );
        renderExpanded();
        await user.click(screen.getByRole("button", { name: "Yes, it's still here" }));
        await screen.findByText(VERIFIED_MESSAGE);
        await user.click(detailsToggle());
        await user.click(detailsToggle());
        expectCheckedOn("17 November 2026");
      });

      it("explains a rate limit and keeps the button", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(429, { message: "Too many requests" }));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: "Yes, it's still here" }));
        expect(await screen.findByText(/a lot in a short time/)).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Yes, it's still here" })).toBeEnabled();
      });

      it("says when the toilet has been removed meanwhile", async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(409, { error: "removed" }));
        renderExpanded();
        await user.click(screen.getByRole("button", { name: "Yes, it's still here" }));
        expect(await screen.findByText(`${REMOVED_MESSAGE}.`)).toBeInTheDocument();
      });
    });

    describe("removed toilets", () => {
      /** The removed notice's labelled facts, as [label, value] pairs. */
      const removalFacts = () =>
        Array.from(document.querySelectorAll(".notice .key-value-list__item")).map((item) => [
          item.querySelector("dt")?.textContent,
          item.querySelector("dd")?.textContent,
        ]);

      it("labels the removal category and the reason", () => {
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        const notice = screen.getByText(`${REMOVED_MESSAGE}.`).closest(".notice");
        expect(notice?.querySelector(".notice__label")).toHaveTextContent("Removed");
        expect(removalFacts()).toEqual([
          ["Why:", "Permanently closed or demolished"],
          ["Details:", "Demolished in October"],
        ]);
      });

      it("doesn't repeat a reason that only restates the category", () => {
        // The server's default sentence when a report had no details.
        render(
          <ToiletDetailsPanel
            toilet={{
              ...removedToilet,
              removalCategory: "not_public",
              removalReason: "Reported as not open to the public.",
            }}
            onClose={noop}
          />,
        );
        expect(removalFacts()).toEqual([["Why:", "Not open to the public"]]);
      });

      it("shows an inactive toilet as removed in the summary, with a restore action", () => {
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
        const notice = screen.getByText("Permanently closed or demolished");
        expect(notice.closest('[role="status"]')).not.toBeNull();
        expect(screen.queryByRole("link", { name: /directions/i })).not.toBeInTheDocument();
        expect(editLinks()).toHaveLength(0);
        expect(
          screen.queryByRole("button", { name: "Yes, it's still here" }),
        ).not.toBeInTheDocument();
        expect(
          screen.getByRole("button", { name: /it's still here — ask to restore/i }),
        ).toBeVisible();
      });

      it("has no edit links in its details either", () => {
        renderExpanded({ toilet: removedToilet });
        expect(editLinks()).toHaveLength(0);
        expect(queryVerify()).not.toBeInTheDocument();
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

      it("uses the cached removed record when the map reports the toilet gone", () => {
        primeLooDetail(removedToilet);
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} removed />);
        expect(screen.getByText("Demolished in October")).toBeInTheDocument();
        expect(restoreButton()).toBeInTheDocument();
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
        expect(screen.queryByText(`${REMOVED_MESSAGE}.`)).not.toBeInTheDocument();
        expect(screen.getByRole("link", { name: /directions/i })).toBeInTheDocument();
        expect(screen.getByRole("button", { name: "Yes, it's still here" })).toBeInTheDocument();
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
        expect(screen.getByText(`${REMOVED_MESSAGE}.`)).toBeInTheDocument();
        expect(screen.queryByRole("button", { name: /ask to restore/i })).not.toBeInTheDocument();
      });

      it("says a moderator will review when a restore expected to apply is queued", async () => {
        // A user blocked in Auth0 looks signed in to the client; the API queues their restore.
        const user = userEvent.setup();
        fetchMock.mockResolvedValue(jsonResponse(202, { queued: true, id: "pending-blocked" }));
        render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} canWriteDirectly />);

        await openPrompt(user);
        await user.click(screen.getByRole("button", { name: "Restore it" }));

        expect(await screen.findByText(RESTORE_QUEUED_MESSAGE)).toBeInTheDocument();
        expect(screen.getByText(`${REMOVED_MESSAGE}.`)).toBeInTheDocument();
        // No second restore button, under either label.
        expect(
          screen.queryByRole("button", { name: /^It's still here — (ask to restore|restore it)$/ }),
        ).not.toBeInTheDocument();
      });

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
        expect(detailsToggle()).toHaveAttribute("aria-expanded", "true");
        expect(location.search).toBe("");
      });
    });

    describe("pending suggestion", () => {
      it("shows the awaiting-review notice for a recent suggestion", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${ID}`,
          JSON.stringify({ kind: "edit", pendingId: "p1", at: new Date().toISOString() }),
        );
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.getByText(PENDING_MESSAGE).closest('[role="status"]')).not.toBeNull();
      });

      it("ignores a suggestion older than 30 days", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${ID}`,
          JSON.stringify({
            kind: "edit",
            pendingId: "p1",
            at: new Date(Date.now() - PENDING_TTL_MS - 1000).toISOString(),
          }),
        );
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
      });

      it("ignores suggestions for other toilets", () => {
        localStorage.setItem(
          `${PENDING_KEY_PREFIX}${DUP}`,
          JSON.stringify({ kind: "edit", pendingId: "p1", at: new Date().toISOString() }),
        );
        render(<ToiletDetailsPanel toilet={toilet} onClose={noop} />);
        expect(screen.queryByText(PENDING_MESSAGE)).not.toBeInTheDocument();
      });
    });
  });

  describe("details", () => {
    const hoursSection = () =>
      screen.getByRole("heading", { name: "Opening hours" }).closest("section") as HTMLElement;

    it("shows today first, then the grouped week, and the full table on request (London)", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // Tuesday 17 Nov 2026, 10:30 in London (GMT).
      vi.setSystemTime(new Date("2026-11-17T10:30:00Z"));
      const user = userEvent.setup();
      const { container } = renderExpanded({ toilet: { ...toilet, openingTimes: weekdays } });
      const hours = hoursSection();
      expect(within(hours).getByText("Today").parentElement).toHaveTextContent("Today 9am–5pm");
      const groups = Array.from(hours.querySelectorAll("li")).map((li) => visibleText(li));
      expect(groups).toEqual(["Mon–Fri9am–5pm", "Sat10am–4pm", "SunClosed"]);
      // Closed days look different (and say so).
      expect(hours.querySelectorAll("li")[2]).toHaveAttribute("data-closed");
      expect(screen.queryByRole("table")).toBeNull();

      await user.click(within(hours).getByRole("button", { name: "Show every day" }));
      const table = screen.getByRole("table");
      expect(within(table).getAllByRole("row")).toHaveLength(7);
      // Screen readers get which one is today.
      expect(within(table).getByRole("rowheader", { name: "Tuesday (today)" })).toBeInTheDocument();
      expect(container.querySelectorAll('tr[aria-current="date"]')).toHaveLength(1);
    });

    it("uses the London day near midnight UTC in summer", () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      // 23:30 UTC on Monday 6 July 2026 is 00:30 on Tuesday in London (BST).
      vi.setSystemTime(new Date("2026-07-06T23:30:00Z"));
      renderExpanded({
        toilet: {
          ...toilet,
          openingTimes: [
            ...weekdays.slice(0, 1),
            ["10:00", "12:00"],
            ...weekdays.slice(2),
          ] as LooDetail["openingTimes"],
        },
      });
      expect(within(hoursSection()).getByText("Today").parentElement).toHaveTextContent(
        "Today 10am–midday",
      );
    });

    it.each([
      ["24 hours", Array.from({ length: 7 }, () => ["00:00", "00:00"]), "Open 24 hours, every day"],
      ["the same hours", Array.from({ length: 7 }, () => ["09:00", "17:00"]), "Every day 9am–5pm"],
      ["closed", Array.from({ length: 7 }, () => []), "Closed every day"],
    ])("says a uniform week (%s) in one sentence, without the table", (_l, openingTimes, text) => {
      renderExpanded({
        toilet: { ...toilet, openingTimes: openingTimes as LooDetail["openingTimes"] },
      });
      expect(within(hoursSection()).getByText(text)).toBeInTheDocument();
      expect(screen.queryByRole("table")).toBeNull();
      expect(within(hoursSection()).queryByRole("button")).toBeNull();
    });

    it("says when the hours aren't known, and asks for them", () => {
      renderExpanded();
      expect(within(hoursSection()).getByText(/^Hours not known\./)).toBeInTheDocument();
      expect(within(hoursSection()).getByRole("link", { name: "Add them" })).toHaveAttribute(
        "href",
        `/loos/${ID}/edit`,
      );
      expect(screen.queryByText("Hours may vary on bank holidays.")).toBeNull();
      expect(screen.getByTestId("open-now")).toHaveTextContent("Hours not known");
    });

    const facilitiesSection = () => {
      const section = screen.getByRole("heading", { name: "Facilities" }).closest("section");
      if (!section) throw new Error("no facilities section");
      return section as HTMLElement;
    };
    const facilityRows = () =>
      Array.from(facilitiesSection().querySelectorAll("dt")).map(
        (dt) => `${visibleText(dt)}: ${visibleText(dt.nextElementSibling)}`,
      );

    it("lists every facility in a fixed order as Yes, No or Not known, without repeating the essentials", () => {
      renderExpanded({ toilet: { ...toilet, attended: true, urinalOnly: false } });
      expect(facilityRows()).toEqual([
        "Needs a RADAR key: Not known",
        "Urinals only: No",
        "All-gender: Not known",
        "Women's toilets: Yes",
        "Men's toilets: Yes",
        "Children's toilets: Not known",
        "Baby changing: No",
        "Staffed: Yes",
        "Automatic: Not known",
      ]);
      // Cost and access are essentials: not repeated here.
      expect(within(facilitiesSection()).queryByText(/accessible|free|paid/i)).toBeNull();
    });

    it("draws no as a neutral cross and not known as a grey ?, never red", () => {
      renderExpanded();
      const row = (label: string) =>
        within(facilitiesSection()).getByText(label).closest("[data-answer]") as HTMLElement;
      const baby = row("Baby changing");
      expect(baby).toHaveAttribute("data-answer", "no");
      expect(baby.querySelector("dd use")?.getAttribute("href")).toBe("/sprites/solid.svg#xmark");
      expect(within(baby).getByText("No")).toHaveClass("visually-hidden");
      const children = row("Children's toilets");
      expect(children).toHaveAttribute("data-answer", "unknown");
      expect(within(children).getByText("Not known")).not.toHaveClass("visually-hidden");
    });

    it("leaves a limit out of the facilities when the essentials already say it", () => {
      renderExpanded({ toilet: { ...toilet, radar: true } });
      expect(within(facilitiesSection()).queryByText("Needs a RADAR key")).toBeNull();
      expect(screen.getAllByText("Needs a RADAR key")).toHaveLength(1);
    });

    it("asks for what isn't known, and hides facilities and hours for a removed toilet", () => {
      const { unmount } = renderExpanded();
      expect(
        within(facilitiesSection()).getByRole("link", { name: "Add what you know" }),
      ).toHaveAttribute("href", `/loos/${ID}/edit`);
      unmount();
      renderExpanded({ toilet: removedToilet });
      expect(screen.queryByRole("heading", { name: "Facilities" })).toBeNull();
      expect(screen.queryByRole("heading", { name: /opening hours/i })).toBeNull();
      expect(screen.queryByRole("link", { name: /add/i })).toBeNull();
    });

    it("shows notes as a callout, with their line breaks", () => {
      renderExpanded({
        toilet: { ...toilet, notes: "  Key from the café\nClosed on match days " },
      });
      const notes = screen.getByText(/Key from the café/);
      expect(notes.tagName).toBe("P");
      expect(notes.textContent).toBe("Key from the café\nClosed on match days");
      expect(screen.getByRole("heading", { name: "Good to know" })).toBeInTheDocument();
      // Short notes aren't cut.
      expect(notes).not.toHaveAttribute("data-clamped");
      expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
    });

    it("cuts long notes to three lines, with Show more", async () => {
      const user = userEvent.setup();
      const long = Array.from({ length: 5 }, (_, i) => `Line ${i + 1}`).join("\n");
      renderExpanded({ toilet: { ...toilet, notes: long } });
      const notes = screen.getByText(/Line 5/);
      expect(notes).toHaveAttribute("data-clamped");
      const more = screen.getByRole("button", { name: "Show more" });
      expect(more).toHaveAttribute("aria-expanded", "false");
      expect(more).toHaveAttribute("aria-controls", notes.id);
      await user.click(more);
      expect(notes).not.toHaveAttribute("data-clamped");
      expect(screen.getByRole("button", { name: "Show less" })).toHaveAttribute(
        "aria-expanded",
        "true",
      );
    });

    it("leaves out empty notes", () => {
      renderExpanded({ toilet: { ...toilet, notes: "   " } });
      expect(screen.queryByRole("heading", { name: "Good to know" })).not.toBeInTheDocument();
    });
  });

  describe("share", () => {
    it("opens the share sheet with the toilet's page where there is one", async () => {
      const share = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, share, clipboard: undefined });
      renderExpanded();
      fireEvent.click(screen.getByRole("button", { name: /share/i }));
      await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
      expect(share).toHaveBeenCalledWith({
        title: "High Street toilets",
        url: `${window.location.origin}/loos/${ID}`,
      });
    });

    it("copies the link where there is no share sheet", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { ...navigator, share: undefined, clipboard: { writeText } });
      renderExpanded();
      fireEvent.click(screen.getByRole("button", { name: /share/i }));
      await waitFor(() =>
        expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/loos/${ID}`),
      );
    });

    it("isn't offered for a removed toilet", () => {
      render(<ToiletDetailsPanel toilet={removedToilet} onClose={noop} />);
      expect(screen.queryByRole("button", { name: /share/i })).toBeNull();
    });
  });
});
