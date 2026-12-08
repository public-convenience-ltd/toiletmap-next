/**
 * The Slack messages (src/services/moderation-alert.ts): their text, what the
 * sender logs, and the throttle the alerts share. The queue alert's throttle
 * is covered in report-restore.test.ts.
 */
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __moderationAlertTestUtils,
  adminOriginFromEnv,
  type DailySummary,
  dailySummaryText,
  exportAlertText,
  feedbackAlertText,
  MODERATION_ALERT_INTERVAL_MS,
  moderationAlertText,
  scheduleDailyCapAlert,
  scheduleFeedbackNotification,
  scheduleModerationAlert,
  sendDailySummary,
  sendSlackText,
  waitPhrase,
} from "../../src/services/moderation-alert";
import type { AppContext, AppVariables, Env } from "../../src/types";

const ORIGIN = "https://api.example";
const WEBHOOK = "https://hooks.example/abc";
const LOO_ID = "0123456789abcdef01234567";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

type FetchMock = ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

const okFetch = (): FetchMock => vi.fn(async () => new Response("ok"));

const posted = (fetchImpl: FetchMock): string[] =>
  fetchImpl.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text);

/** Every console line written from now on, as text. */
const captureLogs = (): string[] => {
  const lines: string[] = [];
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      lines.push(
        args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" "),
      );
    });
  }
  return lines;
};

/** Runs `schedule` inside a request to https://api.example and waits for its background work. */
const inRequest = async (
  schedule: (c: AppContext) => void,
  services: Partial<AppVariables> = {},
  env: Partial<Env> = { MODERATION_SLACK_WEBHOOK: WEBHOOK },
) => {
  const tasks: Promise<unknown>[] = [];
  const app = new Hono<{ Variables: AppVariables; Bindings: Env }>();
  app.get("/", (c) => {
    for (const [name, service] of Object.entries(services)) {
      c.set(name as keyof AppVariables, service as never);
    }
    schedule(c);
    return c.text("ok");
  });
  const response = await app.request(
    `${ORIGIN}/`,
    {},
    env as Env,
    {
      waitUntil: (task: Promise<unknown>) => tasks.push(task),
      passThroughOnException: () => undefined,
      props: undefined,
    } as unknown as ExecutionContext,
  );
  expect(response.status).toBe(200);
  await Promise.all(tasks);
  return tasks;
};

beforeEach(() => __moderationAlertTestUtils.reset());
afterEach(() => vi.restoreAllMocks());

describe("waitPhrase", () => {
  it.each([
    [0, "less than an hour"],
    [HOUR - 1, "less than an hour"],
    [HOUR, "1 hour"],
    [2 * HOUR - 1, "1 hour"],
    [2 * HOUR, "2 hours"],
    [DAY - 1, "23 hours"],
    [DAY, "1 day"],
    [2 * DAY - 1, "1 day"],
    [2 * DAY, "2 days"],
    [14 * DAY + 5 * HOUR, "14 days"],
  ])("%d seconds is %s", (seconds, phrase) => {
    expect(waitPhrase(seconds)).toBe(phrase);
  });

  it("treats a negative age (a clock that disagrees) as no wait", () => {
    expect(waitPhrase(-30)).toBe("less than an hour");
  });
});

describe("queue alert text", () => {
  it("says how long the oldest change has waited", () => {
    expect(moderationAlertText({ count: 3, oldestAgeSeconds: 2 * DAY }, ORIGIN)).toBe(
      `*3 changes are waiting for review.* The oldest has waited 2 days. <${ORIGIN}/admin/pending|Review them>`,
    );
    expect(moderationAlertText({ count: 1, oldestAgeSeconds: 5 * HOUR }, ORIGIN)).toBe(
      `*1 change is waiting for review.* It has waited 5 hours. <${ORIGIN}/admin/pending|Review it>`,
    );
  });

  it("leaves the wait out when it is not known", () => {
    expect(moderationAlertText({ count: 2, oldestAgeSeconds: null }, ORIGIN)).toBe(
      `*2 changes are waiting for review.* <${ORIGIN}/admin/pending|Review them>`,
    );
  });
});

