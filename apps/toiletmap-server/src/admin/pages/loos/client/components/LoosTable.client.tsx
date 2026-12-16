/** @jsxImportSource hono/jsx/dom */

/**
 * Loos table component with row rendering
 */

import { Badge } from "../../../../components/ds";
import {
  formatDate,
  formatNumber,
  getAccessLabel,
  getCostLabel,
  getFacilitiesLabel,
  getOpeningLabel,
  getStatusInfo,
  getVerificationLabel,
} from "../utils/formatters";
import type { SearchResponse, SearchRow } from "../utils/types";
import { LoosTableStates } from "./LoosTableStates.client";

type LoosTableProps = {
  searchData: SearchResponse | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
};

/** One row. The row comes over the network, so each field is still checked before use. */
function LoosTableRow({ row }: { row: SearchRow }) {
  const name = typeof row.name === "string" && row.name ? row.name : "Unnamed location";
  const area =
    Array.isArray(row.area) && row.area[0] && typeof row.area[0].name === "string"
      ? row.area[0].name
      : "Unassigned area";
  const geohash = typeof row.geohash === "string" ? row.geohash : "";
  const id = typeof row.id === "string" ? row.id : "";
  const active = typeof row.active === "boolean" ? row.active : null;
  const verificationDate = typeof row.verifiedAt === "string" ? row.verifiedAt : null;
  const accessible = typeof row.accessible === "boolean" ? row.accessible : null;
  const babyChange = typeof row.babyChange === "boolean" ? row.babyChange : null;
  const noPayment = typeof row.noPayment === "boolean" ? row.noPayment : null;
  const radar = typeof row.radar === "boolean" ? row.radar : null;
  const updatedAt = typeof row.updatedAt === "string" ? row.updatedAt : null;
  const createdAt = typeof row.createdAt === "string" ? row.createdAt : null;
  const contributorsCount = typeof row.contributorsCount === "number" ? row.contributorsCount : 0;
  const openingLabel = getOpeningLabel(row.openingTimes);
  const statusInfo = getStatusInfo(active);
  const verificationLabel = getVerificationLabel(verificationDate);
  const accessLabel = getAccessLabel(accessible);
  const facilityValue = getFacilitiesLabel(babyChange, radar);
  const costLabel = getCostLabel(noPayment);

  // Same tones and icons as the toilet page's status badge.
  const status =
    statusInfo.tone === "positive"
      ? ({ tone: "success", icon: "check" } as const)
      : statusInfo.tone === "negative"
        ? ({ tone: "error", icon: "xmark" } as const)
        : ({ tone: "neutral", icon: "question" } as const);

  return (
    <tr>
      <td>
        <a class="admin-table__name" href={`/admin/loos/${id}`}>
          {name}
        </a>
        <div class="admin-table__meta">
          <span>{area}</span>
          {geohash && <span>{geohash}</span>}
          <span>#{id.slice(-6)}</span>
        </div>
        <div class="admin-table__meta">
          <Badge icon="clock">{openingLabel}</Badge>
        </div>
      </td>
      <td>
        <Badge tone={status.tone} icon={status.icon}>
          {statusInfo.label}
        </Badge>
        <div class="admin-table__meta">{verificationLabel}</div>
      </td>
      <td>
        <dl class="admin-pairs">
          <dt>Access</dt>
          <dd>{accessLabel}</dd>
          <dt>Facilities</dt>
          <dd>{facilityValue}</dd>
        </dl>
      </td>
      <td>
        <dl class="admin-pairs">
          <dt>Cost</dt>
          <dd>{costLabel}</dd>
          <dt>Contributors</dt>
          <dd>{formatNumber(contributorsCount)}</dd>
        </dl>
      </td>
      <td>
        <dl class="admin-pairs">
          <dt>Updated</dt>
          <dd>{formatDate(updatedAt)}</dd>
          <dt>Created</dt>
          <dd>{formatDate(createdAt)}</dd>
        </dl>
      </td>
    </tr>
  );
}

export function LoosTable({ searchData, loading, error, onRetry }: LoosTableProps) {
  const rows = searchData && Array.isArray(searchData.data) ? searchData.data : [];
  const isEmpty = !loading && !error && rows.length === 0;

  let tableState: "loading" | "error" | "empty" | "data" = "data";
  if (loading) tableState = "loading";
  else if (error) tableState = "error";
  else if (isEmpty) tableState = "empty";

  return (
    <div data-loos-table-root>
      {tableState !== "data" && <LoosTableStates state={tableState} onRetry={onRetry} />}
      {(tableState === "data" || (tableState === "loading" && rows.length > 0)) && (
        <div class={tableState === "loading" ? "admin-table-wrap admin-stale" : "admin-table-wrap"}>
          <table class="admin-table" data-loos-table>
            <thead>
              <tr>
                <th scope="col">Location</th>
                <th scope="col">Status</th>
                <th scope="col">Access & facilities</th>
                <th scope="col">Cost & contributors</th>
                <th scope="col">Activity</th>
              </tr>
            </thead>
            <tbody data-loos-table-body>
              {rows.map((row, index) => (
                <LoosTableRow row={row} key={row.id || index} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
