import { act, render, screen, waitFor, within } from "@testing-library/preact";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_EXPLORER_QUERY,
  type ExplorerFetch,
  type ExplorerLoo,
  type ExplorerQuery,
  type ExplorerResults,
} from "../../api/explorer";
import { jsonResponse, stubFetch } from "../../test/stubs.testutil";
import { nextTask } from "../../test/timers.testutil";
import ExplorerSearch, {
  ERROR_MESSAGE,
  RATE_LIMITED_MESSAGE,
  SEARCH_DEBOUNCE_MS,
} from "./ExplorerSearch";

const loo = (n: number, change: Partial<ExplorerLoo> = {}): ExplorerLoo => ({
  id: n.toString(16).padStart(24, "0"),
  name: `Toilet ${n}`,
  areaName: "Leeds",
  active: true,
  accessible: n % 2 === 0,
  noPayment: true,
  babyChange: false,
  radar: false,
  allGender: false,
  updatedAt: "2026-11-30T10:00:00.000Z",
  verifiedAt: null,
  ...change,
});

/** The API's body for a page of results. */
const apiBody = (loos: ExplorerLoo[], total: number, page = 1) => ({
  data: loos.map((entry) => ({
    ...entry,
    area: entry.areaName ? [{ name: entry.areaName, type: "district" }] : [],
    removalReason: "private",
  })),
  count: loos.length,
  total,
  page,
  pageSize: 25,
  hasMore: false,
});

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = stubFetch(async () => jsonResponse(200, apiBody([loo(99)], 1)));
  window.history.replaceState(null, "", "/explorer");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const firstPage: ExplorerFetch<ExplorerResults> = {
  kind: "ok",
  data: { loos: Array.from({ length: 25 }, (_, n) => loo(n + 1)), total: 51, page: 1 },
};

const setup = (
  props: {
    initialQuery?: ExplorerQuery;
    initialResults?: ExplorerFetch<ExplorerResults> | null;
    areaNames?: string[];
  } = {},
) => {
  // On fake timers, typing moves them on.
  const user = userEvent.setup(vi.isFakeTimers() ? { advanceTimers: vi.advanceTimersByTime } : {});
  render(
    <ExplorerSearch
      initialQuery={props.initialQuery ?? DEFAULT_EXPLORER_QUERY}
      initialResults={props.initialResults === undefined ? firstPage : props.initialResults}
      areaNames={props.areaNames ?? ["Bath", "Leeds"]}
    />,
  );
  return user;
};

/** The search API URLs requested, as their parameters. */
const requested = () =>
  fetchMock.mock.calls.map(([url]) =>
    Object.fromEntries(new URL(String(url), "https://x.test").searchParams),
  );

