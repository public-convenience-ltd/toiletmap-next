/**
 * The cron's Slack messages (src/services/export/scheduled.ts): the alert
 * when the scheduled export publishes nothing, the daily summary, and that
 * posting never changes how the run ends. The export itself is covered in
 * dataset-export-job.test.ts.
 *
 * The first group has no database to read, so its runs post no summary.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../../src/index";
import {
  DATASET_EXPORT_CRON,
  type ExportOutcome,
  handleScheduled,
} from "../../src/services/export";
import { type DailySummary, dailySummaryText } from "../../src/services/moderation-alert";
import type { Env } from "../../src/types";
import { createCapturingExecutionContext } from "../helpers/worker";
import { buildTestEnv } from "../integration/utils/env";
import { FakeR2Bucket } from "../integration/utils/r2-fake";

const WEBHOOK = "https://hooks.example/abc";
const ORIGIN = "https://toiletmap-server.gbtoiletmap.workers.dev";
const PANEL = `<${ORIGIN}/admin/loos|Check the dataset panel>`;
const FAILED = `*The daily dataset export failed.* The previous files are still published. ${PANEL}`;
const REFUSED = `*The daily dataset export was refused.* Its row count looked wrong, so the previous files are still published. ${PANEL}`;

const controller = { cron: DATASET_EXPORT_CRON, scheduledTime: Date.UTC(2026, 11, 7, 0, 17) };

const env = (overrides: Partial<Env> = {}) =>
  ({
    ENVIRONMENT: "production",
    AUTH0_REDIRECT_URI: `${ORIGIN}/admin/callback`,
    MODERATION_SLACK_WEBHOOK: WEBHOOK,
    ...overrides,
  }) as Env;

type FetchMock = ReturnType<typeof vi.fn<(url: string, init?: RequestInit) => Promise<Response>>>;

const okFetch = (): FetchMock => vi.fn(async () => new Response("ok"));

const posted = (fetchImpl: FetchMock): string[] =>
  fetchImpl.mock.calls.map(([, init]) => (JSON.parse(String(init?.body)) as { text: string }).text);

const failed: ExportOutcome = { status: "failed", message: "R2 put failed" };
const refused: ExportOutcome = {
  status: "refused",
  reason: "row-count-drop",
  message: "The row count fell from 100 to 10 (more than 20%), so nothing was published.",
  rowCount: 10,
  previousRowCount: 100,
};
const skipped: ExportOutcome = {
  status: "skipped",
  reason: "already-published-today",
  message: "Today's dataset (2026-12-07) is already published.",
};

beforeEach(() => {
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});
afterEach(() => vi.restoreAllMocks());

describe("handleScheduled: the export alert", () => {
  it("posts when the export failed, then throws as before", async () => {
    const fetchImpl = okFetch();
    await expect(
      handleScheduled(controller, env(), { exportDataset: async () => failed, fetchImpl }),
    ).rejects.toThrow("Dataset export failed: R2 put failed");
    expect(fetchImpl.mock.calls[0]?.[0]).toBe(WEBHOOK);
    expect(posted(fetchImpl)).toEqual([FAILED]);
  });

  it("posts when the export refused to publish, then throws as before", async () => {
    const fetchImpl = okFetch();
    await expect(
      handleScheduled(controller, env(), { exportDataset: async () => refused, fetchImpl }),
    ).rejects.toThrow(`Dataset export refused: ${refused.message}`);
    // The row counts stay in the logs and the error.
    expect(posted(fetchImpl)).toEqual([REFUSED]);
  });

  it("posts when the export throws before an outcome, then rethrows that error", async () => {
    const fetchImpl = okFetch();
    const original = new Error("connection refused");
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: () => Promise.reject(original),
        fetchImpl,
      }),
    ).rejects.toBe(original);
    expect(posted(fetchImpl)).toEqual([FAILED]);
  });

  it("posts when the real export cannot start (a bucket but no database)", async () => {
    const fetchImpl = okFetch();
    const bucket = new FakeR2Bucket();
    await expect(
      handleScheduled(controller, env({ EXPORTS: bucket.asBinding() }), { fetchImpl }),
    ).rejects.toThrow("No database connection string available for the dataset export.");
    expect(posted(fetchImpl)).toEqual([FAILED]);
  });

  it.each([
    ["answers 500", (): FetchMock => vi.fn(async () => new Response("no", { status: 500 }))],
    ["cannot be reached", (): FetchMock => vi.fn(() => Promise.reject(new Error("offline")))],
  ])("still throws the export's own error when the webhook %s", async (_case, makeFetch) => {
    const original = new Error("connection refused");
    const throwing = makeFetch();
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: () => Promise.reject(original),
        fetchImpl: throwing,
      }),
    ).rejects.toBe(original);
    expect(throwing).toHaveBeenCalledTimes(1);

    const refusing = makeFetch();
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: async () => refused,
        fetchImpl: refusing,
      }),
    ).rejects.toThrow(/^Dataset export refused: /);
    expect(refusing).toHaveBeenCalledTimes(1);
  });

  it("posts without a link when AUTH0_REDIRECT_URI is not a plain URL (preview)", async () => {
    const fetchImpl = okFetch();
    const preview = env({
      AUTH0_REDIRECT_URI: "https://*-toiletmap-server.gbtoiletmap.workers.dev/admin/callback",
    });
    await expect(
      handleScheduled(controller, preview, { exportDataset: async () => failed, fetchImpl }),
    ).rejects.toThrow(/failed/);
    expect(posted(fetchImpl)).toEqual([
      "*The daily dataset export failed.* The previous files are still published.",
    ]);
  });

  it("posts nothing, and still throws, when MODERATION_SLACK_WEBHOOK is unset", async () => {
    const fetchImpl = okFetch();
    const quiet = env({ MODERATION_SLACK_WEBHOOK: undefined });
    await expect(
      handleScheduled(controller, quiet, { exportDataset: async () => failed, fetchImpl }),
    ).rejects.toThrow("Dataset export failed: R2 put failed");
    await expect(
      handleScheduled(controller, env({ MODERATION_SLACK_WEBHOOK: "  " }), {
        exportDataset: async () => refused,
        fetchImpl,
      }),
    ).rejects.toThrow(/refused/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("posts nothing when the export was skipped", async () => {
    const fetchImpl = okFetch();
    await expect(
      handleScheduled(controller, env(), { exportDataset: async () => skipped, fetchImpl }),
    ).resolves.toBe(skipped);
    // The real export, with no bucket: skipped without touching the database.
    await expect(handleScheduled(controller, env(), { fetchImpl })).resolves.toMatchObject({
      status: "skipped",
      reason: "not-configured",
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("handleScheduled: the daily summary", () => {
  const numbers: Omit<DailySummary, "dataset"> = {
    activity: {
      added: 2,
      edits: 5,
      removals: 0,
      restores: 0,
      confirmations: 1,
      approved: 0,
      rejected: 0,
      feedback: 0,
    },
    queue: { count: 3, oldestAgeSeconds: 2 * 24 * 60 * 60 },
  };
  const quiet: Omit<DailySummary, "dataset"> = {
    activity: {
      added: 0,
      edits: 0,
      removals: 0,
      restores: 0,
      confirmations: 0,
      approved: 0,
      rejected: 0,
      feedback: 0,
    },
    queue: { count: 0, oldestAgeSeconds: null },
  };
  const summary = (dataset: DailySummary["dataset"]) =>
    dailySummaryText({ ...numbers, dataset }, ORIGIN);
  const published = {
    status: "published",
    manifest: { rowCount: 14203 },
    durationMs: 1200,
  } as ExportOutcome;

  it("posts the summary after a published export", async () => {
    const fetchImpl = okFetch();
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: async () => published,
        loadSummary: async () => numbers,
        fetchImpl,
      }),
    ).resolves.toBe(published);
    expect(posted(fetchImpl)).toEqual([
      [
        "*Toilet Map: the last 24 hours.*",
        "• 2 toilets added, 5 edits, 1 confirmed still there",
        "• 3 changes waiting for review (oldest 2 days)",
        "• Dataset export: published (14,203 toilets)",
        `<${ORIGIN}/admin|Open the admin>`,
      ].join("\n"),
    ]);
  });

  it("still posts the summary when the export fails, after the export alert", async () => {
    const fetchImpl = okFetch();
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: async () => failed,
        loadSummary: async () => numbers,
        fetchImpl,
      }),
    ).rejects.toThrow("Dataset export failed: R2 put failed");
    expect(posted(fetchImpl)).toEqual([FAILED, summary({ status: "failed" })]);
    expect(posted(fetchImpl)[1]).toContain("• Dataset export: failed (see the alert above)");
  });

  it("still posts the summary when the export refuses or throws before an outcome", async () => {
    const refusing = okFetch();
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: async () => refused,
        loadSummary: async () => numbers,
        fetchImpl: refusing,
      }),
    ).rejects.toThrow(/^Dataset export refused: /);
    expect(posted(refusing)).toEqual([REFUSED, summary({ status: "refused" })]);

    const throwing = okFetch();
    const original = new Error("connection refused");
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: () => Promise.reject(original),
        loadSummary: async () => numbers,
        fetchImpl: throwing,
      }),
    ).rejects.toBe(original);
    expect(posted(throwing)).toEqual([FAILED, summary({ status: "failed" })]);
  });

  it("reports a skipped export", async () => {
    const fetchImpl = okFetch();
    await handleScheduled(controller, env(), {
      exportDataset: async () => skipped,
      loadSummary: async () => numbers,
      fetchImpl,
    });
    expect(posted(fetchImpl)).toEqual([summary({ status: "skipped" })]);
  });

  it("posts nothing when nothing happened and nothing is waiting", async () => {
    const fetchImpl = okFetch();
    await handleScheduled(controller, env(), {
      exportDataset: async () => published,
      loadSummary: async () => quiet,
      fetchImpl,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [
      "the numbers cannot be read",
      { loadSummary: () => Promise.reject(new Error("database down")), fetchImpl: okFetch() },
    ],
    [
      "the webhook answers 500",
      {
        loadSummary: async () => numbers,
        fetchImpl: vi.fn(async () => new Response("no", { status: 500 })) as FetchMock,
      },
    ],
    [
      "the webhook cannot be reached",
      {
        loadSummary: async () => numbers,
        fetchImpl: vi.fn(() => Promise.reject(new Error("offline"))) as FetchMock,
      },
    ],
  ])("never fails the run when %s", async (_case, overrides) => {
    await expect(
      handleScheduled(controller, env(), { exportDataset: async () => published, ...overrides }),
    ).resolves.toBe(published);

    // Nor does it replace the export's own error.
    const original = new Error("connection refused");
    await expect(
      handleScheduled(controller, env(), {
        exportDataset: () => Promise.reject(original),
        ...overrides,
      }),
    ).rejects.toBe(original);
  });

  it("does not read the database when MODERATION_SLACK_WEBHOOK is unset", async () => {
    const fetchImpl = okFetch();
    const loadSummary = vi.fn(async () => numbers);
    await handleScheduled(controller, env({ MODERATION_SLACK_WEBHOOK: undefined }), {
      exportDataset: async () => published,
      loadSummary,
      fetchImpl,
    });
    await expect(
      handleScheduled(controller, env({ MODERATION_SLACK_WEBHOOK: undefined }), {
        exportDataset: async () => failed,
        loadSummary,
        fetchImpl,
      }),
    ).rejects.toThrow(/failed/);
    expect(loadSummary).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("scheduled(): the retention step", () => {
  it("fails the run when the retention step fails, without stopping the export", async () => {
    const { ctx, settle } = createCapturingExecutionContext();
    // No database: the export has no bucket so it skips; the retention step cannot connect.
    const env = buildTestEnv({ HYPERDRIVE: undefined, TEST_HYPERDRIVE: undefined });

    await expect(
      worker.scheduled({ ...controller, noRetry: () => undefined }, env, ctx),
    ).rejects.toThrow(/retention step/);

    const [exported, retention] = await settle();
    expect(exported).toMatchObject({ status: "fulfilled", value: { status: "skipped" } });
    expect(retention?.status).toBe("rejected");
  });
});

describe("scheduled(): the statistics snapshot step", () => {
  it("runs as a third step: failing marks the run, without stopping the export", async () => {
    const { ctx, settle } = createCapturingExecutionContext();
    // No database: the export skips (no bucket); retention and the snapshot cannot connect.
    const env = buildTestEnv({ HYPERDRIVE: undefined, TEST_HYPERDRIVE: undefined });

    await expect(
      worker.scheduled({ ...controller, noRetry: () => undefined }, env, ctx),
    ).rejects.toThrow();

    const results = await settle();
    expect(results).toHaveLength(3);
    const [exported, , snapshot] = results;
    expect(exported).toMatchObject({ status: "fulfilled", value: { status: "skipped" } });
    expect(snapshot).toMatchObject({ status: "rejected" });
    expect(String((snapshot as PromiseRejectedResult).reason)).toMatch(/statistics snapshot/);
  });
});
