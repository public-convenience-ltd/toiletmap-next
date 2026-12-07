import type { Child } from "hono/jsx";
import { Button } from "./ds";

/**
 * A server-rendered list's page navigation: a summary line (the children), then Previous and
 * Next when there is more than one page. `href` is a page's URL. A page with two pagers gives
 * each its own `label`: every nav landmark needs its own name.
 */
export const Pager = (props: {
  page: number;
  pageCount: number;
  href: (page: number) => string;
  label: string;
  children: Child;
}) => (
  <nav class="admin-pagination" aria-label={props.label}>
    <p class="admin-muted">{props.children}</p>
    {props.pageCount > 1 && (
      <p class="admin-actions">
        {props.page > 1 && (
          <Button href={props.href(props.page - 1)} variant="secondary" rel="prev">
            Previous
          </Button>
        )}
        {props.page < props.pageCount && (
          <Button href={props.href(props.page + 1)} variant="secondary" rel="next">
            Next
          </Button>
        )}
      </p>
    )}
  </nav>
);
