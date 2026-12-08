/**
 * Pure helpers for keeping the selected marker in the part of the map the user can see:
 * the map container minus the details panel and the floating controls (search bar,
 * buttons). Kept free of Leaflet and the DOM so they can be unit tested directly.
 */

/** How far in from each edge of the map container something covers it, in px. */
export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * What the details panel reports through `onLayoutChange` whenever its size changes: the
 * viewport's mode (where toasts go), collapsed ("peek") or expanded, and how much of the map
 * container it covers (a strip along the bottom), so the map can keep the selected marker
 * clear of it.
 */
export interface PanelLayout {
  mode: "sheet" | "card";
  state: "peek" | "expanded";
  /** Pixels of the map container the panel covers, measured in from each edge. */
  occludes: Insets;
}

/** The parts of a DOMRect these helpers read. */
export interface RectLike {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Padding for Leaflet's `panInside`: [x, y] pairs, as Leaflet expects. */
export interface PanPadding {
  paddingTopLeft: [number, number];
  paddingBottomRight: [number, number];
}

export const NO_INSETS: Insets = Object.freeze({ top: 0, right: 0, bottom: 0, left: 0 });

/** Clear space kept between the marker and anything covering the map. */
export const REVEAL_MARGIN = 16;

/**
 * The selected marker's icon (see looIcon.ts LOO_ICON_SIZE.highlighted): 28×44, anchored at
 * its tip (bottom centre). `panInside` keeps the anchor point inside the padding, so the icon
 * itself needs room above the point and half its width either side.
 */
export const SELECTED_MARKER_SIZE: readonly [number, number] = [28, 44];

const clampPx = (n: number) => (Number.isFinite(n) && n > 0 ? Math.round(n) : 0);

/** The larger of two insets on each side. */
export function maxInsets(a: Insets, b: Insets): Insets {
  return {
    top: Math.max(a.top, b.top),
    right: Math.max(a.right, b.right),
    bottom: Math.max(a.bottom, b.bottom),
    left: Math.max(a.left, b.left),
  };
}

/**
 * How much of the container a floating element covers, attributed to the one edge where
 * that costs the least free space. A search bar across the top covers the top; a column of
 * buttons in the bottom-right corner covers the right; a wide button along the bottom covers
 * the bottom. Elements outside the container, or with no size, cover nothing.
 */
export function insetsForRect(rect: RectLike, container: RectLike): Insets {
  const left = Math.max(rect.left, container.left);
  const right = Math.min(rect.right, container.right);
  const top = Math.max(rect.top, container.top);
  const bottom = Math.min(rect.bottom, container.bottom);
  if (right <= left || bottom <= top) return { ...NO_INSETS };
  // Something covering (nearly) the whole map isn't floating over it: an overlay wrapper, or
  // a measurement taken mid-layout. Treating it as covering an edge would push the marker off.
  const width = container.right - container.left;
  const height = container.bottom - container.top;
  if (right - left >= width * 0.9 && bottom - top >= height * 0.9) return { ...NO_INSETS };

  const fromTop = bottom - container.top;
  const fromBottom = container.bottom - top;
  const fromLeft = right - container.left;
  const fromRight = container.right - left;
  const smallest = Math.min(fromTop, fromBottom, fromLeft, fromRight);
  const insets = { ...NO_INSETS };
  // Ties prefer top/bottom: the panel and the bars are horizontal.
  if (smallest === fromTop) insets.top = clampPx(fromTop);
  else if (smallest === fromBottom) insets.bottom = clampPx(fromBottom);
  else if (smallest === fromLeft) insets.left = clampPx(fromLeft);
  else insets.right = clampPx(fromRight);
  return insets;
}

/** Everything the floating controls cover, combined (the largest inset on each side). */
export function controlsInsets(rects: readonly RectLike[], container: RectLike): Insets {
  return rects.reduce<Insets>((acc, rect) => maxInsets(acc, insetsForRect(rect, container)), {
    ...NO_INSETS,
  });
}

/** A panel layout's occludes, sanitised (negative, NaN or missing sides become 0). */
export function sanitiseInsets(insets: Partial<Insets> | null | undefined): Insets {
  return {
    top: clampPx(insets?.top ?? 0),
    right: clampPx(insets?.right ?? 0),
    bottom: clampPx(insets?.bottom ?? 0),
    left: clampPx(insets?.left ?? 0),
  };
}

/**
 * Shrinks a pair of opposite paddings so at least `minFree` px stay between them. Without
 * this, a panel covering most of a short (landscape) phone would leave Leaflet a negative
 * box to fit the marker into. Both sides give up space in proportion to their size.
 */
function fitPair(a: number, b: number, size: number, minFree: number): [number, number] {
  const room = Math.max(0, size - minFree);
  const total = a + b;
  if (total <= room || total === 0) return [a, b];
  const scale = room / total;
  return [Math.floor(a * scale), Math.floor(b * scale)];
}

export interface PanPaddingOptions {
  /** Clear space around the marker; defaults to REVEAL_MARGIN. */
  margin?: number;
  /** The selected marker's icon [width, height], anchored bottom centre. */
  markerSize?: readonly [number, number];
}

/**
 * The `panInside` padding that keeps the selected marker clear of the panel (`occludes`) and
 * the floating controls (`controls`), plus a margin and room for the icon above its anchor.
 * The padding never squeezes the free area below the marker's own size.
 */
export function panPadding(
  container: { width: number; height: number },
  occludes: Insets,
  controls: Insets,
  { margin = REVEAL_MARGIN, markerSize = SELECTED_MARKER_SIZE }: PanPaddingOptions = {},
): PanPadding {
  const covered = maxInsets(sanitiseInsets(occludes), sanitiseInsets(controls));
  const [markerWidth, markerHeight] = markerSize;
  const halfWidth = Math.ceil(markerWidth / 2);
  const wanted = {
    top: covered.top + margin + markerHeight,
    bottom: covered.bottom + margin,
    left: covered.left + margin + halfWidth,
    right: covered.right + margin + halfWidth,
  };
  const [top, bottom] = fitPair(wanted.top, wanted.bottom, container.height, 1);
  const [left, right] = fitPair(wanted.left, wanted.right, container.width, 1);
  return { paddingTopLeft: [left, top], paddingBottomRight: [right, bottom] };
}

/**
 * The pixel offset to `panBy` after centring on a point so that it sits in the middle of the
 * free area left by `padding` rather than the middle of the container (used for a deep link,
 * where the marker should be comfortably in view, not just inside the edge).
 */
export function centreOffset(
  container: { width: number; height: number },
  padding: PanPadding,
): [number, number] {
  const [left, top] = padding.paddingTopLeft;
  const [right, bottom] = padding.paddingBottomRight;
  const freeCentreX = left + (container.width - left - right) / 2;
  const freeCentreY = top + (container.height - top - bottom) / 2;
  // panBy(v) moves the view by v, so the point moves by -v on screen.
  return [
    Math.round(container.width / 2 - freeCentreX),
    Math.round(container.height / 2 - freeCentreY),
  ];
}

/**
 * Whether two layouts cover the map differently enough to re-check the marker (a ResizeObserver
 * reports sub-pixel changes while the sheet animates).
 */
export function layoutChanged(prev: PanelLayout | null, next: PanelLayout | null): boolean {
  if (!prev || !next) return prev !== next;
  if (prev.mode !== next.mode || prev.state !== next.state) return true;
  const a = sanitiseInsets(prev.occludes);
  const b = sanitiseInsets(next.occludes);
  return (["top", "right", "bottom", "left"] as const).some((k) => Math.abs(a[k] - b[k]) >= 2);
}

/**
 * The CSS property on the map root holding the height the open panel covers at the bottom
 * of the map (LooMap.css lifts the bottom-right buttons and the attribution above it).
 */
export const PANEL_COVER_VAR = "--toilet-panel-cover";

/** The part of a rect above a strip `bottom` px tall along its bottom edge. */
export function aboveBottomInset<T extends RectLike>(rect: T, bottom: number): RectLike {
  return {
    top: rect.top,
    right: rect.right,
    left: rect.left,
    bottom: Math.max(rect.top, rect.bottom - clampPx(bottom)),
  };
}

/**
 * Insets measured against {@link aboveBottomInset}, back in the whole container's terms: a
 * bottom inset grows by the strip below. Others are unchanged.
 */
export function shiftBottom(insets: Insets, bottom: number): Insets {
  return insets.bottom > 0 ? { ...insets, bottom: insets.bottom + clampPx(bottom) } : insets;
}

/**
 * The data attribute on the map root set while the open panel leaves the bottom-right buttons
 * no room below the search bar (LooMap.css hides them then).
 */
export const CONTROLS_CROWDED_ATTR = "data-controls-crowded";

/**
 * Whether a column of buttons, lifted above the panel, would reach up into the controls at the
 * top of the map (the search bar, the buttons beside it) or past the map's top edge, keeping
 * `gap` px clear. Boxes with no size (hidden) don't count.
 */
export function columnCrowded(
  column: RectLike,
  above: readonly RectLike[],
  container: RectLike,
  gap: number,
): boolean {
  if (column.bottom - column.top <= 0 || column.right - column.left <= 0) return false;
  if (column.top < container.top + gap) return true;
  return above.some(
    (rect) =>
      rect.bottom - rect.top > 0 &&
      rect.right - rect.left > 0 &&
      rect.left < column.right &&
      column.left < rect.right &&
      column.top < rect.bottom + gap &&
      rect.top < column.bottom,
  );
}

/** Whether the viewer asked for reduced motion (false where matchMedia isn't available). */
export function prefersReducedMotion(
  win: Pick<Window, "matchMedia"> | undefined = globalThis.window,
): boolean {
  try {
    return !!win?.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

// ── Toasts ──────────────────────────────────────────────────────────────────

/** Where the map page's toasts sit (see toastLayout). */
export interface ToastLayout {
  /** px from the top of the viewport the toasts start below (plus the region's own gap). */
  offset: number;
  /** px from the viewport's left edge the toasts start at (right of the desktop card); null: the default. */
  left: number | null;
  /** px from the viewport's right edge the toasts end at (left of the right-hand controls); null: the default. */
  right: number | null;
}

export interface ToastLayoutInput {
  /** The panel's mode for this viewport ("card" from 768px), whether or not a panel is open. */
  mode: "sheet" | "card";
  /** The map container, in viewport coordinates. */
  container: RectLike;
  /** What the open panel covers of the container; null when none is open. */
  occludes: Insets | null;
  /** Bottom edge of the top row of floating controls (the search bar), in viewport px. */
  searchBottom: number | null;
  /**
   * Left edge of the right-hand column of floating buttons (zoom, the developer tools button),
   * in viewport px; null when none is showing.
   */
  rightControlsLeft?: number | null;
  /** The viewport's width (the toast region is fixed to the viewport). */
  viewportWidth?: number;
}

/**
 * Keeps toasts clear of the details panel, the selected marker, the floating controls and the
 * safe areas (the header has padded the top one):
 * - from 768px (the card): just below the search bar, between an open card and the right-hand
 *   column of buttons (zoom, developer tools), which on a short landscape screen reach up to
 *   the toasts' row;
 * - on a phone with no panel open: just below the search bar, which stays usable;
 * - on a phone with the sheet open: at the very top of the map, over the search bar. The
 *   expanded sheet leaves only the search bar and the marker room above it (10rem), so a toast
 *   below the bar would cover the toilet it is about; the bar can wait a few seconds.
 */
export function toastLayout(input: ToastLayoutInput): ToastLayout {
  const { mode, container, occludes, searchBottom } = input;
  if (mode === "sheet") {
    const offset = occludes === null ? (searchBottom ?? container.top) : container.top;
    return { offset: clampPx(offset), left: null, right: null };
  }
  const left = occludes && occludes.left > 0 ? clampPx(container.left + occludes.left) : null;
  const { rightControlsLeft, viewportWidth } = input;
  const right =
    rightControlsLeft != null && viewportWidth != null && rightControlsLeft < viewportWidth
      ? clampPx(viewportWidth - rightControlsLeft)
      : null;
  return { offset: clampPx(searchBottom ?? container.top), left, right };
}

export function toastLayoutEqual(a: ToastLayout, b: ToastLayout): boolean {
  return a.offset === b.offset && a.left === b.left && a.right === b.right;
}
