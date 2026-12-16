import type { PendingChangeStatusResponse } from "@toiletmap/api-contract";
import type { PrismaClientInstance } from "../../prisma";

/**
 * `GET /api/pending-changes/status`: whether queued changes are still waiting or were
 * accepted, for the site to tell their sender. The id of a queued change is the only
 * credential (only its sender was given it), so the answer holds nothing else: no toilet,
 * type, payload, time or sender. A rejected change is left out, exactly as an id that never
 * existed is, so nothing here can tell its sender it was rejected.
 */
export class PendingChangeStatusService {
  constructor(private readonly prisma: PrismaClientInstance) {}

  async statuses(ids: readonly string[]): Promise<PendingChangeStatusResponse> {
    const rows = await this.prisma.pending_change.findMany({
      where: { id: { in: [...ids] }, status: { in: ["pending", "approved"] } },
      select: { id: true, status: true },
    });
    return {
      data: rows.map((row) => ({
        id: row.id,
        status: row.status === "approved" ? "accepted" : "waiting",
      })),
    };
  }
}
