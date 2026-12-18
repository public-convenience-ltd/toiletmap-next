import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { type ComponentChild, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, describe, expect, it } from "vitest";
import ChartFigure from "./charts/ChartFigure";
import ChartLegend from "./charts/ChartLegend";
import ProportionBar from "./charts/ProportionBar";
import { ProportionList, ProportionRow } from "./charts/ProportionList";
import Sparkline from "./charts/Sparkline";
import StatTile from "./charts/StatTile";
import Badge, { type BadgeTone } from "./components/Badge/Badge";
import Button from "./components/Button/Button";
import ConfirmDialog from "./components/ConfirmDialog/ConfirmDialog";
import Drawer from "./components/Drawer/Drawer";
import Footer from "./components/Footer/Footer";
import Header from "./components/Header/Header";
import Icon from "./components/Icon/Icon";
import IconButton from "./components/IconButton/IconButton";
import InputField from "./components/InputField/InputField";
import Logo from "./components/Logo/Logo";
import Notice, { type NoticeTone } from "./components/Notice/Notice";
import OpeningHoursInput from "./components/OpeningHoursInput/OpeningHoursInput";
import Sheet from "./components/Sheet/Sheet";
import Tag from "./components/Tag/Tag";
import TextArea from "./components/TextArea/TextArea";
import { Toast, ToastRegion } from "./components/Toast/Toast";
import { createToastStore } from "./components/Toast/toastStore";
import TriStateToggle from "./components/TriStateToggle/TriStateToggle";
import { classesIn, readWithImports } from "./css.testutil";
import Center from "./layout/Center/Center";
import Stack from "./layout/Stack/Stack";
import VisuallyHidden from "./utilities/VisuallyHidden/VisuallyHidden";

/**
 * Every class a component emits is styled by the design system's stylesheet, so renaming a
 * class on one side only fails here rather than in another package's snapshots. Classes
 * written as literals are read from the source (every branch, rendered or not); classes built
 * from props (`notice--${tone}`) are collected by rendering each variant.
 */

const SRC = import.meta.dirname;
const defined = classesIn(readWithImports(join(SRC, "stylesheet.css")));

/**
 * Classes the components emit that no rule styles (most are hooks for tests). Each is a gap
 * to close by styling or dropping it, not a place to add new ones.
 */
const UNSTYLED = new Set([
  // Notice's tone disc: Notice.css styles it as .notice__icon.
  "notice__disc",
  // ConfirmDialog's buttons: tests and callers find them by these.
  "confirm-dialog__confirm",
  "confirm-dialog__cancel",
  // The destructive tone is styled through its confirm button (.button--destructive).
  "confirm-dialog__panel--destructive",
  // Neutral is the badge's look without a tone modifier.
  "badge--neutral",
  // A day's fieldset in OpeningHoursInput: its tests find the rows by it.
  "oh-day-group",
  // Set on a closed day; nothing styles or reads it.
  "oh-day-group--closed",
]);

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".tsx") && !entry.name.includes(".test.") ? [path] : [];
  });

/** Class names in `class="…"`, `class={"…"}` and the fixed parts of `` class={`…`} ``. */
const literalClasses = (source: string) =>
  [...source.matchAll(/\bclass=\{?["`]([^"`]*)["`]/g)]
    .flatMap((match) => match[1].replace(/\$\{[^}]*\}?/g, " ").split(/\s+/))
    .filter((name) => /^[a-z][\w-]*$/.test(name) && !/[-_]$/.test(name));

let container: HTMLElement | undefined;

afterEach(() => {
  if (container) act(() => render(null, container as HTMLElement));
  container?.remove();
  container = undefined;
  document.body.innerHTML = "";
});

/** Every class the variants below rendered, for the last test. */
const rendered = new Set<string>();

const renderedClasses = (node: ComponentChild) => {
  container = document.createElement("div");
  document.body.appendChild(container);
  act(() => render(node, container as HTMLElement));
  // Portals (ConfirmDialog) render into <body>, so read the whole document.
  return [...document.body.querySelectorAll("[class]")].flatMap((element) => [
    ...element.classList,
  ]);
};

const TONES: NoticeTone[] = ["info", "success", "warning", "error"];
const BADGE_TONES: BadgeTone[] = ["neutral", ...TONES];
const noop = () => undefined;

