import { describe, expect, it } from "vitest";
import {
  formatDate,
  getOpeningLabel,
} from "../../src/admin/pages/loos/client/utils/formatters";

const week = (day: string[]) => Array.from({ length: 7 }, () => [...day]);

describe("admin toilet list: getOpeningLabel", () => {
  it("reads null and non-arrays as unknown", () => {
    expect(getOpeningLabel(null)).toBe("Hours unknown");
    expect(getOpeningLabel(undefined)).toBe("Hours unknown");
    expect(getOpeningLabel("09:00")).toBe("Hours unknown");
  });

  it("reads a week of closed days as closed", () => {
    expect(getOpeningLabel(week([]))).toBe("Closed");
  });

  it("reads every 24-hour form as open 24 hours", () => {
    expect(getOpeningLabel(week(["00:00", "00:00"]))).toBe("Open 24h");
    expect(getOpeningLabel(week(["00:00", "24:00"]))).toBe("Open 24h");
    expect(getOpeningLabel(week(["06:00", "06:00"]))).toBe("Open 24h");
  });

  it("reads anything else as custom hours", () => {
    expect(getOpeningLabel(week(["09:00", "17:00"]))).toBe("Custom hours");
    const mixed = week(["00:00", "24:00"]);
    mixed[6] = [];
    expect(getOpeningLabel(mixed)).toBe("Custom hours");
  });
});

describe("admin toilet list: formatDate", () => {
  it("uses UK time, not UTC", () => {
    // 23:30 UTC on 30 June is 00:30 on 1 July in British Summer Time.
    expect(formatDate("2026-06-30T23:30:00.000Z")).toBe("01 Jul 2026");
    expect(formatDate(null)).toBe("—");
  });
});
