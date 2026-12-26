import { describe, expect, it } from "vitest";
import { constantTimeEquals } from "./constant-time";

describe("constantTimeEquals", () => {
  it("compares exactly", () => {
    expect(constantTimeEquals("abc", "abc")).toBe(true);
    expect(constantTimeEquals("abc", "abd")).toBe(false);
    expect(constantTimeEquals("abc", "abcd")).toBe(false);
    expect(constantTimeEquals("", "")).toBe(true);
  });
});
