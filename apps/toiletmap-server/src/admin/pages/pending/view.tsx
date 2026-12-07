/**
 * The review queue (`/admin/pending`): one card per change, oldest first by default. Each card
 * shows what kind of change it is, the toilet, when it was sent and by whom, only what would
 * change, and Approve / Reject. Never shows the submitter's IP or Auth0 sub.
 */
import type { Child } from "hono/jsx";
import type { LooResponse } from "../../../services/loo/types";
import type {
  PendingChangeRow,
  PendingOrder,
  PendingPage,
} from "../../../services/pending-change/pending-change.service";
import {
  Button,
  Notice,
  type NoticeTone,
  PageHeader,
  Tag,
  VisuallyHidden,
} from "../../components/ds";
import { Layout } from "../../components/Layout";
import { TimeAgo } from "../../components/TimeAgo";
import {
  asPayload,
  CHANGE_KIND_LABELS,
  categoryLabel,
  changedDays,
  changedSinceSubmission,
  changeKind,
  createValues,
  type DisplayValue,
  editChanges,
  type FieldChange,
  formatValue,
  parseRemovePayload,
  parseRestorePayload,
  REMOVAL_CATEGORY_LABELS,
  unchangedLabel,
} from "./format";

/**
 * Form field carrying the `updatedAt` of the record the moderator's preview was computed from.
 * An empty value means that record had no `updatedAt`.
 */
export const REVIEWED_VERSION_FIELD = "reviewedUpdatedAt";

/**
 * Fixed notice codes. The redirect carries only a code, never free text, so nothing
 * user-controlled is reflected into the page.
 */
export const NOTICES = {
  approved: { tone: "success", text: "Approved. The change is live." },
  "approved-noop": {
    tone: "success",
    text: "Approved. The toilet already matched it, so nothing changed.",
  },
  rejected: { tone: "success", text: "Rejected." },
  "loo-missing": {
    tone: "warning",
    text: "The toilet no longer exists, so the change was rejected. Nothing was created.",
  },
  conflict: {
    tone: "warning",
    text: "The toilet changed while you were reviewing it. Nothing was applied. Check the change again.",
  },
  "already-reviewed": {
    tone: "warning",
    text: "That change has already been reviewed. Nothing was applied.",
  },
  "not-found": { tone: "warning", text: "That change could not be found." },
  "duplicate-invalid": {
    tone: "warning",
    text: "The toilet this one duplicates no longer exists or has been removed. Nothing was applied. Reject the request, or ask for the right duplicate.",
  },
  malformed: { tone: "warning", text: "The change was malformed, so it was rejected." },
  "read-only": {
    tone: "warning",
    text: "Editing is paused (write_mode is read-only), so nothing was approved or rejected. See docs/runbooks/kill-switch.md.",
  },
} as const satisfies Record<string, { tone: NoticeTone; text: string }>;

export type NoticeCode = keyof typeof NOTICES;

export const isNoticeCode = (code: string | undefined): code is NoticeCode =>
  code !== undefined && Object.hasOwn(NOTICES, code);

export type QueueItem = {
  row: PendingChangeRow;
  /** The toilet as it is now (absent for a new toilet, or one that no longer exists). */
  current?: LooResponse;
  /** For a duplicate removal, the toilet it duplicates. */
  duplicate?: LooResponse;
};

export type PendingViewProps = {
  page: PendingPage;
  order: PendingOrder;
  items: QueueItem[];
  notice?: string;
  readOnly: boolean;
  now: Date;
  /** A link to a path on the public site, or null when the site URL is not set. */
  siteLink: (path: string) => string | null;
};

/** The queue's URL for a page and order. Oldest first is the default, so it adds nothing. */
export const pendingHref = (page: number, order: PendingOrder) => {
  const params = new URLSearchParams();
  if (page > 1) params.set("page", String(page));
  if (order === "newest") params.set("order", "newest");
  const query = params.toString();
  return query ? `/admin/pending?${query}` : "/admin/pending";
};

/* --------------------------------------------------------------- Values */

const Value = ({ value, highlight = [] }: { value: DisplayValue; highlight?: number[] }) =>
  value.kind === "text" ? (
    <span class="admin-pre">{value.text}</span>
  ) : (
    <ul class="admin-week">
      {value.days.map(({ day, hours }, index) => {
        const changed = highlight.includes(index);
        return (
          <li class={changed ? "admin-week__changed" : undefined}>
            <span>{day}</span>
            <span>
              {hours}
              {changed && <VisuallyHidden> (changed)</VisuallyHidden>}
            </span>
          </li>
        );
      })}
    </ul>
  );

