import type { ComponentChildren, Ref } from "preact";
import {
  Badge,
  type BadgeTone,
  Button,
  DisclosureButton,
  Icon,
  IconButton,
} from "toiletmap-design-system";
import type { Essential, StatusTone } from "./format";
import styles from "./ToiletDetailsPanel.module.css";

export interface ToiletSummaryProps {
  name: string;
  titleId: string;
  headingRef: Ref<HTMLHeadingElement>;
  /** The summary's (pinned header's) root, measured for the expanded sheet's scroll padding. */
  summaryRef?: Ref<HTMLDivElement>;
  /** "Hackney · 350 m away", or null when neither is known. */
  where: string | null;
  /** The open-now badge; null for a removed toilet. */
  status: { tone: StatusTone; text: string } | null;
  /** Cost, access and any limits, in fixed slots; empty for a removed toilet. */
  essentials: Essential[];
  /** Directions link, or null (no location, or removed). */
  directionsHref: string | null;
  /** Shares the toilet's page (the share sheet, or copies the link); null hides Share. */
  onShare: (() => void) | null;
  /** Shown in place of Directions for a removed toilet that can be restored. */
  restoreAction?: ComponentChildren;
  expanded: boolean;
  /**
   * The expanded bottom sheet: pin only a compact header (name, where / open now, the
   * collapse and Close buttons) and move the rest to the top of the scrolling content.
   */
  compact?: boolean;
  detailsId: string;
  detailsToggleRef: Ref<HTMLButtonElement>;
  onToggleDetails: () => void;
  onClose: () => void;
  /** Compact DS Notices: removed, pending, offline, restore result. */
  notices?: ComponentChildren;
}

const STATUS_TONES: Record<StatusTone, BadgeTone> = {
  open: "success",
  closed: "neutral",
  unknown: "neutral",
};

/**
 * The top of the panel, above the details it opens with: all that shows once the Details
 * toggle (or the sheet's handle) collapses it. In order (the panel's information hierarchy):
 *
 * 1. where: the name, then the area and distance;
 * 2. open now: one status badge;
 * 3. essentials: cost and access always, and a RADAR key or urinals only when true;
 * 4. notices (removed, pending, offline), then the actions: Directions, Share, Details.
 *
 * In the expanded bottom sheet (`compact`) only a slim header stays pinned: the name (at most
 * three lines) beside the collapse and Close buttons, and below them, across the full width,
 * the where / open-now line. The essentials, notices and actions move to the top of the
 * scrolling content just below it, so the details get most of the sheet.
 */
export default function ToiletSummary({
  name,
  titleId,
  headingRef,
  summaryRef,
  where,
  status,
  essentials,
  directionsHref,
  onShare,
  restoreAction,
  expanded,
  compact = false,
  detailsId,
  detailsToggleRef,
  onToggleDetails,
  onClose,
  notices,
}: ToiletSummaryProps) {
  const whereItem = where && <p className={styles.where}>{where}</p>;
  const statusItem = status && (
    <Badge
      tone={STATUS_TONES[status.tone]}
      variant="subtle"
      icon="clock"
      class={styles.status}
      data-tone={status.tone}
      data-testid="open-now"
    >
      {status.text}
    </Badge>
  );
  const meta = (whereItem || statusItem) && (
    <div className={styles.meta}>
      {whereItem}
      {statusItem}
    </div>
  );
  const essentialsItem = essentials.length > 0 && (
    <ul className={styles.essentials} aria-label="Essentials">
      {essentials.map((item) => (
        <li key={item.key}>
          <Badge
            tone={item.tone}
            variant="subtle"
            icon={item.icon}
            data-testid={item.key === "cost" ? "payment" : undefined}
          >
            {item.text}
          </Badge>
        </li>
      ))}
    </ul>
  );
  const directions = directionsHref && (
    <Button
      htmlElement="a"
      variant="primary"
      href={directionsHref}
      target="_blank"
      rel="noopener noreferrer"
    >
      <Icon icon="diamond-turn-right" size="small" />
      Directions
    </Button>
  );
  const share = onShare && (
    <Button htmlElement="button" type="button" variant="secondary" onClick={onShare}>
      <Icon icon="share" size="small" />
      Share
    </Button>
  );
  const actions = (extra?: ComponentChildren) =>
    (directions || share || restoreAction || extra) && (
      <div className={styles.actions}>
        {directions}
        {restoreAction}
        {share}
        {extra}
      </div>
    );

  return (
    <>
      <div
        className={compact ? `${styles.summary} ${styles.compactHeader}` : styles.summary}
        ref={summaryRef}
      >
        <div className={styles.summaryHeader}>
          <h2 id={titleId} className={styles.name} tabIndex={-1} ref={headingRef}>
            {name}
          </h2>
          <div className={styles.headerControls}>
            {/* Pinned with the name, so the sheet can be collapsed from anywhere in it. */}
            {compact && (
              <IconButton
                ref={detailsToggleRef}
                icon="chevron-down"
                size="small"
                variant="subtle"
                aria-label="Details"
                aria-expanded={expanded}
                aria-controls={expanded ? detailsId : undefined}
                onClick={onToggleDetails}
              />
            )}
            {/* Always closes the panel: the handle, Details and Escape collapse it. */}
            <IconButton icon="xmark" variant="subtle" aria-label="Close" onClick={onClose} />
          </div>
        </div>

        {meta}

        {!compact && essentialsItem}
        {!compact && notices}
        {!compact &&
          actions(
            <DisclosureButton
              ref={detailsToggleRef}
              variant="secondary"
              expanded={expanded}
              controls={expanded ? detailsId : undefined}
              onToggle={onToggleDetails}
            >
              Details
            </DisclosureButton>,
          )}
      </div>

      {/* The expanded sheet: first thing in the scrolling content, just below the header. */}
      {compact && (
        <div className={styles.summaryExtras}>
          {essentialsItem}
          {notices}
          {actions()}
        </div>
      )}
    </>
  );
}
