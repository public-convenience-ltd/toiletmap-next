import type { PrismaClientInstance } from "../../../src/prisma";

class CleanupManager {
  private looIds: Set<string> = new Set();
  private pendingChangeIds: Set<string> = new Set();
  private feedbackIds: Set<number> = new Set();
  private areaIds: Set<string> = new Set();
  private statisticsDays: Set<string> = new Set();

  trackLoo(id: string) {
    this.looIds.add(id);
  }

  trackPendingChange(id: string) {
    this.pendingChangeIds.add(id);
  }

  trackFeedback(id: number) {
    this.feedbackIds.add(id);
  }

  trackArea(id: string) {
    this.areaIds.add(id);
  }

  /** A `dataset_statistics_daily` day (`YYYY-MM-DD`) a scheduled() run recorded. */
  trackStatisticsDay(day: string) {
    this.statisticsDays.add(day);
  }

  async cleanup(prisma: PrismaClientInstance) {
    if (this.statisticsDays.size > 0) {
      await prisma.dataset_statistics_daily.deleteMany({
        where: {
          day: { in: Array.from(this.statisticsDays, (day) => new Date(`${day}T00:00:00Z`)) },
        },
      });
      this.statisticsDays.clear();
    }
    if (this.feedbackIds.size > 0) {
      await prisma.feedback.deleteMany({ where: { id: { in: Array.from(this.feedbackIds) } } });
      this.feedbackIds.clear();
    }
    if (this.pendingChangeIds.size > 0) {
      await prisma.pending_change.deleteMany({
        where: { id: { in: Array.from(this.pendingChangeIds) } },
      });
      this.pendingChangeIds.clear();
    }
    if (this.looIds.size > 0) {
      await prisma.toilets.deleteMany({
        where: { id: { in: Array.from(this.looIds) } },
      });
      this.looIds.clear();
    }
    // After the toilets that may point at them.
    if (this.areaIds.size > 0) {
      await prisma.areas.deleteMany({ where: { id: { in: Array.from(this.areaIds) } } });
      this.areaIds.clear();
    }
  }
}

export const cleanupManager = new CleanupManager();
