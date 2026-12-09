import type { StatisticsResponse } from "@toiletmap/api-contract";
import type { Prisma, PrismaClientInstance } from "../../prisma";
import type { SearchQuery } from "../../routes/loos/schemas";
import * as dailyCap from "./daily-cap";
import * as exportSource from "./export-source";
import * as auditHistory from "./history";
import type { WriteActor } from "./persistence";
import * as reads from "./reads";
import * as looSearch from "./search";
import type { ProximityOptions } from "./sql";
import * as stateChange from "./state-change";
import { getDatasetStatistics } from "./statistics";
import * as sync from "./sync";
import type { LooMutationAttributes } from "./types";
import * as writes from "./writes";

export { DailyCapCountError, type DailyCapResult } from "./daily-cap";
export { type LooMutationBase, stripAreaId } from "./reads";
export {
  DEFAULT_REMOVAL_REASONS,
  type StateChangeResult,
  type VerifyResult,
} from "./state-change";
export type { DatasetVersion } from "./sync";

/**
 * Service for managing Loo (toilet) data: the object the rest of the server
 * holds (one per request, see `middleware/services.ts`). Each method hands
 * its work to the module for its concern:
 *
 * - `reads.ts`: loos by id, geohash and proximity.
 * - `search.ts`: the REST search and the legacy GraphQL one.
 * - `sync.ts`: the map dump, the sync cursor and `/updates`.
 * - `export-source.ts`: the public dataset export's rows.
 * - `history.ts`: audit history (reports).
 * - `daily-cap.ts`: counts of recent removals and moves, and the daily cap.
 * - `writes.ts`: create, update and upsert, with audit attribution.
 * - `state-change.ts`: report as gone, restore and verify.
 *
 * SQL generation lives in `sql.ts` and `persistence.ts`, data mapping in
 * `mappers.ts`. Calls from one concern to another go through this service.
 */
export class LooService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  // Reads (reads.ts, search.ts, statistics.ts)

  getById(id: string) {
    return reads.getById(this.prisma, id);
  }

  getAreaContext(looIds: string[], areaIds: string[]) {
    return reads.getAreaContext(this.prisma, looIds, areaIds);
  }

  getMutationBase(id: string, db: reads.DbClient = this.prisma) {
    return reads.getMutationBase(db, id);
  }

  getByIds(ids: string[]) {
    return reads.getByIds(this.prisma, ids);
  }

  search(params: SearchQuery) {
    return looSearch.search(this.prisma, params);
  }

  /**
   * Public headline and per-area counts for the website's explorer page (see
   * statistics.ts). Aggregates only.
   */
  getStatistics(): Promise<StatisticsResponse> {
    return getDatasetStatistics(this.prisma);
  }

  getWithinGeohash(geohash: string, active?: boolean | null) {
    return reads.getWithinGeohash(this.prisma, geohash, active);
  }

  getWithinGeohashCompressed(geohash: string, active?: boolean | null) {
    return reads.getWithinGeohashCompressed(this.prisma, geohash, active);
  }

  getAll() {
    return reads.getAll(this.prisma);
  }

  getByProximity(lat: number, lng: number, radius: number, options: ProximityOptions = {}) {
    return reads.getByProximity(this.prisma, lat, lng, radius, options);
  }

  searchLegacy(params: looSearch.LegacyLooSearchParams) {
    return looSearch.searchLegacy(this.prisma, params);
  }

  // Map sync (sync.ts) and the dataset export (export-source.ts)

  getAllCompressed() {
    return sync.getAllCompressed(this.prisma);
  }

  getSyncCursor() {
    return sync.getSyncCursor(this.prisma);
  }

  getDatasetVersion() {
    return sync.getDatasetVersion(this.prisma);
  }

  getUpdates(since: Date) {
    return sync.getUpdates(this.prisma, since);
  }

  getAllForExport(options?: { batchSize?: number }) {
    return exportSource.getAllForExport(this.prisma, options);
  }

  // Audit history (history.ts) and counts (daily-cap.ts)

  getReports(id: string, options: { hydrate?: boolean; includeContributors?: boolean } = {}) {
    return auditHistory.getReports(this.prisma, id, options);
  }

  getAuditSnapshots(id: string) {
    return auditHistory.getAuditSnapshots(this.prisma, id);
  }

  countRecentRemovalsAndMoves(sub: string, windowHours: number, db: reads.DbClient = this.prisma) {
    return dailyCap.countRecentRemovalsAndMoves(db, sub, windowHours);
  }

  runUnderDailyCap<T>(
    sub: string,
    windowHours: number,
    cap: number,
    write: (tx: Prisma.TransactionClient) => Promise<T>,
  ) {
    return dailyCap.runUnderDailyCap(this.prisma, this, sub, windowHours, cap, write);
  }

  countRecentRemovals(windowHours: number) {
    return dailyCap.countRecentRemovals(this.prisma, windowHours);
  }

  // Writes (writes.ts)

  create(id: string, mutation: LooMutationAttributes, actor: WriteActor) {
    return writes.create(this.prisma, this, id, mutation, actor);
  }

  createInTransaction(
    tx: Prisma.TransactionClient,
    id: string,
    mutation: LooMutationAttributes,
    actor: WriteActor,
  ) {
    return writes.createInTransaction(tx, id, mutation, actor);
  }

  updateExisting(
    id: string,
    mutation: LooMutationAttributes,
    actor: WriteActor,
    options: { expectedUpdatedAt?: string | null; tx?: Prisma.TransactionClient } = {},
  ) {
    return writes.updateExisting(this.prisma, this, id, mutation, actor, options);
  }

  upsert(id: string, mutation: LooMutationAttributes, actor: WriteActor) {
    return writes.upsert(this.prisma, this, id, mutation, actor);
  }

  // Report, restore and verify (state-change.ts)

  checkReport(
    id: string,
    input: stateChange.RemovalInput,
    options: stateChange.StateChangeOptions = {},
  ) {
    return stateChange.checkReport(this.prisma, this, id, input, options);
  }

  report(
    id: string,
    input: stateChange.RemovalInput,
    actor: WriteActor,
    options: stateChange.StateChangeOptions = {},
  ) {
    return stateChange.report(this.prisma, this, id, input, actor, options);
  }

  checkRestore(id: string, options: stateChange.StateChangeOptions = {}) {
    return stateChange.checkRestore(this.prisma, this, id, options);
  }

  restore(id: string, actor: WriteActor, options: stateChange.StateChangeOptions = {}) {
    return stateChange.restore(this.prisma, this, id, actor, options);
  }

  verify(id: string, actorSub: string | null) {
    return stateChange.verify(this.prisma, id, actorSub);
  }
}
