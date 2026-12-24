/**
 * The Slack messages (src/services/moderation-alert.ts): their text, what the
 * sender logs, and the throttle the alerts share. The queue alert's throttle
 * is covered in report-restore.test.ts.
 */
import { existsSync } from "node:fs";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  __moderationAlertTestUtils,
  ALERT_GUIDES,
  accountChangesStep,
  adminOriginFromEnv,
  type DailySummary,
  dailySummaryText,
  exportAlertText,
  feedbackAlertText,
  MODERATION_ALERT_INTERVAL_MS,
  moderationAlertText,
  removalAlertText,
  scheduleAccountChangesAlert,
  scheduleDailyCapAlert,
  scheduleFeedbackNotification,
  scheduleModerationAlert,
  sendDailySummary,
  sendSlackText,
  waitPhrase,
} from "../../src/services/moderation-alert";
import type { AppContext, AppVariables, Env } from "../../src/types";
import { captureLogs } from "../helpers/logs";
import { createCapturingExecutionContext } from "../helpers/worker";

const ORIGIN = "https://api.example";
const WEBHOOK = "https://hooks.example/abc";
const LOO_ID = "0123456789abcdef01234567";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

const GITHUB = "https://github.com/public-convenience-ltd/toiletmap-next/blob/main";
const UNDO = `<${GITHUB}/docs/runbooks/revert-by-account.md|Undo an account's changes>`;

type Queue = DailySummary["queue"];
const queueOf = (byType: Partial<Queue["byType"]>, oldestAgeSeconds: number | null): Queue => {
  const all = { create: 0, update: 0, remove: 0, restore: 0, ...byType };
  return {
    count: all.create + all.update + all.remove + all.restore,
    byType: all,
    oldestAgeSeconds,
  };
};

type FetchMock = ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

const okFetch = (): FetchMock => vi.fn(async () => new Response("ok"));

const posted = (fetchImpl: FetchMock): string[] =>
  fetchImpl.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text);

/** Runs `schedule` inside a request to https://api.example and waits for its background work. */
const inRequest = async (
  schedule: (c: AppContext) => void,
  services: Partial<AppVariables> = {},
  env: Partial<Env> = { MODERATION_SLACK_WEBHOOK: WEBHOOK },
) => {
  const { ctx, tasks } = createCapturingExecutionContext();
  const app = new Hono<{ Variables: AppVariables; Bindings: Env }>();
  app.get("/", (c) => {
    for (const [name, service] of Object.entries(services)) {
      c.set(name as keyof AppVariables, service as never);
    }
    schedule(c);
    return c.text("ok");
  });
  const response = await app.request(`${ORIGIN}/`, {}, env as Env, ctx);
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
  it("names one kind of change in the sentence, and how long the oldest has waited", () => {
    expect(moderationAlertText(queueOf({ update: 3 }, 2 * DAY), ORIGIN)).toBe(
      `*3 edits are waiting for review.* The oldest has waited 2 days.\n<${ORIGIN}/admin/pending|Review them>`,
    );
    expect(moderationAlertText(queueOf({ remove: 1 }, 5 * HOUR), ORIGIN)).toBe(
      `*1 removal is waiting for review.* It has waited 5 hours.\n<${ORIGIN}/admin/pending|Review it>`,
    );
  });

  it("lists the kinds when there are several", () => {
    const queue = queueOf({ create: 1, update: 2, remove: 1, restore: 2 }, 2 * DAY);
    expect(moderationAlertText(queue, ORIGIN)).toBe(
      `*6 changes are waiting for review:* 1 new toilet, 2 edits, 1 removal, 2 restores. The oldest has waited 2 days.\n<${ORIGIN}/admin/pending|Review them>`,
    );
  });

  it("leaves the wait out when it is not known", () => {
    expect(moderationAlertText(queueOf({ create: 2 }, null), ORIGIN)).toBe(
      `*2 new toilets are waiting for review.*\n<${ORIGIN}/admin/pending|Review them>`,
    );
  });
});

