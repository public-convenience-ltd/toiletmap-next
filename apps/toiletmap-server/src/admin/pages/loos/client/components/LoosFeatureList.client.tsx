/** @jsxImportSource hono/jsx/dom */

/**
 * Feature coverage progress bars component
 */

import { formatNumber, percentage } from "../utils/formatters";
import type { MetricsResponse } from "../utils/types";

type LoosFeatureListProps = {
  metrics: MetricsResponse;
  totalCount: number;
  loading?: boolean;
};

export function LoosFeatureList({ metrics, totalCount, loading }: LoosFeatureListProps) {
  if (loading) {
    return (
      <p class="admin-muted" data-loos-features-loading>
        Loading features…
      </p>
    );
  }

  const totals = metrics.totals || {};
  const stats = [
    { label: "Baby changing", value: totals.babyChange || 0 },
    { label: "RADAR key", value: totals.radar || 0 },
    { label: "Free to use", value: totals.freeAccess || 0 },
    { label: "Verified", value: totals.verified || 0 },
  ];

  return (
    <ul class="admin-list" data-loos-feature-list>
      {stats.map((stat) => {
        const pct = percentage(stat.value, totalCount);
        return (
          <li class="admin-meter" key={stat.label}>
            <span>{stat.label}</span>
            <strong>
              {formatNumber(stat.value)} <span class="admin-muted">({pct}%)</span>
            </strong>
            <span class="admin-meter__track" aria-hidden="true">
              <span class="admin-meter__fill" style={`width: ${pct}%`} />
            </span>
          </li>
        );
      })}
    </ul>
  );
}
