import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classesIn, readWithImports } from "../../../toiletmap-design-system/src/css.testutil";
import {
  Badge,
  Button,
  Center,
  ICON_NAMES,
  Icon,
  InputField,
  Logo,
  Notice,
  PageHeader,
  ProportionBar,
  Select,
  Stack,
  StatTile,
  Tag,
  VisuallyHidden,
} from "../../src/admin/components/ds";
import { Layout } from "../../src/admin/components/Layout";

// The admin copies the design system's markup in Hono JSX (src/admin/components/ds.tsx).
// These tests fail when a copy emits a class the stylesheets do not define, e.g. after a
// class is renamed in the design system, so the admin cannot quietly lose its look.

const root = path.resolve(import.meta.dirname, "../..");
const designSystem = path.resolve(root, "../toiletmap-design-system/src");
const adminCssPath = path.join(root, "src/admin/styles/admin.css");
const spritePath = path.resolve(root, "../toiletmap-client/public/sprites/solid.svg");

const designSystemCss = readWithImports(path.join(designSystem, "stylesheet.css"));
const adminCss = readFileSync(adminCssPath, "utf8");
const designSystemClasses = classesIn(designSystemCss);
const allClasses = new Set([...designSystemClasses, ...classesIn(adminCss)]);

const render = async (node: unknown) => String(await (node as { toString(): unknown }).toString());

const classesOf = (html: string) =>
  [...html.matchAll(/\sclass="([^"]*)"/g)]
    .flatMap((match) => match[1].split(/\s+/))
    .filter(Boolean);

/** Every .ts and .tsx file under `dir`. */
const sourceFiles = (dir: string): string[] =>
  readdirSync(dir).flatMap((entry) => {
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.tsx?$/.test(entry) ? [full] : [];
  });

/** Each design-system copy, in every variant the admin uses. */
const designSystemCopies: [string, unknown][] = [
  ["Button primary", Button({ children: "Save" })],
  ["Button secondary link", Button({ href: "/x", variant: "secondary", children: "Open" })],
  ["Button new tab", Button({ href: "/x", newTab: true, children: "Open" })],
  ["Button destructive", Button({ type: "submit", variant: "destructive", children: "Delete" })],
  ...(["neutral", "info", "success", "warning", "error"] as const).map(
    (tone): [string, unknown] => [`Badge ${tone}`, Badge({ tone, icon: "check", children: "Yes" })],
  ),
  ["Tag", Tag({ children: "Admin" })],
  ["Tag button", Tag({ as: "button", active: true, children: "On" })],
  ...(["info", "success", "warning", "error"] as const).map((tone): [string, unknown] => [
    `Notice ${tone}`,
    Notice({
      tone,
      title: "Title",
      compact: true,
      actions: Button({ children: "Act" }),
      children: "Body",
    }),
  ]),
  ["Icon", Icon({ icon: "spinner", size: "medium", spin: true })],
  ["Icon labelled", Icon({ icon: "check", size: "large", label: "Done" })],
  ["InputField", InputField({ name: "q" })],
  ["Select", Select({ name: "s", children: "" })],
  ["Center", Center({ gutter: true, text: true, article: true, children: "x" })],
  ...(["3xs", "2xs", "xs", "s", "m", "l", "xl", "2xl", "3xl"] as const).map(
    (space): [string, unknown] => [`Stack ${space}`, Stack({ space, children: "x" })],
  ),
  ["Stack row", Stack({ direction: "row", children: "x" })],
  ["VisuallyHidden", VisuallyHidden({ children: "x" })],
  ["Logo", Logo({})],
  ...(["yes", "no", "part"] as const).map((role): [string, unknown] => [
    `ProportionBar ${role} meter`,
    ProportionBar({ segments: [{ role, value: 1 }], total: 3 }),
  ]),
  [
    "ProportionBar yes/no",
    ProportionBar({
      segments: [
        { role: "yes", value: 2 },
        { role: "no", value: 1 },
      ],
    }),
  ],
];

