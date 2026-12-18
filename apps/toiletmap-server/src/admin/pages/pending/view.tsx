/**
 * The review queue (`/admin/pending`): one card per change, oldest first by default, and one
 * block for every change waiting for one toilet. Each card shows what kind of change it is, the
 * toilet, when it was sent and by whom, only what would change (a move with its distance and
 * direction, a new toilet with the toilets near it), what changed on the toilet since it was
 * sent, and Approve / Reject. A block lists its changes first, one row each with who sent it
 * and its own Reject (and Approve, where it is approved whole), then, per field, each edit's
 * value under the value now, and "Approve selected". Never shows the submitter's IP or Auth0 sub.
 */
import type { Child } from "hono/jsx";
import { MAX_DIRECT_MOVE_METRES } from "../../../common/constants";
import type { ContributorAccess } from "../../../services/contributor-access";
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
import { Badge, Button, Notice, PageHeader, Tag, VisuallyHidden } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { Pager } from "../../components/Pager";
import { TimeAgo } from "../../components/TimeAgo";
import { findNotice, type NoticeTable } from "../../utils/notices";
import { boundsAround, type MapBounds, osmEmbedUrl } from "../../utils/osm-embed";
import {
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

/**
 * Approve-fields form field, repeated: the id of each edit a block's form decides (those in its
 * fields). One with no field taken is rejected. A single card's form sends none.
 */
export const DECIDED_EDIT_FIELD = "edit";

/** Fixed notice codes (see utils/notices.ts). */
const NOTICES = {
  approved: { tone: "success", text: "Approved. The change is live." },
  // After "Approve selected": true however many changes or fields were ticked.
  "approved-fields": { tone: "success", text: "Approved. The ticked fields are live." },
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
  /**
   * Who may suggest changes (`contributor_access`, src/services/contributor-access.ts). With
   * `account`, nobody new is queued for not being signed in; changes already queued that way
   * stay and are reviewed as any other.
   */
  contributorAccess: ContributorAccess;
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
const mapLink = (point: Coordinates, siteLink: SiteLink, context: string) => {
  const href = siteLink(mapViewPath(point));
  return href ? (
    <a href={href} target="_blank" rel="noopener">
      Open on the map<VisuallyHidden>, {context} (opens in a new tab)</VisuallyHidden>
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
 * side by side with the same bounds; for a new toilet, where it would be. The browser defers
 * the frames (`loading="lazy"` inside a closed `<details>`); one with scripting off, or without
 * lazy frames, loads them from openstreetmap.org with the page. `context` names the toilet (and
 * change) for screen readers, as several maps can be on one page.
 */
const LocationMap = ({
  from,
  to,
  context,
}: {
  from: Coordinates | null;
  to: Coordinates;
  context: string;
}) => {
  const bounds = boundsAround(from ? [from, to] : [to]);
  return (
    <details>
      <summary>
        Show on a map<VisuallyHidden>, {context}</VisuallyHidden>
      </summary>
      <div class="admin-map-pair">
        {from && (
          <MapFrame
            bounds={bounds}
            marker={from}
            caption="Now"
            title={`Current location map, ${context}`}
          />
        )}
        <MapFrame
          bounds={bounds}
          marker={to}
          caption="Proposed"
          title={`Proposed location map, ${context}`}
        />
      </div>
    </details>
  );
};

/**
 * Under a proposed location: for a move, how far and which way, and whether that is over the
 * limit for a direct move; a map of it, collapsed; and a link to the spot on the site's map.
 * `context` names the toilet, and the change in a block, for screen readers.
 */
const LocationDetails = ({
  before,
  after,
  siteLink,
  context,
}: {
  before: unknown;
  after: unknown;
  siteLink: SiteLink;
  context: string;
}) => {
  const from = asPoint(before);
  const to = asPoint(after);
  if (!to) return null;
  const link = mapLink(to, siteLink, context);
  return (
    <ul class="admin-sublist admin-location">
      {from && (
        <li>
          {moveText(from, to)}
          {isLargeMove(from, to) && ` (more than ${MAX_DIRECT_MOVE_METRES} m)`}
        </li>
      )}
      <li>
        <LocationMap from={from} to={to} context={context} />
      </li>
      {link && <li>{link}</li>}
    </ul>
  );
};

/**
 * A value someone proposes for a field: whose it is ("Proposed", "Change 2"), the box or radio
 * button that takes it when fields can be chosen, and notes on it. `context` names the toilet
 * (and the change, in a block) for screen readers, on a location's map and link.
 */
type ProposedLine = {
  label: string;
  value: unknown;
  context: string;
  control?: Child;
  notes?: Child;
};

/**
 * One changed field: its name (and under it `note`, such as a conflict), then its value now and
 * under it each proposed value, as a description list inside the list of fields. Lines under
 * each other, not columns, so a long value keeps the card's width and two proposals for one
 * field sit together. When the moderator picks one of several (`choice`), the lines are a group
 * named by the field, with "Keep as it is" on the line of the value now.
 */
const FieldItem = ({
  field,
  name,
  note,
  now,
  lines,
  choice,
  siteLink,
}: {
  field: FieldKey;
  /** The field's label, with its box when the field can be chosen. */
  name: Child;
  note?: Child;
  now: unknown;
  lines: ProposedLine[];
  choice?: { legend: string; keep: Child };
  siteLink: SiteLink;
}) => {
  const values = (
    <dl class="admin-field__lines">
      <div class="admin-field__line admin-field__line--now">
        <dt>Now</dt>
        <dd>
          {choice?.keep}
          <Value value={formatValue(field, now)} />
        </dd>
      </div>
      {lines.map((line) => (
        <div class="admin-field__line">
          <dt>{line.label}</dt>
          <dd>
            {line.control}
            <Value
              value={formatValue(field, line.value)}
              highlight={changedDays(now, line.value)}
            />
            {field === "location" && (
              <LocationDetails
                before={now}
                after={line.value}
                siteLink={siteLink}
                context={line.context}
              />
            )}
            {line.notes}
          </dd>
        </div>
      ))}
    </dl>
  );
  return (
    <div class="admin-field">
      <dt class="admin-field__name">
        {name}
        {note && <span class="admin-field__note">{note}</span>}
      </dt>
      <dd>
        {choice ? (
          <fieldset class="admin-fieldset">
            <legend class="visually-hidden">{choice.legend}</legend>
            {values}
          </fieldset>
        ) : (
          values
        )}
      </dd>
    </div>
  );
};

/**
 * An edit's changed fields, each with its value now and the proposed value under it; with
 * `pick`, each field's name carries the box that takes it, for the form named there.
 */
const FieldList = ({
  changes,
  toilet,
  siteLink,
  pick,
}: {
  changes: FieldChange[];
  /** The toilet's name, for screen readers. */
  toilet: string;
  siteLink: SiteLink;
  /** When fields can be chosen: the change they are taken from, and the form that posts them. */
  pick?: { changeId: string; formId: string };
}) => (
  <dl class="admin-fields">
    {changes.map((change) => (
      <FieldItem
        field={change.key}
        name={
          pick ? (
            <label class="admin-take">
              <input
                type="checkbox"
                form={pick.formId}
                name={`${TAKE_FIELD_PREFIX}${change.key}`}
                value={pick.changeId}
                checked
              />{" "}
              {change.label}
              <VisuallyHidden>: approve this field</VisuallyHidden>
            </label>
          ) : (
            change.label
          )
        }
        now={change.before}
        lines={[{ label: "Proposed", value: change.after, context: toilet }]}
        siteLink={siteLink}
      />
    ))}
  </dl>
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

/** A neutral note: grey text, so it does not compete with the problems below. */
const Muted = ({ children }: { children: Child }) => <p class="admin-muted">{children}</p>;

/** Something that stops the change being applied as sent: a plate, like the other warnings. */
const Problem = ({ children }: { children: Child }) => (
  <Notice tone="error" compact announce="off">
    {children}
  </Notice>
);

/** A short flag that needs the moderator's attention, beside neutral facts. */
const Flag = ({ children }: { children: Child }) => (
  <Badge tone="warning" icon="warning" class="admin-flag">
    {children}
  </Badge>
);

const MISSING_TOILET = "This toilet no longer exists. Approving rejects the change.";

/**
 * A change whose stored payload the current schema refuses (services/pending-change/payloads.ts),
 * and where it failed: field paths and Zod codes, never stored values or key names.
 */
const Unreadable = ({ issues }: { issues: PayloadIssue[] }) => (
  <Problem>
    <p>
      This change could not be read, so it cannot be applied. Approving leaves it in the queue; you
      can reject it.
    </p>
    <p class="admin-muted">Where it failed: {issueSummary(issues)}</p>
  </Problem>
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
      <FieldList
        changes={changes}
        toilet={toiletName({ change, current })}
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
const Nearby = ({ nearby }: { nearby: NearbyToilets }) => {
  if (nearby.count === 0) return <Muted>{nearbyText(0)}</Muted>;
  // A toilet already there may be the same one: a warning, like the card's other risks.
  return (
    <Notice tone="warning" compact announce="off">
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
    </Notice>
  );
};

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
                <LocationDetails
                  before={null}
                  after={value.after}
                  siteLink={siteLink}
                  context={toiletName({ change, current: undefined })}
                />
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

const toiletName = ({ change, current }: Pick<ReviewItem, "change" | "current">) => {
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
 * A block's form also names the edits it decides (`decides`): one with nothing ticked is
 * rejected. A card's names none: with nothing ticked, the server says so and applies nothing.
 */
const ApproveFieldsForm = ({
  id,
  current,
  props,
  decides = [],
  children,
}: {
  id: string;
  current: LooResponse;
  props: PendingViewProps;
  decides?: string[];
  children: Child;
}) => (
  <form method="post" action="/admin/pending/approve-fields" id={id}>
    <input type="hidden" name={REVIEWED_VERSION_FIELD} value={current.updatedAt ?? ""} />
    {decides.map((changeId) => (
      <input type="hidden" name={DECIDED_EDIT_FIELD} value={changeId} />
    ))}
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
    <a class="admin-review__link" href={href} target="_blank" rel="noopener">
      Open on the site<VisuallyHidden> (opens in a new tab)</VisuallyHidden>
    </a>
  ) : null;
};

/**
 * The top of a card or block: what kind it is and which toilet, with the toilet's links on the
 * same line, then the neutral facts (`meta`) in small grey text.
 */
const CardHead = ({
  label,
  item,
  siteLink,
  meta,
}: {
  label: string;
  item: ReviewItem;
  siteLink: SiteLink;
  meta: Child;
}) => (
  <div class="admin-review__head">
    <div class="admin-review__heading">
      <Tag>{label}</Tag>
      <ToiletTitle item={item} />
      <SiteLinkOf item={item} siteLink={siteLink} />
    </div>
    <p class="admin-meta">{meta}</p>
  </div>
);

/** What changed on the toilet since a change was sent, when it did. */
const ChangedSince = ({ item }: { item: ReviewItem }) =>
  changedSinceSubmission(item.change.base_updated_at, item.current?.updatedAt) ? (
    <Notice tone="warning" compact announce="off">
      {changedSinceText(item.changedSince, ownFields(item.change))}
    </Notice>
  ) : null;

const ReviewCard = ({ item, props }: { item: ReviewItem; props: PendingViewProps }) => {
  const { change } = item;
  const kindLabel = CHANGE_KIND_LABELS[changeKind(change)];
  const accessibleName = `${kindLabel.toLowerCase()}: ${toiletName(item)}`;

  return (
    <li class="admin-card" id={`change-${change.id}`}>
      <CardHead
        label={kindLabel}
        item={item}
        siteLink={props.siteLink}
        meta={<SentBy change={change} now={props.now} />}
      />

      <ChangedSince item={item} />

      <div class="admin-review__body">
        <ChangeBody item={item} siteLink={props.siteLink} />
      </div>

      <div class="admin-actions admin-review__actions">
        {choosesFields(item) && item.current ? (
          <>
            <ApproveFieldsForm id={fieldsFormId(change.id)} current={item.current} props={props}>
              Approve<VisuallyHidden> the ticked fields of the {accessibleName}</VisuallyHidden>
            </ApproveFieldsForm>
            <Reject item={item} props={props} accessibleName={accessibleName} />
            <span class="admin-muted">Applies the ticked fields. Unticked fields are dropped.</span>
          </>
        ) : (
          <>
            <ApproveWhole item={item} props={props} accessibleName={accessibleName} />
            <Reject item={item} props={props} accessibleName={accessibleName} />
          </>
        )}
      </div>
    </li>
  );
};

/* ----------------------------------------------------------------- Block */

/**
 * That an earlier change in the block may share this one's sender: a fact for one account, only
 * a possibility for one address, which people on one network share.
 */
const sameSenderText = ({ position, by }: NonNullable<ReviewItem["sameSenderAs"]>) =>
  by === "account"
    ? `Same account as change ${position}`
    : `Possibly the same sender as change ${position}`;

/** A change's place in its toilet's block, from 1 in the order they were sent. */
type Numbered = { position: number; item: ReviewItem };

/**
 * A box or radio button that takes a field from one change. Radio buttons when several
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

/** For each field of a block, the indexes (in `edits`, from 0) of the edits that set it. */
const settersOf = (row: BlockRow) =>
  row.cells.flatMap((cell, column) => (cell.sets ? [column] : []));

/** The positions of the edits that set a field to different values, in order. */
const conflictingPositions = (row: BlockRow, edits: Numbered[]) =>
  row.cells.flatMap((cell, column) => {
    const edit = edits[column];
    return cell.sets && cell.conflictsWith.length > 0 && edit ? [edit.position] : [];
  });

/**
 * The fields a block's edits would change, each with its value now and, under it, one line per
 * edit that sets it: proposals for one field sit together, and where they differ the field
 * says so once, under its name. Each line has the box (or, where several set the field, the
 * radio button) that takes it for the block's "Approve selected" form.
 */
const BlockFields = ({
  edits,
  rows,
  formId,
  toilet,
  siteLink,
}: {
  edits: Numbered[];
  rows: BlockRow[];
  formId: string;
  /** The toilet's name, for screen readers. */
  toilet: string;
  siteLink: SiteLink;
}) => (
  <dl class="admin-fields">
    {rows.map((row) => {
      const setters = settersOf(row);
      const radio = setters.length > 1;
      const conflicting = conflictingPositions(row, edits);
      return (
        <FieldItem
          field={row.key}
          name={row.label}
          note={
            conflicting.length > 0 && (
              <Flag>
                <strong>{conflictText(conflicting)}</strong>
              </Flag>
            )
          }
          now={row.now}
          choice={
            radio
              ? {
                  legend: row.label,
                  keep: (
                    <Take formId={formId} row={row} changeId="" radio checked={false}>
                      {/* One run of text: the label is a flex box, and its items get gaps. */}
                      <span>
                        Keep<VisuallyHidden> {row.label}</VisuallyHidden> as it is
                      </span>
                    </Take>
                  ),
                }
              : undefined
          }
          lines={row.cells.flatMap((cell, column) => {
            const edit = edits[column];
            if (!cell.sets || !edit) return [];
            return [
              {
                label: `Change ${edit.position}`,
                context: `change ${edit.position} to ${toilet}`,
                control: (
                  <Take
                    formId={formId}
                    row={row}
                    changeId={edit.item.change.id}
                    radio={radio}
                    // The later change, as approving them in order would leave it.
                    checked={setters.at(-1) === column}
                  >
                    Take
                    <VisuallyHidden>
                      {" "}
                      {row.label} from change {edit.position}
                    </VisuallyHidden>
                  </Take>
                ),
                value: cell.value,
                notes: cell.unchanged && (
                  <ul class="admin-sublist">
                    <li>Same as now</li>
                  </ul>
                ),
              },
            ];
          })}
          siteLink={siteLink}
        />
      );
    })}
  </dl>
);

/**
 * One change in a block, in sent order, as a row: its number and kind, who sent it, any flags,
 * and its own Reject (and Approve, when it is approved whole). Under the row, what it does when
 * that is not in the block's fields: a removal, a restore, an unreadable change, or an edit
 * whose every field already matches the toilet.
 */
const BlockChange = ({
  position,
  item,
  name,
  inFields,
  matchesToilet,
  props,
}: Numbered & {
  name: string;
  /** An edit in the block's fields, approved through its ticked fields. */
  inFields: boolean;
  /** A readable edit that sets nothing in the block's fields: approving it changes nothing. */
  matchesToilet: boolean;
  props: PendingViewProps;
}) => {
  const readableEdit = item.change.type === "update" && item.change.ok;
  const accessibleName = `change ${position} to ${name}`;
  return (
    <li class="admin-block__change">
      <div class="admin-block__row">
        <h3 class="admin-block__title">
          Change {position} · {CHANGE_KIND_LABELS[changeKind(item.change)]}
        </h3>
        <p class="admin-meta">
          <SentBy change={item.change} now={props.now} />
        </p>
        {item.sameSenderAs !== undefined && (
          <p class="admin-review__flags">
            <Flag>
              <span>{sameSenderText(item.sameSenderAs)}</span>
            </Flag>
          </p>
        )}
        <div class="admin-actions">
          {!inFields && <ApproveWhole item={item} props={props} accessibleName={accessibleName} />}
          <Reject item={item} props={props} accessibleName={accessibleName} />
        </div>
      </div>
      <ChangedSince item={item} />
      {!readableEdit && <ChangeBody item={item} siteLink={props.siteLink} />}
      {matchesToilet && (
        <Muted>Every field already matches the toilet. Approving changes nothing.</Muted>
      )}
    </li>
  );
};

/**
 * Every change waiting for one toilet, oldest first, numbered: first a row per change with who
 * sent it and its own Reject (and Approve, where it is approved whole), then the fields its
 * edits would change, each with every edit's value under it, and "Approve selected", which
 * decides every edit in those fields: approved with its ticked fields, or rejected.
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
  const rows = current && edits.length > 0 ? blockRows(edits, current, areas) : [];
  const name = toiletName(first.item);
  const formId = fieldsFormId(`toilet-${first.item.change.loo_id}`);
  /** Whether a box or radio button in the fields takes anything from this change. */
  const setsAField = (item: ReviewItem) => {
    const column = edits.findIndex((edit) => edit.item === item);
    return column !== -1 && rows.some((row) => row.cells[column]?.sets);
  };

  return (
    <li class="admin-card" id={`toilet-${first.item.change.loo_id}`}>
      <CardHead
        label={`${entry.length} changes`}
        item={first.item}
        siteLink={props.siteLink}
        meta={<span>Numbered in the order they were sent.</span>}
      />

      <ul class="admin-block-list">
        {numbered.map(({ position, item }) => {
          const inFields = setsAField(item);
          return (
            <BlockChange
              position={position}
              item={item}
              name={name}
              inFields={inFields}
              // When the block has fields; otherwise the block says so once, below.
              matchesToilet={!inFields && rows.length > 0 && edits.some((e) => e.item === item)}
              props={props}
            />
          );
        })}
      </ul>

      <div class="admin-review__body">
        {!current && <Problem>{MISSING_TOILET}</Problem>}
        {current && edits.length > 0 && rows.length === 0 && (
          <Muted>Every field these edits set already matches the toilet.</Muted>
        )}
        {current && rows.length > 0 && (
          <>
            <BlockFields
              edits={edits}
              rows={rows}
              formId={formId}
              toilet={name}
              siteLink={props.siteLink}
            />
            <div class="admin-actions">
              <ApproveFieldsForm
                id={formId}
                current={current}
                props={props}
                decides={edits.flatMap(({ item }) => (setsAField(item) ? [item.change.id] : []))}
              >
                Approve selected<VisuallyHidden> fields of the changes to {name}</VisuallyHidden>
              </ApproveFieldsForm>
              <span class="admin-muted">
                Applies the ticked fields, oldest change first. Anything not ticked is dropped; a
                change with nothing ticked is rejected.
              </span>
            </div>
          </>
        )}
      </div>
    </li>
  );
};

/* ------------------------------------------------------------------ Page */

/** Why a change is in the queue rather than live (docs/write-safety.md), collapsed. */
const QueueReasons = ({ contributorAccess }: { contributorAccess: ContributorAccess }) => (
  <details class="admin-box admin-details">
    <summary>Why a change is queued</summary>
    <ul>
      <li>
        {contributorAccess === "anonymous"
          ? "The sender is not signed in, is blocked, or their account could not be checked."
          : "The sender is blocked, or their account could not be checked."}
      </li>
      <li>
        {contributorAccess === "anonymous"
          ? "People who are not signed in can suggest changes (contributor_access is anonymous)."
          : "Contributing needs an account (contributor_access is account): changes from people who are not signed in are refused, not queued. Any queued before then are reviewed as usual."}
      </li>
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
    // A reading width: cards and their text do not stretch across a wide window.
    mainClass: "admin-main--queue",
    children: (
      <>
        <PageHeader
          eyebrow="Review queue"
          title="Pending changes"
          description="Changes waiting for a moderator. Approve one to put it live."
        />
        <QueueReasons contributorAccess={props.contributorAccess} />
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
            <ol class="admin-list admin-queue">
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
