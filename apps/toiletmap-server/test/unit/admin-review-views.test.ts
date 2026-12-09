/**
 * The review queue and feedback pages, rendered without a database: empty states, the classes
 * they emit (all defined by the design system or admin.css), and escaping.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseCss } from "../../../toiletmap-design-system/src/components/Button/css.testutil";
import { FeedbackPageView, mailtoHref } from "../../src/admin/pages/feedback/view";
import { PendingPageView, type QueueItem } from "../../src/admin/pages/pending/view";
import type { FeedbackRow } from "../../src/services/feedback/feedback.service";
import type { LooResponse } from "../../src/services/loo/types";
import type { PendingChangeRow } from "../../src/services/pending-change/pending-change.service";

const root = path.resolve(import.meta.dirname, "../..");
const readWithImports = (file: string): string =>
  readFileSync(file, "utf8").replace(/@import\s+"([^"]+)";/g, (_match, href: string) =>
    readWithImports(path.resolve(path.dirname(file), href)),
  );
const definedClasses = new Set(
  [
    readWithImports(path.resolve(root, "../toiletmap-design-system/src/stylesheet.css")),
    readFileSync(path.join(root, "src/admin/styles/admin.css"), "utf8"),
  ].flatMap((css) =>
    parseCss(css).flatMap((rule) =>
      rule.selectors.flatMap((selector) =>
        [...selector.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)].map((match) => match[1]),
      ),
    ),
  ),
);
const classesOf = (html: string) =>
  [...html.matchAll(/\sclass="([^"]*)"/g)]
    .flatMap((match) => match[1].split(/\s+/))
    .filter(Boolean);

const render = async (node: unknown) => String(await (node as { toString(): unknown }).toString());

const now = new Date("2026-12-07T12:00:00.000Z");
const siteLink = (p: string) => `https://site.example${p}`;
const page = (total: number) => ({ rows: [], total, page: 1, pageSize: 25, pageCount: 1 });

const week = Array.from({ length: 7 }, () => ["09:00", "17:00"]);
const loo = {
  id: "a".repeat(24),
  name: "Park <loo>",
  active: true,
  notes: "Old",
  openingTimes: week,
  location: { lat: 51.5, lng: -0.1 },
  area: [],
  removalCategory: null,
  removalReason: null,
  duplicateOf: null,
  updatedAt: "2026-12-07T10:00:00.000Z",
} as unknown as LooResponse;

const row = (fields: Partial<PendingChangeRow>): PendingChangeRow => ({
  id: "00000000-0000-4000-8000-000000000001",
  type: "update",
  loo_id: loo.id,
  payload: {},
  ip: "198.51.100.23",
  submitted_at: new Date("2026-12-07T09:00:00.000Z"),
  status: "pending",
  reviewed_by: null,
  reviewed_at: null,
  base_updated_at: null,
  submitted_by: null,
  submitter_sub: "auth0|never-shown",
  ...fields,
});

const queue = (items: QueueItem[], extra: { readOnly?: boolean } = {}) =>
  render(
    PendingPageView({
      page: page(items.length),
      order: "oldest",
      items,
      readOnly: extra.readOnly ?? false,
      now,
      siteLink,
    }),
  );

describe("review queue view", () => {
  it("says when there is nothing to review", async () => {
    const html = await queue([]);
    expect(html).toContain("Nothing to review.");
    expect(html).not.toContain("/approve");
  });

  it("renders every kind of change with defined classes only, and no IP or sub", async () => {
    const html = await queue([
      {
        row: row({
          payload: { notes: "New <b>notes</b>", openingTimes: week.map((d, i) => (i ? d : [])) },
          base_updated_at: new Date("2026-12-06T10:00:00.000Z"),
          submitted_by: "sam_k",
        }),
        current: loo,
      },
      {
        row: row({
          type: "create",
          loo_id: null,
          payload: { name: "New loo", radar: true, location: { lat: 51.5, lng: -0.1 } },
        }),
      },
      {
        row: row({ type: "remove", payload: { reason: "duplicate", duplicateOf: "b".repeat(24) } }),
        current: loo,
        duplicate: { ...loo, id: "b".repeat(24), name: "The other loo" },
      },
      { row: row({ type: "restore", payload: { details: "Open again" } }), current: loo },
    ]);
    expect(classesOf(html).filter((name) => !definedClasses.has(name))).toEqual([]);
    for (const tag of ["Edit", "New toilet", "Removal", "Restore"]) {
      expect(html).toContain(`<span class="tag">${tag}</span>`);
    }
    expect(html).toContain("Park &lt;loo&gt;");
    expect(html).toContain("New &lt;b&gt;notes&lt;/b&gt;");
    expect(html).toContain("This toilet has changed since this was sent. Check before approving.");
    expect(html).toContain("sam_k");
    expect(html).toContain("Anonymous");
    expect(html).toContain("3 hours ago");
    expect(html).toContain(`href="https://site.example/loos/${loo.id}"`);
    expect(html).toContain(`href="/admin/loos/${"b".repeat(24)}">The other loo</a>`);
    expect(html).toContain("<span>Mon</span>");
    expect(html).not.toContain("198.51.100.23");
    expect(html).not.toContain("never-shown");
  });

  it("never shows a submitter's sub, even when it is their recorded name", async () => {
    const html = await queue([
      {
        row: row({ submitted_by: "auth0|never-shown", payload: { notes: "x" } }),
        current: loo,
      },
    ]);
    expect(html).toContain("Signed-in user (no name)");
    expect(html).not.toContain("never-shown");
  });

  it("does not link a toilet that no longer exists", async () => {
    const html = await queue([{ row: row({ payload: { notes: "x" } }) }]);
    expect(html).toContain("Deleted toilet");
    expect(html).toContain("This toilet no longer exists.");
    expect(html).not.toContain(`/loos/${loo.id}`);
  });

  it("tells the moderator to reject a new toilet that has no location", async () => {
    const html = await queue([
      { row: row({ type: "create", loo_id: null, payload: { name: "Nowhere loo" } }) },
    ]);
    expect(html).toContain("Nowhere loo");
    expect(html).toContain(
      "This new toilet has no location, so it cannot be added. Approving leaves it in the queue;",
    );
    expect(html).not.toContain("<dt>Name</dt>");
  });

  it("shows why a toilet was removed on a restore", async () => {
    const html = await queue([
      {
        row: row({ type: "restore", payload: {} }),
        current: {
          ...loo,
          active: false,
          removalCategory: "permanently_closed",
          removalReason: "Demolished <2024>",
        },
      },
    ]);
    expect(html).toContain("Removed (Permanently closed)");
    expect(html).toContain(
      '<dt>Removal reason</dt><dd><span class="admin-pre">Demolished &lt;2024&gt;</span></dd>',
    );
  });

  it("names the two page navs differently", async () => {
    const html = await queue([{ row: row({ payload: { notes: "x" } }), current: loo }]);
    expect(html).toContain('aria-label="Review queue pages"');
    expect(html).toContain('aria-label="Review queue pages, bottom"');
  });

  it("disables the actions while editing is paused", async () => {
    const html = await queue([{ row: row({ payload: { notes: "x" } }), current: loo }], {
      readOnly: true,
    });
    expect(html).toContain("Editing is paused");
    expect(html.match(/<button type="submit" class="button[^"]*" disabled="">/g)).toHaveLength(2);
  });
});

describe("feedback view", () => {
  const feedback = (fields: Partial<FeedbackRow>): FeedbackRow => ({
    id: 7,
    email: null,
    feedback_text: "Hello",
    route: "/",
    created_at: new Date("2026-12-06T12:00:00.000Z"),
    ...fields,
  });
  const inbox = (rows: FeedbackRow[]) =>
    render(
      FeedbackPageView({
        result: { rows, total: rows.length, page: 1, pageSize: 25, pageCount: 1 },
        now,
        siteLink,
      }),
    );

  it("says when there is no feedback", async () => {
    expect(await inbox([])).toContain("No feedback.");
  });

  it("links a site path, keeps anything else as text, and escapes both", async () => {
    const html = await inbox([
      feedback({ id: 1, route: '/loos/<script>alert("r")</script>' }),
      feedback({ id: 2, route: "javascript:alert(1)" }),
      feedback({ id: 3, route: "MapScreen", email: "reply@example.org" }),
    ]);
    expect(classesOf(html).filter((name) => !definedClasses.has(name))).toEqual([]);
    expect(html).toContain(
      'href="https://site.example/loos/&lt;script&gt;alert(&quot;r&quot;)&lt;/script&gt;"',
    );
    expect(html).not.toContain("<script>");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("<code>javascript:alert(1)</code>");
    expect(html).toContain("<code>MapScreen</code>");
    expect(html).toContain('href="mailto:reply@example.org"');
    expect(html).toContain("Reply by email");
    expect(html).toContain("1 day ago");
    expect(html).toContain('</code><span class="visually-hidden"> (opens in a new tab)</span></a>');
    expect(html).toContain('aria-label="Feedback pages"');
    expect(html).toContain('aria-label="Feedback pages, bottom"');
  });

  it("tells each card's buttons apart for screen readers", async () => {
    const html = await inbox([feedback({ id: 9, email: "a@b.org", created_at: null })]);
    const suffix = '<span class="visually-hidden"> (message sent with number 9)</span>';
    expect(html).toContain(`Reply by email${suffix}`);
    expect(html).toContain(`Delete…${suffix}`);
    expect(html).toContain(`Delete for good${suffix}`);
    const dated = await inbox([feedback({ id: 10 })]);
    expect(dated).toMatch(
      /Delete for good<span class="visually-hidden"> \(message sent [^<]*2026[^<]*\)<\/span>/,
    );
  });

  it("deletes from the list, behind a disclosure, with confirm=delete", async () => {
    const html = await inbox([feedback({ id: 42 })]);
    expect(html).toContain('id="feedback-42"');
    expect(html).toMatch(
      /<details class="admin-disclosure"><summary class="button button--secondary">Delete…<span class="visually-hidden">[^<]*<\/span><\/summary>[\s\S]*<form method="post" action="\/admin\/feedback\/42\/delete"><input type="hidden" name="confirm" value="delete"\/><button type="submit" class="button button--destructive">Delete for good<span class="visually-hidden">[^<]*<\/span><\/button><\/form>/,
    );
  });
});

describe("feedback reply link", () => {
  it("cannot add headers to the email", () => {
    expect(mailtoHref("reply@example.org")).toBe("mailto:reply@example.org");
    expect(mailtoHref("a@b.org?cc=x@y.org&body=hi")).toBe(
      "mailto:a@b.org%3Fcc%3Dx@y.org%26body%3Dhi",
    );
  });
});