describe("feedback alert text", () => {
  it("is a count and a link to the inbox", () => {
    expect(feedbackAlertText(1, ORIGIN)).toBe(
      `*1 feedback message in the last 24 hours.* <${ORIGIN}/admin/feedback|Read it>`,
    );
    expect(feedbackAlertText(2, ORIGIN)).toBe(
      `*2 feedback messages in the last 24 hours.* <${ORIGIN}/admin/feedback|Read them>`,
    );
  });
});

describe("adminOriginFromEnv", () => {
  it.each([
    // The production and development values in wrangler.jsonc.
    [
      "https://toiletmap-server.gbtoiletmap.workers.dev/admin/callback",
      "https://toiletmap-server.gbtoiletmap.workers.dev",
    ],
    ["http://localhost:8787/admin/callback", "http://localhost:8787"],
  ])("takes the origin of %s", (redirectUri, origin) => {
    expect(adminOriginFromEnv({ AUTH0_REDIRECT_URI: redirectUri })).toBe(origin);
  });

  it.each([
    // The preview value in wrangler.jsonc.
    "https://*-toiletmap-server.gbtoiletmap.workers.dev/admin/callback",
    "https://user:password@api.example/admin/callback",
    "ftp://api.example/admin/callback",
    "javascript:alert(1)",
    "api.example/admin/callback",
    "",
  ])("has no origin for %j", (redirectUri) => {
    expect(adminOriginFromEnv({ AUTH0_REDIRECT_URI: redirectUri })).toBeNull();
  });

  it("has no origin when the variable is missing", () => {
    expect(adminOriginFromEnv({} as Env)).toBeNull();
  });
});

describe("export alert text", () => {
  it("says the run failed or was refused, and links to the dataset panel", () => {
    expect(exportAlertText("failed", ORIGIN)).toBe(
      `*The daily dataset export failed.* The previous files are still published. <${ORIGIN}/admin/loos|Check the dataset panel>`,
    );
    expect(exportAlertText("refused", ORIGIN)).toBe(
      `*The daily dataset export was refused.* Its row count looked wrong, so the previous files are still published. <${ORIGIN}/admin/loos|Check the dataset panel>`,
    );
  });

  it("has no link when the admin's origin is not known", () => {
    expect(exportAlertText("failed", null)).toBe(
      "*The daily dataset export failed.* The previous files are still published.",
    );
    expect(exportAlertText("refused", null)).toBe(
      "*The daily dataset export was refused.* Its row count looked wrong, so the previous files are still published.",
    );
  });
});

const NO_ACTIVITY: DailySummary["activity"] = {
  added: 0,
  edits: 0,
  removals: 0,
  restores: 0,
  confirmations: 0,
  approved: 0,
  rejected: 0,
  feedback: 0,
};
const EMPTY_QUEUE: DailySummary["queue"] = { count: 0, oldestAgeSeconds: null };
const PUBLISHED: DailySummary["dataset"] = { status: "published", rowCount: 14203 };

const summaryOf = (
  activity: Partial<DailySummary["activity"]> = {},
  queue: DailySummary["queue"] = EMPTY_QUEUE,
  dataset: DailySummary["dataset"] = PUBLISHED,
): DailySummary => ({ activity: { ...NO_ACTIVITY, ...activity }, queue, dataset });

