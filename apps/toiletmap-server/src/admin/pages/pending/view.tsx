/**
 * The review queue (`/admin/pending`): one card per change, oldest first by default, and one
 * block for every change waiting for one toilet. Each card shows what kind of change it is, the
 * toilet, when it was sent and by whom, only what would change (a move with its distance and
 * direction, a new toilet with the toilets near it), what changed on the toilet since it was
 * sent, and Approve / Reject. A block shows its edits side by side and what approving them all
 * in order leaves. Never shows the submitter's IP or Auth0 sub.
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
  ReviewEntry,
  ReviewItem,
  ReviewPage,
} from "../../../services/pending-change/pending-change.service";
import { Button, Notice, PageHeader, Tag, VisuallyHidden } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { Pager } from "../../components/Pager";
import { TimeAgo } from "../../components/TimeAgo";
import { findNotice, type NoticeTable } from "../../utils/notices";
import { boundsAround, type MapBounds, osmEmbedUrl } from "../../utils/osm-embed";
import {
  type BlockCell,
  type BlockRow,
  blockRows,
  CHANGE_KIND_LABELS,
  categoryLabel,
  changedDays,
  changedSinceSubmission,
  changedSinceText,
  changeKind,
  conflictText,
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
  unchangedLabel,
} from "./format";

/**
 * Form field carrying the `updatedAt` of the record the moderator's preview was computed from.
 * An empty value means that record had no `updatedAt`.
 */
export const REVIEWED_VERSION_FIELD = "reviewedUpdatedAt";

/**
 * Approve-fields form fields: `take-<field>` holds the id of the change to take that field from
 * (a ticked box or the chosen radio button), or "" for neither.
 */
export const TAKE_FIELD_PREFIX = "take-";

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
  "nothing-chosen": {
    tone: "warning",
    text: "Nothing was applied. Tick at least one field, or reject.",
  },
  "choice-refused": {
    tone: "warning",
    text: "Nothing was applied: the fields chosen do not match the changes. Check them again.",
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
      Open on the map<VisuallyHidden> (opens in a new tab)</VisuallyHidden>
    </a>
  ) : null;
};

/** One OpenStreetMap frame of a location map, captioned. */
const MapFrame = ({
  bounds,
  marker,
  caption,
  title,
}: {
  bounds: MapBounds;
  marker: Coordinates;
  caption: string;
  title: string;
}) => (
  <figure class="admin-map-figure">
    <iframe
      class="admin-map admin-map--review"
      src={osmEmbedUrl(bounds, marker)}
      title={title}
      loading="lazy"
    />
    <figcaption>{caption}</figcaption>
  </figure>
);

/**
 * A collapsed map of the proposed location: for a move, where it is now and where it would go,
 * side by side with the same bounds; for a new toilet, where it would be. The frames load from
 * openstreetmap.org only once opened.
 */
const LocationMap = ({ from, to }: { from: Coordinates | null; to: Coordinates }) => {
  const bounds = boundsAround(from ? [from, to] : [to]);
  return (
    <details>
      <summary>Show on a map</summary>
      <div class="admin-map-pair">
        {from && (
          <MapFrame bounds={bounds} marker={from} caption="Now" title="Current location map" />
        )}
        <MapFrame bounds={bounds} marker={to} caption="Proposed" title="Proposed location map" />
      </div>
    </details>
  );
};

