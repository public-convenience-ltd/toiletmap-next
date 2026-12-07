import type { Context } from "hono";
import type { Env } from "../../../types";
import { Button, Icon, Notice, PageHeader, Stack } from "../../components/ds";
import { Layout } from "../../components/Layout";
import { siteUrl } from "../../utils/site-url";
import { DatasetExportPanel, loadDatasetExportStatus } from "../dataset";
import { CURRENT_PATH, FILTER_TO_API_PARAM, PAGE_SIZE_OPTIONS } from "./constants";
import { clampPageSize, serializeConfig } from "./helpers";

const SORT_COLUMNS = ["name", "updated_at", "verified_at", "created_at"] as const;
type SortKey = (typeof SORT_COLUMNS)[number];
type SortOrder = "asc" | "desc";

export const loosList = async (c: Context<{ Bindings: Env }>) => {
  const url = new URL(c.req.url);
  const searchQuery = (url.searchParams.get("search") ?? "").trim();
  // One area by its exact name: the Overview's "Areas needing attention" links here.
  const area = (url.searchParams.get("area") ?? "").trim().slice(0, 200);
  const requestedPage = Number.parseInt(url.searchParams.get("page") ?? "1", 10);
  const page = Number.isFinite(requestedPage) && requestedPage > 0 ? requestedPage : 1;
  const requestedPageSize = Number.parseInt(url.searchParams.get("pageSize") ?? "25", 10);
  const pageSize = clampPageSize(requestedPageSize);

  const sortParam = url.searchParams.get("sortBy");
  const normalizedSortParam =
    sortParam && SORT_COLUMNS.includes(sortParam as SortKey) ? (sortParam as SortKey) : null;
  const sortBy: SortKey = normalizedSortParam ?? "updated_at";
  const hasCustomSort = Boolean(normalizedSortParam);
  const sortOrder: SortOrder = url.searchParams.get("sortOrder") === "asc" ? "asc" : "desc";

  const sanitizeFilter = (key: string, allowed: string[]) => {
    const value = url.searchParams.get(key);
    if (value && allowed.includes(value)) {
      return value;
    }
    return "all";
  };

  const filtersState = {
    status: sanitizeFilter("status", ["all", "active", "inactive"]),
    access: sanitizeFilter("access", ["all", "accessible", "not_accessible"]),
    payment: sanitizeFilter("payment", ["all", "free", "paid"]),
    verification: sanitizeFilter("verification", ["all", "verified", "unverified"]),
  };

  const pageConfig = {
    api: {
      search: "/api/loos/search",
    },
    currentPath: CURRENT_PATH,
    query: {
      search: searchQuery,
      page,
      pageSize,
      sortBy,
      sortOrder,
      hasCustomSort,
      filters: filtersState,
      area,
    },
    pageSizeOptions: PAGE_SIZE_OPTIONS,
    filterMappings: FILTER_TO_API_PARAM,
  };

  const serializedConfig = serializeConfig(pageConfig);
  const exportStatus = await loadDatasetExportStatus(c.env);
  // Toilets are added on the public site; hidden when PUBLIC_SITE_URL is unset.
  const addUrl = siteUrl(c, "/loos/add");

  return c.html(
    <Layout title="Toilets">
      <Stack space="m">
        <PageHeader
          eyebrow="Dataset Explorer"
          title="Toilets"
          description="Search and filter every toilet in the dataset. Open one to see its details and history."
          actions={
            addUrl && (
              <Button href={addUrl} newTab>
                Add a toilet
              </Button>
            )
          }
        />
        {addUrl && (
          <p class="admin-muted" data-testid="site-links-note">
            Changes are made on the site. You may need to sign in there too.
          </p>
        )}

        <noscript>
          <Notice tone="warning" title="JavaScript is required" announce="off">
            <p>The dataset explorer loads its data in the browser. Please turn JavaScript on.</p>
          </Notice>
        </noscript>

        <DatasetExportPanel
          status={exportStatus}
          notice={url.searchParams.get("export") ?? undefined}
        />

        <div class="admin-loading" data-loos-table-loading>
          <Icon icon="spinner" spin size="medium" />
          <p>Loading toilets…</p>
        </div>
        <div id="loos-app-root" />
      </Stack>

      <script
        type="application/json"
        id="loos-page-config"
        dangerouslySetInnerHTML={{ __html: serializedConfig }}
      />
      <script type="module" src="/admin/loos-list.js" />
    </Layout>,
  );
};