describe("daily summary text", () => {
  it("lists the day's counts, the queue, feedback and the export, then one link", () => {
    const summary = summaryOf(
      {
        added: 4,
        edits: 12,
        removals: 2,
        restores: 1,
        confirmations: 31,
        approved: 1,
        rejected: 0,
        feedback: 2,
      },
      { count: 3, oldestAgeSeconds: 5 * DAY + HOUR },
    );
    expect(dailySummaryText(summary, ORIGIN)).toBe(
      [
        "*Toilet Map: the last 24 hours.*",
        "• 4 toilets added, 12 edits, 2 removed, 1 put back, 31 confirmed still there",
        "• 3 changes waiting for review (oldest 5 days) · 1 approved, 0 rejected",
        "• 2 feedback messages",
        "• Dataset export: published (14,203 toilets)",
        `<${ORIGIN}/admin|Open the admin>`,
      ].join("\n"),
    );
  });

  it("is nothing when nothing happened and nothing is waiting, whatever the export did", () => {
    expect(dailySummaryText(summaryOf(), ORIGIN)).toBeNull();
    expect(dailySummaryText(summaryOf({}, EMPTY_QUEUE, { status: "failed" }), ORIGIN)).toBeNull();
    expect(dailySummaryText(summaryOf({}, EMPTY_QUEUE, { status: "skipped" }), null)).toBeNull();
  });

  it("leaves out zero counts and lines with nothing on them", () => {
    expect(dailySummaryText(summaryOf({ edits: 12, confirmations: 3 }), ORIGIN)).toBe(
      [
        "*Toilet Map: the last 24 hours.*",
        "• 12 edits, 3 confirmed still there",
        "• Dataset export: published (14,203 toilets)",
        `<${ORIGIN}/admin|Open the admin>`,
      ].join("\n"),
    );
    expect(dailySummaryText(summaryOf({ feedback: 5 }), ORIGIN)).toBe(
      [
        "*Toilet Map: the last 24 hours.*",
        "• 5 feedback messages",
        "• Dataset export: published (14,203 toilets)",
        `<${ORIGIN}/admin|Open the admin>`,
      ].join("\n"),
    );
  });

  it("uses the singular for one of anything", () => {
    const summary = summaryOf(
      {
        added: 1,
        edits: 1,
        removals: 1,
        restores: 1,
        confirmations: 1,
        approved: 0,
        rejected: 1,
        feedback: 1,
      },
      { count: 1, oldestAgeSeconds: HOUR },
      { status: "published", rowCount: 1 },
    );
    expect(dailySummaryText(summary, ORIGIN)).toBe(
      [
        "*Toilet Map: the last 24 hours.*",
        "• 1 toilet added, 1 edit, 1 removed, 1 put back, 1 confirmed still there",
        "• 1 change waiting for review (for 1 hour) · 0 approved, 1 rejected",
        "• 1 feedback message",
        "• Dataset export: published (1 toilet)",
        `<${ORIGIN}/admin|Open the admin>`,
      ].join("\n"),
    );
  });

  it("posts for a queue alone: the reminder that changes are still waiting", () => {
    expect(dailySummaryText(summaryOf({}, { count: 2, oldestAgeSeconds: 30 * 60 }), ORIGIN)).toBe(
      [
        "*Toilet Map: the last 24 hours.*",
        "• 2 changes waiting for review (oldest less than an hour)",
        "• Dataset export: published (14,203 toilets)",
        `<${ORIGIN}/admin|Open the admin>`,
      ].join("\n"),
    );
    expect(dailySummaryText(summaryOf({}, { count: 2, oldestAgeSeconds: null }), ORIGIN)).toContain(
      "• 2 changes waiting for review\n",
    );
  });

  it("says when reviews emptied the queue", () => {
    expect(dailySummaryText(summaryOf({ approved: 3, rejected: 1 }), ORIGIN)).toContain(
      "\n• Nothing waiting for review · 3 approved, 1 rejected\n",
    );
  });

  it.each([
    [{ status: "failed" }, "• Dataset export: failed (see the alert above)"],
    [{ status: "refused" }, "• Dataset export: refused (see the alert above)"],
    [{ status: "skipped" }, "• Dataset export: skipped"],
  ] as const)("reports an export that ended %j", (dataset, line) => {
    const text = dailySummaryText(summaryOf({ added: 1 }, EMPTY_QUEUE, dataset), ORIGIN);
    expect(text?.split("\n")).toEqual([
      "*Toilet Map: the last 24 hours.*",
      "• 1 toilet added",
      line,
      `<${ORIGIN}/admin|Open the admin>`,
    ]);
  });

  it("has no link when the admin's origin is not known", () => {
    expect(dailySummaryText(summaryOf({ added: 2 }), null)).toBe(
      [
        "*Toilet Map: the last 24 hours.*",
        "• 2 toilets added",
        "• Dataset export: published (14,203 toilets)",
      ].join("\n"),
    );
  });
});

