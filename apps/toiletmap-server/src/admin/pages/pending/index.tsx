/**
 * Handlers for the review queue: list, approve, reject. The page is view.tsx; labels and
 * value formatting are format.ts.
 */
import {
  ApprovalConflictError,
  type ApprovalDetail,
  approvePendingChange,
  DuplicateInvalidError,
  UnreadablePayloadError,
} from "../../../services/loo-write/approval";
import {
  parseMutationPayload,
  parseRemovePayload,
  pendingPayloadIssues,
} from "../../../services/pending-change/payloads";
import type {
  PendingOrder,
  ReviewResult,
} from "../../../services/pending-change/pending-change.service";
import { getWriteMode } from "../../../services/write-mode";
import type { AppContext } from "../../../types";
import { logger } from "../../../utils/logger";
import { withNotice } from "../../utils/notices";
import { pageNumber } from "../../utils/params";
import { siteUrl } from "../../utils/site-url";
import { type NoticeCode, PendingPageView, pendingHref, REVIEWED_VERSION_FIELD } from "./view";

/** Oldest first unless the newest are asked for: it is a queue. */
const parseOrder = (value: unknown): PendingOrder => (value === "newest" ? "newest" : "oldest");

type ReturnTo = { page: number; order: PendingOrder };

/** The queue page an approve or reject form came from (hidden fields), so it returns there. */
const returnToFrom = (body: Record<string, unknown>): ReturnTo => ({
  page: pageNumber.parse(body.page),
  order: parseOrder(body.order),
});

const redirectWithNotice = (
  c: AppContext,
  notice: NoticeCode,
  back: ReturnTo = { page: 1, order: "oldest" },
) => c.redirect(withNotice(pendingHref(back.page, back.order), notice));

const formBody = async (c: AppContext): Promise<Record<string, unknown>> => {
  try {
    return await c.req.parseBody();
  } catch {
    return {};
  }
};

/** Approve and reject while the write kill switch is read-only: nothing changes. */
export const pendingReadOnly = async (c: AppContext) =>
  redirectWithNotice(c, "read-only", returnToFrom(await formBody(c)));

export const pendingList = async (c: AppContext) => {
  const order = parseOrder(c.req.query("order"));
  const page = await c.get("pendingChangeService").listPending({
    page: pageNumber.parse(c.req.query("page")),
    order,
  });

  // One read for every toilet on the page, and for the toilets removals say they duplicate.
  const ids = new Set<string>();
  for (const row of page.rows) {
    if (row.loo_id) ids.add(row.loo_id);
    if (row.type === "remove") {
      const removal = parseRemovePayload(row.payload);
      if (removal.ok && removal.fields.duplicateOf) ids.add(removal.fields.duplicateOf);
    }
  }
  const looService = c.get("looService");
  const loos = new Map(
    (ids.size ? await looService.getByIds([...ids]) : []).map((loo) => [loo.id, loo]),
  );

  // The public response has no area id, so changes that set an area need it read separately:
  // the toilet's area now (to skip an unchanged area) and the proposed area's name.
  const areaLooIds = new Set<string>();
  const areaIds = new Set<string>();
  for (const row of page.rows) {
    if (row.type !== "update" && row.type !== "create") continue;
    const payload = parseMutationPayload(row.payload);
    if (!payload.ok) continue;
    const { areaId } = payload.fields;
    if (areaId === undefined) continue;
    if (row.loo_id) areaLooIds.add(row.loo_id);
    if (typeof areaId === "string") areaIds.add(areaId);
  }
  const { looAreas, areaNames } =
    areaLooIds.size || areaIds.size
      ? await looService.getAreaContext([...areaLooIds], [...areaIds])
      : { looAreas: new Map<string, string | null>(), areaNames: new Map<string, string | null>() };

  const items = page.rows.map((row) => {
    const removal = row.type === "remove" ? parseRemovePayload(row.payload) : null;
    const duplicateOf = removal?.ok ? removal.fields.duplicateOf : null;
    return {
      row,
      current: row.loo_id ? loos.get(row.loo_id) : undefined,
      duplicate: duplicateOf ? loos.get(duplicateOf) : undefined,
      areas: {
        currentAreaId:
          row.loo_id && looAreas.has(row.loo_id) ? looAreas.get(row.loo_id) : undefined,
        areaNames,
      },
    };
  });

  return c.html(
    PendingPageView({
      page,
      order,
      items,
      notice: c.req.query("notice"),
      readOnly: (await getWriteMode(c.env)) === "read-only",
      now: new Date(),
      siteLink: (path) => siteUrl(c, path),
    }),
  );
};

export const pendingApprove = async (c: AppContext) => {
  const id = c.req.param("id");
  if (!id) {
    return c.text("Invalid id", 400);
  }
  const user = c.get("user");
  const pendingChangeService = c.get("pendingChangeService");
  const looService = c.get("looService");

  // The version the moderator reviewed. Absent (e.g. a scripted POST) means
  // no check; otherwise approval only applies to that exact version.
  const body = await formBody(c);
  const back = returnToFrom(body);
  const reviewedField = body[REVIEWED_VERSION_FIELD];
  const reviewedUpdatedAt = typeof reviewedField === "string" ? reviewedField : undefined;

  let result: ReviewResult<ApprovalDetail>;
  try {
    result = await approvePendingChange(
      looService,
      pendingChangeService,
      id,
      user?.sub ?? "admin",
      reviewedUpdatedAt,
    );
  } catch (error) {
    if (error instanceof ApprovalConflictError) return redirectWithNotice(c, "conflict", back);
    if (error instanceof DuplicateInvalidError) {
      return redirectWithNotice(c, "duplicate-invalid", back);
    }
    if (error instanceof UnreadablePayloadError) {
      logger.warn("Left a queued change pending: its payload could not be read", {
        changeId: error.change.id,
        type: error.change.type,
        issues: error.issues,
      });
      return redirectWithNotice(c, "unreadable", back);
    }
    throw error;
  }

  if (result.status === "not_found") return redirectWithNotice(c, "not-found", back);
  if (result.status === "already_reviewed") {
    return redirectWithNotice(c, "already-reviewed", back);
  }
  return redirectWithNotice(c, result.detail ?? "approved", back);
};

export const pendingReject = async (c: AppContext) => {
  const id = c.req.param("id");
  if (!id) {
    return c.text("Invalid id", 400);
  }
  const back = returnToFrom(await formBody(c));
  const user = c.get("user");
  // Note where an unreadable change failed, so a rejected one leaves a trace in the logs.
  const result = await c
    .get("pendingChangeService")
    .review(id, "rejected", user?.sub ?? "admin", (_tx, change) => {
      const issues = pendingPayloadIssues(change);
      return Promise.resolve({
        status: "rejected" as const,
        detail: issues && { type: change.type, issues },
      });
    });

  if (result.status === "not_found") return redirectWithNotice(c, "not-found", back);
  if (result.status === "already_reviewed") {
    return redirectWithNotice(c, "already-reviewed", back);
  }
  if (result.detail) {
    logger.warn("Rejected a queued change whose payload could not be read", {
      changeId: id,
      type: result.detail.type,
      issues: result.detail.issues,
    });
  }
  return redirectWithNotice(c, "rejected", back);
};
