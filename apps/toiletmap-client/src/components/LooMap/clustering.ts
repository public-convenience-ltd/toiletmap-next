/**
 * How the main map folds nearby toilets into numbered clusters, by zoom.
 *
 * Based on the legacy map's `useMapClusterRadius` (200px below zoom 8, 100px to 13, 60px at 14
 * to 16, 20px at 17, 0 at 18), with three changes measured against the production dataset
 * (about 16,000 toilets): 100px below zoom 8, 40px at 16 and a small radius at 18. The numbers
 * are in the pull request "tune map clustering by zoom".
 */

/**
 * The closest the main map zooms: the OpenStreetMap tile layer's default, and the legacy map's
 * limit. Clusters seen here spread their toilets out when tapped (spiderfyOnMaxZoom).
 */
export const MAP_MAX_ZOOM = 18;

/**
 * At the closest zoom, pins closer than this (about 4m on the ground in Britain) would be drawn
 * almost on top of each other, so they share a cluster that spreads them out when tapped. Pins
 * further apart are their own pins. Some of those still overlap in part (a pin is 21 by 33px),
 * as they did in legacy, but each shows enough of itself to be tapped.
 */
export const STACKED_PIN_RADIUS = 10;

/**
 * The largest distance, in screen pixels, between a cluster's centre and a toilet folded into it.
 *
 * - Up to zoom 13 (country to city): 100px. Legacy used 100px from zoom 8 to 13 and 200px
 *   below 8 (its main map zoomed out to 5). We keep 100px when zoomed out: on our single
 *   cluster group, 200px leaves 2 to 7 clusters in view at zoom 6 (country view), 100px leaves
 *   13 to 27, so it still shows where the toilets are.
 * - 14 and 15 (neighbourhood): 60px, as legacy.
 * - 16 (streets, the "near me" zoom): 40px, down from legacy's 60px. Pins 40px apart never
 *   overlap (a pin is 21 by 33px), and far fewer toilets hide in clusters at this zoom.
 * - 17: 20px, as legacy. Pins closer than this are folded together; pins 20 to 33px apart
 *   still overlap in part.
 * - 18 (the closest zoom): only stacked pins (see STACKED_PIN_RADIUS). Legacy used 0, which
 *   still folded toilets at exactly one spot together but left pins a few metres apart drawn
 *   almost on top of each other.
 */
export function clusterRadiusForZoom(zoom: number): number {
  if (zoom >= MAP_MAX_ZOOM) return STACKED_PIN_RADIUS;
  if (zoom >= 17) return 20;
  if (zoom >= 16) return 40;
  if (zoom >= 14) return 60;
  return 100;
}