describe("sendDailySummary", () => {
  const env = (overrides: Partial<Env> = {}) =>
    ({
      AUTH0_REDIRECT_URI: `${ORIGIN}/admin/callback`,
      MODERATION_SLACK_WEBHOOK: WEBHOOK,
      ...overrides,
    }) as Env;
  const { dataset: _dataset, ...numbers } = summaryOf({ added: 2 });

  it("posts the summary with the export's result", async () => {
    const fetchImpl = okFetch();
    await sendDailySummary(env(), { status: "skipped" }, async () => numbers, fetchImpl);
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(WEBHOOK);
    expect(posted(fetchImpl)).toEqual([
      dailySummaryText({ ...numbers, dataset: { status: "skipped" } }, ORIGIN),
    ]);
  });

  it("does not read the database when MODERATION_SLACK_WEBHOOK is unset", async () => {
    const fetchImpl = okFetch();
    const load = vi.fn(async () => numbers);
    await sendDailySummary(
      env({ MODERATION_SLACK_WEBHOOK: undefined }),
      PUBLISHED,
      load,
      fetchImpl,
    );
    await sendDailySummary(env({ MODERATION_SLACK_WEBHOOK: " " }), PUBLISHED, load, fetchImpl);
    expect(load).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("posts nothing when there is nothing to say", async () => {
    const fetchImpl = okFetch();
    const { dataset: _unused, ...quiet } = summaryOf();
    await sendDailySummary(env(), PUBLISHED, async () => quiet, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("never throws, and logs only the error's name, when the numbers cannot be read", async () => {
    const lines = captureLogs();
    const fetchImpl = okFetch();
    const load = () => Promise.reject(new Error("password authentication failed for user x"));
    await expect(sendDailySummary(env(), PUBLISHED, load, fetchImpl)).resolves.toBeUndefined();
    expect(fetchImpl).not.toHaveBeenCalled();
    const output = lines.join("\n");
    expect(output).toContain("Slack alert skipped");
    expect(output).toContain('"alert":"summary"');
    expect(output).not.toContain("password authentication");
  });
});

describe("sendSlackText logging", () => {
  // A secret saved without its scheme: Workers' fetch throws "Invalid URL: <the secret>".
  const SECRET = "hooks.slack.com/services/T0SECRET/B0SECRET/s3cr3tt0k3n";
  const message = { webhookUrl: SECRET, alert: "queue", text: "*Hello.*" } as const;

  it("logs the error's name, never its message or the webhook URL", async () => {
    const lines = captureLogs();
    const fetchImpl = vi.fn((url: string): Promise<Response> => {
      throw new TypeError(`Invalid URL: ${url}`);
    });

    expect(await sendSlackText({ ...message, fetchImpl })).toBe(false);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const output = lines.join("\n");
    expect(output).toContain("Slack alert failed");
    expect(output).toContain('"error":{"name":"TypeError"}');
    expect(output).toContain('"alert":"queue"');
    expect(output).not.toContain("Invalid URL");
    expect(output).not.toContain("SECRET");
    expect(output).not.toContain("s3cr3tt0k3n");
  });

  it("logs the HTTP status, never the response body or the webhook URL", async () => {
    const lines = captureLogs();
    const fetchImpl = vi.fn(async () => new Response(`no_service for ${SECRET}`, { status: 404 }));

    expect(await sendSlackText({ ...message, fetchImpl })).toBe(false);

    const output = lines.join("\n");
    expect(output).toContain("Slack alert failed");
    expect(output).toContain('"status":404');
    expect(output).not.toContain("no_service");
    expect(output).not.toContain("SECRET");
  });

  it("logs nothing when the post succeeds", async () => {
    const lines = captureLogs();
    expect(await sendSlackText({ ...message, fetchImpl: okFetch() })).toBe(true);
    expect(lines).toEqual([]);
  });

  it("logs only the error's name when an alert's count query fails", async () => {
    const lines = captureLogs();
    const fetchImpl = okFetch();
    const tasks = await inRequest((c) => scheduleFeedbackNotification(c, fetchImpl), {
      feedbackService: {
        countSince: () => Promise.reject(new Error(`connect failed for ${SECRET}`)),
      } as unknown as AppVariables["feedbackService"],
    });

    expect(tasks).toHaveLength(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    const output = lines.join("\n");
    expect(output).toContain("Slack alert skipped");
    expect(output).toContain('"alert":"feedback"');
    expect(output).toContain('"error":{"name":"Error"}');
    expect(output).not.toContain("SECRET");
  });
});

describe("the shared throttle", () => {
  const queueOf = (count: number) =>
    ({
      queueSummary: async () => ({ count, oldestAgeSeconds: 60 }),
    }) as unknown as AppVariables["pendingChangeService"];
  const feedbackOf = (count: number) =>
    ({ countSince: async () => count }) as unknown as AppVariables["feedbackService"];

  it("posts feedback through the same sender, with a link on the request's origin", async () => {
    const fetchImpl = okFetch();
    const since = vi.fn(async (_since: Date) => 2);
    await inRequest((c) => scheduleFeedbackNotification(c, fetchImpl, () => 100 * DAY * 1000), {
      feedbackService: { countSince: since } as unknown as AppVariables["feedbackService"],
    });

    expect(since).toHaveBeenCalledWith(new Date(99 * DAY * 1000));
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(WEBHOOK);
    expect(posted(fetchImpl)).toEqual([feedbackAlertText(2, ORIGIN)]);
  });

  it("does nothing for feedback when MODERATION_SLACK_WEBHOOK is unset", async () => {
    const fetchImpl = okFetch();
    const countSince = vi.fn(async () => 2);
    const tasks = await inRequest(
      (c) => scheduleFeedbackNotification(c, fetchImpl),
      { feedbackService: { countSince } as unknown as AppVariables["feedbackService"] },
      {},
    );
    expect(tasks).toHaveLength(0);
    expect(countSince).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("keeps a window per kind of alert", async () => {
    const fetchImpl = okFetch();
    const now = () => 1_000_000;
    const services = { pendingChangeService: queueOf(2), feedbackService: feedbackOf(2) };

    // Neither 2 is a threshold, so each kind posts once in the interval.
    for (let round = 0; round < 3; round++) {
      await inRequest((c) => {
        scheduleModerationAlert(c, fetchImpl, now);
        scheduleFeedbackNotification(c, fetchImpl, now);
      }, services);
    }
    expect(posted(fetchImpl)).toEqual([
      moderationAlertText({ count: 2, oldestAgeSeconds: 60 }, ORIGIN),
      feedbackAlertText(2, ORIGIN),
    ]);
  });

  it("posts the daily-cap alert once per account per interval", async () => {
    const fetchImpl = okFetch();
    let clock = 5_000_000;
    const cap = (sub: string) =>
      inRequest((c) =>
        scheduleDailyCapAlert(c, { sub, looId: LOO_ID, cap: 100 }, fetchImpl, () => clock),
      );

    await cap("auth0|one");
    await cap("auth0|one");
    await cap("auth0|two");
    expect(fetchImpl).toHaveBeenCalledTimes(2);

    clock += MODERATION_ALERT_INTERVAL_MS;
    await cap("auth0|one");
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    for (const text of posted(fetchImpl)) {
      expect(text).toBe(
        `*An account reached its daily limit of 100 removals and moves.* Its change to <${ORIGIN}/admin/loos/${LOO_ID}|this toilet> was queued. <${ORIGIN}/admin/pending|Review the queue>`,
      );
      expect(text).not.toContain("auth0|");
    }
  });

  it("does not use up an account's window when the webhook fails", async () => {
    const failing: FetchMock = vi.fn(async () => new Response("no", { status: 500 }));
    const ok = okFetch();
    const cap = (fetchImpl: FetchMock) =>
      inRequest((c) =>
        scheduleDailyCapAlert(c, { sub: "auth0|one", looId: LOO_ID, cap: 2 }, fetchImpl, () => 1),
      );

    await cap(failing);
    await cap(ok);
    expect(ok).toHaveBeenCalledTimes(1);
  });
});
