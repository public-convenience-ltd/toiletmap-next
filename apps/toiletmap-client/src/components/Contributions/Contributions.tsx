import type {
  ContributionKind,
  ContributionsResponse,
  PendingChangeType,
} from "@toiletmap/api-contract";
import { CONTRIBUTIONS_PATH } from "../../utils/siteNav";
import { FIELD_LABELS, type LooFormField } from "../LooForm/payload";
import { formatDateTime, UNNAMED_TOILET } from "../ToiletDetailsPanel/format";

/**
 * The body of the private /contributions page (src/pages/contributions.astro), rendered on the
 * server only: plain markup, no island. The next page of changes is a link, so it works
 * without JavaScript.
 *
 * It says nothing about a change a moderator did not accept: such a change is simply no longer
 * in the server's answer, and no wording here may stand in for it.
 */

/** What each waiting change is. */
const AWAITING_LABELS: Record<PendingChangeType, string> = {
  create: "New toilet",
  update: "Edit",
  remove: "Report",
  restore: "Request to put back",
};

/** What the account did, for "On the map". */
const CHANGE_LABELS: Record<ContributionKind, string> = {
  added: "Added",
  edited: "Edited",
  removed: "Removed",
  restored: "Restored",
  confirmed: "Confirmed",
};

/** The summary's lines, in this order; a kind with no changes is left out. */
const SUMMARY_LABELS: Record<ContributionKind, string> = {
  added: "Toilets added",
  edited: "Edits",
  removed: "Toilets removed",
  restored: "Toilets restored",
  confirmed: "Details confirmed",
};

/** Labels for a kind or type the server added after this page (contract strings are open). */
const labelFor = (labels: Record<string, string>, key: string, fallback: string) =>
  Object.hasOwn(labels, key) ? (labels[key] as string) : fallback;

const looHref = (id: string) => `/loos/${encodeURIComponent(id)}`;

/** The form's labels for the fields an edit sets, in the form's order; unknown ones are left out. */
const fieldLabels = (fields: readonly string[]): string[] =>
  (Object.keys(FIELD_LABELS) as LooFormField[])
    .filter((field) => fields.includes(field))
    .map((field) => FIELD_LABELS[field]);

function Toilet({ id, name }: { id: string | null; name: string | null }) {
  const label = name?.trim() || UNNAMED_TOILET;
  return id ? <a href={looHref(id)}>{label}</a> : label;
}

function When({ iso }: { iso: string }) {
  return <time dateTime={iso}>{formatDateTime(iso) ?? iso}</time>;
}

export interface ContributionsProps {
  contributions: ContributionsResponse;
  /** This page follows an earlier one (`?before=`). */
  paged: boolean;
}

export default function Contributions({ contributions, paged }: ContributionsProps) {
  const { summary, awaiting, changes, nextBefore } = contributions;
  const counts = (Object.keys(SUMMARY_LABELS) as ContributionKind[]).filter(
    (kind) => summary[kind] > 0,
  );

  return (
    <>
      {counts.length > 0 && (
        <ul>
          {counts.map((kind) => (
            <li key={kind}>
              {SUMMARY_LABELS[kind]}: {summary[kind]}
            </li>
          ))}
        </ul>
      )}

      <h2>Waiting for review</h2>
      {awaiting.length > 0 ? (
        <ul>
          {awaiting.map((change) => {
            const fields = change.type === "update" ? fieldLabels(change.fields) : [];
            return (
              <li key={change.id}>
                <strong>{labelFor(AWAITING_LABELS, change.type, "Change")}</strong>:{" "}
                <Toilet id={change.looId} name={change.name} />
                {fields.length > 0 && ` (${fields.join(", ")})`}, sent{" "}
                <When iso={change.submittedAt} />
              </li>
            );
          })}
        </ul>
      ) : (
        <p>Nothing is waiting for review.</p>
      )}

      <h2>On the map</h2>
      {changes.length > 0 ? (
        <ul>
          {changes.map((change) => (
            <li key={`${change.looId}-${change.at}-${change.kind}`}>
              <strong>{labelFor(CHANGE_LABELS, change.kind, "Changed")}</strong>:{" "}
              <Toilet id={change.looId} name={change.name} />, <When iso={change.at} />
            </li>
          ))}
        </ul>
      ) : paged ? (
        <p>No older changes.</p>
      ) : (
        <p>
          No changes listed yet. <a href="/loos/add">Add a toilet</a>
        </p>
      )}
      {nextBefore && (
        <p>
          <a href={`${CONTRIBUTIONS_PATH}?before=${encodeURIComponent(nextBefore)}`}>
            Older changes
          </a>
        </p>
      )}

      {/* Changes from before launch carry no account, so a long-time contributor sees none. */}
      <p>
        This page lists changes you make on this version of the Toilet Map while signed in. Changes
        you made before it launched are still on the map, but aren't listed here.
      </p>
    </>
  );
}
