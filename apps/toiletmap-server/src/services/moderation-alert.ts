/**
 * Every Slack message the server sends. They all go to the incoming webhook
 * in the optional secret `MODERATION_SLACK_WEBHOOK` (unset: nothing is sent),
 * as Slack mrkdwn in `text`, laid out by {@link slackMessage}: what happened,
 * then where to go next. The list is in docs/write-safety.md, "Alerts".
 *
 * Messages hold counts and links to the admin and the runbooks only: never
 * submission text, names, emails, IPs, subs, removal reasons or pending
 * payloads. Apart from numbers, the only dynamic text is a toilet id inside a
 * link (URL-encoded), which is why nothing here needs Slack escaping. Keep it
 * that way.
 */
import type { AppContext, Env, FetchLike } from "../types";
import { errorForLog, logger } from "../utils/logger";
import { runInBackground } from "../utils/run-in-background";
import type { ExportOutcome } from "./export/export.service";
import { DAILY_ACTIVITY_HOURS, type DailyActivity } from "./insights/insights.service";
import type { PendingQueueSummary } from "./pending-change/pending-change.service";

/** Names the alert in the log lines, never in Slack. */
type AlertName =
  | "queue"
  | "feedback"
  | "removal"
  | "daily-cap"
  | "account-changes"
  | "export"
  | "summary";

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
    logger.warn("Slack alert failed", { alert, error: errorForLog(error, { message: false }) });
    return false;
  }
};

const plural = (count: number, one: string, many: string): string => (count === 1 ? one : many);

const present = (parts: string[]): string[] => parts.filter((part) => part !== "");

/** `3 things`, or nothing for none. */
const counted = (count: number, one: string, many: string = one): string =>
  count > 0 ? `${count} ${plural(count, one, many)}` : "";

/**
 * The layout of every alert. The first line says what happened: a bold sentence, then any
 * detail. The second is where to go next. `urgent` puts a warning sign in front: someone
 * should look today, not when they next clear the queue.
 */
const slackMessage = ({
  headline,
  detail = "",
  links,
  urgent = false,
}: {
  headline: string;
  detail?: string;
  links: string[];
  urgent?: boolean;
}): string =>
  present([
    present([urgent ? ":warning:" : "", `*${headline}*`, detail]).join(" "),
    present(links).join(" · "),
  ]).join("\n");

/** A Slack link to an admin page on `origin`, or nothing when the origin is not known. */
const adminLink = (origin: string | null, path: string, label: string): string =>
  origin ? `<${origin}${path}|${label}>` : "";

const looPath = (looId: string): string => `/admin/loos/${encodeURIComponent(looId)}`;

/** Pages in this repository that say what to do about an alert, by their path in it. */
export const ALERT_GUIDES = {
  revertAccount: "docs/runbooks/revert-by-account.md",
  datasetExport: "apps/toiletmap-server/docs/operations/dataset-export.md",
} as const;

const guideLink = (guide: keyof typeof ALERT_GUIDES, label: string): string =>
  `<https://github.com/public-convenience-ltd/toiletmap-next/blob/main/${ALERT_GUIDES[guide]}|${label}>`;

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

/** What is waiting, by kind: `["2 edits", "1 removal"]`. */
const queueKinds = ({ byType }: PendingQueueSummary): string[] =>
  present([
    counted(byType.create, "new toilet", "new toilets"),
    counted(byType.update, "edit", "edits"),
    counted(byType.remove, "removal", "removals"),
    counted(byType.restore, "restore", "restores"),
  ]);

/** The queue alert: what is waiting and for how long. */
export const moderationAlertText = (queue: PendingQueueSummary, origin: string): string => {
  const { count, oldestAgeSeconds } = queue;
  const kinds = queueKinds(queue);
  const waiting = `${plural(count, "is", "are")} waiting for review`;
  const mixed = kinds.length > 1;
  return slackMessage({
    headline: mixed
      ? `${count} changes ${waiting}:`
      : `${kinds[0] ?? counted(count, "change", "changes")} ${waiting}.`,
    detail: present([
      mixed ? `${kinds.join(", ")}.` : "",
      oldestAgeSeconds === null
        ? ""
        : `${plural(count, "It has", "The oldest has")} waited ${waitPhrase(oldestAgeSeconds)}.`,
    ]).join(" "),
    links: [adminLink(origin, "/admin/pending", plural(count, "Review it", "Review them"))],
  });
};

