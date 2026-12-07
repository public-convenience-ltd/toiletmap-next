/**
 * Every Slack message the server sends. They all go to the incoming webhook
 * in the optional secret `MODERATION_SLACK_WEBHOOK` (unset: nothing is sent),
 * as Slack mrkdwn in `text`: a bold sentence that says what happened, an
 * optional plain one (the daily summary has a short list), then a link into
 * the admin. The list is in docs/write-safety.md, "Alerts".
 *
 * Messages hold counts and admin links only: never submission text, names,
 * emails, IPs, subs, removal reasons or pending payloads. Apart from numbers,
 * the only dynamic text is a toilet id inside a link (URL-encoded), which is
 * why nothing here needs Slack escaping. Keep it that way.
 */
import type { AppContext, Env } from "../types";
import { logger } from "../utils/logger";
import { runInBackground } from "../utils/run-in-background";
import { DAILY_ACTIVITY_HOURS, type DailyActivity } from "./insights/insights.service";
import type { PendingQueueSummary } from "./pending-change/pending-change.service";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** Names the alert in the log lines, never in Slack. */
type AlertName = "queue" | "feedback" | "removal" | "daily-cap" | "export" | "summary";

const errorName = (error: unknown): string =>
  error instanceof Error ? error.name : "UnknownError";

/** A post that takes longer than this is abandoned. */
const SLACK_TIMEOUT_MS = 10_000;

/**
 * Posts `text` to the Slack incoming webhook: the one place that does.
 * Failures are logged and swallowed, because an alert must never affect what
 * triggered it. The log line has the HTTP status or the error's name, never
 * its message: a malformed secret makes `fetch` throw "Invalid URL: <the
 * secret>".
 */
