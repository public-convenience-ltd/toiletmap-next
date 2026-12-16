/**
 * Handlers for the review queue: list, approve, approve chosen fields, reject. The page is
 * view.tsx; labels and value formatting are format.ts.
 */
import { z } from "zod";
import {
  approveChosenFields,
  approvePendingChange,
  type FieldChoice,
} from "../../../services/loo-write/approval";
import type { PendingOrder } from "../../../services/pending-change/pending-change.service";
import { getWriteMode } from "../../../services/write-mode";
import type { AppContext } from "../../../types";
import { logger } from "../../../utils/logger";
import { withNotice } from "../../utils/notices";
import { pageNumber } from "../../utils/params";
import { siteUrl } from "../../utils/site-url";
import { FIELD_LABELS, type FieldKey } from "./format";
import {
  type NoticeCode,
  PendingPageView,
  pendingHref,
  REVIEWED_VERSION_FIELD,
  TAKE_FIELD_PREFIX,
} from "./view";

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
  const page = await c.get("pendingChangeService").listForReview({
    page: pageNumber.parse(c.req.query("page")),
    order,
  });
  return c.html(
    PendingPageView({
      page,
      order,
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

  // The version the moderator reviewed. Absent (e.g. a scripted POST) means
  // no check; otherwise approval only applies to that exact version.
  const body = await formBody(c);
  const back = returnToFrom(body);
  const reviewedField = body[REVIEWED_VERSION_FIELD];
  const reviewedUpdatedAt = typeof reviewedField === "string" ? reviewedField : undefined;

  const result = await approvePendingChange(
    { looService: c.get("looService"), pendingChangeService: c.get("pendingChangeService") },
    id,
    user?.sub ?? "admin",
    reviewedUpdatedAt,
  );
  switch (result.status) {
    case "conflict":
      return redirectWithNotice(c, "conflict", back);
    case "duplicate_invalid":
      return redirectWithNotice(c, "duplicate-invalid", back);
    case "unreadable":
      return redirectWithNotice(c, "unreadable", back);
    case "not_found":
      return redirectWithNotice(c, "not-found", back);
    case "already_reviewed":
      return redirectWithNotice(c, "already-reviewed", back);
    case "approved":
    case "rejected":
      return redirectWithNotice(c, result.detail ?? "approved", back);
    default:
      return result satisfies never;
  }
};

const isFieldKey = (value: string): value is FieldKey => Object.hasOwn(FIELD_LABELS, value);

/**
 * The approve-fields form: the version reviewed, and for each field `take-<field>` the id of the
 * change to take it from ("" for neither). A field that is not one, two changes for one field,
 * or a value that is not a change id is refused (400): nothing is applied.
 */
export const approveFieldsForm = z
  .looseObject({ [REVIEWED_VERSION_FIELD]: z.string() })
  .transform((body, ctx) => {
    const choices: FieldChoice[] = [];
    for (const [key, value] of Object.entries(body)) {
      if (!key.startsWith(TAKE_FIELD_PREFIX)) continue;
      const field = key.slice(TAKE_FIELD_PREFIX.length);
      if (!isFieldKey(field)) {
        ctx.addIssue({ code: "custom", path: [key], message: "Not a field" });
      } else if (typeof value !== "string") {
        ctx.addIssue({ code: "custom", path: [key], message: "Take a field from one change" });
      } else if (value !== "") {
        if (z.uuid().safeParse(value).success) choices.push({ changeId: value, field });
        else ctx.addIssue({ code: "custom", path: [key], message: "Not a change id" });
      }
    }
    return {
      reviewedUpdatedAt: body[REVIEWED_VERSION_FIELD],
      choices,
      back: returnToFrom(body),
    };
  });

/** Approves the fields a moderator chose from one or more edits to a toilet. */
export const pendingApproveFields = async (
  c: AppContext,
  { reviewedUpdatedAt, choices, back }: z.output<typeof approveFieldsForm>,
) => {
  const user = c.get("user");
  const result = await approveChosenFields(
    { looService: c.get("looService"), pendingChangeService: c.get("pendingChangeService") },
    choices,
    user?.sub ?? "admin",
    reviewedUpdatedAt,
  );
  switch (result.status) {
    case "nothing_chosen":
      return redirectWithNotice(c, "nothing-chosen", back);
    case "refused":
      return redirectWithNotice(c, "choice-refused", back);
    case "conflict":
      return redirectWithNotice(c, "conflict", back);
    case "duplicate_invalid":
      return redirectWithNotice(c, "duplicate-invalid", back);
    case "unreadable":
      return redirectWithNotice(c, "unreadable", back);
    case "not_found":
      return redirectWithNotice(c, "not-found", back);
    case "already_reviewed":
      return redirectWithNotice(c, "already-reviewed", back);
    case "approved":
      return redirectWithNotice(
        c,
        result.detail === "approved" ? "approved-fields" : result.detail,
        back,
      );
    default:
      return result satisfies never;
  }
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
    .review(id, "rejected", user?.sub ?? "admin", (_tx, change) =>
      Promise.resolve({
        status: "rejected" as const,
        detail: change.ok ? null : { type: change.type, issues: change.issues },
      }),
    );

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
