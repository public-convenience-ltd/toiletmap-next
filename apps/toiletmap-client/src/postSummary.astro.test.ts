import { experimental_AstroContainer as AstroContainer } from "astro/container";
import { describe, expect, it } from "vitest";
import PostList from "./components/PostList/PostList.astro";
import BaseLayout from "./layouts/BaseLayout.astro";
import { type PostLike, postSummary } from "./utils/content";

/**
 * A post's summary (postSummary: its description, or text from its body) is plain text, and
 * the pages that show it escape it: the blog list, and the post page's meta tags and JSON-LD
 * (BaseLayout, through ContentLayout). The RSS item is checked in utils/rss.test.ts.
 */
const post = (id: string, { body, description }: { body?: string; description?: string }) =>
  ({
    id,
    body,
    data: { title: id, date: new Date("2025-01-01T00:00:00Z"), draft: false, description },
  }) satisfies PostLike;

const described = post("described", {
  description: `</p><script>alert("x")</script> Tea & 'cake'`,
});
const fromBody = post("from-body", {
  body: `Tea & "cake" <scr<script>ipt>alert(1)</script> 3 < 5 <script src=x`,
});

describe("post summaries in the rendered HTML", () => {
  it("are what postSummary returns", () => {
    expect(postSummary(described)).toBe(`</p><script>alert("x")</script> Tea & 'cake'`);
    expect(postSummary(fromBody)).toBe(`Tea & "cake" ipt>alert(1) 3 < 5 script src=x`);
  });

  it("are escaped text in the blog list", async () => {
    const container = await AstroContainer.create();
    const html = await container.renderToString(PostList, {
      props: {
        page: {
          items: [described, fromBody],
          page: 1,
          pageCount: 1,
          prevPath: null,
          nextPath: null,
        },
      },
    });
    const summaries = [...html.matchAll(/<p class="post-list__summary"[^>]*>([^<]*)<\/p>/g)];
    expect(summaries.map((match) => match[1])).toEqual([
      "&lt;/p&gt;&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; Tea &amp; &#39;cake&#39;",
      "Tea &amp; &quot;cake&quot; ipt&gt;alert(1) 3 &lt; 5 script src=x",
    ]);
    expect(html).not.toMatch(/<script/i);
  });

  it("stay inside the post page's meta tags and JSON-LD", async () => {
    const container = await AstroContainer.create();
    const summary = postSummary(described);
    const html = await container.renderToString(BaseLayout, {
      props: { title: "described", description: summary, jsonLd: { description: summary } },
    });
    const content = `content="</p><script>alert(&quot;x&quot;)</script> Tea &amp; 'cake'"`;
    expect(html).toContain(`<meta name="description" ${content}>`);
    expect(html).toContain(`<meta property="og:description" ${content}>`);
    expect(html).toContain(`<meta name="twitter:description" ${content}>`);
    expect(html).toContain(
      '<script type="application/ld+json">{"description":"\\u003c/p\\u003e\\u003cscript\\u003ealert(\\"x\\")\\u003c/script\\u003e Tea \\u0026 \'cake\'"}</script>',
    );
  });
});