const VARIANTS: [string, ComponentChild][] = [
  ...BADGE_TONES.map((tone): [string, ComponentChild] => [
    `Badge ${tone}`,
    <Badge tone={tone}>B</Badge>,
  ]),
  ...(["primary", "secondary", "destructive"] as const).map((variant): [string, ComponentChild] => [
    `Button ${variant}`,
    <Button variant={variant}>B</Button>,
  ]),
  ...(["small", "medium", "large", "x-large"] as const).flatMap((size) =>
    (["ghost", "filled"] as const).map((variant): [string, ComponentChild] => [
      `IconButton ${size} ${variant}`,
      <IconButton icon="xmark" aria-label="Close" size={size} variant={variant} />,
    ]),
  ),
  ["Icon spinning", <Icon icon="gear" spin />],
  ...TONES.flatMap((tone) =>
    (["default", "compact"] as const).map((size): [string, ComponentChild] => [
      `Notice ${tone} ${size}`,
      <Notice
        tone={tone}
        size={size}
        label="L"
        title="T"
        action={{ label: "A", onClick: noop }}
        onDismiss={noop}
      >
        Body
      </Notice>,
    ]),
  ),
  ...TONES.map((tone): [string, ComponentChild] => [
    `Toast ${tone}`,
    <Toast tone={tone} message="M" duration={null} onDismiss={noop} />,
  ]),
  ...(["bottom", "top"] as const).map((placement): [string, ComponentChild] => [
    `ToastRegion ${placement}`,
    <ToastRegion store={createToastStore()} placement={placement} />,
  ]),
  ...(["bottom", "left", "right"] as const).flatMap((side) =>
    [false, true].map((visible): [string, ComponentChild] => [
      `Sheet ${side} ${visible ? "open" : "closed"}`,
      <Sheet side={side} visible={visible} onClose={noop} aria-label="S">
        S
      </Sheet>,
    ]),
  ),
  ...(["left", "right"] as const).flatMap((from) =>
    [false, true].map((visible): [string, ComponentChild] => [
      `Drawer ${from} ${visible ? "open" : "closed"}`,
      <Drawer animateFrom={from} visible={visible}>
        D
      </Drawer>,
    ]),
  ),
  ...(["default", "destructive"] as const).map((tone): [string, ComponentChild] => [
    `ConfirmDialog ${tone}`,
    <ConfirmDialog
      open
      tone={tone}
      title="T"
      confirmLabel="OK"
      onConfirm={noop}
      onCancel={noop}
      showCloseButton
    >
      Body
    </ConfirmDialog>,
  ]),
  ["Tag active", <Tag active>T</Tag>],
  [
    "Center",
    <Center text gutter article>
      C
    </Center>,
  ],
  ...(["row", "column"] as const).map((direction): [string, ComponentChild] => [
    `Stack ${direction}`,
    <Stack direction={direction} space="m">
      S
    </Stack>,
  ]),
  [
    "TriStateToggle",
    <TriStateToggle name="n" label="L" value="true" onChange={noop} hint="H" error="E" />,
  ],
  ["OpeningHoursInput unknown", <OpeningHoursInput value={null} onChange={noop} error="E" />],
  [
    "OpeningHoursInput by day",
    <OpeningHoursInput
      value={[[], ["07:00", "19:00"], [], ["10:00", "12:00"], [], [], ["00:00", "24:00"]]}
      onChange={noop}
      error="E"
    />,
  ],
  ["Header", <Header logoSrc="/logo.svg" navLinks={[{ label: "A", href: "/a" }]} />],
  ["Footer", <Footer hideOnMobile />],
  ["Logo", <Logo src="/logo.svg" />],
  ["InputField", <InputField />],
  ["TextArea", <TextArea />],
  ["VisuallyHidden", <VisuallyHidden>V</VisuallyHidden>],
  ...(["yes", "no", "part"] as const).map((role): [string, ComponentChild] => [
    `ProportionBar ${role}`,
    <ProportionBar segments={[{ role, value: 1 }]} total={2} />,
  ]),
  [
    "ProportionBar yes/no",
    <ProportionBar
      segments={[
        { role: "yes", value: 1 },
        { role: "no", value: 1 },
      ]}
    />,
  ],
  [
    "ProportionList",
    <ProportionList>
      <ProportionRow name="N" figure="F" segments={[{ role: "part", value: 1 }]}>
        D
      </ProportionRow>
    </ProportionList>,
  ],
  [
    "ChartLegend",
    <ChartLegend
      items={(["yes", "no", "part", "empty"] as const).map((role) => ({ role, label: role }))}
    />,
  ],
  ["StatTile", <StatTile label="L" value="V" meta="M" />],
  ["Sparkline", <Sparkline values={[1, 2]} />],
  [
    "ChartFigure",
    <ChartFigure title="T" summary="S" table="t" howToRead="h" source="s" figuresFrom={new Date()}>
      C
    </ChartFigure>,
  ],
];

describe("every class a component emits is defined in the stylesheet", () => {
  it.each(sources(SRC).map((file) => relative(SRC, file)))("%s: its literal classes", (file) => {
    const missing = literalClasses(readFileSync(join(SRC, file), "utf8")).filter(
      (name) => !defined.has(name) && !UNSTYLED.has(name),
    );
    expect(missing).toEqual([]);
  });

  it.each(VARIANTS)("%s: the classes it renders", (_name, node) => {
    const classes = renderedClasses(node);
    for (const name of classes) rendered.add(name);
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !defined.has(name) && !UNSTYLED.has(name))).toEqual([]);
  });

  it("lists only exceptions that are still emitted and still unstyled", () => {
    const emitted = new Set([
      ...rendered,
      ...sources(SRC).flatMap((file) => literalClasses(readFileSync(file, "utf8"))),
    ]);
    for (const name of UNSTYLED) {
      expect(emitted.has(name), name).toBe(true);
      expect(defined.has(name), name).toBe(false);
    }
  });
});
