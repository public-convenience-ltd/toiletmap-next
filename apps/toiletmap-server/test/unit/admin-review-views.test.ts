/**
 * The review queue and feedback pages, rendered without a database: empty states, the classes
 * they emit (all defined by the design system or admin.css), and escaping.
 */
import path from "node:path";
import { describe, expect, it } from "vitest";
import { classesIn, readWithImports } from "../../../toiletmap-design-system/src/css.testutil";
import { FeedbackPageView, mailtoHref } from "../../src/admin/pages/feedback/view";
import { PendingPageView } from "../../src/admin/pages/pending/view";
import type { FeedbackRow } from "../../src/services/feedback/feedback.service";
import type { LooResponse } from "../../src/services/loo/types";
import type { ReviewItem } from "../../src/services/pending-change/pending-change.service";
import { pendingChange } from "../helpers/pending-change";

const root = path.resolve(import.meta.dirname, "../..");
const definedClasses = new Set([
  ...classesIn(
    readWithImports(path.resolve(root, "../toiletmap-design-system/src/stylesheet.css")),
  ),
  ...classesIn(readWithImports(path.join(root, "src/admin/styles/admin.css"))),
]);
const classesOf = (html: string) =>
  [...html.matchAll(/\sclass="([^"]*)"/g)]
    .flatMap((match) => match[1].split(/\s+/))
    .filter(Boolean);

const render = async (node: unknown) => String(await (node as { toString(): unknown }).toString());