/** The window the feedback alert counts over. */
const FEEDBACK_ALERT_WINDOW_HOURS = 24;

/**
 * The feedback alert: a count, so a spammer cannot use the channel as a
 * megaphone. Moderators read the messages in the admin inbox.
 */
export const feedbackAlertText = (count: number, origin: string): string =>
  slackMessage({
    headline: `${count} feedback ${plural(count, "message", "messages")} in the last ${FEEDBACK_ALERT_WINDOW_HOURS} hours.`,
    links: [adminLink(origin, "/admin/feedback", plural(count, "Read it", "Read them"))],
  });

/** The window the removal alert counts over. */
const REMOVAL_ALERT_WINDOW_HOURS = 24;

/** The removal alert: a count, the toilet removed last, and the list of removed ones. */
export const removalAlertText = (count: number, origin: string, looId: string): string =>
  slackMessage({
    headline: `${count} ${plural(count, "toilet was", "toilets were")} removed from the map in the last ${REMOVAL_ALERT_WINDOW_HOURS} hours.`,
    links: [
      adminLink(origin, looPath(looId), plural(count, "See it", "See the latest")),
      // Newest first: the list's default order.
      adminLink(origin, "/admin/loos?status=inactive", "See all removed toilets"),
    ],
  });

/** The daily-cap alert: the cap and the toilet. Moderators see the submitter in /admin/pending. */
export const dailyCapAlertText = (cap: number, origin: string, looId: string): string =>
  slackMessage({
    urgent: true,
    headline: `An account reached its daily limit of ${cap} removals, restores and moves.`,
    detail: "Any more now wait for review.",
    links: [
      adminLink(origin, "/admin/pending", "Review the queue"),
      adminLink(origin, looPath(looId), "See the latest toilet"),
      guideLink("revertAccount", "Undo an account's changes"),
    ],
  });

/** The window the account-changes alert counts over. */
const ACCOUNT_CHANGES_WINDOW_HOURS = 24;

/** The fewest changes by one account in the window that are worth an alert. */
export const ACCOUNT_CHANGES_ALERT_FROM = 50;

/** The account-changes alert: a count and the toilet. Its history in the admin names who. */
export const accountChangesAlertText = (count: number, origin: string, looId: string): string =>
  slackMessage({
    urgent: true,
    headline: `One account has made ${count} changes to the map in the last ${ACCOUNT_CHANGES_WINDOW_HOURS} hours.`,
    detail: "They are already live. The latest toilet's history shows who made them.",
    links: [
      adminLink(origin, looPath(looId), "See the latest toilet"),
      guideLink("revertAccount", "Undo an account's changes"),
    ],
  });

/** A scheduled export that published nothing. A refused one says what its row count check saw. */
export type ExportProblem =
  | { status: "failed" }
  | Pick<Extract<ExportOutcome, { status: "refused" }>, "status" | "rowCount" | "previousRowCount">;

const toilets = (count: number): string =>
  `${count.toLocaleString("en-GB")} ${plural(count, "toilet", "toilets")}`;

/** The export alert. The "Public dataset" panel is on /admin/loos. */
export const exportAlertText = (problem: ExportProblem, origin: string | null): string => {
  const why =
    problem.status === "failed"
      ? "The export failed."
      : problem.previousRowCount === null
        ? `The export found ${toilets(problem.rowCount)}.`
        : `The export found ${toilets(problem.rowCount)}, against ${problem.previousRowCount.toLocaleString("en-GB")} last time.`;
  return slackMessage({
    urgent: true,
    headline: "Today's dataset was not published.",
    detail: `${why} The previous files are still up.`,
    links: [
      adminLink(origin, "/admin/loos", "Check the dataset panel"),
      guideLink("datasetExport", "What to do"),
    ],
  });
};

