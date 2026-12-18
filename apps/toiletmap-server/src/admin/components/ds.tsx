/**
 * The design system's components for the admin, as Hono JSX.
 *
 * The site renders the real Preact components (`apps/toiletmap-design-system`); the admin
 * worker has no Preact, so these copy their markup and class names, and the admin page links
 * the design system's stylesheet (`src/admin/styles.ts`). `test/unit/admin-ds.test.ts`
 * renders every component here and fails if it emits a class the stylesheets do not define,
 * so a renamed class in the design system breaks CI instead of the admin's look.
 *
 * No JSX pragma: this file compiles as `hono/jsx` on the server and as `hono/jsx/dom` in the
 * explorer island (Vite's esbuild setting). Keep it free of server-only imports.
 *
 * PageHeader and StatTile are admin-only; their classes live in `src/admin/styles/admin.css`.
 * ProportionBar copies the design system's chart kit, with its geometry from `@toiletmap/viz`.
 */
import { PROPORTION_BAR_LAYOUT, segmentGeometry } from "@toiletmap/viz";
import type { Child, JSX } from "hono/jsx";

type Attributes<Tag extends keyof JSX.IntrinsicElements> = Omit<
  JSX.IntrinsicElements[Tag],
  "children" | "class"
>;

/** Joins class names, skipping empty ones. */
export const cx = (...names: Array<string | false | null | undefined>) =>
  names.filter(Boolean).join(" ");

/** Every icon in the shared sprite (`apps/toiletmap-client/public/sprites/solid.svg`). */
export const ICON_NAMES = [
  "share",
  "asterisk",
  "comments",
  "bars",
  "filter",
  "angle-right",
  "circle-plus",
  "spinner",
  "map-location-dot",
  "diamond-turn-right",
  "xmark",
  "note-sticky",
  "plus",
  "minus",
  "pen-to-square",
  "chevron-down",
  "circle-xmark",
  "clock",
  "list",
  "question",
  "check",
  "person-dress",
  "person",
  "wheelchair-move",
  "key",
  "toilet",
  "sterling-sign",
  "child",
  "gear",
  "baby",
  "magnifying-glass",
  "info",
  "warning",
  "success",
] as const;

export type IconName = (typeof ICON_NAMES)[number];

/** The sprite, copied into `public/admin/` at build (see vite.config.client.ts). */
const SPRITE_PATH = "/admin/sprites/solid.svg";

/** The site's logo, copied next to the sprite. */
const LOGO_PATH = "/admin/logo.svg";

export const Icon = (props: {
  icon: IconName;
  size?: "small" | "medium" | "large" | "x-large";
  spin?: boolean;
  /** Gives the icon a name (role="img"); without it the icon is decorative. */
  label?: string;
  class?: string;
}) => {
  const svgClass = cx(props.size ?? "small", props.spin && "spin");
  const href = `${SPRITE_PATH}#${props.icon}`;
  return (
    <span class={cx("icon", props.class)}>
      {props.label ? (
        <svg fill="currentColor" class={svgClass} role="img" aria-label={props.label}>
          <title>{props.label}</title>
          <use href={href} />
        </svg>
      ) : (
        <svg fill="currentColor" class={svgClass} aria-hidden="true">
          <use href={href} />
        </svg>
      )}
    </span>
  );
};

type ButtonVariant = "primary" | "secondary" | "destructive";

type ButtonProps = {
  variant?: ButtonVariant;
  class?: string;
  children: Child;
} & (
  | ({ href: string; newTab?: boolean; type?: never } & Attributes<"a">)
  | ({ href?: undefined; newTab?: never } & Attributes<"button">)
);

/** Design-system Button: a link when it has `href`, otherwise a `<button type="button">`. */
export const Button = ({
  variant = "primary",
  class: extra,
  children,
  href,
  newTab,
  ...rest
}: ButtonProps) => {
  const className = cx("button", variant !== "primary" && `button--${variant}`, extra);
  if (href !== undefined) {
    return newTab ? (
      <a
        {...(rest as Attributes<"a">)}
        href={href}
        class={className}
        target="_blank"
        rel="noopener"
      >
        {children}
        <span class="visually-hidden"> (opens in a new tab)</span>
      </a>
    ) : (
      <a {...(rest as Attributes<"a">)} href={href} class={className}>
        {children}
      </a>
    );
  }
  const { type = "button", ...buttonRest } = rest as Attributes<"button">;
  return (
    <button type={type} class={className} {...buttonRest}>
      {children}
    </button>
  );
};