const now = new Date("2026-12-07T12:00:00.000Z");
/** The change ids an approve-fields form decides, from its hidden `edit` inputs. */
const decided = (html: string, formFor: string) => {
  const form = new RegExp(
    `<form [^>]*id="approve-fields-${formFor}"[^>]*>([\\s\\S]*?)</form>`,
  ).exec(html)?.[1];
  if (form === undefined) throw new Error(`No approve-fields form for ${formFor}`);
  return [...form.matchAll(/<input type="hidden" name="edit" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
};

const siteLink = (p: string) => `https://site.example${p}`;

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

/** A queued change with an IP and sub, which the page must never show. */
const change = (fields: Parameters<typeof pendingChange>[0]) =>
  pendingChange({ ip: "198.51.100.23", submitter_sub: "auth0|never-shown", ...fields });

/** The queue with these entries: a change on its own, or an array of changes to one toilet. */
const queue = (
  items: Array<ReviewItem | ReviewItem[]>,
  extra: {
    readOnly?: boolean;
    contributorAccess?: "account" | "anonymous";
    siteLink?: (p: string) => string | null;
  } = {},
) =>
  render(
    PendingPageView({
      page: {
        entries: items.map((item) => (Array.isArray(item) ? item : [item])),
        total: items.flat().length,
        page: 1,
        pageSize: 25,
        pageCount: 1,
      },
      order: "oldest",
      readOnly: extra.readOnly ?? false,
      contributorAccess: extra.contributorAccess ?? "account",
      now,
      siteLink: extra.siteLink ?? siteLink,
    }),
  );

describe("review queue view", () => {
  it("says when there is nothing to review", async () => {
    const html = await queue([]);
    expect(html).toContain("Nothing to review.");
    // Why changes are queued is in the collapsed list above; the empty state says no more.
    expect(html).toContain(
      '<div class="admin-empty"><p class="admin-empty__title">Nothing to review.</p></div>',
    );
    expect(html).toContain(
      '<details class="admin-box admin-details"><summary>Why a change is queued</summary>',
    );
    expect(html).toContain(
      '<p class="admin-page-header__description">Changes waiting for a moderator. Approve one to put it live.</p>',
    );
    for (const reason of [
      "The sender is blocked, or their account could not be checked.",
      "Contributing needs an account (contributor_access is account): changes from people who are not signed in are refused, not queued. Any queued before then are reviewed as usual.",
      "It moves a toilet more than 50 m and the sender is not an admin.",
      "It is a removal, restore or move past the account&#39;s daily limit.",
      "Every change is queued while write_mode is queue.",
    ]) {
      expect(html).toContain(`<li>${reason}</li>`);
    }
    expect(html).not.toContain("/approve");
  });

  it("says when people who are not signed in can suggest changes", async () => {
    const html = await queue([], { contributorAccess: "anonymous" });
    for (const reason of [
      "The sender is not signed in, is blocked, or their account could not be checked.",
      "People who are not signed in can suggest changes (contributor_access is anonymous).",
    ]) {
      expect(html).toContain(`<li>${reason}</li>`);
    }
    expect(html).not.toContain("refused, not queued");
  });

  it("renders every kind of change with defined classes only, and no IP or sub", async () => {
    const html = await queue([
      {
        change: change({
          payload: { notes: "New <b>notes</b>", openingTimes: week.map((d, i) => (i ? d : [])) },
          base_updated_at: new Date("2026-12-06T10:00:00.000Z"),
          submitted_by: "sam_k",
        }),
        current: loo,
      },
      {
        change: change({
          type: "create",
          loo_id: null,
          payload: { name: "New loo", radar: true, location: { lat: 51.5, lng: -0.1 } },
        }),
      },
      {
        change: change({
          type: "remove",
          payload: { reason: "duplicate", duplicateOf: "b".repeat(24) },
        }),
        current: loo,
        duplicate: { ...loo, id: "b".repeat(24), name: "The other loo" },
      },
      { change: change({ type: "restore", payload: { details: "Open again" } }), current: loo },
    ]);
    expect(classesOf(html).filter((name) => !definedClasses.has(name))).toEqual([]);
    for (const tag of ["Edit", "New toilet", "Removal", "Restore"]) {
      expect(html).toContain(`<span class="tag">${tag}</span>`);
    }
    expect(html).toContain("Park &lt;loo&gt;");
    expect(html).toContain("New &lt;b&gt;notes&lt;/b&gt;");
    expect(html).toContain("This toilet has changed since this was sent. Check before approving.");
    expect(html).toContain("sam_k");
    expect(html).toContain("<strong>Not signed in</strong>");
    expect(html).toContain("3 hours ago");
    expect(html).toContain(`href="https://site.example/loos/${loo.id}"`);
    expect(html).toContain(`href="/admin/loos/${"b".repeat(24)}">The other loo</a>`);
    expect(html).toContain("<span>Mon</span>");
    // An edit: a ticked box for each field it changes, posted with the card's Approve.
    const editForm = `approve-fields-00000000-0000-4000-8000-000000000001`;
    expect(html).toContain(
      `<dt class="admin-field__name"><label class="admin-take"><input type="checkbox" form="${editForm}" name="take-notes" value="00000000-0000-4000-8000-000000000001" checked=""/> Notes<span class="visually-hidden">: approve this field</span></label></dt>`,
    );
    expect(html).toContain(`name="take-openingTimes"`);
    expect(html).toContain(`action="/admin/pending/approve-fields" id="${editForm}"`);
    expect(html).not.toContain("198.51.100.23");
    expect(html).not.toContain("never-shown");
  });

  it("renders a move, the toilets near a new one and what changed since, with defined classes", async () => {
    const html = await queue([
      {
        change: change({
          submitted_by: "sam_k",
          payload: { location: { lat: 51.501, lng: -0.1 }, notes: "New" },
          base_updated_at: new Date("2026-12-06T10:00:00.000Z"),
        }),
        current: loo,
        changedSince: ["notes", "radar"],
      },
      {
        change: change({
          type: "create",
          loo_id: null,
          payload: { name: "New loo", location: { lat: 51.5, lng: -0.1 } },
        }),
        nearby: {
          count: 7,
          nearest: [
            { id: "c".repeat(24), name: "Close <loo>", distance: 4.2 },
            { id: "d".repeat(24), name: null, distance: 12 },
          ],
        },
      },
    ]);
    expect(classesOf(html).filter((name) => !definedClasses.has(name))).toEqual([]);
    expect(html).toContain("<li>Moved 111 m north (more than 50 m)</li>");
    // Why it was queued is not stored, so the page does not guess it from the distance.
    expect(html).not.toContain("Queued as");
    expect(html).toContain('href="https://site.example/?lat=51.501&amp;lng=-0.1&amp;zoom=18"');
    expect(html).toContain(
      "Changed on the toilet since this was sent: RADAR key, Notes (this change sets it too). Check before approving.",
    );
    expect(html).toContain("<p>7 toilets on the map within 30 m:</p>");
    expect(html).toContain(
      `<a href="/admin/loos/${"c".repeat(24)}">Close &lt;loo&gt;</a>, 4 m away`,
    );
    expect(html).toContain(`<a href="/admin/loos/${"d".repeat(24)}">Unnamed toilet</a>, 12 m away`);
    expect(html).toContain("<li>and 5 more</li>");
    expect(html).toContain('href="https://site.example/?lat=51.5&amp;lng=-0.1&amp;zoom=18"');

    // Without the site's URL, no map links.
    const siteless = await queue(
      [{ change: change({ payload: { location: { lat: 51.501, lng: -0.1 } } }), current: loo }],
      { siteLink: () => null },
    );
    expect(siteless).toContain("<li>Moved 111 m north (more than 50 m)</li>");
    expect(siteless).not.toContain("Open on the map");
  });

  it("shows a location on a collapsed OpenStreetMap: both points of a move, one for a new toilet", async () => {
    const frames = (html: string) =>
      [...html.matchAll(/<iframe ([^>]*)><\/iframe>/g)].map(([, attributes]) => {
        const src = /src="([^"]*)"/.exec(attributes)?.[1]?.replaceAll("&amp;", "&") ?? "";
        const url = new URL(src);
        return {
          attributes,
          origin: url.origin,
          bbox: url.searchParams.get("bbox"),
          marker: url.searchParams.get("marker"),
          title: /title="([^"]*)"/.exec(attributes)?.[1],
        };
      });

    const move = await queue([
      { change: change({ payload: { location: { lat: 51.501, lng: -0.1 } } }), current: loo },
    ]);
    // Each map is named by its toilet, as several can be on one page.
    expect(move).toContain(
      '<details><summary>Show on a map<span class="visually-hidden">, Park &lt;loo&gt;</span></summary>',
    );
    expect(move).not.toMatch(/<details open[^>]*><summary>Show on a map/);
    const [now, proposed, ...rest] = frames(move);
    expect(rest).toEqual([]);
    expect(now.title).toBe("Current location map, Park &lt;loo&gt;");
    expect(proposed.title).toBe("Proposed location map, Park &lt;loo&gt;");
    expect(now.origin).toBe("https://www.openstreetmap.org");
    expect(now.bbox).toBe(proposed.bbox);
    expect(now.marker).toBe("51.5,-0.1");
    expect(proposed.marker).toBe("51.501,-0.1");
    for (const frame of [now, proposed]) expect(frame.attributes).toContain('loading="lazy"');
    expect(move).toContain("<figcaption>Now</figcaption>");
    expect(move).toContain("<figcaption>Proposed</figcaption>");
    expect(move).toContain(
      'Open on the map<span class="visually-hidden">, Park &lt;loo&gt; (opens in a new tab)</span></a>',
    );
    expect(classesOf(move).filter((name) => !definedClasses.has(name))).toEqual([]);

    const create = await queue([
      {
        change: change({
          type: "create",
          loo_id: null,
          payload: { name: "New loo", location: { lat: 51.5, lng: -0.1 } },
        }),
      },
    ]);
    const [only, ...others] = frames(create);
    expect(others).toEqual([]);
    expect(only.title).toBe("Proposed location map, New loo");
    expect(only.marker).toBe("51.5,-0.1");
    expect(create).not.toContain("<figcaption>Now</figcaption>");

    const nowhere = await queue([
      { change: change({ payload: { notes: "No location here" } }), current: loo },
    ]);
    expect(frames(nowhere)).toEqual([]);
    expect(nowhere).not.toContain("Show on a map");
  });

  it("shows several changes to one toilet as one block, with defined classes", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const html = await queue([
      [
        {
          change: change({ id: id(1), submitted_by: "sam_k", payload: { notes: "Mine" } }),
          current: loo,
        },
        {
          change: change({
            id: id(2),
            type: "remove",
            payload: { reason: "does_not_exist" },
            base_updated_at: new Date("2026-12-06T10:00:00.000Z"),
          }),
          current: loo,
        },
        {
          change: change({ id: id(3), submitted_by: "sam_k", payload: { notes: "Theirs" } }),
          current: loo,
          sameSenderAs: { position: 1, by: "account" },
        },
        {
          change: change({ id: id(4), payload: { name: "Renamed", notes: "Theirs" } }),
          current: loo,
          sameSenderAs: { position: 2, by: "address" },
        },
      ],
    ]);
    expect(classesOf(html).filter((name) => !definedClasses.has(name))).toEqual([]);
    expect(html).toContain('<span class="tag">4 changes</span>');
    expect(html).toContain("Numbered in the order they were sent.");
    const rows = [...html.matchAll(/<li class="admin-block__change">([\s\S]*?)<\/li>/g)].map(
      (match) => match[1],
    );
    expect(rows[1]).toContain('<h3 class="admin-block__title">Change 2 · Removal</h3>');
    // What changed on the toilet since a change was sent is in that change's row.
    expect(rows[1]).toContain("This toilet has changed since this was sent.");
    expect(rows[0]).not.toContain("has changed since");
    // One item per field: the value now, then a line per change that sets it, under each other;
    // a field several set is a group named by the field.
    expect(html).toMatch(
      /<dt class="admin-field__name">Notes<span class="admin-field__note">[\s\S]*?<\/span><\/dt><dd><fieldset class="admin-fieldset"><legend class="visually-hidden">Notes<\/legend><dl class="admin-field__lines"><div class="admin-field__line admin-field__line--now"><dt>Now<\/dt><dd><label class="admin-take">[\s\S]*?Keep[\s\S]*?<span class="admin-pre">Old<\/span><\/dd><\/div><div class="admin-field__line"><dt>Change 1<\/dt><dd><label class="admin-take">[\s\S]*?<span class="admin-pre">Mine<\/span>/,
    );
    expect(html).toMatch(/<dt>Change 3<\/dt><dd><label class="admin-take">[\s\S]*?Theirs/);
    // A change that leaves a field alone has no line in it.
    expect(html).not.toContain("<dt>Change 2</dt>");
    // One account is a fact; one address, shared by everyone on a network, only a possibility.
    expect(html).toContain("<span>Same account as change 1</span>");
    expect(html).toContain("<span>Possibly the same sender as change 2</span>");
    // Where the changes setting a field differ, the field says so once, under its name.
    expect(html.match(/differ\. Choose one\./g)).toHaveLength(1);
    expect(html).toContain("<strong>Changes 1, 3 and 4 differ. Choose one.</strong>");
    expect(html).not.toContain("Conflicts with");
    expect(html).not.toContain("<table");
    // No summary of approving everything in order: the ticked fields are the preview.
    expect(html).not.toContain("ends as");
    // Each change keeps its Reject; the edits in the fields are approved by their ticked fields.
    for (let n = 1; n <= 4; n++) {
      expect(html).toContain(`action="/admin/pending/${id(n)}/reject"`);
    }
    expect(html).toContain(`action="/admin/pending/${id(2)}/approve"`);
    for (const n of [1, 3, 4])
      expect(html).not.toContain(`action="/admin/pending/${id(n)}/approve"`);
    const form = `form="approve-fields-toilet-${loo.id}"`;
    expect(html).toContain(
      `<form method="post" action="/admin/pending/approve-fields" id="approve-fields-toilet-${loo.id}"><input type="hidden" name="reviewedUpdatedAt" value="${loo.updatedAt}"/>`,
    );
    expect(html).toContain("Approve selected");
    // Set by one change: a box, ticked.
    expect(html).toContain(
      `<input type="checkbox" ${form} name="take-name" value="${id(4)}" checked=""/> Take<span class="visually-hidden"> Name from change 4</span>`,
    );
    // Set by several: radio buttons, the latest chosen, and one to keep the value now.
    expect(html).toContain(
      `<input type="radio" ${form} name="take-notes" value=""/> <span>Keep<span class="visually-hidden"> Notes</span> as it is</span>`,
    );
    expect(html).toContain(`<input type="radio" ${form} name="take-notes" value="${id(1)}"/>`);
    expect(html).toContain(`<input type="radio" ${form} name="take-notes" value="${id(3)}"/>`);
    expect(html).toContain(
      `<input type="radio" ${form} name="take-notes" value="${id(4)}" checked=""/>`,
    );
    expect(html).not.toContain("never-shown");
    expect(html).not.toContain("198.51.100.23");
  });

  it("puts each change's Approve and Reject inside that change, in a card or a block", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000001${n}`;
    const html = await queue([
      { change: change({ id: id(0), payload: { notes: "Alone" } }), current: loo },
      [
        { change: change({ id: id(1), payload: { notes: "One" } }), current: loo },
        {
          change: change({ id: id(2), type: "remove", payload: { reason: "does_not_exist" } }),
          current: loo,
        },
        { change: change({ id: id(3), payload: { notes: "Three" } }), current: loo },
      ],
    ]);
    const card =
      /<li class="admin-card" id="change-[^"]+">[\s\S]*?<\/li>(?=<li class="admin-card")/.exec(
        html,
      )?.[0];
    expect(card).toContain(`action="/admin/pending/approve-fields" id="approve-fields-${id(0)}"`);
    expect(card).toContain(`action="/admin/pending/${id(0)}/reject"`);
    const changes = [...html.matchAll(/<li class="admin-block__change">([\s\S]*?)<\/li>/g)].map(
      (match) => match[1],
    );
    expect(changes).toHaveLength(3);
    changes.forEach((part, index) => {
      const n = index + 1;
      expect(part).toMatch(
        new RegExp(`^<div class="admin-block__row"><h3 class="admin-block__title">Change ${n} · `),
      );
      expect(part).toContain(`action="/admin/pending/${id(n)}/reject"`);
      // The removal is approved whole, in its own item; the edits by their chosen fields.
      if (n === 2) expect(part).toContain(`action="/admin/pending/${id(n)}/approve"`);
      else expect(part).not.toContain("/approve");
    });
    // Each edit's radio button sits on its own line of the field, under the value now.
    for (const n of [1, 3]) {
      expect(html).toMatch(
        new RegExp(
          `<div class="admin-field__line"><dt>Change ${n}</dt><dd><label class="admin-take"><input type="radio" [^>]*value="${id(n)}"`,
        ),
      );
    }
    // The changes come first, then the fields, then "Approve selected" with what it does.
    const block = html.slice(html.indexOf(`id="toilet-${loo.id}"`));
    expect(block.indexOf('<ul class="admin-block-list">')).toBeLessThan(
      block.indexOf('<dl class="admin-fields">'),
    );
    expect(block.indexOf('<dl class="admin-fields">')).toBeLessThan(
      block.indexOf("Approve selected"),
    );
    expect(block).toContain(
      "Applies the ticked fields, oldest change first. Anything not ticked is dropped; a change with nothing ticked is rejected.",
    );
    expect(card).toContain("Applies the ticked fields. Unticked fields are dropped.");
    // The block's form lists the edits in its fields, which it decides; a card's lists none.
    expect(decided(html, `toilet-${loo.id}`)).toEqual([id(1), id(3)]);
    expect(decided(html, id(0))).toEqual([]);
  });

  it("gives a block's edit whose fields all match the toilet its own Approve", async () => {
    const id = (n: number) => `00000000-0000-4000-8000-00000000002${n}`;
    const html = await queue([
      [
        // Sets only the name, to the name the toilet has: nothing in the fields takes from it.
        { change: change({ id: id(1), payload: { name: "Park <loo>" } }), current: loo },
        { change: change({ id: id(2), payload: { notes: "New" } }), current: loo },
      ],
    ]);
    const [matching, changing] = [
      ...html.matchAll(/<li class="admin-block__change">([\s\S]*?)<\/li>/g),
    ].map((match) => match[1]);
    expect(matching).toContain(
      "Every field already matches the toilet. Approving changes nothing.",
    );
    expect(matching).toContain(`action="/admin/pending/${id(1)}/approve"`);
    expect(changing).not.toContain("already matches");
    expect(changing).not.toContain("/approve");
    // Only the edit in the fields is decided by "Approve selected".
    expect(decided(html, `toilet-${loo.id}`)).toEqual([id(2)]);
  });

  it("keeps the queue to a reading width, with no tables to scroll sideways", async () => {
    const html = await queue([{ change: change({ payload: { notes: "x" } }), current: loo }]);
    expect(html).toMatch(/<main class="[^"]*\badmin-main--queue\b[^"]*"/);
    expect(html).toContain('<ol class="admin-list admin-queue">');
    const css = readWithImports(path.join(root, "src/admin/styles/admin.css"));
    expect(css).toMatch(
      /\.admin-main--queue \{\s*max-inline-size: var\(--admin-queue-max-width\);/,
    );
    expect(css).toMatch(/\.admin-queue \{\s*grid-template-columns: minmax\(0, 1fr\);/);
    // A single edit is a list of fields: the value now, and the proposed value under it.
    expect(html).toMatch(
      /<dt class="admin-field__name"><label class="admin-take">[\s\S]*?Notes<span class="visually-hidden">: approve this field<\/span><\/label><\/dt><dd><dl class="admin-field__lines"><div class="admin-field__line admin-field__line--now"><dt>Now<\/dt><dd><span class="admin-pre">Old<\/span><\/dd><\/div><div class="admin-field__line"><dt>Proposed<\/dt><dd><span class="admin-pre">x<\/span>/,
    );
    expect(html).not.toContain("<table");
    // On a phone a field with a map gives its lines the whole width; map controls are tap-sized.
    expect(css).toMatch(
      /\.admin-field__lines:has\(\.admin-map-pair\) > \.admin-field__line \{\s*grid-template-columns: minmax\(0, 1fr\);/,
    );
    expect(css).toMatch(/\.admin-location summary \{\s*line-height: var\(--tap-min\);/);
    expect(css).toMatch(/\.admin-location a \{[^}]*min-block-size: var\(--tap-min\);/);
  });

  it("sets flags and problems apart from neutral facts, in words", async () => {
    const html = await queue([
      [
        { change: change({ payload: { notes: "One" } }), current: loo },
        {
          change: change({ payload: { notes: "Two" } }),
          current: loo,
          sameSenderAs: { position: 1, by: "account" },
        },
      ],
      { change: change({ payload: { notes: "x" } }) },
    ]);
    expect(html).toMatch(
      /<p class="admin-review__flags"><span class="badge badge--warning admin-flag">[\s\S]*?<span>Same account as change 1<\/span><\/span><\/p>/,
    );
    expect(html).toMatch(
      /<span class="admin-field__note"><span class="badge badge--warning admin-flag">[\s\S]*?<strong>Changes 1 and 2 differ\. Choose one\.<\/strong><\/span><\/span>/,
    );
    expect(html).toMatch(
      /<div class="notice notice--error notice--compact">[\s\S]*?This toilet no longer exists\. Approving rejects the change\./,
    );
  });

  it("never shows a submitter's sub, even when it is their recorded name", async () => {
    const html = await queue([
      {
        change: change({ submitted_by: "auth0|never-shown", payload: { notes: "x" } }),
        current: loo,
      },
    ]);
    expect(html).toContain("Signed-in user (no name)");
    expect(html).not.toContain("never-shown");
  });

  it("does not link a toilet that no longer exists", async () => {
    const html = await queue([{ change: change({ payload: { notes: "x" } }) }]);
    expect(html).toContain("Deleted toilet");
    expect(html).toContain("This toilet no longer exists.");
    expect(html).not.toContain(`/loos/${loo.id}`);
  });

  it("tells the moderator to reject a new toilet that has no location", async () => {
    const html = await queue([
      { change: change({ type: "create", loo_id: null, payload: { name: "Nowhere loo" } }) },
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
        change: change({ type: "restore", payload: {} }),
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
    const html = await queue([{ change: change({ payload: { notes: "x" } }), current: loo }]);
    expect(html).toContain('aria-label="Review queue pages"');
    expect(html).toContain('aria-label="Review queue pages, bottom"');
  });

  it("disables the actions while editing is paused", async () => {
    const html = await queue([{ change: change({ payload: { notes: "x" } }), current: loo }], {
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