/** What the daily summary reports. `dataset` is how the same run's export ended. */
export type DailySummary = {
  activity: DailyActivity;
  queue: PendingQueueSummary;
  dataset: { status: "published"; rowCount: number } | { status: "failed" | "refused" | "skipped" };
};

/**
 * The daily summary for the last {@link DAILY_ACTIVITY_HOURS} hours: what needs doing (the queue
 * as it stands, and feedback), then what happened (the Overview's activity counts, and the
 * export). Zero counts and empty lines are left out. Null (post nothing) when nothing happened
 * and nothing is waiting: a routine export is not news by itself, and a failed one has its own
 * alert.
 */
export const dailySummaryText = (
  { activity, queue, dataset }: DailySummary,
  origin: string | null,
): string | null => {
  const reviewed = present([
    counted(activity.approved, "approved"),
    counted(activity.rejected, "rejected"),
  ]).join(", ");

  const wait =
    queue.oldestAgeSeconds === null
      ? ""
      : ` (${plural(queue.count, "has", "oldest has")} waited ${waitPhrase(queue.oldestAgeSeconds)})`;
  const waiting =
    queue.count > 0
      ? `${queueKinds(queue).join(", ") || counted(queue.count, "change", "changes")}${wait}`
      : reviewed === ""
        ? ""
        : "nothing waiting";

  const feedback = counted(activity.feedback, "message", "messages");
  const map = present([
    counted(activity.added, "toilet added", "toilets added"),
    counted(activity.edits, "edit", "edits"),
    counted(activity.removals, "removed"),
    counted(activity.restores, "put back"),
    counted(activity.confirmations, "verified"),
  ]).join(", ");
  if (waiting === "" && feedback === "" && map === "") return null;

  const exported =
    dataset.status === "published"
      ? `published, ${toilets(dataset.rowCount)}`
      : dataset.status === "skipped"
        ? "skipped"
        : "not published (see the alert above)";

  const line = (label: string, text: string, link = ""): string =>
    text === "" ? "" : `• *${label}:* ${present([text, link]).join(" · ")}`;

  return present([
    `*Toilet Map: the last ${DAILY_ACTIVITY_HOURS} hours*`,
    line(
      "To review",
      waiting,
      queue.count > 0
        ? adminLink(origin, "/admin/pending", plural(queue.count, "Review it", "Review them"))
        : "",
    ),
    line(
      "Feedback",
      feedback,
      adminLink(origin, "/admin/feedback", plural(activity.feedback, "Read it", "Read them")),
    ),
    line("Map", map),
    line("Reviewed", reviewed),
    line("Dataset", exported),
    adminLink(origin, "/admin", "Open the admin"),
  ]).join("\n");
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

/**
 * How far past a step the account-changes alert is still due. Changes saved at the same moment
 * can carry the count over a step before any of them reads it, and an account may save 20 a
 * minute (`RATE_LIMIT_WRITE` in wrangler.jsonc).
 */
const ACCOUNT_STEP_MARGIN = 20;

/**
 * The step ({@link isModerationAlertThreshold}, from {@link ACCOUNT_CHANGES_ALERT_FROM}) that an
 * account with `count` changes has just reached, or null.
 */
export const accountChangesStep = (count: number): number | null => {
  const lowest = Math.max(ACCOUNT_CHANGES_ALERT_FROM, count - ACCOUNT_STEP_MARGIN + 1);
  for (let step = count; step >= lowest; step--) {
    if (isModerationAlertThreshold(step)) return step;
  }
  return null;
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

/**
 * When this isolate last posted a daily-cap alert, per account, and an account-changes alert, per
 * account and step (by sub, never posted or logged).
 */
const accountWindows: Windows = new Map();
const MAX_WINDOW_ENTRIES = 1000;

/**
 * Posts `text` if `due` says so, given when this isolate last posted for `key`. Claims the
 * window before the request, so concurrent tasks do not all post, and gives it back if the post
 * fails.
 */
const postThrottled = async ({
  windows,
  key,
  due,
  at,
  ...message
}: {
  windows: Windows;
  key: string;
  due: (lastSentAt: number | null) => boolean;
  at: number;
  webhookUrl: string;
  alert: AlertName;
  text: string;
  fetchImpl?: FetchLike;
}): Promise<void> => {
  const previous = windows.get(key) ?? null;
  if (!due(previous)) return;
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
      logger.warn("Slack alert skipped", { alert, error: errorForLog(error, { message: false }) });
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
    const at = now();
    await postThrottled({
      windows: countedWindows,
      key: "queue",
      due: (last) => shouldSendModerationAlert(summary.count, last, at),
      at,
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
    const at = now();
    await postThrottled({
      windows: countedWindows,
      key: "feedback",
      due: (last) => shouldSendModerationAlert(count, last, at),
      at,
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
    const at = now();
    await postThrottled({
      windows: countedWindows,
      key: "removal",
      due: (last) => shouldSendModerationAlert(count, last, at),
      at,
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
  inBackground(c, "daily-cap", async (webhookUrl) => {
    const at = now();
    await postThrottled({
      windows: accountWindows,
      key: `cap ${sub}`,
      due: (last) => intervalElapsed(last, at),
      at,
      webhookUrl,
      alert: "daily-cap",
      text: dailyCapAlertText(cap, requestOrigin(c), looId),
      fetchImpl,
    });
  });

/**
 * After an account's change goes straight to the map: posts {@link accountChangesAlertText} when
 * its changes in the last {@link ACCOUNT_CHANGES_WINDOW_HOURS} hours reach a step
 * ({@link accountChangesStep}), once a step per isolate in that time.
 */
export const scheduleAccountChangesAlert = (
  c: AppContext,
  { sub, looId }: { sub: string; looId: string },
  fetchImpl?: FetchLike,
  now: () => number = Date.now,
): void =>
  inBackground(c, "account-changes", async (webhookUrl) => {
    const count = await c
      .get("looService")
      .countRecentChangesByAccount(sub, ACCOUNT_CHANGES_WINDOW_HOURS);
    const step = accountChangesStep(count);
    if (step === null) return;
    const at = now();
    await postThrottled({
      windows: accountWindows,
      key: `changes ${step} ${sub}`,
      due: (last) =>
        last === null || at - last >= ACCOUNT_CHANGES_WINDOW_HOURS * HOUR_SECONDS * 1000,
      at,
      webhookUrl,
      alert: "account-changes",
      text: accountChangesAlertText(count, requestOrigin(c), looId),
      fetchImpl,
    });
  });

/**
 * When the scheduled dataset export failed or refused to publish: posts
 * {@link exportAlertText}. Not throttled (the cron runs once a day). Awaited
 * by the cron, and never throws, so it cannot replace the export's own error.
 * Does nothing unless `MODERATION_SLACK_WEBHOOK` is set.
 */
export const sendExportAlert = async (
  env: Env,
  problem: ExportProblem,
  fetchImpl?: FetchLike,
): Promise<void> => {
  try {
    const webhookUrl = env.MODERATION_SLACK_WEBHOOK?.trim();
    if (!webhookUrl) return;
    const text = exportAlertText(problem, adminOriginFromEnv(env));
    await sendSlackText({ webhookUrl, alert: "export", text, fetchImpl });
  } catch (error) {
    logger.warn("Slack alert skipped", {
      alert: "export",
      error: errorForLog(error, { message: false }),
    });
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
    logger.warn("Slack alert skipped", {
      alert: "summary",
      error: errorForLog(error, { message: false }),
    });
  }
};

export const __moderationAlertTestUtils = {
  reset: () => {
    countedWindows.clear();
    accountWindows.clear();
  },
};
