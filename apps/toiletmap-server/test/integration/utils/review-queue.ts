import { expect } from "vitest";
import type { Env } from "../../../src/types";
import { getPrismaClient } from "../setup";
import { adminSessionHeaders } from "./session";
import { callApi } from "./test-client";

/** The review queue's HTML as an admin sees it; `query` is its query string, `?` included. */
export const queuePage = async (query = "", env: Partial<Env> = {}) => {
  const response = await callApi(
    `/admin/pending${query}`,
    { headers: adminSessionHeaders() },
    { env },
  );
  expect(response.status).toBe(200);
  return response.text();
};

/** One change's card in the queue's HTML (its meta line names the sender). */
export const cardFor = (html: string, changeId: string): string => {
  const card = new RegExp(
    `<li class="admin-card" id="change-${changeId}">[\\s\\S]*?</li>(?=<li class="admin-card"|</ol>)`,
  ).exec(html)?.[0];
  if (!card) throw new Error(`No card rendered for change ${changeId}`);
  return card;
};

/**
 * The reviewed-version token rendered into a change's approve form: an edit's approve-fields
 * form, or another change's approve form.
 */
export const renderedReviewedVersion = async (changeId: string): Promise<string> => {
  const form = new RegExp(
    `(?:action="/admin/pending/${changeId}/approve"|id="approve-fields-${changeId}")>[\\s\\S]*?name="reviewedUpdatedAt"[\\s\\S]*?value="([^"]*)"`,
  ).exec(await queuePage());
  if (!form) throw new Error(`No reviewed version rendered for change ${changeId}`);
  return form[1] ?? "";
};

/** Approves a change as an admin, as reviewed at `reviewedUpdatedAt` (absent: no check). */
export const approve = (id: string, reviewedUpdatedAt?: string) =>
  callApi(`/admin/pending/${id}/approve`, {
    method: "POST",
    headers: { ...adminSessionHeaders(), "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(
      reviewedUpdatedAt === undefined ? {} : { reviewedUpdatedAt },
    ).toString(),
  });

/** Rejects a change as an admin. */
export const reject = (id: string) =>
  callApi(`/admin/pending/${id}/reject`, { method: "POST", headers: adminSessionHeaders() });

/** A queued change's stored status. */
export const statusOf = async (id: string) =>
  (await getPrismaClient().pending_change.findUniqueOrThrow({ where: { id } })).status;
