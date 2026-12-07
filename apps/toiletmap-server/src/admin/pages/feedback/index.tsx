/**
 * Handlers for the feedback inbox: the list, and the delete POST, which must carry
 * `confirm=delete` (the form in the list's "Delete…" disclosure sends it). The page is view.tsx.
 */
import type { Context } from "hono";
import { parseFeedbackId } from "../../../services/feedback/feedback.service";
import type { AppVariables, Env } from "../../../types";
import { siteUrl } from "../../utils/site-url";
import {
  FEEDBACK_DELETE_CONFIRM_FIELD,
  FEEDBACK_DELETE_CONFIRM_VALUE,
  FeedbackPageView,
  feedbackHref,
  type NoticeCode,
} from "./view";

type AdminContext = Context<{ Bindings: Env; Variables: AppVariables }>;

/** Back to the inbox page the form came from (the service clamps a page past the end). */
const redirectWithNotice = (c: AdminContext, notice: NoticeCode, page = 1) => {
  const href = feedbackHref(page);
  return c.redirect(`${href}${href.includes("?") ? "&" : "?"}notice=${notice}`);
};

const parsePage = (value: unknown) => {
  const page = typeof value === "string" ? Number.parseInt(value, 10) : Number.NaN;
  return Number.isFinite(page) && page > 0 ? page : 1;
};

export const feedbackList = async (c: AdminContext) => {
  const result = await c.get("feedbackService").list({ page: parsePage(c.req.query("page")) });
  return c.html(
    FeedbackPageView({
      result,
      notice: c.req.query("notice"),
      now: new Date(),
      siteLink: (path) => siteUrl(c, path),
    }),
  );
};

/**
 * The old confirmation page's URL. Deleting now happens from the list, so old links go to the
 * message there (only a valid id reaches the URL).
 */
export const feedbackDeleteRedirect = (c: AdminContext) => {
  const id = parseFeedbackId(c.req.param("id"));
  return c.redirect(id === null ? "/admin/feedback" : `/admin/feedback#feedback-${id}`);
};

export const feedbackDelete = async (c: AdminContext) => {
  const body = await c.req.parseBody();
  const page = parsePage(body.page);
  const id = parseFeedbackId(c.req.param("id"));
  if (id === null) return redirectWithNotice(c, "not-found", page);

  if (body[FEEDBACK_DELETE_CONFIRM_FIELD] !== FEEDBACK_DELETE_CONFIRM_VALUE) {
    return redirectWithNotice(c, "confirm-required", page);
  }

  const deleted = await c.get("feedbackService").delete(id);
  return redirectWithNotice(c, deleted ? "deleted" : "not-found", page);
};
