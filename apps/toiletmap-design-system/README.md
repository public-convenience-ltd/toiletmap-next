# Toilet Map Design System

Shared Preact component library used by `toiletmap-client` and any future Toilet Map surfaces. All components are framework-agnostic at the token level; the Preact bindings live in `src/components/`.

## Components

| Component | Description |
|-----------|-------------|
| `Badge` | Short status label in a pill, tones `neutral` / `info` / `success` / `warning` / `error`. `variant="subtle"` drops the outline for facts that sit in a row; `icon` adds a decorative icon before the words |
| `Banner` | **Deprecated**: renders a `Notice` with Banner's old roles (h2 title; `role="alert"` for error/warning only). Use `Notice` |
| `ConfirmDialog` | "Are you sure?" modal: centred on wide screens, bottom sheet on narrow/touch. Focus trap, Escape/backdrop/× dismiss, `tone="destructive"`, busy while `onConfirm`'s promise runs. `initialFocus`: `"confirm"`, `"cancel"` (the default when destructive), `"title"` (for a dialog to read first, e.g. a list of changes) or a ref. `role="dialog"` for non-interrupting sheets |
| `Button` | Variants `primary`, `secondary`, `tertiary` (reads as a link, still tap-sized) and `destructive`. `htmlElement` selects `button` or `a`; the ref is that element |
| `DisclosureButton` | Shows or hides what is below it ("Show more", "Details"): `aria-expanded`, `aria-controls` and a turning chevron. Tertiary by default, or `variant="secondary"` |
| `Drawer` | Slide-in side panel |
| `FeatureList` | Yes / no / not-known facts, one row each in the order given. Yes is a tick, no a neutral grey cross (never red), not known a grey "?" with the words "Not known". Screen readers hear "Label, Yes" |
| `Footer` | Site footer with configurable links |
| `Header` / `MainMenu` | Site header and navigation menu |
| `Icon` | SVG icon renderer (see `IconName` union for available names) |
| `IconButton` | Icon-only button; `aria-label` is required. Variants `ghost` (the default), `filled` (a map control) and `subtle` (a light grey circle drawn at 2.25rem, with a hit area of at least `--tap-min`) |
| `InputField` | Labelled text input |
| `KeyValueList` | Labelled facts as a description list (`stacked` or `inline`); empty values are left out |
| `Logo` | Toilet Map wordmark/logo |
| `Notice` | Inline message as a "sign plate": a brand-tinted plate with a full outline and a round tone disc (i, tick, !, ×). Tones `info` / `success` / `warning` / `error`, optional `label` (uppercase, names the kind of message in words), title, action(s) and dismiss; `icon` swaps only the disc's glyph. `role="status"` (errors `role="alert"`) unless `announce="off"` or `autoFocus` |
| `MapOverlay` | Floating overlay container for map controls |
| `OpeningHoursDisplay` | Read-only week: one sentence when every day is the same; otherwise today first (frost-ice), the grouped week, and the full table on request with today's row `aria-current="date"`. Closed days are muted and say "Closed". `today={null}` marks no day (another time zone) |
| `OpeningHoursInput` | Controlled opening-hours editor. `value: null` means "Don't know"; otherwise a 7-day array. Includes "copy Monday" helpers. Pair with `validateOpeningTimes()` and `isTwentyFourHours()` |
| `Prose` | Long-form text (content pages, posts): headings, lists, links, quotes, tables, images and code in a ~70ch column, styling bare elements so Markdown needs no classes. Astro pages can use `<div class="prose">` directly |
| `RadioInput` | Accessible radio button group |
| `SectionHeading` | A panel's section label ("Opening hours"): small, bold, uppercase, tracked. `level` sets the heading level (default 3) |
| `Sheet` | Bottom sheet / modal |
| `SiteLayout` | Full-page wrapper (header + main + footer) |
| `Stack` | Flexbox layout primitive with configurable spacing and direction |
| `Center` | Centering layout primitive |
| `Switch` | Toggle switch input |
| `Tag` | Toggle chip: a `<button>` with `aria-pressed`, filled turquoise when `active` (e.g. a map filter). Not removable |
| `Toast` / `ToastRegion` / `toast` | Transient confirmations. Mount one `<ToastRegion />` (a polite live region, always rendered); call `toast.show({ message })` from any island. Auto-dismisses after 6 s, paused on hover/focus |
| `TextArea` | Labelled textarea |
| `TriStateToggle` | Three-state checkbox (`true` / `false` / unknown) for nullable boolean fields |
| `VisuallyHidden` | Accessibility utility that hides content visually but keeps it in the DOM |

## Usage

```tsx
import { Button, Notice, OpeningHoursInput, TriStateToggle } from "toiletmap-design-system";
```

All exports (components and their TypeScript types) are available from the package root. See `src/index.ts` for the full export list.

### Facility vocabulary

`FACILITIES`, `FACILITY_ORDER` and `facilityStatement()` (`src/vocabulary/facilities.ts`) hold one set of words per toilet field: a label, a short label, an icon, whether yes is good, a limit or neutral, a help sentence, and the statement for yes, no and not known ("Free", "Paid", "Cost not known"). Use them wherever a facility is named, so the panel, the filters and the form agree.

## Development

The design system is a pnpm workspace package. Every component and state is on the client's kitchen-sink page, `/dev/components` (dev and preview builds only; a 404 in production).

Tokens (`src/tokens.css`) include status colours (`--color-{info,success,warning,error}-{bg,border,icon}`), notice plates (`--notice-{tone}-{surface,edge,accent,on-accent}`), compact panel type (`--text-compact-body`, `--text-compact-small`, `--leading-body`, `--leading-compact`), text colours (`--color-text-muted`, `--color-text-error`), radius (`--radius-*`), elevation (`--shadow-1..3`) and stacking (`--z-*`). Their contrast is checked in `src/notifications.css.test.ts`. Also `--toilet-form-max-width`, the column shared by the add/edit form and the report flow.

The stylesheet gives every link without a class the brand link colour (`--color-link`) at zero specificity, so no page shows the browser's default blue. Decorative icons (no `aria-label`) render no `<title>`, so they add nothing to the text of what they sit in.

## Tests

```sh
pnpm --filter toiletmap-design-system test
```