/** "Now" and "Proposed" side by side, one row per changed field. */
const CompareTable = ({ changes }: { changes: FieldChange[] }) => (
  <table class="admin-compare">
    <thead>
      <tr>
        <td />
        <th scope="col">Now</th>
        <th scope="col">Proposed</th>
      </tr>
    </thead>
    <tbody>
      {changes.map((change) => (
        <tr>
          <th scope="row">{change.label}</th>
          <td class="admin-compare__now">
            <Value value={formatValue(change.key, change.before)} />
          </td>
          <td class="admin-compare__proposed">
            <Value
              value={formatValue(change.key, change.after)}
              highlight={changedDays(change.before, change.after)}
            />
          </td>
        </tr>
      ))}
    </tbody>
  </table>
);

/** Label and value pairs (a new toilet, a removal, a restore). */
const Pairs = ({ pairs }: { pairs: Array<{ label: string; value: Child }> }) => (
  <dl class="admin-pairs">
    {pairs.map(({ label, value }) => (
      <>
        <dt>{label}</dt>
        <dd>{value}</dd>
      </>
    ))}
  </dl>
);

const Muted = ({ children }: { children: Child }) => <p class="admin-muted">{children}</p>;

const Problem = ({ children }: { children: Child }) => <p class="admin-warning">{children}</p>;

const MISSING_TOILET = "This toilet no longer exists. Approving rejects the change.";

/* ----------------------------------------------------------------- Bodies */

const EditBody = ({ row, current }: QueueItem) => {
  if (!current) return <Problem>{MISSING_TOILET}</Problem>;
  const { changes, unchanged } = editChanges(asPayload(row.payload), current);
  if (changes.length === 0) {
    return <Muted>Every field already matches the toilet. Approving changes nothing.</Muted>;
  }
  const note = unchangedLabel(unchanged);
  return (
    <>
      <CompareTable changes={changes} />
      {note && <Muted>{note}</Muted>}
    </>
  );
};

const CreateBody = ({ row }: QueueItem) => {
  const values = createValues(asPayload(row.payload));
  if (values.length === 0) return <Problem>This new toilet has no details. Reject it.</Problem>;
  return (
    <Pairs
      pairs={values.map((value) => ({
        label: value.label,
        value: <Value value={formatValue(value.key, value.after)} />,
      }))}
    />
  );
};

const statusText = (loo: LooResponse) => {
  if (loo.active === true) return "On the map";
  const category = categoryLabel(loo.removalCategory);
  return category ? `Removed (${category})` : "Removed";
};

const RemovalBody = ({ row, current, duplicate }: QueueItem) => {
  // An edit that takes the toilet off the map is shown as the edit it is.
  if (row.type === "update") return <EditBody row={row} current={current} />;

  const payload = parseRemovePayload(row.payload);
  if (!payload) return <Problem>This removal request is malformed. Reject it.</Problem>;

  const pairs: Array<{ label: string; value: Child }> = [
    { label: "Reason", value: REMOVAL_CATEGORY_LABELS[payload.reason] },
  ];
  if (payload.details) {
    pairs.push({ label: "Details", value: <span class="admin-pre">{payload.details}</span> });
  }
  if (payload.duplicateOf) {
    pairs.push({
      label: "Duplicate of",
      value: (
        <a href={`/admin/loos/${payload.duplicateOf}`}>{duplicate?.name || payload.duplicateOf}</a>
      ),
    });
  }
  return (
    <>
      <Pairs pairs={pairs} />
      {!current && <Problem>{MISSING_TOILET}</Problem>}
      {current && current.active !== true && (
        <Muted>Already removed ({statusText(current)}). Approving changes nothing.</Muted>
      )}
    </>
  );
};

const RestoreBody = ({ row, current }: QueueItem) => {
  const { details } = parseRestorePayload(row.payload);
  return (
    <>
      <Pairs
        pairs={[
          {
            label: "Details",
            value: details ? <span class="admin-pre">{details}</span> : "None given",
          },
          ...(current ? [{ label: "Status", value: statusText(current) }] : []),
        ]}
      />
      {!current && <Problem>{MISSING_TOILET}</Problem>}
      {current?.active === true && <Muted>Already on the map. Approving changes nothing.</Muted>}
    </>
  );
};

/* ------------------------------------------------------------------ Card */

const toiletName = ({ row, current }: QueueItem) => {
  if (current?.name) return current.name;
  if (row.type === "create") return asPayload(row.payload).name || "Unnamed toilet";
  return row.loo_id ? "Unnamed toilet" : "Unknown toilet";
};