describe("admin design-system components", () => {
  it.each(designSystemCopies)(
    "%s emits only classes the design system defines",
    async (_name, node) => {
      const classes = classesOf(await render(node));
      expect(classes.length).toBeGreaterThan(0);
      expect(classes.filter((name) => !designSystemClasses.has(name))).toEqual([]);
    },
  );

  it.each([
    [
      "PageHeader",
      PageHeader({
        eyebrow: "E",
        title: "T",
        description: "D",
        actions: Button({ children: "A" }),
      }),
    ],
    ["StatTile", StatTile({ label: "L", value: 1, meta: "M" })],
    ["Layout", Layout({ title: "T", children: "x" })],
    ["Layout without nav", Layout({ title: "T", nav: "none", children: "x" })],
  ])("%s emits only classes from the design system or admin.css", async (_name, node) => {
    const classes = classesOf(await render(node));
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((name) => !allClasses.has(name))).toEqual([]);
  });

  it("every literal class in the admin's source (and the CSRF page) is defined", () => {
    // Pages write many classes directly (class="admin-card", class="button" ...), so a class
    // renamed in admin.css or the design system would otherwise break them silently.
    const files = [
      ...sourceFiles(path.join(root, "src/admin")),
      path.join(root, "src/middleware/csrf.ts"),
    ];
    const missing: string[] = [];
    let seen = 0;
    for (const file of files) {
      for (const name of classesOf(readFileSync(file, "utf8"))) {
        seen += 1;
        if (!allClasses.has(name)) missing.push(`${path.relative(root, file)}: ${name}`);
      }
    }
    expect(seen).toBeGreaterThan(100);
    expect(missing).toEqual([]);
  });

  it("names only icons that are in the site's sprite", () => {
    const sprite = readFileSync(spritePath, "utf8");
    for (const icon of ICON_NAMES) expect(sprite).toContain(`id="${icon}"`);
  });

  it("points icons at the sprite copied into /admin", async () => {
    const html = await render(Icon({ icon: "check" }));
    expect(html).toContain('href="/admin/sprites/solid.svg#check"');
    expect(html).toContain('aria-hidden="true"');
  });

  it("ProportionBar draws what the design system's does: geometry in attributes, hidden", async () => {
    // The same figures as the design system's charts.test.tsx, with the same result.
    const yesNo = await render(
      ProportionBar({
        segments: [
          { role: "yes", value: 1896 },
          { role: "no", value: 2268 },
        ],
      }),
    );
    expect(yesNo).toBe(
      '<svg class="chart-bar" focusable="false" aria-hidden="true">' +
        '<rect class="chart-bar__gap" width="100%" height="100%"></rect>' +
        '<rect class="chart-bar__segment chart-bar__segment--yes" x="0%" width="45.26%" height="100%"></rect>' +
        '<rect class="chart-bar__segment chart-bar__segment--no" x="45.86%" width="54.14%" height="100%"></rect>' +
        "</svg>",
    );
    const meter = await render(
      ProportionBar({ segments: [{ role: "part", value: 1467 }], total: 16176 }),
    );
    expect(meter).toContain('<rect class="chart-bar__track" width="100%" height="100%"></rect>');
    expect(meter).toContain('x="0%" width="9.069%"');
    expect(`${yesNo}${meter}`).not.toMatch(/\sstyle=/);
  });

  it("Button is a link when it has href, like the site's (a link takes no type)", async () => {
    expect(await render(Button({ href: "/x", children: "Open" }))).toBe(
      '<a href="/x" class="button">Open</a>',
    );
    // @ts-expect-error a link (it has href) takes no type, so cannot pose as a submit button
    expect(Button({ href: "/x", type: "submit", children: "Go" })).toBeDefined();
  });
});

describe("admin styles", () => {
  it("builds on the design system's whole stylesheet", () => {
    expect(readFileSync(path.join(root, "src/admin/styles.ts"), "utf8")).toContain(
      'import "toiletmap-design-system/stylesheet.css"',
    );
  });

  it("serves Open Sans from /admin, not Google Fonts", () => {
    expect(readFileSync(path.join(root, "src/admin/styles.ts"), "utf8")).toContain(
      'import "toiletmap-design-system/fonts.css"',
    );
    expect(readFileSync(path.join(root, "src/admin/components/Layout.tsx"), "utf8")).not.toMatch(
      /fonts\.(googleapis|gstatic)\.com/,
    );
  });

  // The policy has font-src 'self' (no data:), so the build must keep fonts as files under
  // /admin/fonts/, with the licence the SIL Open Font License requires beside them.
  it("builds the font files into /admin/fonts/ with their licence, never as data: URLs", () => {
    const config = readFileSync(path.join(root, "vite.config.client.ts"), "utf8");
    expect(config).toContain("base: '/admin/',");
    expect(config).toContain("const isFont = (name: string | undefined) => /\\.woff2?$/.test(");
    expect(config).toContain("assetsInlineLimit: (file) => (isFont(file) ? false : undefined),");
    expect(config).toContain("isFont(asset.names[0]) ? 'fonts/[name].[ext]'");
    expect(config).toContain(".resolve('@fontsource/open-sans/LICENSE')");
    expect(config).toContain(
      "[openSansLicence, path.join(outDir, 'fonts/open-sans-LICENSE.txt')],",
    );
  });

  it("admin.css uses design tokens: no hex colours or pixel font sizes", () => {
    const css = adminCss.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(css).not.toMatch(/font-size:\s*[\d.]+px/);
    expect(css).not.toMatch(/rgba?\(/);
  });

  it("admin.css names its fixed sizes once in :root: rules use no raw lengths", () => {
    const rules = adminCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      // The named sizes live here.
      .replace(/:root\s*\{[^}]*\}/g, "")
      // Breakpoints cannot use custom properties.
      .replace(/@media[^{]*\{/g, "@media {");
    const lengths = [...rules.matchAll(/(?<![\w-])\d*\.?\d+(?:px|r?em|ch|ex|cap|vw|vh|dvh)\b/g)];
    expect(lengths.map((match) => match[0])).toEqual([]);
  });

  it("no admin page has an inline <style> block or Font Awesome", () => {
    for (const file of sourceFiles(path.join(root, "src/admin"))) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/<style[\s>]/);
      expect(source, file).not.toMatch(/fa-solid|font-awesome/);
    }
  });
});