export type Tone = "neutral" | "info" | "success" | "warning" | "error";

/**
 * A short status label: a pill in one of the shared status tones. Neutral is the base style,
 * so it has no modifier class (the stylesheet defines none).
 */
export const Badge = ({
  tone = "neutral",
  icon,
  class: extra,
  children,
  ...rest
}: { tone?: Tone; icon?: IconName; class?: string; children: Child } & Attributes<"span">) => (
  <span class={cx("badge", tone !== "neutral" && `badge--${tone}`, extra)} {...rest}>
    {icon && <Icon icon={icon} />}
    {children}
  </span>
);

/**
 * A design-system Tag: a pill. The site's Tag is always a button; here it is a plain label
 * unless `as="button"` (then extra props such as onClick and aria-label pass through).
 */
export const Tag = ({
  active,
  as = "span",
  class: extra,
  children,
  ...rest
}: {
  active?: boolean;
  as?: "span" | "button";
  class?: string;
  children: Child;
} & Attributes<"button">) => {
  const className = cx("tag", active && "tag--active", extra);
  return as === "button" ? (
    <button type="button" class={className} {...rest}>
      {children}
    </button>
  ) : (
    <span class={className}>{children}</span>
  );
};

export type NoticeTone = "info" | "success" | "warning" | "error";

const NOTICE_GLYPHS: Record<NoticeTone, IconName | "i" | "!"> = {
  info: "i",
  success: "check",
  warning: "!",
  error: "xmark",
};

/**
 * An inline message (the design system's Notice). `announce` picks the live role: polite
 * (status), assertive (alert, the default for errors) or off (a message that is there when
 * the page loads).
 */
export const Notice = ({
  tone = "info",
  title,
  headingLevel,
  announce,
  compact,
  actions,
  class: extra,
  children,
  ...rest
}: {
  tone?: NoticeTone;
  title?: Child;
  headingLevel?: 2 | 3;
  announce?: "polite" | "assertive" | "off";
  compact?: boolean;
  actions?: Child;
  class?: string;
  children?: Child;
} & Omit<Attributes<"div">, "title">) => {
  const live = announce ?? (tone === "error" ? "assertive" : "polite");
  const role = live === "off" ? undefined : live === "assertive" ? "alert" : "status";
  const glyph = NOTICE_GLYPHS[tone];
  const hasTitle = title !== undefined && title !== null && title !== "";
  return (
    <div
      {...rest}
      class={cx("notice", `notice--${tone}`, compact && "notice--compact", extra)}
      role={role}
    >
      <span class="notice__icon" aria-hidden="true">
        {glyph === "i" || glyph === "!" ? (
          <span class="notice__glyph" data-glyph={glyph} />
        ) : (
          <Icon icon={glyph} />
        )}
      </span>
      <div class="notice__body">
        {hasTitle &&
          (headingLevel === 2 ? (
            <h2 class="notice__title">{title}</h2>
          ) : headingLevel === 3 ? (
            <h3 class="notice__title">{title}</h3>
          ) : (
            <p class="notice__title">{title}</p>
          ))}
        {children !== undefined && children !== null && (
          <div class="notice__content">{children}</div>
        )}
        {actions && <div class="notice__actions">{actions}</div>}
      </div>
    </div>
  );
};

/** A text field (the design system's InputField). */
export const InputField = ({ class: extra, ...rest }: { class?: string } & Attributes<"input">) => (
  <input class={cx("input", extra)} {...rest} />
);

/** A drop-down styled like InputField (admin.css adds the chevron to `select.input`). */
export const Select = ({
  class: extra,
  children,
  ...rest
}: { class?: string; children: Child } & Attributes<"select">) => (
  <select class={cx("input", extra)} {...rest}>
    {children}
  </select>
);

