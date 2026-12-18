# toiletmap-design-system

Shared Preact components and three CSS entry points for the Toilet Map. The client uses the
components and the stylesheets. The server's admin builds `fonts.css` and `stylesheet.css`
into its own stylesheet and copies some components' markup in Hono JSX (`apps/toiletmap-server/src/admin/components/ds.tsx`); its test
`test/unit/admin-ds.test.ts` fails if a copy uses a class this package no longer defines.

| Import | What |
| --- | --- |
| `toiletmap-design-system` | Components and their types. `src/index.ts` is the full list. |
| `toiletmap-design-system/tokens.css` | Design tokens: colours, chart colours, spacing, radius, shadows, stacking |
| `toiletmap-design-system/stylesheet.css` | Base styles, including link colour and `.prose` |
| `toiletmap-design-system/fonts.css` | Open Sans `@font-face` rules (`@fontsource/open-sans`, SIL Open Font License). Import it from a script, not with `@import` in an Astro `<style>`, so the build finds the font files. Ship its `LICENSE` with them. |

```tsx
import { Button, Notice, OpeningHoursInput } from "toiletmap-design-system";
```

## Components

- **Actions**: `Button` (`primary`, `secondary`, `destructive`; an `a` when it has `href`,
  otherwise a `button`), `IconButton`, `Tag` (a toggle).
- **Messages**: `Notice` (info, success, warning, error), `Toast` and `ToastRegion`,
  `ConfirmDialog`, `Badge`.
- **Panels**: `Sheet` (a modal panel from the bottom, left or right), `Drawer`.
- **Forms**: `InputField`, `TextArea`, `TriStateToggle` (yes, no or unknown, as a radio
  group), `OpeningHoursInput` (seven days; `null` means unknown).
- **Page**: `Header` (with its menu), `Footer`, `Logo`, and the `.prose` class for long-form
  text (CSS only: `Prose.css`).
- **Charts** (`src/charts`): `ProportionBar` (a yes/no bar that fills the whole, or a meter
  with an outlined empty track for the rest of a `total`), `ProportionRow` and
  `ProportionList` (name, headline figure, bar and detail lines, all worded by the caller),
  `ChartLegend`, `StatTile`, `Sparkline` (a line with gaps for missing days) and
  `ChartFigure` (title, summary, "How to read this chart" and "Show as a table" disclosures,
  and "Figures from" a date). Server-rendered SVG with geometry in attributes: no script and
  no inline styles, so the markup passes the admin's Content-Security-Policy. Bars are
  `aria-hidden`; the figures beside them are the text. Geometry and number formatting come
  from `@toiletmap/viz`; colours from the `--chart-*` tokens (yes navy, no grey, never a
  status colour), mapped to system colours in forced-colours mode.
- **Layout and utilities**: `Stack`, `Center`, `VisuallyHidden`, `Icon`.

Props and behaviour are documented in each component's JSDoc. A component that takes extra
classes takes them as `class` (not `className`) and puts them after its own. Opening-hours
rules come from `@toiletmap/opening-hours`.

## See them

Every component and state is on the client's kitchen-sink page, `/dev/components` (dev and
preview builds only).

## Tests

```bash
pnpm --filter toiletmap-design-system test
pnpm --filter toiletmap-design-system typecheck
```

`src/classes.test.tsx` fails when a component renders a class no stylesheet defines.
`src/classProp.test.tsx` checks the `class` prop. `src/notifications.css.test.ts` checks the
contrast of the status colours, and `src/charts/charts.css.test.ts` that of the chart colours
(neighbouring fills and the track's outline at least 3:1, axis text 4.5:1).
