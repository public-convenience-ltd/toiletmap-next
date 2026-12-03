import { describe, expect, it } from "vitest";
import { FACILITIES, FACILITY_ORDER, type FacilityKey, facilityStatement } from "./facilities";

describe("facility vocabulary", () => {
  it("lists every facility once, in a fixed order", () => {
    expect(new Set(FACILITY_ORDER).size).toBe(FACILITY_ORDER.length);
    expect([...FACILITY_ORDER].sort()).toEqual(Object.keys(FACILITIES).sort());
    expect(FACILITY_ORDER.slice(0, 2)).toEqual(["noPayment", "accessible"]);
  });

  it("has every word for every facility, keyed by its own field", () => {
    for (const [key, t] of Object.entries(FACILITIES)) {
      expect(t.key).toBe(key);
      for (const field of ["label", "shortLabel", "help", "yes", "no", "unknown"] as const) {
        expect(t[field], `${key}.${field}`).toMatch(/\S/);
      }
    }
  });

  it("gives every facility its own icon, so rows in one list can be told apart", () => {
    const icons = FACILITY_ORDER.map((key) => FACILITIES[key].icon);
    expect(new Set(icons).size).toBe(icons.length);
  });

  it("gives each answer its own statement", () => {
    expect(facilityStatement("noPayment", true)).toBe("Free");
    expect(facilityStatement("noPayment", false)).toBe("Paid");
    expect(facilityStatement("noPayment", null)).toBe("Cost not known");
    expect(facilityStatement("accessible", undefined)).toBe("Accessibility not known");
    expect(facilityStatement("urinalOnly", true)).toBe("Urinals only, no cubicles");
  });

  it("marks only the restrictions as limits", () => {
    const limits = (Object.keys(FACILITIES) as FacilityKey[]).filter(
      (key) => FACILITIES[key].polarity === "limit",
    );
    expect(limits.sort()).toEqual(["radar", "urinalOnly"]);
  });
});
