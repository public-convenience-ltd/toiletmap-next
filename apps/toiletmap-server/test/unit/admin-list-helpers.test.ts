/**
 * The admin's shared list plumbing: notice codes after a form post (utils/notices.ts) and the
 * pager under a server-rendered list (components/Pager.tsx).
 */
import { describe, expect, it } from "vitest";
import { Pager } from "../../src/admin/components/Pager";
import { findNotice, type NoticeTable, withNotice } from "../../src/admin/utils/notices";

const NOTICES = {
  deleted: { tone: "success", text: "Deleted." },
  "not-found": { tone: "warning", text: "Not found." },
} as const satisfies NoticeTable;

describe("findNotice", () => {
  it("finds a page's own code", () => {
    expect(findNotice(NOTICES, "deleted")).toBe(NOTICES.deleted);
    expect(findNotice(NOTICES, "not-found")).toBe(NOTICES["not-found"]);
  });

  it.each([
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["unknown", "approved"],
    ["inherited from Object", "toString"],
    ["the prototype", "__proto__"],
  ])("is null when the code is %s", (_label, code) => {
    expect(findNotice(NOTICES, code)).toBeNull();
  });
});

describe("withNotice", () => {
  it("adds the code as the query, or after the query there is", () => {
    expect(withNotice("/admin/feedback", "deleted")).toBe("/admin/feedback?notice=deleted");
    expect(withNotice("/admin/pending?page=2&order=newest", "conflict")).toBe(
      "/admin/pending?page=2&order=newest&notice=conflict",
    );
  });
});

describe("Pager", () => {
  const render = (page: number, pageCount: number) =>
    String(
      Pager({
        page,
        pageCount,
        href: (number) => `/list?page=${number}`,
        label: "List pages",
        children: `Page ${page} of ${pageCount}`,
      }),
    );

  it("is a named nav with the summary, and no buttons for one page", () => {
    expect(render(1, 1)).toBe(
      '<nav class="admin-pagination" aria-label="List pages"><p class="admin-muted">Page 1 of 1</p></nav>',
    );
  });

  it("links the previous and next pages that exist", () => {
    const first = render(1, 3);
    expect(first).not.toContain('rel="prev"');
    expect(first).toContain('href="/list?page=2"');
    expect(first).toContain('rel="next"');

    const middle = render(2, 3);
    expect(middle).toContain('<a rel="prev" href="/list?page=1"');
    expect(middle).toContain('<a rel="next" href="/list?page=3"');

    const last = render(3, 3);
    expect(last).toContain('href="/list?page=2"');
    expect(last).not.toContain('rel="next"');
  });
});
