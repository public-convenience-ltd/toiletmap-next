/**
 * Handlers for the feedback inbox: the list, and the delete POST, which must carry
 * `confirm=delete` (the form in the list's "Delete…" disclosure sends it). The page is view.tsx.
 */
import { parseFeedbackId } from "../../../services/feedback/feedback.service";
import type { AppContext } from "../../../types";
import { pageNumber } from "../../utils/params";
import { siteUrl } from "../../utils/site-url";
import {
  FEEDBACK_DELETE_CONFIRM_FIELD,
  FEEDBACK_DELETE_CONFIRM_VALUE,
  FeedbackPageView,
  feedbackHref,
  type NoticeCode,
} from "./view";

/** Back to the inbox page the form came from (the service clamps a page past the end). */
const redirectWithNotice = (c: AppContext, notice: NoticeCode, page = 1) => {
  const href = feedbackHref(page);
  return c.redirect(`${href}${href.includes("?") ? "&" : "?"}notice=${notice}`);
};

export const feedbackList = async (c: AppContext) => {
  const page = pageNumber.parse(c.req.query("page"));
  const result = await c.get("feedbackService").list({ page });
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
export const feedbackDeleteRedirect = (c: AppContext) => {
  const id = parseFeedbackId(c.req.param("id"));
  return c.redirect(id === null ? "/admin/feedback" : `/admin/feedback#feedback-${id}`);
};

export const feedbackDelete = async (c: AppContext) => {
  const body = await c.req.parseBody();
  const page = pageNumber.parse(body.page);
  const id = parseFeedbackId(c.req.param("id"));
  if (id === null) return redirectWithNotice(c, "not-found", page);

  if (body[FEEDBACK_DELETE_CONFIRM_FIELD] !== FEEDBACK_DELETE_CONFIRM_VALUE) {
    return redirectWithNotice(c, "confirm-required", page);
  }

  const deleted = await c.get("feedbackService").delete(id);
  return redirectWithNotice(c, deleted ? "deleted" : "not-found", page);
};