describe("feedback alert text", () => {
  it("is a count and a link to the inbox", () => {
    expect(feedbackAlertText(1, ORIGIN)).toBe(
      `*1 feedback message in the last 24 hours.*\n<${ORIGIN}/admin/feedback|Read it>`,
    );
    expect(feedbackAlertText(2, ORIGIN)).toBe(
      `*2 feedback messages in the last 24 hours.*\n<${ORIGIN}/admin/feedback|Read them>`,
    );
  });
});

describe("removal alert text", () => {
  it("links to the toilet removed last and to the removed toilets", () => {
    const all = `<${ORIGIN}/admin/loos?status=inactive|See all removed toilets>`;
    expect(removalAlertText(1, ORIGIN, LOO_ID)).toBe(
      `*1 toilet was removed from the map in the last 24 hours.*\n<${ORIGIN}/admin/loos/${LOO_ID}|See it> · ${all}`,
    );
    expect(removalAlertText(7, ORIGIN, LOO_ID)).toBe(
      `*7 toilets were removed from the map in the last 24 hours.*\n<${ORIGIN}/admin/loos/${LOO_ID}|See the latest> · ${all}`,
    );
  });
});

describe("the guides alerts link to", () => {
  it.each(Object.values(ALERT_GUIDES))("%s is in the repository", (path) => {
    expect(existsSync(new URL(`../../../../${path}`, import.meta.url))).toBe(true);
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
  const whatToDo = `<${GITHUB}/apps/toiletmap-server/docs/operations/dataset-export.md|What to do>`;
  const links = `<${ORIGIN}/admin/loos|Check the dataset panel> · ${whatToDo}`;

  it("says why nothing was published, with the numbers a refused run saw", () => {
    expect(exportAlertText({ status: "failed" }, ORIGIN)).toBe(
      `:warning: *Today's dataset was not published.* The export failed. The previous files are still up.\n${links}`,
    );
    expect(
      exportAlertText({ status: "refused", rowCount: 9800, previousRowCount: 14203 }, ORIGIN),
    ).toBe(
      `:warning: *Today's dataset was not published.* The export found 9,800 toilets, against 14,203 last time. The previous files are still up.\n${links}`,
    );
    expect(
      exportAlertText({ status: "refused", rowCount: 0, previousRowCount: null }, ORIGIN),
    ).toContain(" The export found 0 toilets. ");
  });

  it("has no admin link when the admin's origin is not known", () => {
    expect(exportAlertText({ status: "failed" }, null)).toBe(
      `:warning: *Today's dataset was not published.* The export failed. The previous files are still up.\n${whatToDo}`,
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
const EMPTY_QUEUE = queueOf({}, null);
const PUBLISHED: DailySummary["dataset"] = { status: "published", rowCount: 14203 };

const summaryOf = (
  activity: Partial<DailySummary["activity"]> = {},
  queue: DailySummary["queue"] = EMPTY_QUEUE,
  dataset: DailySummary["dataset"] = PUBLISHED,
): DailySummary => ({ activity: { ...NO_ACTIVITY, ...activity }, queue, dataset });

describe("daily summary text", () => {
  const HEADING = "*Toilet Map: the last 24 hours*";
  const DATASET = "• *Dataset:* published, 14,203 toilets";
  const ADMIN = `<${ORIGIN}/admin|Open the admin>`;

  it("says what needs doing, then what happened, with a link to each to-do", () => {
    const summary = summaryOf(
      {
        added: 4,
        edits: 12,
        removals: 2,
        restores: 1,
        confirmations: 31,
        approved: 3,
        rejected: 1,
        feedback: 2,
      },
      queueOf({ update: 2, remove: 1 }, 5 * DAY + HOUR),
    );
    expect(dailySummaryText(summary, ORIGIN)?.split("\n")).toEqual([
      HEADING,
      `• *To review:* 2 edits, 1 removal (oldest has waited 5 days) · <${ORIGIN}/admin/pending|Review them>`,
      `• *Feedback:* 2 messages · <${ORIGIN}/admin/feedback|Read them>`,
      "• *Map:* 4 toilets added, 12 edits, 2 removed, 1 put back, 31 verified",
      "• *Reviewed:* 3 approved, 1 rejected",
      DATASET,
      ADMIN,
    ]);
  });

  it("is nothing when nothing happened and nothing is waiting, whatever the export did", () => {
    expect(dailySummaryText(summaryOf(), ORIGIN)).toBeNull();
    expect(dailySummaryText(summaryOf({}, EMPTY_QUEUE, { status: "failed" }), ORIGIN)).toBeNull();
    expect(dailySummaryText(summaryOf({}, EMPTY_QUEUE, { status: "skipped" }), null)).toBeNull();
  });

  it("leaves out zero counts and lines with nothing on them", () => {
    expect(
      dailySummaryText(summaryOf({ edits: 12, confirmations: 3 }), ORIGIN)?.split("\n"),
    ).toEqual([HEADING, "• *Map:* 12 edits, 3 verified", DATASET, ADMIN]);
    expect(dailySummaryText(summaryOf({ feedback: 5 }), ORIGIN)?.split("\n")).toEqual([
      HEADING,
      `• *Feedback:* 5 messages · <${ORIGIN}/admin/feedback|Read them>`,
      DATASET,
      ADMIN,
    ]);
  });

  it("uses the singular for one of anything", () => {
    const summary = summaryOf(
      { added: 1, edits: 1, removals: 1, restores: 1, confirmations: 1, rejected: 1, feedback: 1 },
      queueOf({ create: 1 }, HOUR),
      { status: "published", rowCount: 1 },
    );
    expect(dailySummaryText(summary, ORIGIN)?.split("\n")).toEqual([
      HEADING,
      `• *To review:* 1 new toilet (has waited 1 hour) · <${ORIGIN}/admin/pending|Review it>`,
      `• *Feedback:* 1 message · <${ORIGIN}/admin/feedback|Read it>`,
      "• *Map:* 1 toilet added, 1 edit, 1 removed, 1 put back, 1 verified",
      "• *Reviewed:* 1 rejected",
      "• *Dataset:* published, 1 toilet",
      ADMIN,
    ]);
  });

  it("posts for a queue alone: the reminder that changes are still waiting", () => {
    expect(
      dailySummaryText(summaryOf({}, queueOf({ update: 2 }, 30 * 60)), ORIGIN)?.split("\n"),
    ).toEqual([
      HEADING,
      `• *To review:* 2 edits (oldest has waited less than an hour) · <${ORIGIN}/admin/pending|Review them>`,
      DATASET,
      ADMIN,
    ]);
    expect(dailySummaryText(summaryOf({}, queueOf({ update: 2 }, null)), ORIGIN)).toContain(
      "• *To review:* 2 edits · <",
    );
  });

  it("says when reviews emptied the queue", () => {
    expect(dailySummaryText(summaryOf({ approved: 3, rejected: 1 }), ORIGIN)).toContain(
      "\n• *To review:* nothing waiting\n• *Reviewed:* 3 approved, 1 rejected\n",
    );
  });

  it.each([
    [{ status: "failed" }, "• *Dataset:* not published (see the alert above)"],
    [{ status: "refused" }, "• *Dataset:* not published (see the alert above)"],
    [{ status: "skipped" }, "• *Dataset:* skipped"],
  ] as const)("reports an export that ended %j", (dataset, line) => {
    const text = dailySummaryText(summaryOf({ added: 1 }, EMPTY_QUEUE, dataset), ORIGIN);
    expect(text?.split("\n")).toEqual([HEADING, "• *Map:* 1 toilet added", line, ADMIN]);
  });

  it("has no links when the admin's origin is not known", () => {
    const summary = summaryOf({ added: 2, feedback: 1 }, queueOf({ restore: 1 }, DAY));
    expect(dailySummaryText(summary, null)?.split("\n")).toEqual([
      HEADING,
      "• *To review:* 1 restore (has waited 1 day)",
      "• *Feedback:* 1 message",
      "• *Map:* 2 toilets added",
      DATASET,
    ]);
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
  const queueServiceOf = (queue: Queue) =>
    ({ queueSummary: async () => queue }) as unknown as AppVariables["pendingChangeService"];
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
    const queue = queueOf({ update: 2 }, 60);
    const services = {
      pendingChangeService: queueServiceOf(queue),
      feedbackService: feedbackOf(2),
    };

    // Neither 2 is a threshold, so each kind posts once in the interval.
    for (let round = 0; round < 3; round++) {
      await inRequest((c) => {
        scheduleModerationAlert(c, fetchImpl, now);
        scheduleFeedbackNotification(c, fetchImpl, now);
      }, services);
    }
    expect(posted(fetchImpl)).toEqual([
      moderationAlertText(queue, ORIGIN),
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
        `:warning: *An account reached its daily limit of 100 removals, restores and moves.* Any more now wait for review.\n<${ORIGIN}/admin/pending|Review the queue> · <${ORIGIN}/admin/loos/${LOO_ID}|See the latest toilet> · ${UNDO}`,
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

describe("the account-changes alert", () => {
  it("is due at 50, 100, 250, ... and just past them, in case changes landed together", () => {
    expect([1, 25, 49].map(accountChangesStep)).toEqual([null, null, null]);
    expect([50, 69, 70, 99].map(accountChangesStep)).toEqual([50, 50, null, null]);
    expect([100, 119, 120].map(accountChangesStep)).toEqual([100, 100, null]);
    expect([250, 500, 1000].map(accountChangesStep)).toEqual([250, 500, 1000]);
  });

  /** An account's changes one after another, each read as `counts` says. */
  const change = async (
    counts: number[],
    fetchImpl: FetchMock,
    { sub = "auth0|busy", now = () => 1 }: { sub?: string; now?: () => number } = {},
  ) => {
    const count = vi.fn(async (_sub: string, _hours: number) => 0);
    for (const value of counts) count.mockResolvedValueOnce(value);
    for (const _ of counts) {
      await inRequest(
        (c) => scheduleAccountChangesAlert(c, { sub, looId: LOO_ID }, fetchImpl, now),
        {
          looService: {
            countRecentChangesByAccount: count,
          } as unknown as AppVariables["looService"],
        },
      );
    }
    return count;
  };

  it("posts once a step, with a count and links but never the account", async () => {
    const fetchImpl = okFetch();
    const count = await change([48, 49, 50, 51, 52, 99, 100, 101], fetchImpl);
    expect(count).toHaveBeenCalledWith("auth0|busy", 24);
    expect(posted(fetchImpl)).toEqual(
      [50, 100].map(
        (changes) =>
          `:warning: *One account has made ${changes} changes to the map in the last 24 hours.* They are already live. The latest toilet's history shows who made them.\n<${ORIGIN}/admin/loos/${LOO_ID}|See the latest toilet> · ${UNDO}`,
      ),
    );
  });

  it("still posts when changes saved together step over the threshold", async () => {
    const fetchImpl = okFetch();
    await change([47, 53, 53, 54], fetchImpl);
    expect(posted(fetchImpl)).toHaveLength(1);
    expect(posted(fetchImpl)[0]).toContain("made 53 changes");
  });

  it("counts each account apart, and posts the same step again a day later", async () => {
    const fetchImpl = okFetch();
    await change([50], fetchImpl);
    await change([50], fetchImpl, { sub: "auth0|other" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await change([51], fetchImpl, { now: () => DAY * 1000 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    await change([50], fetchImpl, { now: () => DAY * 1000 + 1 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it("does not use up the step when the webhook fails", async () => {
    const failing: FetchMock = vi.fn(async () => new Response("no", { status: 500 }));
    const ok = okFetch();
    await change([50], failing);
    await change([51], ok);
    expect(ok).toHaveBeenCalledTimes(1);
  });
});
