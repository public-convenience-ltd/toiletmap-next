# toiletmap-design-system

Shared Preact components and two CSS entry points for the Toilet Map. The client uses the
components and both stylesheets. The server's admin links `stylesheet.css` and copies some
components' markup in Hono JSX (`apps/toiletmap-server/src/admin/components/ds.tsx`); its test
`test/unit/admin-ds.test.ts` fails if a copy uses a class this package no longer defines.

| Import | What |
| --- | --- |
| `toiletmap-design-system` | Components and their types. `src/index.ts` is the full list. |
| `toiletmap-design-system/tokens.css` | Design tokens: colours, spacing, radius, shadows, stacking |
| `toiletmap-design-system/stylesheet.css` | Base styles, including link colour and `.prose` |

```tsx
import { Button, Notice, OpeningHoursInput } from "toiletmap-design-system";
```

## Components

- **Actions**: `Button` (`primary`, `secondary`, `destructive`; renders a `button` or an
  `a`), `IconButton`, `Tag` (a toggle).
- **Messages**: `Notice` (info, success, warning, error), `Toast` and `ToastRegion`,
  `ConfirmDialog`, `Badge`. `Banner` is deprecated: use `Notice`.
- **Panels**: `BottomSheet` (a non-modal region with peek and expanded states), `Sheet` (a
  modal panel from the bottom, left or right), `Drawer`, `MapOverlay`.
- **Forms**: `InputField`, `TextArea`, `RadioInput`, `Switch`, `TriStateToggle` (yes, no or
  unknown, as a radio group), `OpeningHoursInput` (seven days; `null` means unknown).
- **Page**: `Header` (with its menu), `Footer`, `SiteLayout`, `Logo`, `Prose`.
- **Layout and utilities**: `Stack`, `Center`, `VisuallyHidden`, `Icon`.

Props and behaviour are documented in each component's JSDoc. Opening-hours rules come from
`@toiletmap/opening-hours`.

## See them

Every component and state is on the client's kitchen-sink page, `/dev/components` (dev and
preview builds only).

## Tests

```bash
pnpm --filter toiletmap-design-system test
pnpm --filter toiletmap-design-system typecheck
```

`src/notifications.css.test.ts` checks the contrast of the status colours.
