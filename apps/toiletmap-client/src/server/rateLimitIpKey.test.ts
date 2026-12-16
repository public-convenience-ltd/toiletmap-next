// @vitest-environment node
import { describe, expect, it } from "vitest";
import { rateLimitIpKey } from "./rateLimitIpKey";

// The same cases as apps/toiletmap-server/test/unit/rate-limit-ip.test.ts: the helper is a copy.

describe("rateLimitIpKey", () => {
  it("keeps an IPv4 address as it is", () => {
    expect(rateLimitIpKey("203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitIpKey(" 203.0.113.7 ")).toBe("203.0.113.7");
    expect(rateLimitIpKey("0.0.0.0")).toBe("0.0.0.0");
    expect(rateLimitIpKey("255.255.255.255")).toBe("255.255.255.255");
  });

  it("reduces an IPv6 address to its /64 prefix", () => {
    expect(rateLimitIpKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
    expect(rateLimitIpKey("2001:0db8:0001:0002:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(rateLimitIpKey("2001:DB8:1:2::1")).toBe("2001:db8:1:2::/64");
  });

  it("gives every address in one /64 the same key, and another /64 a different one", () => {
    const keys = new Set(
      ["2001:db8:1:2::1", "2001:db8:1:2::2", "2001:db8:1:2:aaaa:bbbb:cccc:dddd"].map(
        rateLimitIpKey,
      ),
    );
    expect([...keys]).toEqual(["2001:db8:1:2::/64"]);
    expect(rateLimitIpKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
  });

  it("expands compressed forms", () => {
    expect(rateLimitIpKey("2001:db8::1")).toBe("2001:db8:0:0::/64");
    expect(rateLimitIpKey("2001:db8::")).toBe("2001:db8:0:0::/64");
    expect(rateLimitIpKey("::1")).toBe("0:0:0:0::/64");
    expect(rateLimitIpKey("::")).toBe("0:0:0:0::/64");
    expect(rateLimitIpKey("1::8")).toBe("1:0:0:0::/64");
    expect(rateLimitIpKey("1:2:3:4:5:6:7::")).toBe("1:2:3:4::/64");
    expect(rateLimitIpKey("::2:3:4:5:6:7:8")).toBe("0:2:3:4::/64");
    expect(rateLimitIpKey("2001:db8:1:2::192.0.2.1")).toBe("2001:db8:1:2::/64");
    expect(rateLimitIpKey("64:ff9b::192.0.2.1")).toBe("64:ff9b:0:0::/64");
  });

  it("keys an IPv4-mapped IPv6 address as the IPv4 address", () => {
    expect(rateLimitIpKey("::ffff:1.2.3.4")).toBe("1.2.3.4");
    expect(rateLimitIpKey("::FFFF:203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitIpKey("::ffff:cb00:7107")).toBe("203.0.113.7");
    expect(rateLimitIpKey("0:0:0:0:0:ffff:203.0.113.7")).toBe("203.0.113.7");
  });

  it("ignores a zone id and square brackets", () => {
    expect(rateLimitIpKey("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(rateLimitIpKey("fe80::1%25en0")).toBe("fe80:0:0:0::/64");
    expect(rateLimitIpKey("[2001:db8:1:2::1]")).toBe("2001:db8:1:2::/64");
    expect(rateLimitIpKey("[fe80::1%eth0]")).toBe("fe80:0:0:0::/64");
  });

  it("keys anything that is not an IP address as unknown", () => {
    for (const value of [
      undefined,
      null,
      "",
      "   ",
      "unknown",
      "localhost",
      "256.1.1.1",
      "1.2.3",
      "1.2.3.4.5",
      "1.2.3.4:8080",
      "[2001:db8::1]:443",
      ":",
      ":::",
      "1::2::3",
      "1:2:3:4:5:6:7",
      "1:2:3:4:5:6:7:8:9",
      "1:2:3:4:5:6:7:8::",
      "12345::1",
      "g::1",
      "::1.2.3.4.5",
      "1.2.3.4::1",
      "::1.2.3.4:5",
      "%eth0",
      "2001:db8::1, 203.0.113.7",
      "<script>",
      `2001:db8::${"1:".repeat(200)}`,
    ]) {
      expect(rateLimitIpKey(value), String(value)).toBe("unknown");
    }
  });
});