/**
 * Under a proposed location: for a move, how far and which way, and whether that is over the
 * limit for a direct move; a map of it, collapsed; and a link to the spot on the site's map.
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
  return (
    <ul class="admin-sublist">
      {from && (
        <li>
          {moveText(from, to)}
          {isLargeMove(from, to) && ` (more than ${MAX_DIRECT_MOVE_METRES} m)`}
        </li>
      )}
      <li>
        <LocationMap from={from} to={to} />
      </li>
      {link && <li>{link}</li>}
    </ul>
  );
};

/** "Now" and "Proposed" side by side, one row per changed field. */
const CompareTable = ({
  changes,
  siteLink,
  pick,
}: {
  changes: FieldChange[];
  siteLink: SiteLink;
  /** When fields can be chosen: the change they are taken from, and the form that posts them. */
  pick?: { changeId: string; formId: string };
}) => (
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
          <th scope="row">
            {pick ? (
              <label class="admin-take">
                <input
                  type="checkbox"
                  form={pick.formId}
                  name={`${TAKE_FIELD_PREFIX}${change.key}`}
                  value={pick.changeId}
                  checked
                />{" "}
                {change.label}
              </label>
            ) : (
              change.label
            )}
          </th>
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
      <CompareTable
        changes={changes}
        siteLink={siteLink}
        pick={{ changeId: change.id, formId: fieldsFormId(change.id) }}
      />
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

/** "Sent 3 hours ago by alice", or "Sent 3 hours ago" and "Not signed in": spans of a meta line. */
const SentBy = ({ change, now }: { change: PendingChange; now: Date }) => {
  const sender = submitterName(change);
  return (
    <>
      <span>
        Sent <TimeAgo date={new Date(change.submitted_at)} now={now} />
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
    </>
  );
};

/** What a change does, by type. */
const ChangeBody = ({ item, siteLink }: { item: ReviewItem; siteLink: SiteLink }) => {
  const { change } = item;
  switch (change.type) {
    case "create":
      return <CreateBody {...item} change={change} siteLink={siteLink} />;
    // An edit that takes the toilet off the map is shown as the edit it is.
    case "update":
      return <EditBody {...item} change={change} siteLink={siteLink} />;
    case "remove":
      return <RemovalBody {...item} change={change} siteLink={siteLink} />;
    case "restore":
      return <RestoreBody {...item} change={change} siteLink={siteLink} />;
  }
};

/** Hidden fields that bring a decision back to this page and order. */
const ReturnFields = ({ props }: { props: PendingViewProps }) => (
  <>
    {props.page.page > 1 && <input type="hidden" name="page" value={String(props.page.page)} />}
    {props.order === "newest" && <input type="hidden" name="order" value="newest" />}
  </>
);

/** The id of the form an edit's chosen fields are posted with (the boxes name it). */
const fieldsFormId = (id: string) => `approve-fields-${id}`;

/**
 * Whether a card approves chosen fields rather than the whole change: a readable edit to a
 * toilet that exists, with something to change.
 */
const choosesFields = ({ change, current, areas }: ReviewItem): boolean =>
  change.type === "update" &&
  change.ok &&
  current !== undefined &&
  editChanges(change.fields, current, areas).changes.length > 0;

/**
 * Posts the fields ticked anywhere on the page with its id, for the toilet's version as shown.
 * With none ticked, the server says so and applies nothing.
 */
const ApproveFieldsForm = ({
  id,
  current,
  props,
  children,
}: {
  id: string;
  current: LooResponse;
  props: PendingViewProps;
  children: Child;
}) => (
  <form method="post" action="/admin/pending/approve-fields" id={id}>
    <input type="hidden" name={REVIEWED_VERSION_FIELD} value={current.updatedAt ?? ""} />
    <ReturnFields props={props} />
    <Button type="submit" disabled={props.readOnly}>
      {children}
    </Button>
  </form>
);

/** A change's Approve (of the whole change), returning to this page and order. */
const ApproveWhole = ({
  item,
  props,
  accessibleName,
}: {
  item: ReviewItem;
  props: PendingViewProps;
  /** What the button acts on, for screen readers. */
  accessibleName: string;
}) => (
  <form method="post" action={`/admin/pending/${item.change.id}/approve`}>
    {item.change.type !== "create" && (
      <input type="hidden" name={REVIEWED_VERSION_FIELD} value={item.current?.updatedAt ?? ""} />
    )}
    <ReturnFields props={props} />
    <Button type="submit" disabled={props.readOnly}>
      Approve<VisuallyHidden> {accessibleName}</VisuallyHidden>
    </Button>
  </form>
);

/** A change's Reject, returning to this page and order. */
const Reject = ({
  item,
  props,
  accessibleName,
}: {
  item: ReviewItem;
  props: PendingViewProps;
  accessibleName: string;
}) => (
  <form method="post" action={`/admin/pending/${item.change.id}/reject`}>
    <ReturnFields props={props} />
    <Button type="submit" variant="secondary" disabled={props.readOnly}>
      Reject<VisuallyHidden> {accessibleName}</VisuallyHidden>
    </Button>
  </form>
);

/** The toilet a card or block is about, linked to its admin page while it exists. */
const ToiletTitle = ({ item }: { item: ReviewItem }) => {
  const looId = item.current ? item.change.loo_id : null;
  const name = toiletName(item);
  return (
    <h2 class="admin-review__title">
      {looId ? <a href={`/admin/loos/${looId}`}>{name}</a> : name}
    </h2>
  );
};

/** "Open on the site", while the toilet exists and the site's URL is set. */
const SiteLinkOf = ({ item, siteLink }: { item: ReviewItem; siteLink: SiteLink }) => {
  const looId = item.current ? item.change.loo_id : null;
  const href = looId ? siteLink(`/loos/${looId}`) : null;
  return href ? (
    <a href={href} target="_blank" rel="noopener">
      Open on the site<VisuallyHidden> (opens in a new tab)</VisuallyHidden>
    </a>
  ) : null;
};

/** What changed on the toilet since a change was sent, when it did. */
const ChangedSince = ({ item, prefix }: { item: ReviewItem; prefix?: string }) =>
  changedSinceSubmission(item.change.base_updated_at, item.current?.updatedAt) ? (
    <Notice tone="warning" compact announce="off">
      {prefix}
      {changedSinceText(item.changedSince, ownFields(item.change))}
    </Notice>
  ) : null;

const ReviewCard = ({ item, props }: { item: ReviewItem; props: PendingViewProps }) => {
  const { change } = item;
  const kindLabel = CHANGE_KIND_LABELS[changeKind(change)];
  const reason = queuedBecause(item);
  const accessibleName = `${kindLabel.toLowerCase()}: ${toiletName(item)}`;

  return (
    <li class="admin-card" id={`change-${change.id}`}>
      <div class="admin-review__head">
        <Tag>{kindLabel}</Tag>
        <ToiletTitle item={item} />
        <p class="admin-meta">
          <SentBy change={change} now={props.now} />
          {reason && <span>{reason}</span>}
          <SiteLinkOf item={item} siteLink={props.siteLink} />
        </p>
      </div>

      <ChangedSince item={item} />

      <div class="admin-review__body">
        <ChangeBody item={item} siteLink={props.siteLink} />
      </div>

      <div class="admin-actions admin-review__actions">
        {choosesFields(item) && item.current ? (
          <ApproveFieldsForm id={fieldsFormId(change.id)} current={item.current} props={props}>
            Approve<VisuallyHidden> the ticked fields of the {accessibleName}</VisuallyHidden>
          </ApproveFieldsForm>
        ) : (
          <ApproveWhole item={item} props={props} accessibleName={accessibleName} />
        )}
        <Reject item={item} props={props} accessibleName={accessibleName} />
      </div>
    </li>
  );
};

/* ----------------------------------------------------------------- Block */

/**
 * A box or radio button that takes a row's field from one change. Radio buttons when several
 * changes set the field, so at most one is taken.
 */
const Take = ({
  formId,
  row,
  changeId,
  radio,
  checked,
  children,
}: {
  formId: string;
  row: BlockRow;
  /** "" for neither. */
  changeId: string;
  radio: boolean;
  checked: boolean;
  children: Child;
}) => (
  <label class="admin-take">
    <input
      type={radio ? "radio" : "checkbox"}
      form={formId}
      name={`${TAKE_FIELD_PREFIX}${row.key}`}
      value={changeId}
      checked={checked}
    />{" "}
    {children}
  </label>
);

/** For each row of a block, the positions of the edits that set it (columns, from 0). */
const settersOf = (row: BlockRow) =>
  row.cells.flatMap((cell, column) => (cell.sets ? [column] : []));

/** A proposal's cell in a block's table: its value, or that it leaves the field alone. */
const BlockCellView = ({
  row,
  cell,
  column,
  edit,
  formId,
  siteLink,
}: {
  row: BlockRow;
  cell: BlockCell;
  column: number;
  edit: { position: number; item: ReviewItem };
  formId: string;
  siteLink: SiteLink;
}) => {
  if (!cell.sets) {
    return (
      <td class="admin-muted">
        <span aria-hidden="true">–</span>
        <VisuallyHidden>Not in this change</VisuallyHidden>
      </td>
    );
  }
  const setters = settersOf(row);
  return (
    <td>
      <Take
        formId={formId}
        row={row}
        changeId={edit.item.change.id}
        radio={setters.length > 1}
        // The later change, as approving them in order would leave it.
        checked={setters.at(-1) === column}
      >
        Take
        <VisuallyHidden>
          {" "}
          {row.label} from change {edit.position}
        </VisuallyHidden>
      </Take>
      <Value
        value={formatValue(row.key, cell.value)}
        highlight={changedDays(row.now, cell.value)}
      />
      {row.key === "location" && (
        <LocationDetails before={row.now} after={cell.value} siteLink={siteLink} />
      )}
      {(cell.unchanged || cell.conflictsWith.length > 0) && (
        <ul class="admin-sublist">
          {cell.unchanged && <li>Same as now</li>}
          {cell.conflictsWith.length > 0 && (
            <li>
              <strong>{conflictText(cell.conflictsWith)}</strong>
            </li>
          )}
        </ul>
      )}
    </td>
  );
};

/** The edits in a block side by side, and what approving them all in order leaves. */
const BlockTable = ({
  edits,
  rows,
  formId,
  props,
}: {
  edits: Array<{ position: number; item: ReviewItem }>;
  rows: BlockRow[];
  formId: string;
  props: PendingViewProps;
}) => {
  if (rows.length === 0) {
    return <Muted>Every field these edits set already matches the toilet.</Muted>;
  }
  return (
    <>
      <div class="admin-table-wrap">
        <table class="admin-table">
          <thead>
            <tr>
              <td />
              <th scope="col">Now</th>
              {edits.map(({ position, item }) => {
                const reason = queuedBecause(item);
                return (
                  <th scope="col">
                    <span class="admin-block__head">
                      <span>Change {position}</span>
                      <span class="admin-meta">
                        <SentBy change={item.change} now={props.now} />
                        {item.sameSenderAs !== undefined && (
                          <span>Same sender as change {item.sameSenderAs}</span>
                        )}
                        {reason && <span>{reason}</span>}
                      </span>
                    </span>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr>
                <th scope="row">{row.label}</th>
                <td class="admin-muted">
                  {settersOf(row).length > 1 && (
                    <Take formId={formId} row={row} changeId="" radio checked={false}>
                      Neither
                      <VisuallyHidden> change: keep {row.label} as it is</VisuallyHidden>
                    </Take>
                  )}
                  <Value value={formatValue(row.key, row.now)} />
                </td>
                {row.cells.map((cell, column) => {
                  const edit = edits[column];
                  return edit ? (
                    <BlockCellView
                      row={row}
                      cell={cell}
                      column={column}
                      edit={edit}
                      formId={formId}
                      siteLink={props.siteLink}
                    />
                  ) : null;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>If you approve all of these in this order, the toilet ends as:</p>
      <Pairs
        pairs={rows.map((row) => ({
          label: row.label,
          value: <Value value={formatValue(row.key, row.result)} />,
        }))}
      />
    </>
  );
};

/**
 * Every change waiting for one toilet, oldest first, numbered: removals, restores and anything
 * unreadable listed in order, the edits side by side in one table with what approving them all
 * in order leaves, and each change's own Approve and Reject.
 */
const ToiletBlock = ({ entry, props }: { entry: ReviewEntry; props: PendingViewProps }) => {
  const numbered = entry.map((item, index) => ({ position: index + 1, item }));
  const [first] = numbered;
  if (!first) return null;
  const { current, areas } = first.item;
  const edits = numbered.flatMap(({ position, item }) =>
    item.change.type === "update" && item.change.ok
      ? [{ position, item, fields: item.change.fields }]
      : [],
  );
  const others = numbered.filter(({ item }) => !(item.change.type === "update" && item.change.ok));
  const name = toiletName(first.item);
  const rows = current ? blockRows(edits, current, areas) : [];
  const formId = fieldsFormId(`toilet-${first.item.change.loo_id}`);

  return (
    <li class="admin-card" id={`toilet-${first.item.change.loo_id}`}>
      <div class="admin-review__head">
        <Tag>{entry.length} changes</Tag>
        <ToiletTitle item={first.item} />
        <p class="admin-meta">
          <span>Numbered in the order they were sent.</span>
          <SiteLinkOf item={first.item} siteLink={props.siteLink} />
        </p>
      </div>

      {numbered.map(({ position, item }) => (
        <ChangedSince item={item} prefix={`Change ${position}: `} />
      ))}

      <div class="admin-review__body">
        {!current && <Problem>{MISSING_TOILET}</Problem>}
        {others.length > 0 && (
          <ul class="admin-block-list">
            {others.map(({ position, item }) => (
              <li>
                <p class="admin-meta">
                  <span>
                    <strong>
                      Change {position}: {CHANGE_KIND_LABELS[changeKind(item.change)]}
                    </strong>
                  </span>
                  <SentBy change={item.change} now={props.now} />
                  {item.sameSenderAs !== undefined && (
                    <span>Same sender as change {item.sameSenderAs}</span>
                  )}
                </p>
                <ChangeBody item={item} siteLink={props.siteLink} />
              </li>
            ))}
          </ul>
        )}
        {current && edits.length > 0 && (
          <BlockTable edits={edits} rows={rows} formId={formId} props={props} />
        )}
      </div>

      <ul class="admin-block-list admin-review__actions">
        {current && rows.length > 0 && (
          <li class="admin-actions">
            <ApproveFieldsForm id={formId} current={current} props={props}>
              Approve selected<VisuallyHidden> fields of the changes to {name}</VisuallyHidden>
            </ApproveFieldsForm>
            <span class="admin-muted">
              Applies each change's ticked fields, oldest first. A change with none ticked stays
              waiting.
            </span>
          </li>
        )}
        {numbered.map(({ position, item }) => {
          const accessibleName = `change ${position} to ${name}`;
          // An edit in the table is approved through its ticked fields above.
          const inTable = current && rows.length > 0 && edits.some((edit) => edit.item === item);
          return (
            <li class="admin-actions">
              <strong>Change {position}</strong>
              {!inTable && (
                <ApproveWhole item={item} props={props} accessibleName={accessibleName} />
              )}
              <Reject item={item} props={props} accessibleName={accessibleName} />
            </li>
          );
        })}
      </ul>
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
        {props.page.entries.length === 0 ? (
          <div class="admin-empty">
            <p class="admin-empty__title">Nothing to review.</p>
          </div>
        ) : (
          <>
            <QueueNav page={props.page} order={props.order} label="Review queue pages" />
            <ol class="admin-list">
              {props.page.entries.map((entry) =>
                entry.length === 1 && entry[0] ? (
                  <ReviewCard item={entry[0]} props={props} />
                ) : (
                  <ToiletBlock entry={entry} props={props} />
                ),
              )}
            </ol>
            <QueueNav page={props.page} order={props.order} label="Review queue pages, bottom" />
          </>
        )}
      </>
    ),
  });
};
