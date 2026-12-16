/**
 * The review queue (`/admin/pending`): one card per change, oldest first by default. Each card
 * shows what kind of change it is, the toilet, when it was sent and by whom, only what would
 * change (a move with its distance and direction, a new toilet with the toilets near it), what
 * changed on the toilet since it was sent, other changes to the same toilet that are waiting,
 * and Approve / Reject. Never shows the submitter's IP or Auth0 sub.
 */
import type { Child } from "hono/jsx";
import { MAX_DIRECT_MOVE_METRES } from "../../../common/constants";
import { UNNAMED_CONTRIBUTOR_LABEL } from "../../../services/loo/mappers";
import type { Coordinates, LooResponse } from "../../../services/loo/types";
import { isLargeMove } from "../../../services/loo-write/write-guards";
import type { PayloadIssue, PendingChange } from "../../../services/pending-change/payloads";
import type {
  NearbyToilets,
  PendingOrder,
  ReviewItem,
  ReviewPage,
} from "../../../services/pending-change/pending-change.service";
import { Button, Notice, PageHeader, Tag, VisuallyHidden } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { Pager } from "../../components/Pager";
import { TimeAgo } from "../../components/TimeAgo";
import { findNotice, type NoticeTable } from "../../utils/notices";
import {
  CHANGE_KIND_LABELS,
  categoryLabel,
  changedDays,
  changedSinceSubmission,
  changedSinceText,
  changeKind,
  createValues,
  type DisplayValue,
  distanceText,
  editChanges,
  type FieldChange,
  type FieldKey,
  formatValue,
  issueSummary,
  mapViewPath,
  moveText,
  nearbyText,
  REMOVAL_CATEGORY_LABELS,
  sameToiletText,
  unchangedLabel,
} from "./format";

/**
 * Form field carrying the `updatedAt` of the record the moderator's preview was computed from.
 * An empty value means that record had no `updatedAt`.
 */
export const REVIEWED_VERSION_FIELD = "reviewedUpdatedAt";

/** Fixed notice codes (see utils/notices.ts). */
const NOTICES = {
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
  unreadable: {
    tone: "warning",
    text: "The change could not be read, so nothing was applied. It has been left in the queue.",
  },
  "read-only": {
    tone: "warning",
    text: "Editing is paused (write_mode is read-only), so nothing was approved or rejected. See docs/runbooks/kill-switch.md.",
  },
} as const satisfies NoticeTable;

export type NoticeCode = keyof typeof NOTICES;

export type PendingViewProps = {
  page: ReviewPage;
  order: PendingOrder;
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

/** A point, when a value is one. */
const asPoint = (value: unknown): Coordinates | null =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as Coordinates).lat === "number" &&
  typeof (value as Coordinates).lng === "number"
    ? (value as Coordinates)
    : null;

type SiteLink = PendingViewProps["siteLink"];

/** A link to the public map centred on `point`, or null when the site URL is not set. */
const mapLink = (point: Coordinates, siteLink: SiteLink) => {
  const href = siteLink(mapViewPath(point));
  return href ? (
    <a href={href} target="_blank" rel="noopener">
      Open the proposed location on the map<VisuallyHidden> (opens in a new tab)</VisuallyHidden>
    </a>
  ) : null;
};

/**
 * Under a proposed location: for a move, how far and which way, and whether that is over the
 * limit for a direct move; and a link to the spot on the map.
 */
const LocationDetails = ({
  before,
  after,
  siteLink,
}: {
  before: unknown;
  after: unknown;
  siteLink: SiteLink;
}) => {
  const from = asPoint(before);
  const to = asPoint(after);
  if (!to) return null;
  const link = mapLink(to, siteLink);
  if (!from && !link) return null;
  return (
    <ul class="admin-sublist">
      {from && (
        <li>
          {moveText(from, to)}
          {isLargeMove(from, to) && ` (more than ${MAX_DIRECT_MOVE_METRES} m)`}
        </li>
      )}
      {link && <li>{link}</li>}
    </ul>
  );
};

