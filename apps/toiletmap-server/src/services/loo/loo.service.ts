import type { StatisticsResponse } from "@toiletmap/api-contract";
import type { PrismaClientInstance } from "../../prisma";
import { getDatasetStatistics } from "./statistics";

/**
 * Service for managing Loo (toilet) data.
 *
 * Handles all interactions with the database for loos, including:
 * - Reading loos by ID, proximity, or search criteria.
 * - Writing loos (create, update/upsert) with audit logging.
 * - Retrieving audit history (reports).
 *
 * This service delegates complex SQL generation to `sql.ts` and
 * data mapping to `mappers.ts` to keep the core logic clean.
 */
export class LooService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  /**
   * Public headline and per-area counts for the website's explorer page (see
   * statistics.ts). Aggregates only.
   */
  getStatistics(): Promise<StatisticsResponse> {
    return getDatasetStatistics(this.prisma);
  }
}
