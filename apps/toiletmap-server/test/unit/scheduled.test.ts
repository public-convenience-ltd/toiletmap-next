/**
 * The cron's Slack alerts (src/services/export/scheduled.ts): what is posted
 * when the scheduled export publishes nothing, and that posting never changes
 * how the run ends. The export itself is covered in dataset-export-job.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DATASET_EXPORT_CRON,
  type ExportOutcome,
  handleScheduled,
} from "../../src/services/export";
import type { Env } from "../../src/types";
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
