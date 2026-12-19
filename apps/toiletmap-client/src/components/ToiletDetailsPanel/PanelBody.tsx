import type { ComponentChildren, RefObject } from "preact";
import { Button, Icon, Stack } from "toiletmap-design-system";
import styles from "./ToiletDetailsPanel.module.css";

/**
 * What the panel's frame (ToiletDetailsPanel: open state, focus, Escape, layout reports) hands
 * the content it shows, a toilet's details or its basic panel.
 */
export interface PanelFrame {
  expanded: boolean;
  /** A phone on its side: the collapsed panel is one row, Close at its end (CSS). */
  short: boolean;
  titleId: string;
  detailsId: string;
  headingRef: RefObject<HTMLHeadingElement>;
  closeRef: RefObject<HTMLButtonElement>;
  detailsRef: RefObject<HTMLButtonElement>;
  scrollRef: RefObject<HTMLDivElement>;
  expand: () => void;
  collapse: () => void;
  close: () => void;
  /** Scrolls the details back to the top and focuses the name. */
  backToTop: () => void;
}

export interface PanelBodyProps {
  frame: PanelFrame;
  name: string;
  /** The distance from the viewer, beside the name. */
  distance: string | null;
  /** Messages for this toilet: under the name, expanded or collapsed. */
  notices?: ComponentChildren;
  /** Beside the name when collapsed (the removal badge). */
  badge?: ComponentChildren;
  /** Under the badge; with the notices when collapsed (the toilet it duplicates). */
  aside?: ComponentChildren;
  /** The main buttons (Directions, restore): in the collapsed row too, before Details. */
  actions?: ComponentChildren;
  /** The rest of the first column, expanded only. */
  more?: ComponentChildren;
  /** The other columns, expanded only. */
  columns?: ComponentChildren;
}

/** A name this long or longer is set a size smaller (it would take four lines or more). */
const LONG_NAME_LENGTH = 32;

/** Walking directions to the toilet (directionsUrl), in a new tab. */
export function DirectionsButton({ href }: { href: string }) {
  return (
    <Button variant="primary" href={href} target="_blank" rel="noopener noreferrer">
      <Icon icon="diamond-turn-right" size="medium" />
      <span>Directions</span>
    </Button>
  );
}

/**
 * The panel's layout. Expanded: a Close button that collapses it, then the details in columns
 * that scroll inside a capped height, the first one headed by the name. Collapsed: the name
 * (with the distance), a Close button that closes it, and the main buttons with Details.
 */
export function PanelBody({
  frame,
  name,
  distance,
  notices,
  badge,
  aside,
  actions,
  more,
  columns,
}: PanelBodyProps) {
  const title = (
    <div className={styles.heading}>
      <h2
        id={frame.titleId}
        className={styles.name}
        data-long={name.length >= LONG_NAME_LENGTH ? "" : undefined}
        tabIndex={-1}
        ref={frame.headingRef}
      >
        {name}
      </h2>
      {distance && <p className={styles.distance}>{distance}</p>}
    </div>
  );

  /** The collapsed panel's Close, which closes it. */
  const closePanelButton = (
    <Button type="button" variant="secondary" class={styles.closeButton} onClick={frame.close}>
      <Icon icon="xmark" size="small" />
      <span>Close</span>
    </Button>
  );

  if (frame.expanded) {
    return (
      <div className={styles.expanded}>
        <Button
          ref={frame.closeRef}
          type="button"
          variant="secondary"
          class={styles.collapseButton}
          onClick={frame.collapse}
          aria-expanded="true"
          aria-controls={frame.detailsId}
        >
          <Icon icon="xmark" size="medium" />
          <span>Close</span>
        </Button>
        <div id={frame.detailsId} className={styles.container} ref={frame.scrollRef}>
          <div className={styles.headingColumn}>
            <Stack>
              {title}
              {notices}
              {badge}
              {aside}
              {actions}
              {more}
            </Stack>
          </div>
          {columns}
        </div>
      </div>
    );
  }

  return (
    <div className={styles.collapsed}>
      <div className={styles.collapsedTitle}>
        {title}
        {badge}
        {!frame.short && closePanelButton}
      </div>
      {(aside || notices) && (
        <div className={styles.collapsedNotices}>
          {aside}
          {notices}
        </div>
      )}
      <div className={styles.actions}>
        {actions}
        <Button
          ref={frame.detailsRef}
          type="button"
          variant="secondary"
          onClick={frame.expand}
          aria-expanded="false"
        >
          <Icon icon="list" size="small" />
          <span>Details</span>
        </Button>
      </div>
      {/* On a short screen Close ends the one row, so it comes after the buttons in the
          tab order too. */}
      {frame.short && closePanelButton}
    </div>
  );
}