describe("ExplorerSearch — first render", () => {
  it("shows the page's list without asking the API again", () => {
    setup();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "51 toilets, page 1 of 3" })).toBeInTheDocument();
    const table = screen.getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(26);
    expect(within(table).getByRole("link", { name: "Toilet 1" })).toHaveAttribute(
      "href",
      `/loos/${loo(1).id}`,
    );
    // Features are icons with text for screen readers.
    const row = within(table)
      .getByRole("rowheader", { name: /^Toilet 2 / })
      .closest("tr");
    expect(row).toHaveTextContent("Accessible");
    expect(row).toHaveTextContent("Free");
    expect(row).toHaveTextContent("30 Nov 2026");
  });

  it("is a plain GET form, so it works without JavaScript", () => {
    setup();
    const form = screen.getByRole("form", { name: "Filter toilets" });
    expect(form).toHaveAttribute("method", "get");
    expect(form).toHaveAttribute("action", "/explorer#toilets");
    expect(screen.getByRole("searchbox", { name: "Search by name or notes" })).toHaveAttribute(
      "name",
      "q",
    );
    expect(screen.getByRole("combobox", { name: "Area" })).toHaveAttribute("name", "area");
    expect(screen.getByRole("checkbox", { name: "RADAR key" })).toHaveAttribute("name", "feature");
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute(
      "href",
      "/explorer?page=2#toilets",
    );
  });

  it("marks removed toilets", () => {
    setup({
      initialResults: {
        kind: "ok",
        data: { loos: [loo(1, { active: false })], total: 1, page: 1 },
      },
    });
    expect(screen.getByRole("rowheader", { name: /Toilet 1/ })).toHaveTextContent("Removed");
  });

  it("loads the list when the page couldn't", async () => {
    setup({ initialResults: { kind: "error" } });
    expect(await screen.findByRole("link", { name: "Toilet 99" })).toBeInTheDocument();
    expect(requested()).toEqual([{ active: "true", sort: "updated-desc", limit: "25", page: "1" }]);
  });

  it("waits for Try again after the page was rate limited", async () => {
    const user = setup({ initialResults: { kind: "rateLimited" } });
    expect(screen.getByText(RATE_LIMITED_MESSAGE)).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Toilet 99" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("after a rate-limited first render, still searches when a filter changes", async () => {
    const user = setup({ initialResults: { kind: "rateLimited" } });
    await user.click(screen.getByRole("checkbox", { name: "RADAR key" }));
    expect(await screen.findByRole("link", { name: "Toilet 99" })).toBeInTheDocument();
    expect(screen.queryByText(RATE_LIMITED_MESSAGE)).not.toBeInTheDocument();
    expect(requested()).toEqual([
      { active: "true", radar: "true", sort: "updated-desc", limit: "25", page: "1" },
    ]);
  });

  it("shows a key to the feature icons", () => {
    setup();
    const key = screen.getByRole("list", { name: "Feature icons" });
    expect(
      within(key)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Accessible", "Free", "Baby changing", "RADAR key", "Gender neutral"]);
  });

  it("keeps crawlers off the page links", () => {
    setup();
    expect(screen.getByRole("link", { name: "Next" })).toHaveAttribute("rel", "next nofollow");
  });
});

