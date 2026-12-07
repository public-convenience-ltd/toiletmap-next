/** @jsxImportSource hono/jsx/dom */

/**
 * Metrics panel component with insights cards, features, and areas
 */

import { Notice, StatTile } from "../../../../components/ds";
import { formatNumber, percentage } from "../utils/formatters";
import type { MetricsResponse } from "../utils/types";
import { LoosAreaList } from "./LoosAreaList.client";
import { LoosFeatureList } from "./LoosFeatureList.client";

type LoosMetricsProps = {
  metrics: MetricsResponse | null;
  totalCount: number;
  searchQuery: string;
  recentWindowDays: number;
  loading?: boolean;
  error?: string;
};

export function LoosMetrics({
  metrics,
  totalCount,
  searchQuery,
  recentWindowDays,
  loading,
  error,
}: LoosMetricsProps) {
  if (error) {
    return (
      <Notice tone="warning" title="Insights unavailable" data-loos-insights="">
        <p>{error}</p>
      </Notice>
    );
  }

  if (!metrics) {
    return null;
  }

  const searchMeta = searchQuery ? `Matching "${searchQuery}"` : "Full dataset slice";
  const totals = metrics.totals || {};
  const cards = [
    { title: "Filtered records", value: totalCount, meta: searchMeta },
    {
      title: "Active coverage",
      value: totals.active || 0,
      meta: `${percentage(totals.active || 0, totalCount)}% active`,
    },
    {
      title: "Accessibility ready",
      value: totals.accessible || 0,
      meta: `${percentage(totals.accessible || 0, totalCount)}% accessible`,
    },
    {
      title: `Updated last ${recentWindowDays}d`,
      value: totals.recent || 0,
      meta: totals.recent ? "Recently edited" : "Needs attention",
    },
  ];

  // Collapsed by default: a native disclosure, so it needs no state.
  return (
    <details class="admin-card admin-details" data-loos-metrics>
      <summary>
        Insights: {formatNumber(totalCount)} toilets, {formatNumber(totals.active || 0)} active,{" "}
        {formatNumber(totals.accessible || 0)} accessible
      </summary>
      <ul class="admin-stats" data-loos-insights>
        {cards.map((card) => (
          <li key={card.title}>
            <StatTile label={card.title} value={formatNumber(card.value)} meta={card.meta} />
          </li>
        ))}
      </ul>
      <div class="admin-columns admin-columns--even">
        <section>
          <h3 class="admin-card__title">Feature coverage</h3>
          <LoosFeatureList metrics={metrics} totalCount={totalCount} loading={loading} />
        </section>
        <section>
          <h3 class="admin-card__title">Top areas</h3>
          <LoosAreaList metrics={metrics} loading={loading} />
        </section>
      </div>
    </details>
  );
}