const ReviewCard = ({ item, props }: { item: QueueItem; props: PendingViewProps }) => {
  const { row, current } = item;
  const kind = changeKind(row);
  const kindLabel = CHANGE_KIND_LABELS[kind];
  const name = toiletName(item);
  const siteHref = row.loo_id ? props.siteLink(`/loos/${row.loo_id}`) : null;
  const stale = changedSinceSubmission(row.base_updated_at, current?.updatedAt);
  const accessibleName = `${kindLabel.toLowerCase()}: ${name}`;
  const returnFields = (
    <>
      {props.page.page > 1 && <input type="hidden" name="page" value={String(props.page.page)} />}
      {props.order === "newest" && <input type="hidden" name="order" value="newest" />}
    </>
  );

  return (
    <li class="admin-card" id={`change-${row.id}`}>
      <div class="admin-review__head">
        <Tag>{kindLabel}</Tag>
        <h2 class="admin-review__title">
          {row.loo_id ? <a href={`/admin/loos/${row.loo_id}`}>{name}</a> : name}
        </h2>
        <p class="admin-meta">
          <span>
            Sent <TimeAgo date={new Date(row.submitted_at)} now={props.now} /> by{" "}
            <strong>{row.submitted_by ?? "Anonymous"}</strong>
          </span>
          {siteHref && (
            <a href={siteHref} target="_blank" rel="noopener">
              Open on the site<VisuallyHidden> (opens in a new tab)</VisuallyHidden>
            </a>
          )}
        </p>
      </div>

      {stale && (
        <Notice tone="warning" compact announce="off">
          This toilet has changed since this was sent. Check before approving.
        </Notice>
      )}

      <div class="admin-review__body">
        {kind === "create" && <CreateBody {...item} />}
        {kind === "edit" && <EditBody {...item} />}
        {kind === "removal" && <RemovalBody {...item} />}
        {kind === "restore" && <RestoreBody {...item} />}
      </div>

      <div class="admin-actions admin-review__actions">
        <form method="post" action={`/admin/pending/${row.id}/approve`}>
          {row.type !== "create" && (
            <input type="hidden" name={REVIEWED_VERSION_FIELD} value={current?.updatedAt ?? ""} />
          )}
          {returnFields}
          <Button type="submit" disabled={props.readOnly}>
            Approve<VisuallyHidden> {accessibleName}</VisuallyHidden>
          </Button>
        </form>
        <form method="post" action={`/admin/pending/${row.id}/reject`}>
          {returnFields}
          <Button type="submit" variant="secondary" disabled={props.readOnly}>
            Reject<VisuallyHidden> {accessibleName}</VisuallyHidden>
          </Button>
        </form>
      </div>
    </li>
  );
};

/* ------------------------------------------------------------------ Page */

const QueueNav = ({ page, order }: { page: PendingPage; order: PendingOrder }) => (
  <nav class="admin-pagination" aria-label="Review queue pages">
    <p class="admin-muted">
      {page.total} pending {page.total === 1 ? "change" : "changes"} · Page {page.page} of{" "}
      {page.pageCount} ·{" "}
      {order === "oldest" ? (
        <>
          <strong aria-current="true">Oldest first</strong> ·{" "}
          <a href={pendingHref(1, "newest")}>Newest first</a>
        </>
      ) : (
        <>
          <a href={pendingHref(1, "oldest")}>Oldest first</a> ·{" "}
          <strong aria-current="true">Newest first</strong>
        </>
      )}
    </p>
    {page.pageCount > 1 && (
      <p class="admin-actions">
        {page.page > 1 && (
          <Button href={pendingHref(page.page - 1, order)} variant="secondary" rel="prev">
            Previous
          </Button>
        )}
        {page.page < page.pageCount && (
          <Button href={pendingHref(page.page + 1, order)} variant="secondary" rel="next">
            Next
          </Button>
        )}
      </p>
    )}
  </nav>
);

export const PendingPageView = (props: PendingViewProps) => {
  const notice = isNoticeCode(props.notice) ? NOTICES[props.notice] : null;
  return Layout({
    title: "Pending changes",
    children: (
      <>
        <PageHeader
          eyebrow="Review queue"
          title="Pending changes"
          description="Changes from people who are not signed in, or are blocked. Approve to put a change live."
        />
        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
        {props.readOnly && (
          <Notice tone="warning" announce="off">
            Editing is paused (write_mode is read-only). You cannot approve or reject until it is
            turned back on. See docs/runbooks/kill-switch.md.
          </Notice>
        )}
        {props.items.length === 0 ? (
          <div class="admin-empty">
            <p class="admin-empty__title">Nothing to review.</p>
            <p>Changes from people who are not signed in, or are blocked, appear here.</p>
          </div>
        ) : (
          <>
            <QueueNav page={props.page} order={props.order} />
            <ol class="admin-list">
              {props.items.map((item) => (
                <ReviewCard item={item} props={props} />
              ))}
            </ol>
            <QueueNav page={props.page} order={props.order} />
          </>
        )}
      </>
    ),
  });
};
