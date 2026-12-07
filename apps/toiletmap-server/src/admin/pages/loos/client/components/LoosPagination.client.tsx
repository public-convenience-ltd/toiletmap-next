/** @jsxImportSource hono/jsx/dom */

/**
 * Pagination controls component
 */

import { MAX_SEARCH_OFFSET } from "../../../../../common/constants";
import { Button, Icon } from "../../../../components/ds";
import { buildNavigationUrl } from "../utils/builders";
import { formatNumber } from "../utils/formatters";
import type { ScriptState, SearchResponse } from "../utils/types";

type LoosPaginationProps = {
  searchData: SearchResponse;
  state: ScriptState;
  currentPath: string;
};

export function LoosPagination({ searchData, state, currentPath }: LoosPaginationProps) {
  const total = Number(searchData.total) || 0;
  const currentPage = Number(searchData.page) || state.page;
  const pageSize = Number(searchData.pageSize) || state.pageSize;
  const rowsCount = Array.isArray(searchData.data) ? searchData.data.length : 0;
  // Never offer a page past the search endpoint's offset cap (it would be a 400).
  const lastReachablePage = Math.floor(MAX_SEARCH_OFFSET / (pageSize || 1)) + 1;
  const totalPages = Math.max(1, Math.min(lastReachablePage, Math.ceil(total / (pageSize || 1))));
  const startIndex = total === 0 ? 0 : (currentPage - 1) * pageSize + 1;
  const endIndex = total === 0 ? 0 : startIndex + rowsCount - 1;

  const paginationInfo =
    total === 0
      ? "No results to display"
      : `Showing ${startIndex}-${endIndex} of ${formatNumber(total)}`;

  const disablePrev = currentPage <= 1;
  const disableNext = !searchData.hasMore || currentPage >= totalPages;

  const prevUrl = buildNavigationUrl(state, currentPath, { page: Math.max(1, currentPage - 1) });
  const nextUrl = buildNavigationUrl(state, currentPath, {
    page: Math.min(totalPages, currentPage + 1),
  });

  const pageNumbers: number[] = [];
  if (total > 0) {
    const visibleCount = Math.min(5, totalPages);
    let startPage = 1;
    if (totalPages > 5) {
      if (currentPage <= 3) {
        startPage = 1;
      } else if (currentPage >= totalPages - 2) {
        startPage = totalPages - 4;
      } else {
        startPage = currentPage - 2;
      }
    }
    for (let i = 0; i < visibleCount; i += 1) pageNumbers.push(startPage + i);
  }

  return (
    <nav class="admin-pagination" aria-label="Pages" data-loos-pagination>
      <p class="admin-muted" data-loos-pagination-info>
        {paginationInfo}
      </p>
      {total > 0 && (
        <div class="admin-actions">
          {disablePrev ? (
            <Button variant="secondary" disabled data-loos-prev="">
              <Icon icon="angle-right" class="admin-flip" />
              Previous
            </Button>
          ) : (
            <Button href={prevUrl} variant="secondary" rel="prev" data-loos-prev="">
              <Icon icon="angle-right" class="admin-flip" />
              Previous
            </Button>
          )}
          {pageNumbers.map((pageNum) => (
            <Button
              href={buildNavigationUrl(state, currentPath, { page: pageNum })}
              variant="secondary"
              key={pageNum}
              aria-current={pageNum === currentPage ? "page" : undefined}
              aria-label={`Page ${pageNum}`}
            >
              {pageNum}
            </Button>
          ))}
          {disableNext ? (
            <Button variant="secondary" disabled data-loos-next="">
              Next
              <Icon icon="angle-right" />
            </Button>
          ) : (
            <Button href={nextUrl} variant="secondary" rel="next" data-loos-next="">
              Next
              <Icon icon="angle-right" />
            </Button>
          )}
        </div>
      )}
    </nav>
  );
}
