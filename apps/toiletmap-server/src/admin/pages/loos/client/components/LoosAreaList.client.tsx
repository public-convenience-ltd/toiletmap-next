/** @jsxImportSource hono/jsx/dom */

/**
 * Area breakdown list: the top areas, each with a coloured dot (admin.css)
 */

import { formatNumber } from "../utils/formatters";
import type { MetricsResponse } from "../utils/types";

type LoosAreaListProps = {
  metrics: MetricsResponse;
  loading?: boolean;
};

export function LoosAreaList({ metrics, loading }: LoosAreaListProps) {
  if (loading) {
    return (
      <p class="admin-muted" data-loos-areas-loading>
        Loading areas…
      </p>
    );
  }

  const areas = Array.isArray(metrics.areas) ? metrics.areas : [];

  if (areas.length === 0) {
    return (
      <p class="admin-muted" data-loos-area-list>
        No areas match the current filters.
      </p>
    );
  }

  return (
    <ul class="admin-list admin-list--tight" data-loos-area-list>
      {areas.map((area, index) => (
        <li class="admin-split" key={area.name || index}>
          <span>
            <span class={`admin-dot admin-dot--${index % 5}`} aria-hidden="true" />
            {area.name || "Unnamed area"}
          </span>
          <strong>{formatNumber(area.count || 0)}</strong>
        </li>
      ))}
    </ul>
  );
}