/** The page column (the design system's Center). */
export const Center = ({
  gutter,
  text,
  article,
  as = "div",
  id,
  class: extra,
  children,
}: {
  gutter?: boolean;
  text?: boolean;
  article?: boolean;
  /** "main" also makes it focusable from a skip link (tabindex -1). */
  as?: "div" | "main";
  id?: string;
  class?: string;
  children: Child;
}) => {
  const className = cx(
    "center",
    text && "center--text",
    gutter && "center--gutter",
    article && "center--article",
    extra,
  );
  return as === "main" ? (
    <main class={className} id={id} tabindex={-1}>
      {children}
    </main>
  ) : (
    <div class={className} id={id}>
      {children}
    </div>
  );
};

export type Space = "3xs" | "2xs" | "xs" | "s" | "m" | "l" | "xl" | "2xl" | "3xl";

/** Spaces its children evenly (the design system's Stack). */
export const Stack = ({
  space = "s",
  direction = "column",
  children,
}: {
  space?: Space;
  direction?: "row" | "column";
  children: Child;
}) => <div class={`stack stack--${space} stack--${direction}`}>{children}</div>;

export const VisuallyHidden = ({
  as = "span",
  children,
}: {
  as?: "span" | "div";
  children: Child;
}) =>
  as === "div" ? (
    <div class="visually-hidden">{children}</div>
  ) : (
    <span class="visually-hidden">{children}</span>
  );

/** The Toilet Map logo (the design system's Logo). */
export const Logo = ({ alt = "Toilet Map" }: { alt?: string }) => (
  <div class="logo">
    <img src={LOGO_PATH} alt={alt} width="154" height="36" />
  </div>
);

/** What a bar segment stands for (the design system's `ProportionRole`). */
type ProportionRole = "yes" | "no" | "part";

const percent = (value: number) => `${Number(value.toFixed(3))}%`;

/**
 * The design system's ProportionBar (`src/charts/ProportionBar.tsx`): a server-rendered SVG
 * bar whose geometry is in attributes, so it needs no inline style under the admin's
 * Content-Security-Policy. Segments fill the bar, or with `total` leave the rest as an
 * outlined empty track. Always `aria-hidden`: the admin writes the figure beside it.
 */
export const ProportionBar = ({
  segments,
  total,
}: {
  segments: ReadonlyArray<{ role: ProportionRole; value: number }>;
  total?: number;
}) => {
  const layout = segmentGeometry(
    segments.map((segment) => segment.value),
    { ...PROPORTION_BAR_LAYOUT, total },
  );
  const drawn = layout.segments.filter((box) => box.width > 0).length;
  return (
    <svg class="chart-bar" focusable="false" aria-hidden="true">
      {layout.remainder.width > 0 ? (
        <rect class="chart-bar__track" width="100%" height="100%" />
      ) : (
        drawn > 1 && <rect class="chart-bar__gap" width="100%" height="100%" />
      )}
      {segments.map((segment, i) => {
        const box = layout.segments[i];
        if (box.width <= 0) return null;
        return (
          <rect
            class={`chart-bar__segment chart-bar__segment--${segment.role}`}
            x={percent(box.x)}
            width={percent(box.width)}
            height="100%"
          />
        );
      })}
    </svg>
  );
};

/**
 * Admin-only: a page's heading row, with an optional small label above the title, a line of
 * description, and actions (buttons) on the right that wrap underneath on small screens.
 */
export const PageHeader = ({
  eyebrow,
  title,
  description,
  actions,
}: {
  eyebrow?: Child;
  title: Child;
  description?: Child;
  actions?: Child;
}) => (
  <div class="admin-page-header">
    <div class="admin-page-header__text">
      {eyebrow && <p class="admin-page-header__eyebrow">{eyebrow}</p>}
      <h1 class="admin-page-header__title">{title}</h1>
      {description && <p class="admin-page-header__description">{description}</p>}
    </div>
    {actions && <div class="admin-page-header__actions">{actions}</div>}
  </div>
);

/** Admin-only: one number with a label and an optional line under it. */
export const StatTile = ({ label, value, meta }: { label: Child; value: Child; meta?: Child }) => (
  <div class="admin-stat">
    <p class="admin-stat__label">{label}</p>
    <p class="admin-stat__value">{value}</p>
    {meta && <p class="admin-stat__meta">{meta}</p>}
  </div>
);