export const sendSlackText = async ({
  webhookUrl,
  alert,
  text,
  fetchImpl = fetch,
}: {
  webhookUrl: string;
  alert: AlertName;
  text: string;
  fetchImpl?: FetchLike;
}): Promise<boolean> => {
  try {
    const response = await fetchImpl(webhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    if (!response.ok) {
      logger.warn("Slack alert failed", { alert, status: response.status });
      return false;
    }
    return true;
  } catch (error) {
    logger.warn("Slack alert failed", { alert, errorName: errorName(error) });
    return false;
  }
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

/** The one message format: a bold sentence, then whichever other parts there are. */
const slackMessage = (headline: string, ...rest: string[]): string =>
  [`*${headline}*`, ...rest.filter((part) => part !== "")].join(" ");

/** A Slack link to an admin page on `origin`, or nothing when the origin is not known. */
const adminLink = (origin: string | null, path: string, label: string): string =>
  origin ? `<${origin}${path}|${label}>` : "";

const looPath = (looId: string): string => `/admin/loos/${encodeURIComponent(looId)}`;

/** The origin of the request that raised the alert: the server's own, where /admin lives. */
const requestOrigin = (c: AppContext): string => new URL(c.req.url).origin;

/**
 * The admin's origin when there is no request (the cron): that of
 * `AUTH0_REDIRECT_URI`, which in production is the server's own. Null when
 * that is not a plain http(s) URL (preview's has a `*` in it); the message
 * then goes out without a link.
 */
export const adminOriginFromEnv = (env: Pick<Env, "AUTH0_REDIRECT_URI">): string | null => {
  try {
    const url = new URL(env.AUTH0_REDIRECT_URI);
    const plain =
      (url.protocol === "https:" || url.protocol === "http:") &&
      /^[a-z0-9.-]+$/.test(url.hostname) &&
      url.username === "" &&
      url.password === "";
    return plain ? url.origin : null;
  } catch {
    return null;
  }
};

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

/** How long something has waited: "less than an hour", "N hours" or "N days", rounded down. */
export const waitPhrase = (seconds: number): string => {
  if (seconds < HOUR_SECONDS) return "less than an hour";
  if (seconds < DAY_SECONDS) {
    const hours = Math.floor(seconds / HOUR_SECONDS);
    return `${hours} ${plural(hours, "hour", "hours")}`;
  }
  const days = Math.floor(seconds / DAY_SECONDS);
  return `${days} ${plural(days, "day", "days")}`;
};

/** The queue alert: how many changes are waiting and for how long. */
export const moderationAlertText = (
  { count, oldestAgeSeconds }: PendingQueueSummary,
  origin: string,
): string =>
  slackMessage(
    `${count} ${plural(count, "change is", "changes are")} waiting for review.`,
    oldestAgeSeconds === null
      ? ""
      : `${plural(count, "It has", "The oldest has")} waited ${waitPhrase(oldestAgeSeconds)}.`,
    adminLink(origin, "/admin/pending", plural(count, "Review it", "Review them")),
  );

/** The window the feedback alert counts over. */
const FEEDBACK_ALERT_WINDOW_HOURS = 24;

/**
 * The feedback alert: a count, so a spammer cannot use the channel as a
 * megaphone. Moderators read the messages in the admin inbox.
 */
export const feedbackAlertText = (count: number, origin: string): string =>
  slackMessage(
    `${count} feedback ${plural(count, "message", "messages")} in the last ${FEEDBACK_ALERT_WINDOW_HOURS} hours.`,
    adminLink(origin, "/admin/feedback", plural(count, "Read it", "Read them")),
  );

/** The window the removal alert counts over. */
export const REMOVAL_ALERT_WINDOW_HOURS = 24;

/** The removal alert: a count and the admin page of the toilet removed last. */
export const removalAlertText = (count: number, origin: string, looId: string): string =>
  slackMessage(
    `${count} ${plural(count, "toilet was", "toilets were")} removed from the map in the last ${REMOVAL_ALERT_WINDOW_HOURS} hours.`,
    adminLink(origin, looPath(looId), plural(count, "See it", "See the latest")),
  );

/** The daily-cap alert: the cap and the toilet. Moderators see the submitter in /admin/pending. */
export const dailyCapAlertText = (cap: number, origin: string, looId: string): string =>
  slackMessage(
    `An account reached its daily limit of ${cap} removals and moves.`,
    `Its change to ${adminLink(origin, looPath(looId), "this toilet")} was queued.`,
    adminLink(origin, "/admin/pending", "Review the queue"),
  );

/**
 * The export alert, for a scheduled run that published nothing. Only the row
 * count check refuses a run. The "Public dataset" panel is on /admin/loos.
 */
export const exportAlertText = (status: "failed" | "refused", origin: string | null): string =>
  slackMessage(
    status === "failed"
      ? "The daily dataset export failed."
      : "The daily dataset export was refused.",
    status === "failed"
      ? "The previous files are still published."
      : "Its row count looked wrong, so the previous files are still published.",
    adminLink(origin, "/admin/loos", "Check the dataset panel"),
  );

/** What the daily summary reports. `dataset` is how the same run's export ended. */
export type DailySummary = {
  activity: DailyActivity;
  queue: PendingQueueSummary;
  dataset: { status: "published"; rowCount: number } | { status: "failed" | "refused" | "skipped" };
};

/** `3 things`, or nothing for none. */
const counted = (count: number, one: string, many: string = one): string =>
  count > 0 ? `${count} ${plural(count, one, many)}` : "";

const present = (parts: string[]): string[] => parts.filter((part) => part !== "");

/**
 * The daily summary: the Overview's activity counts for the last
 * {@link DAILY_ACTIVITY_HOURS} hours, the queue as it stands, and the export.
 * Zero counts and empty lines are left out. Null (post nothing) when nothing
 * happened and nothing is waiting: a routine export is not news by itself,
 * and a failed one has its own alert.
 */
export const dailySummaryText = (
  { activity, queue, dataset }: DailySummary,
  origin: string | null,
): string | null => {
  const map = present([
    counted(activity.added, "toilet added", "toilets added"),
    counted(activity.edits, "edit", "edits"),
    counted(activity.removals, "removed"),
    counted(activity.restores, "put back"),
    counted(activity.confirmations, "confirmed still there"),
  ]).join(", ");

  const wait =
    queue.oldestAgeSeconds === null
      ? ""
      : ` (${plural(queue.count, "for", "oldest")} ${waitPhrase(queue.oldestAgeSeconds)})`;
  const reviewed = activity.approved + activity.rejected > 0;
  const review = present([
    queue.count > 0
      ? `${counted(queue.count, "change", "changes")} waiting for review${wait}`
      : reviewed
        ? "Nothing waiting for review"
        : "",
    reviewed ? `${activity.approved} approved, ${activity.rejected} rejected` : "",
  ]).join(" · ");

  const feedback = counted(activity.feedback, "feedback message", "feedback messages");
  if (map === "" && review === "" && feedback === "") return null;

  const exported =
    dataset.status === "published"
      ? `published (${dataset.rowCount.toLocaleString("en-GB")} ${plural(dataset.rowCount, "toilet", "toilets")})`
      : dataset.status === "skipped"
        ? "skipped"
        : `${dataset.status} (see the alert above)`;

  return [
    `*Toilet Map: the last ${DAILY_ACTIVITY_HOURS} hours.*`,
    ...present([map, review, feedback, `Dataset export: ${exported}`]).map((line) => `• ${line}`),
    ...present([adminLink(origin, "/admin", "Open the admin")]),
  ].join("\n");
};

/** Counts that always alert when reached: 1, 5, 10, 25, 50, 100, 250, 500, 1000, ... */
export const isModerationAlertThreshold = (count: number): boolean => {
  if (!Number.isInteger(count) || count < 1) return false;
  if (count === 1) return true;
  let scale = 1;
  while (scale * 5 <= count) {
    for (const step of [5, 10, 25]) {
      if (count === step * scale) return true;
    }
    scale *= 10;
  }
  return false;
};

/** Between thresholds, at most one alert of a kind per isolate in this window. */
export const MODERATION_ALERT_INTERVAL_MS = 10 * 60 * 1000;

const intervalElapsed = (lastSentAt: number | null, now: number): boolean =>
  lastSentAt === null || now - lastSentAt >= MODERATION_ALERT_INTERVAL_MS;

/**
 * Whether to post for a count of `count`: always when it reaches a
 * threshold, otherwise only if this isolate has not posted within
 * {@link MODERATION_ALERT_INTERVAL_MS}. Pure; the caller keeps `lastSentAt`.
 */
export const shouldSendModerationAlert = (
  count: number,
  lastSentAt: number | null,
  now: number,
): boolean => {
  if (count < 1) return false;
  if (isModerationAlertThreshold(count)) return true;
  return intervalElapsed(lastSentAt, now);
};

/*
 * Throttle state lives in the isolate's memory. Trade-off: Workers run many
 * isolates, so the time window is per isolate, not global, and a cold isolate
 * may post once early. That still bounds a flood to the thresholds (which
 * grow geometrically) plus one message per isolate per window, without a KV
 * namespace or Cache API round-trip on every queued change. Concurrent
 * submissions can step over a threshold (both count 6, say); the next
 * window catches up.
 */
type Windows = Map<string, number>;

/** When this isolate last posted each counted alert (queue, feedback, removal). */
const countedWindows: Windows = new Map();

/** When this isolate last posted a daily-cap alert, per account (by sub, never posted or logged). */
const capWindows: Windows = new Map();
const MAX_WINDOW_ENTRIES = 1000;

/**
 * Posts `text` if the window `key` allows it. With a `count` the rule is
 * {@link shouldSendModerationAlert}; without one, only the interval. Claims
 * the window before the request, so concurrent tasks do not all post, and
 * gives it back if the post fails.
 */
const postThrottled = async ({
  windows,
  key,
  count,
  at,
  ...message
}: {
  windows: Windows;
  key: string;
  count?: number;
  at: number;
  webhookUrl: string;
  alert: AlertName;
  text: string;
  fetchImpl?: FetchLike;
}): Promise<void> => {
  const previous = windows.get(key) ?? null;
  const due =
    count === undefined
      ? intervalElapsed(previous, at)
      : shouldSendModerationAlert(count, previous, at);
  if (!due) return;
  if (windows.size >= MAX_WINDOW_ENTRIES) windows.clear();
  windows.set(key, at);
  const sent = await sendSlackText(message);
  if (sent || windows.get(key) !== at) return;
  if (previous === null) windows.delete(key);
  else windows.set(key, previous);
};

/**
 * Runs an alert's work after the response (`waitUntil`), so the caller's
 * response is not delayed. Logs, never throws. Does nothing unless
 * `MODERATION_SLACK_WEBHOOK` is set.
 */
const inBackground = (
  c: AppContext,
  alert: AlertName,
  task: (webhookUrl: string) => Promise<void>,
): void => {
  const webhookUrl = c.env.MODERATION_SLACK_WEBHOOK?.trim();
  if (!webhookUrl) return;
  runInBackground(
    c,
    task(webhookUrl).catch((error: unknown) => {
      logger.warn("Slack alert skipped", { alert, errorName: errorName(error) });
    }),
  );
};

/** After a change is queued: posts {@link moderationAlertText}, throttled on the queue's size. */
export const scheduleModerationAlert = (
  c: AppContext,
  fetchImpl?: FetchLike,
  now: () => number = Date.now,
): void =>
  inBackground(c, "queue", async (webhookUrl) => {
    const summary = await c.get("pendingChangeService").queueSummary();
    await postThrottled({
      windows: countedWindows,
      key: "queue",
      count: summary.count,
      at: now(),
      webhookUrl,
      alert: "queue",
      text: moderationAlertText(summary, requestOrigin(c)),
      fetchImpl,
    });
  });

/**
 * After feedback is stored: posts {@link feedbackAlertText}, throttled on the
 * number of messages in the last {@link FEEDBACK_ALERT_WINDOW_HOURS} hours.
 */
export const scheduleFeedbackNotification = (
  c: AppContext,
  fetchImpl?: FetchLike,
  now: () => number = Date.now,
): void =>
  inBackground(c, "feedback", async (webhookUrl) => {
    const since = new Date(now() - FEEDBACK_ALERT_WINDOW_HOURS * HOUR_SECONDS * 1000);
    const count = await c.get("feedbackService").countSince(since);
    await postThrottled({
      windows: countedWindows,
      key: "feedback",
      count,
      at: now(),
      webhookUrl,
      alert: "feedback",
      text: feedbackAlertText(count, requestOrigin(c)),
      fetchImpl,
    });
  });

/**
 * After a direct removal (a trusted report): posts {@link removalAlertText},
 * throttled on the number of removals in the last
 * {@link REMOVAL_ALERT_WINDOW_HOURS} hours.
 */
export const scheduleRemovalAlert = (
  c: AppContext,
  looId: string,
  fetchImpl?: FetchLike,
  now: () => number = Date.now,
): void =>
  inBackground(c, "removal", async (webhookUrl) => {
    const count = await c.get("looService").countRecentRemovals(REMOVAL_ALERT_WINDOW_HOURS);
    await postThrottled({
      windows: countedWindows,
      key: "removal",
      count,
      at: now(),
      webhookUrl,
      alert: "removal",
      text: removalAlertText(count, requestOrigin(c), looId),
      fetchImpl,
    });
  });

/**
 * When an account's removal or move is queued because it reached its daily
 * cap: posts {@link dailyCapAlertText}, at most once per account per isolate
 * every {@link MODERATION_ALERT_INTERVAL_MS}.
 */
export const scheduleDailyCapAlert = (
  c: AppContext,
  { sub, looId, cap }: { sub: string; looId: string; cap: number },
  fetchImpl?: FetchLike,
  now: () => number = Date.now,
): void =>
  inBackground(c, "daily-cap", async (webhookUrl) =>
    postThrottled({
      windows: capWindows,
      key: sub,
      at: now(),
      webhookUrl,
      alert: "daily-cap",
      text: dailyCapAlertText(cap, requestOrigin(c), looId),
      fetchImpl,
    }),
  );

/**
 * When the scheduled dataset export failed or refused to publish: posts
 * {@link exportAlertText}. Not throttled (the cron runs once a day). Awaited
 * by the cron, and never throws, so it cannot replace the export's own error.
 * Does nothing unless `MODERATION_SLACK_WEBHOOK` is set.
 */
export const sendExportAlert = async (
  env: Env,
  status: "failed" | "refused",
  fetchImpl?: FetchLike,
): Promise<void> => {
  try {
    const webhookUrl = env.MODERATION_SLACK_WEBHOOK?.trim();
    if (!webhookUrl) return;
    const text = exportAlertText(status, adminOriginFromEnv(env));
    await sendSlackText({ webhookUrl, alert: "export", text, fetchImpl });
  } catch (error) {
    logger.warn("Slack alert skipped", { alert: "export", errorName: errorName(error) });
  }
};

/**
 * Once a day, from the cron, after the export: posts {@link dailySummaryText}.
 * `load` reads the database, and is not called unless
 * `MODERATION_SLACK_WEBHOOK` is set. Not throttled. Never throws, so it
 * cannot change how the scheduled run ends.
 */
export const sendDailySummary = async (
  env: Env,
  dataset: DailySummary["dataset"],
  load: () => Promise<Omit<DailySummary, "dataset">>,
  fetchImpl?: FetchLike,
): Promise<void> => {
  try {
    const webhookUrl = env.MODERATION_SLACK_WEBHOOK?.trim();
    if (!webhookUrl) return;
    const text = dailySummaryText({ ...(await load()), dataset }, adminOriginFromEnv(env));
    if (text === null) return;
    await sendSlackText({ webhookUrl, alert: "summary", text, fetchImpl });
  } catch (error) {
    logger.warn("Slack alert skipped", { alert: "summary", errorName: errorName(error) });
  }
};

export const __moderationAlertTestUtils = {
  reset: () => {
    countedWindows.clear();
    capWindows.clear();
  },
};
