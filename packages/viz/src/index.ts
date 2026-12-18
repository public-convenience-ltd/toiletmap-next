/**
 * Framework-free chart helpers for the Toilet Map: the words a chart says (counts, shares and
 * changes) and the geometry it draws (scales, axis ticks, line paths and proportion bars).
 *
 * Shared by the design system's chart components, the site and the admin, so it must stay
 * free of any framework, DOM or dependency.
 */
export { formatChange, formatCount, formatShare, splitShares } from "./format";
export {
  PROPORTION_BAR_LAYOUT,
  type SegmentBox,
  type SegmentGeometry,
  type SegmentGeometryOptions,
  segmentGeometry,
} from "./geometry";
export { type Interval, type LinePoint, linePath, niceTicks, scaleLinear } from "./scale";