/** "Now" and "Proposed" side by side, one row per changed field. */
const CompareTable = ({ changes, siteLink }: { changes: FieldChange[]; siteLink: SiteLink }) => (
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
            {change.key === "location" && (
              <LocationDetails before={change.before} after={change.after} siteLink={siteLink} />
            )}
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

/**
 * A change whose stored payload the current schema refuses (services/pending-change/payloads.ts),
 * and where it failed: field paths and Zod codes, never stored values or key names.
 */
const Unreadable = ({ issues }: { issues: PayloadIssue[] }) => (
  <>
    <Problem>
      This change could not be read, so it cannot be applied. Approving leaves it in the queue; you
      can reject it.
    </Problem>
    <Muted>Where it failed: {issueSummary(issues)}</Muted>
  </>
);

/* ----------------------------------------------------------------- Bodies */

/** A change of one type, and what its card shows beside it. */
type BodyProps<T extends PendingChange["type"]> = Omit<ReviewItem, "change"> & {
  change: Extract<PendingChange, { type: T }>;
  siteLink: SiteLink;
};

const EditBody = ({ change, current, areas, siteLink }: BodyProps<"update">) => {
  if (!change.ok) return <Unreadable issues={change.issues} />;
  if (!current) return <Problem>{MISSING_TOILET}</Problem>;
  const { changes, unchanged } = editChanges(change.fields, current, areas);
  if (changes.length === 0) {
    return <Muted>Every field already matches the toilet. Approving changes nothing.</Muted>;
  }
  const note = unchangedLabel(unchanged);
  return (
    <>
      <CompareTable changes={changes} siteLink={siteLink} />
      {note && <Muted>{note}</Muted>}
    </>
  );
};

/** A stored create with no location (queued before POST required one). */
const hasNoLocation = (payload: unknown) =>
  typeof payload === "object" && payload !== null && !("location" in payload && payload.location);

/** The toilets already on the map near a new one, each linked to its admin page. */
const Nearby = ({ nearby }: { nearby: NearbyToilets }) => (
  <>
    <p>{nearbyText(nearby.count)}</p>
    {nearby.nearest.length > 0 && (
      <ul class="admin-sublist">
        {nearby.nearest.map((loo) => (
          <li>
            <a href={`/admin/loos/${loo.id}`}>{loo.name || "Unnamed toilet"}</a>,{" "}
            {distanceText(loo.distance)} away
          </li>
        ))}
        {nearby.count > nearby.nearest.length && (
          <li>and {nearby.count - nearby.nearest.length} more</li>
        )}
      </ul>
    )}
  </>
);

const CreateBody = ({ change, areas, nearby, siteLink }: BodyProps<"create">) => {
  if (!change.ok) {
    if (hasNoLocation(change.payload)) {
      return (
        <Problem>
          This new toilet has no location, so it cannot be added. Approving leaves it in the queue;
          reject it.
        </Problem>
      );
    }
    return <Unreadable issues={change.issues} />;
  }
  // A readable create has a location, so there is always something to list.
  const values = createValues(change.fields, areas);
  return (
    <>
      <Pairs
        pairs={values.map((value) => ({
          label: value.label,
          value: (
            <>
              <Value value={formatValue(value.key, value.after)} />
              {value.key === "location" && (
                <LocationDetails before={null} after={value.after} siteLink={siteLink} />
              )}
            </>
          ),
        }))}
      />
      {nearby && <Nearby nearby={nearby} />}
    </>
  );
};

const statusText = (loo: LooResponse) => {
  if (loo.active === true) return "On the map";
  const category = categoryLabel(loo.removalCategory);
  return category ? `Removed (${category})` : "Removed";
};

const RemovalBody = ({ change, current, duplicate }: BodyProps<"remove">) => {
  if (!change.ok) return <Unreadable issues={change.issues} />;
  const payload = change.fields;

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

const RestoreBody = ({ change, current }: BodyProps<"restore">) => {
  if (!change.ok) return <Unreadable issues={change.issues} />;
  const { details } = change.fields;
  return (
    <>
      <Pairs
        pairs={[
          {
            label: "Details",
            value: details ? <span class="admin-pre">{details}</span> : "None given",
          },
          ...(current ? [{ label: "Status", value: statusText(current) }] : []),
          // Why it was removed: approving clears it.
          ...(current?.removalReason
            ? [
                {
                  label: "Removal reason",
                  value: <span class="admin-pre">{current.removalReason}</span>,
                },
              ]
            : []),
        ]}
      />
      {!current && <Problem>{MISSING_TOILET}</Problem>}
      {current?.active === true && <Muted>Already on the map. Approving changes nothing.</Muted>}
    </>
  );
};

/* ------------------------------------------------------------------ Card */

const toiletName = ({ change, current }: ReviewItem) => {
  if (current?.name) return current.name;
  if (change.type === "create") {
    return (change.ok ? change.fields.name : change.name) || "Unnamed toilet";
  }
  if (current) return "Unnamed toilet";
  return change.loo_id ? "Deleted toilet" : "Unknown toilet";
};

/**
 * Who sent the change: their contributor name, or null when they were not signed in. A
 * signed-in user with no nickname or name is recorded under their Auth0 sub
 * (extractContributor falls back to it), which this page never shows.
 */
const submitterName = (change: PendingChange): string | null => {
  if (!change.submitted_by) return null;
  if (change.submitter_sub && change.submitted_by === change.submitter_sub) {
    return UNNAMED_CONTRIBUTOR_LABEL;
  }
  return change.submitted_by;
};

/**
 * Why a signed-in person's change was queued, when what is stored shows it: a move of more than
 * MAX_DIRECT_MOVE_METRES. Being blocked, the daily cap, queue mode and an unconfirmed block
 * status are not stored, so nothing is said for them.
 */
const queuedBecause = ({ change, current }: ReviewItem): string | null => {
  if (!change.submitter_sub || change.type !== "update" || !change.ok) return null;
  return isLargeMove(current?.location, change.fields.location)
    ? `Queued as a move of more than ${MAX_DIRECT_MOVE_METRES} m`
    : null;
};

/** The fields a change sets itself, to mark those that also changed on the toilet. */
const ownFields = (change: PendingChange): FieldKey[] =>
  change.type === "update" && change.ok
    ? (Object.keys(change.fields) as FieldKey[]).filter((key) => change.fields[key] !== undefined)
    : [];

const ReviewCard = ({ item, props }: { item: ReviewItem; props: PendingViewProps }) => {
  const { change, current } = item;
  const kind = changeKind(change);
  const kindLabel = CHANGE_KIND_LABELS[kind];
  const name = toiletName(item);
  // Link to the toilet only while it exists.
  const looId = current ? change.loo_id : null;
  const siteHref = looId ? props.siteLink(`/loos/${looId}`) : null;
  const stale = changedSinceSubmission(change.base_updated_at, current?.updatedAt);
  const accessibleName = `${kindLabel.toLowerCase()}: ${name}`;
  const reason = queuedBecause(item);
  const sender = submitterName(change);
  const returnFields = (
    <>
      {props.page.page > 1 && <input type="hidden" name="page" value={String(props.page.page)} />}
      {props.order === "newest" && <input type="hidden" name="order" value="newest" />}
    </>
  );

  return (
    <li class="admin-card" id={`change-${change.id}`}>
      <div class="admin-review__head">
        <Tag>{kindLabel}</Tag>
        <h2 class="admin-review__title">
          {looId ? <a href={`/admin/loos/${looId}`}>{name}</a> : name}
        </h2>
        <p class="admin-meta">
          <span>
            Sent <TimeAgo date={new Date(change.submitted_at)} now={props.now} />
            {sender && (
              <>
                {" "}
                by <strong>{sender}</strong>
              </>
            )}
          </span>
          {!sender && (
            <span>
              <strong>Not signed in</strong>
            </span>
          )}
          {reason && <span>{reason}</span>}
          {siteHref && (
            <a href={siteHref} target="_blank" rel="noopener">
              Open on the site<VisuallyHidden> (opens in a new tab)</VisuallyHidden>
            </a>
          )}
        </p>
      </div>

      {stale && (
        <Notice tone="warning" compact announce="off">
          {changedSinceText(item.changedSince, ownFields(change))}
        </Notice>
      )}

      {/* Approved out of order, an earlier change would replace this one's values. */}
      {item.sameToilet && (
        <Notice
          tone={item.sameToilet.shared.length > 0 ? "warning" : "info"}
          compact
          announce="off"
        >
          {sameToiletText(item.sameToilet)}
        </Notice>
      )}

      <div class="admin-review__body">
        {change.type === "create" && (
          <CreateBody {...item} change={change} siteLink={props.siteLink} />
        )}
        {/* An edit that takes the toilet off the map is shown as the edit it is. */}
        {change.type === "update" && (
          <EditBody {...item} change={change} siteLink={props.siteLink} />
        )}
        {change.type === "remove" && (
          <RemovalBody {...item} change={change} siteLink={props.siteLink} />
        )}
        {change.type === "restore" && (
          <RestoreBody {...item} change={change} siteLink={props.siteLink} />
        )}
      </div>

      <div class="admin-actions admin-review__actions">
        <form method="post" action={`/admin/pending/${change.id}/approve`}>
          {change.type !== "create" && (
            <input type="hidden" name={REVIEWED_VERSION_FIELD} value={current?.updatedAt ?? ""} />
          )}
          {returnFields}
          <Button type="submit" disabled={props.readOnly}>
            Approve<VisuallyHidden> {accessibleName}</VisuallyHidden>
          </Button>
        </form>
        <form method="post" action={`/admin/pending/${change.id}/reject`}>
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

/** Why a change is in the queue rather than live (docs/write-safety.md), collapsed. */
const QueueReasons = () => (
  <details class="admin-box admin-details">
    <summary>Why a change is queued</summary>
    <ul>
      <li>The sender is not signed in, is blocked, or their account could not be checked.</li>
      <li>
        It moves a toilet more than {MAX_DIRECT_MOVE_METRES} m and the sender is not an admin.
      </li>
      <li>It is a removal, restore or move past the account's daily limit.</li>
      <li>Every change is queued while write_mode is queue.</li>
    </ul>
  </details>
);

const QueueNav = ({
  page,
  order,
  label,
}: {
  page: ReviewPage;
  order: PendingOrder;
  /** Each nav landmark needs its own name. */
  label: string;
}) => (
  <Pager
    page={page.page}
    pageCount={page.pageCount}
    href={(number) => pendingHref(number, order)}
    label={label}
  >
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
  </Pager>
);

export const PendingPageView = (props: PendingViewProps) => {
  const notice = findNotice(NOTICES, props.notice);
  return Layout({
    title: "Pending changes",
    children: (
      <>
        <PageHeader
          eyebrow="Review queue"
          title="Pending changes"
          description="Changes waiting for a moderator. Approve one to put it live."
        />
        <QueueReasons />
        {notice && <Notice tone={notice.tone}>{notice.text}</Notice>}
        {props.readOnly && (
          <Notice tone="warning" announce="off">
            Editing is paused (write_mode is read-only). You cannot approve or reject until it is
            turned back on. See docs/runbooks/kill-switch.md.
          </Notice>
        )}
        {props.page.items.length === 0 ? (
          <div class="admin-empty">
            <p class="admin-empty__title">Nothing to review.</p>
          </div>
        ) : (
          <>
            <QueueNav page={props.page} order={props.order} label="Review queue pages" />
            <ol class="admin-list">
              {props.page.items.map((item) => (
                <ReviewCard item={item} props={props} />
              ))}
            </ol>
            <QueueNav page={props.page} order={props.order} label="Review queue pages, bottom" />
          </>
        )}
      </>
    ),
  });
};
