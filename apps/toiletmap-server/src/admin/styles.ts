// The admin's one stylesheet, built by vite.config.client.ts into public/admin/styles.css:
// Open Sans (its files go in public/admin/fonts/), the design system (reset, tokens and every
// component's CSS), then the admin's own layout.
// @ts-expect-error - CSS side-effect import
import "toiletmap-design-system/fonts.css";
// @ts-expect-error - CSS side-effect import
import "toiletmap-design-system/stylesheet.css";
// @ts-expect-error - CSS side-effect import
import "./styles/admin.css";