describe("ExplorerSearch — filters", () => {
  it("orders by verified longest ago, under the old URL value", async () => {
    const user = setup();
    await user.selectOptions(screen.getByRole("combobox", { name: "Order" }), "checked-oldest");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(requested()[0]?.sort).toBe("verified-asc");
    expect(window.location.search).toBe("?sort=checked-oldest");
    expect(screen.getByRole("option", { name: "Verified longest ago" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Recently verified" })).toBeInTheDocument();
    expect(screen.queryByRole("option", { name: /checked/i })).not.toBeInTheDocument();
  });

  it("filters by a feature, in place, and records it in the address bar", async () => {
    const user = setup();
    await user.click(screen.getByRole("checkbox", { name: "Baby changing" }));
    expect(await screen.findByRole("link", { name: "Toilet 99" })).toBeInTheDocument();
    expect(requested()).toEqual([
      { active: "true", babyChange: "true", sort: "updated-desc", limit: "25", page: "1" },
    ]);
    expect(`${window.location.pathname}${window.location.search}`).toBe(
      "/explorer?feature=baby-change",
    );
    expect(screen.getByRole("checkbox", { name: "Baby changing" })).toBeChecked();
    expect(screen.getByRole("heading", { name: "1 toilet" })).toBeInTheDocument();
  });

  it("filters by area, status and order", async () => {
    const user = setup();
    await user.selectOptions(screen.getByRole("combobox", { name: "Area" }), "Bath");
    await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "removed");
    await user.selectOptions(screen.getByRole("combobox", { name: "Order" }), "name");
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(requested()[2]).toEqual({
      area: "Bath",
      active: "false",
      sort: "name-asc",
      limit: "25",
      page: "1",
    });
    expect(window.location.search).toBe("?area=Bath&status=removed&sort=name");
  });

  it("waits for a pause in typing before searching", async () => {
    vi.useFakeTimers();
    const user = setup();
    await user.type(screen.getByRole("searchbox", { name: "Search by name or notes" }), "station");
    const advance = (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });
    await advance(SEARCH_DEBOUNCE_MS - 1);
    expect(fetchMock).not.toHaveBeenCalled();
    await advance(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(requested()[0]?.search).toBe("station");
    expect(window.location.search).toBe("?q=station");
  });

  it("searches straight away on Enter", async () => {
    const user = setup();
    await user.type(
      screen.getByRole("searchbox", { name: "Search by name or notes" }),
      "park{Enter}",
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(requested()[0]?.search).toBe("park");
  });

  it("clears every filter but the order", async () => {
    const user = setup({
      initialQuery: { ...DEFAULT_EXPLORER_QUERY, q: "x", features: ["radar"], sort: "name" },
    });
    await user.click(screen.getByRole("link", { name: "Clear filters" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(window.location.search).toBe("?sort=name");
    expect(screen.getByRole("searchbox", { name: "Search by name or notes" })).toHaveValue("");
  });

  it("offers an area from the URL even when the list of areas didn't load", () => {
    setup({ initialQuery: { ...DEFAULT_EXPLORER_QUERY, area: "Rutland" }, areaNames: [] });
    expect(screen.getByRole("combobox", { name: "Area" })).toHaveValue("Rutland");
  });

  it("says when nothing matches", () => {
    setup({ initialResults: { kind: "ok", data: { loos: [], total: 0, page: 1 } } });
    expect(screen.getByRole("heading", { name: "No toilets match." })).toBeInTheDocument();
    expect(screen.getByText(/Removed toilets are left out/)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });
});

describe("ExplorerSearch — pages and history", () => {
  it("pages in place and comes back from memory", async () => {
    fetchMock.mockImplementation(async () => jsonResponse(200, apiBody([loo(26), loo(27)], 51, 2)));
    const user = setup();
    await user.click(screen.getByRole("link", { name: "Next" }));
    expect(await screen.findByRole("link", { name: "Toilet 26" })).toBeInTheDocument();
    expect(requested()[0]?.page).toBe("2");
    expect(window.location.search).toBe("?page=2");
    expect(screen.getByRole("heading", { name: "51 toilets, page 2 of 3" })).toHaveFocus();

    // Back: the first page is already known.
    window.history.replaceState(null, "", "/explorer");
    window.dispatchEvent(new PopStateEvent("popstate"));
    expect(await screen.findByRole("link", { name: "Toilet 1" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("shows an error, keeps the last list, and retries", async () => {
    fetchMock.mockImplementationOnce(async () => jsonResponse(503, {}));
    const user = setup();
    await user.click(screen.getByRole("checkbox", { name: "Accessible" }));
    expect(await screen.findByText(ERROR_MESSAGE)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Toilet 1" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("link", { name: "Toilet 99" })).toBeInTheDocument();
    expect(screen.queryByText(ERROR_MESSAGE)).not.toBeInTheDocument();
  });

  it("shows only the newest answer when requests overlap", async () => {
    let releaseSlow: (response: Response) => void = () => undefined;
    fetchMock
      .mockImplementationOnce(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((resolve, reject) => {
            releaseSlow = resolve;
            init.signal?.addEventListener("abort", () =>
              reject(new DOMException("Aborted", "AbortError")),
            );
          }),
      )
      .mockImplementationOnce(async () => jsonResponse(200, apiBody([loo(42)], 1)));
    const user = setup();
    await user.click(screen.getByRole("checkbox", { name: "Accessible" }));
    await user.click(screen.getByRole("checkbox", { name: "Free" }));
    expect(await screen.findByRole("link", { name: "Toilet 42" })).toBeInTheDocument();
    // The first request was cancelled; its late answer changes nothing.
    expect((fetchMock.mock.calls[0]?.[1] as RequestInit | undefined)?.signal?.aborted).toBe(true);
    await act(async () => {
      releaseSlow(jsonResponse(200, apiBody([loo(7)], 1)));
      await nextTask();
    });
    expect(screen.queryByRole("link", { name: "Toilet 7" })).not.toBeInTheDocument();
  });
});
