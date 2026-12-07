/**
 * Admin feedback inbox: newest first, paginated, with a two-step delete
 * (a confirmation page, then a POST that must carry `confirm=delete`).
 *
 * Every value is interpolated through `hono/html`, which escapes it, so
 * submitted text can never inject markup. The email address is shown here
 * only: the whole admin area is behind `requireAdminAuth` +
 * `requireAdminRole`, and nothing else (logs, Slack) ever sees it.
 */
import type { Context } from "hono";
import { html } from "hono/html";
import { type FeedbackRow, parseFeedbackId } from "../../../services/feedback/feedback.service";
import type { AppVariables, Env } from "../../../types";
import { Button, Notice, PageHeader } from "../../components/ds";
import { Layout } from "../../components/Layout";

type AdminContext = Context<{ Bindings: Env; Variables: AppVariables }>;

/** Form field and value the delete POST must carry. */
const FEEDBACK_DELETE_CONFIRM_FIELD = "confirm";
const FEEDBACK_DELETE_CONFIRM_VALUE = "delete";

const formatDate = (d: Date | null) =>
  d
    ? new Intl.DateTimeFormat("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Europe/London",
      }).format(new Date(d))
    : "Unknown date";

/** Fixed notice codes: the redirect carries a code, never free text. */
const NOTICES = {
  deleted: { tone: "success", text: "Feedback deleted." },
  "not-found": {
    tone: "warning",
    text: "That feedback could not be found. It may already be deleted.",
  },
  "confirm-required": {
    tone: "warning",
    text: "Nothing was deleted: confirm the deletion on the confirmation page.",
  },
} as const;

type NoticeCode = keyof typeof NOTICES;

const redirectWithNotice = (c: AdminContext, notice: NoticeCode) =>
  c.redirect(`/admin/feedback?notice=${notice}`);

const NoticeBanner = (code: string | undefined) => {
  if (!code || !Object.hasOwn(NOTICES, code)) return "";
  const notice = NOTICES[code as NoticeCode];
  return Notice({ tone: notice.tone, children: notice.text });
};

const parsePage = (value: string | undefined) => {
  const page = Number.parseInt(value ?? "", 10);
  return Number.isFinite(page) && page > 0 ? page : 1;
};

const pageHref = (page: number) => `/admin/feedback?page=${page}`;

const Pagination = ({
  page,
  pageCount,
  total,
}: {
  page: number;
  pageCount: number;
  total: number;
}) =>
  html`<nav class="admin-pagination" aria-label="Feedback pages">
    <p class="admin-muted">${total} ${total === 1 ? "message" : "messages"} · Page ${page} of ${pageCount} · Newest first</p>
    ${
      pageCount > 1
        ? html`<p class="admin-actions">
            ${page > 1 ? Button({ href: pageHref(page - 1), variant: "secondary", rel: "prev", children: "Previous" }) : ""}
            ${page < pageCount ? Button({ href: pageHref(page + 1), variant: "secondary", rel: "next", children: "Next" }) : ""}
          </p>`
        : ""
    }
  </nav>`;

const FeedbackMeta = (row: FeedbackRow) => html`<dl class="admin-dl admin-dl--inline">
  <div><dt>Received</dt><dd>${formatDate(row.created_at)}</dd></div>
  <div><dt>From</dt><dd>${row.route || "—"}</dd></div>
  <div><dt>Email</dt><dd>${row.email ?? "Not given"}</dd></div>
</dl>`;

export const feedbackList = async (c: AdminContext) => {
  const result = await c.get("feedbackService").list({ page: parsePage(c.req.query("page")) });

  return c.html(
    Layout({
      title: "Feedback",
      children: html`
        ${PageHeader({ eyebrow: "Inbox", title: "Feedback" })}
        ${NoticeBanner(c.req.query("notice"))}

        ${
          result.rows.length === 0
            ? html`<div class="admin-empty"><p>No feedback yet.</p></div>`
            : html`${Pagination(result)}
                <ol class="admin-list">
                  ${result.rows.map(
                    (row) => html`<li class="admin-card" id="feedback-${row.id}">
                      <p class="admin-pre">${row.feedback_text}</p>
                      ${FeedbackMeta(row)}
                      <div class="admin-actions">
                        ${Button({ href: `/admin/feedback/${row.id}/delete`, variant: "secondary", children: "Delete…" })}
                      </div>
                    </li>`,
                  )}
                </ol>
                ${Pagination(result)}`
        }
      `,
    }),
  );
};

/** Confirmation step: shows the message and a POST form that carries the confirm field. */
export const feedbackDeleteConfirm = async (c: AdminContext) => {
  const id = parseFeedbackId(c.req.param("id"));
  const row = id === null ? null : await c.get("feedbackService").getById(id);
  if (!row) return redirectWithNotice(c, "not-found");

  return c.html(
    Layout({
      title: "Delete feedback",
      children: html`
        ${PageHeader({ eyebrow: "Feedback", title: "Delete this feedback?" })}
        <div class="admin-card">
          <p class="admin-pre">${row.feedback_text}</p>
          ${FeedbackMeta(row)}
        </div>
        <p>This permanently deletes the message${row.email ? " and the email address stored with it" : ""}. It cannot be undone.</p>
        <form method="POST" action="/admin/feedback/${row.id}/delete" class="admin-actions">
          <input type="hidden" name="${FEEDBACK_DELETE_CONFIRM_FIELD}" value="${FEEDBACK_DELETE_CONFIRM_VALUE}" />
          ${Button({ type: "submit", variant: "destructive", children: "Delete permanently" })}
          ${Button({ href: "/admin/feedback", variant: "secondary", children: "Cancel" })}
        </form>
      `,
    }),
  );
};

export const feedbackDelete = async (c: AdminContext) => {
  const id = parseFeedbackId(c.req.param("id"));
  if (id === null) return redirectWithNotice(c, "not-found");

  const body = await c.req.parseBody();
  if (body[FEEDBACK_DELETE_CONFIRM_FIELD] !== FEEDBACK_DELETE_CONFIRM_VALUE) {
    return redirectWithNotice(c, "confirm-required");
  }

  const deleted = await c.get("feedbackService").delete(id);
  return redirectWithNotice(c, deleted ? "deleted" : "not-found");
};
