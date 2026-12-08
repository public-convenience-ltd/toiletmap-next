import {
  addFormView,
  DEFAULT_MAP_VIEW,
  type MapView,
  mapViewFromSearch,
  readMapView,
  toMapView,
  wrapLng,
} from "../../LooMap/mapView";
import { isValidLatLng, type LatLng } from "../geometry";

// Where the picker's map opens, and its centre as data.

/** Six decimal places: what the picker keeps and reports. */
export const round6 = (n: number) => Number(n.toFixed(6));
/** A map centre as data: Leaflet doesn't wrap it, so on another copy of the world it reads 185. */
export const toLatLng = (value: { lat: number; lng: number }): LatLng => ({
  lat: value.lat,
  lng: wrapLng(value.lng),
});
/** A location that is there and inside WGS84 bounds. */
export const hasValidLocation = (value: LatLng | null | undefined): value is LatLng =>
  !!value && isValidLatLng(value.lat, value.lng);

/** Where the map opens when there is no pin yet. */
export function resolveStartView(mode: "add" | "edit", initialView?: MapView | null): MapView {
  const given = initialView ? toMapView(initialView.lat, initialView.lng, initialView.zoom) : null;
  const fromUrl =
    !given && mode === "add" && typeof window !== "undefined"
      ? mapViewFromSearch(window.location.search)
      : null;
  // The opening view is never a placed pin, wherever it came from (the "Add a toilet here"
  // link carries the live map view): it only decides where the user starts looking.
  return addFormView(given ?? fromUrl ?? readMapView() ?? DEFAULT_MAP_VIEW);
}

/** Metres per screen pixel at `zoom` (Web Mercator), at latitude `lat`. */
export const metersPerPixel = (lat: number, zoom: number) =>
  (156_543.034 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
