/**
 * The developer tools' class names, and their CSS.
 *
 * Astro puts the CSS of every module an island can reach into the page, lazy chunks included.
 * As a CSS module, the tools' styles were in every production map page although the tools
 * never load there. So the CSS comes in as a string (`?inline`, which Astro leaves alone) and
 * goes into the page when this chunk loads: only pages that open the tools carry it.
 */
import css from "./DeveloperTools.css?inline";

const STYLE_ID = "developer-tools-styles";

if (typeof document !== "undefined") {
  // Reused when the dev server reloads this module, so an edit replaces the old rules.
  let style = document.getElementById(STYLE_ID);
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  style.textContent = css;
}

const styles = {
  trigger: "developer-tools__trigger",
  button: "developer-tools__button",
  tooltip: "developer-tools__tooltip",
  panel: "developer-tools__panel",
  header: "developer-tools__header",
  title: "developer-tools__title",
  body: "developer-tools__body",
  section: "developer-tools__section",
  sectionTitle: "developer-tools__section-title",
  rows: "developer-tools__rows",
  row: "developer-tools__row",
  actions: "developer-tools__actions",
  links: "developer-tools__links",
  note: "developer-tools__note",
  message: "developer-tools__message",
} as const;

export default styles;
