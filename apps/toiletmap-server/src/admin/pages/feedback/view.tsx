/**
 * The feedback inbox (`/admin/feedback`): newest first, one card per message. Deleting needs
 * no separate page: a native disclosure (no script) holds the warning and the form.
 *
 * Hono JSX escapes every value, so submitted text and routes can never inject markup. The
 * email address is shown here only: the whole admin is behind `requireAdminAuth` and
 * `requireAdminRole`, and nothing else (logs, Slack) ever sees it.
 */
import type { FeedbackPage, FeedbackRow } from "../../../services/feedback/feedback.service";
import { Button, Notice, type NoticeTone, PageHeader, VisuallyHidden } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { TimeAgo } from "../../components/TimeAgo";
import { formatDateTime } from "../../utils/time";

/** Form field and value the delete POST must carry. */
export const FEEDBACK_DELETE_CONFIRM_FIELD = "confirm";
export const FEEDBACK_DELETE_CONFIRM_VALUE = "delete";

/** Fixed notice codes: the redirect carries a code, never free text. */
const NOTICES = {
  deleted: { tone: "success", text: "Deleted." },
  "not-found": {
    tone: "warning",
    text: "That message could not be found. It may already be deleted.",
  },
  "confirm-required": {
    tone: "warning",
    text: "Nothing was deleted. Open “Delete…” and press “Delete for good” to confirm.",
  },
} as const satisfies Record<string, { tone: NoticeTone; text: string }>;

export type NoticeCode = keyof typeof NOTICES;

const isNoticeCode = (code: string | undefined): code is NoticeCode =>
  code !== undefined && Object.hasOwn(NOTICES, code);

/** The inbox's URL for a page. Page 1 adds nothing. */
export const feedbackHref = (page: number) =>
  page > 1 ? `/admin/feedback?page=${page}` : "/admin/feedback";

/** A mailto: link that cannot add headers (cc, subject, body) to the message. */
export const mailtoHref = (email: string) =>
  `mailto:${encodeURIComponent(email).replace(/%40/g, "@")}`;

const Pagination = ({
  page,
  pageCount,
  total,
  label,
}: FeedbackPage & {
  /** Each nav landmark needs its own name. */
  label: string;
}) => (
  <nav class="admin-pagination" aria-label={label}>
    <p class="admin-muted">
      {total} {total === 1 ? "message" : "messages"} · Page {page} of {pageCount} · Newest first
    </p>
    {pageCount > 1 && (
      <p class="admin-actions">
        {page > 1 && (
          <Button href={feedbackHref(page - 1)} variant="secondary" rel="prev">
            Previous
          </Button>
        )}
        {page < pageCount && (
          <Button href={feedbackHref(page + 1)} variant="secondary" rel="next">
            Next
          </Button>
        )}
      </p>
    )}
  </nav>
);

const FeedbackCard = ({
  row,
  page,
  now,
  siteLink,
}: {
  row: FeedbackRow;
  /** The page the card is on, so a delete returns there. */
  page: number;
  now: Date;
  siteLink: (path: string) => string | null;
}) => {
  // Only a site path becomes a link; anything else (an app screen name) stays text.
  const routeHref = row.route.startsWith("/") ? siteLink(row.route) : null;
  // Tells each card's buttons apart for screen readers.
  const which = (
    <VisuallyHidden>
      {" "}
      (message sent{" "}
      {row.created_at ? formatDateTime(new Date(row.created_at)) : `with number ${row.id}`})
    </VisuallyHidden>
  );
  return (
    <li class="admin-card" id={`feedback-${row.id}`}>
      <p class="admin-pre">{row.feedback_text}</p>
      <p class="admin-meta">
        <span>
          Sent{" "}
          {row.created_at ? (
            <TimeAgo date={new Date(row.created_at)} now={now} />
          ) : (
            "at an unknown time"
          )}
        </span>
        {row.route && (
          <span>
            From{" "}
            {routeHref ? (
              <a href={routeHref} target="_blank" rel="noopener">
                <code>{row.route}</code>
                <VisuallyHidden> (opens in a new tab)</VisuallyHidden>
              </a>
            ) : (
              <code>{row.route}</code>
            )}
          </span>
        )}
        {row.email && <span>{row.email}</span>}
      </p>
      <div class="admin-actions admin-feedback__actions">
        {row.email && (
          <Button href={mailtoHref(row.email)} variant="secondary">
            Reply by email{which}
          </Button>
        )}
        <details class="admin-disclosure">
          <summary class="button button--secondary">Delete…{which}</summary>
          <div class="admin-disclosure__panel">
            <p>
              This deletes the message{row.email ? " and the email address with it" : ""}. It cannot
              be undone.
            </p>
            <form method="post" action={`/admin/feedback/${row.id}/delete`}>
              <input
                type="hidden"
                name={FEEDBACK_DELETE_CONFIRM_FIELD}
                value={FEEDBACK_DELETE_CONFIRM_VALUE}
              />
              {page > 1 && <input type="hidden" name="page" value={String(page)} />}
              <Button type="submit" variant="destructive">
                Delete for good{which}
              </Button>
            </form>
          </div>
        </details>
      </div>
    </li>
  );
};

export const FeedbackPageView = (props: {
  result: FeedbackPage;
  notice?: string;
  now: Date;
  siteLink: (path: string) => string | null;
}) => {
  const notice = isNoticeCode(props.notice) ? NOTICES[props.notice] : null;
  return Layout({
    title: "Feedback",
    children: (
      <>
        <PageHeader
          eyebrow="Inbox"
          title="Feedback"
          description="Messages from the site's feedback form and the app."
        />
        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
        {props.result.rows.length === 0 ? (
          <div class="admin-empty">
            <p class="admin-empty__title">No feedback.</p>
            <p>Messages sent from the site's feedback form and the app appear here.</p>
          </div>
        ) : (
          <>
            <Pagination {...props.result} label="Feedback pages" />
            <ol class="admin-list">
              {props.result.rows.map((row) => (
                <FeedbackCard
                  row={row}
                  page={props.result.page}
                  now={props.now}
                  siteLink={props.siteLink}
                />
              ))}
            </ol>
            <Pagination {...props.result} label="Feedback pages, bottom" />
          </>
        )}
      </>
    ),
  });
};
