import { useState } from "preact/hooks";
import {
  Badge,
  Button,
  DisclosureButton,
  FeatureList,
  Icon,
  Notice,
  OpeningHoursDisplay,
  SectionHeading,
} from "toiletmap-design-system";
import type { LooDetail } from "../../api/loos";
import { facilityItems, freshness } from "./format";
import styles from "./ToiletDetailsPanel.module.css";

export const VERIFIED_MESSAGE = "Thanks!";
/** The verify button: its visible text is also its accessible name. */
export const VERIFY_LABEL = "Yes, it's still here";
/** The edit link beside it. */
export const SUGGEST_EDIT_LABEL = "No, suggest an edit";

/** Notes longer than this (or with more line breaks) start cut to three lines. */
const LONG_NOTES_CHARS = 160;
const LONG_NOTES_LINES = 3;

export type VerifyState =
  | { status: "idle" | "sending" }
  | { status: "done"; verifiedAt: string }
  | { status: "error"; message: string };

export interface ToiletDetailsProps {
  id: string;
  toilet: LooDetail;
  isRemoved: boolean;
  /** Today's index (Mon = 0) in the toilet's time zone, or null when that isn't known. */
  today: number | null;
  now: Date;
  verify: VerifyState;
  onVerify: () => void;
  /** The verified date to show (a fresh verification in this panel wins). */
  verifiedAt: string | null | undefined;
}

/** "Good to know": the notes as a callout, cut to three lines with "Show more". */
function NotesCallout({ id, notes }: { id: string; notes: string }) {
  const [open, setOpen] = useState(false);
  const long = notes.length > LONG_NOTES_CHARS || notes.split("\n").length > LONG_NOTES_LINES;
  const textId = `${id}-notes-text`;
  return (
    <section className={styles.section} aria-labelledby={`${id}-notes`}>
      <SectionHeading id={`${id}-notes`}>Good to know</SectionHeading>
      <div className={styles.callout}>
        <Icon icon="note-sticky" size="small" class={styles.calloutIcon} />
        <div className={styles.calloutBody}>
          <p id={textId} className={styles.notes} data-clamped={long && !open ? "" : undefined}>
            {notes}
          </p>
          {long && (
            <DisclosureButton
              expanded={open}
              controls={textId}
              onToggle={setOpen}
              class={styles.inlineDisclosure}
            >
              {open ? "Show less" : "Show more"}
            </DisclosureButton>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * Everything below the summary, in order: the notes ("Good to know"), the opening hours, the
 * facilities, and "Is this right?" (when it was last checked, and the verify / edit / report
 * actions). A removed toilet shows only its notes and when it was last checked: its hours and
 * facilities no longer help anyone find a toilet.
 */
export default function ToiletDetails({
  id,
  toilet,
  isRemoved,
  today,
  now,
  verify,
  onVerify,
  verifiedAt,
}: ToiletDetailsProps) {
  const looHref = `/loos/${encodeURIComponent(toilet.id)}`;
  const editHref = `${looHref}/edit`;
  const notes = typeof toilet.notes === "string" ? toilet.notes.trim() : "";
  const facilities = facilityItems(toilet);
  const anyUnknown = facilities.some((item) => item.value === null);
  const fresh = freshness(verifiedAt, toilet.updatedAt, now);

  return (
    <div id={id} className={styles.details}>
      {notes && <NotesCallout id={id} notes={notes} />}

      {!isRemoved && (
        <section className={styles.section} aria-labelledby={`${id}-hours`}>
          <SectionHeading id={`${id}-hours`}>Opening hours</SectionHeading>
          <OpeningHoursDisplay
            hours={toilet.openingTimes}
            today={today}
            note="Hours may vary on bank holidays."
            empty={
              <>
                Hours not known.{" "}
                <a href={editHref} className={styles.inlineLink}>
                  Add them
                </a>
              </>
            }
          />
        </section>
      )}

      {!isRemoved && (
        <section className={styles.section} aria-labelledby={`${id}-facilities`}>
          <SectionHeading id={`${id}-facilities`}>Facilities</SectionHeading>
          <FeatureList items={facilities} aria-labelledby={`${id}-facilities`} />
          {anyUnknown && (
            <p className={styles.prompt}>
              Know something we don't?{" "}
              <a href={editHref} className={styles.inlineLink}>
                Add what you know
              </a>
            </p>
          )}
        </section>
      )}

      <section className={styles.section} aria-labelledby={`${id}-check`}>
        <SectionHeading id={`${id}-check`}>
          {isRemoved ? "Last checked" : "Is this right?"}
        </SectionHeading>
        <p className={styles.freshness}>
          <Badge
            tone={fresh.stale ? "warning" : "neutral"}
            variant="subtle"
            icon="clock"
            data-testid="freshness"
            data-stale={fresh.stale ? "" : undefined}
          >
            {fresh.iso ? (
              <time dateTime={fresh.iso} title={fresh.date ?? undefined}>
                {fresh.text}
                <span className="visually-hidden">, on {fresh.date}</span>
              </time>
            ) : (
              fresh.text
            )}
          </Badge>
        </p>
        {!isRemoved && (
          <>
            <div className={styles.checkActions}>
              {verify.status !== "done" && (
                <Button
                  htmlElement="button"
                  type="button"
                  variant="secondary"
                  onClick={onVerify}
                  disabled={verify.status === "sending"}
                  aria-busy={verify.status === "sending"}
                >
                  <Icon icon="check" size="small" />
                  {VERIFY_LABEL}
                </Button>
              )}
              <Button htmlElement="a" variant="secondary" href={editHref}>
                <Icon icon="pen-to-square" size="small" />
                {SUGGEST_EDIT_LABEL}
              </Button>
            </div>
            {/* The live region stays on the page; the result is a compact DS Notice in it. */}
            <div role="status" className={styles.verifyStatus}>
              {verify.status === "done" && (
                <Notice tone="success" size="compact" announce="off">
                  {VERIFIED_MESSAGE}
                </Notice>
              )}
              {verify.status === "error" && (
                <Notice tone="error" size="compact" announce="off">
                  {verify.message}
                </Notice>
              )}
            </div>
            <Button htmlElement="a" variant="tertiary" href={`${looHref}/remove`}>
              <Icon icon="warning" size="small" />
              Report a problem
            </Button>
          </>
        )}
      </section>
    </div>
  );
}
