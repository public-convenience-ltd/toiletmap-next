/**
 * The `PrismaPg` options `createPrismaClient` (src/prisma.ts) uses: a short idle timeout in
 * Node tests only, and production's options exactly as before.
 */
import { describe, expect, it } from "vitest";
import { adapterOptions, TEST_IDLE_TIMEOUT_MS } from "../../src/prisma";

describe("adapterOptions", () => {
  it("gives production only the connection string", () => {
    expect(adapterOptions("postgres://db", false)).toStrictEqual({
      connectionString: "postgres://db",
    });
  });

  it("closes idle connections quickly in tests, never with 0 (which means never close)", () => {
    expect(adapterOptions("postgres://db", true)).toStrictEqual({
      connectionString: "postgres://db",
      idleTimeoutMillis: TEST_IDLE_TIMEOUT_MS,
    });
    expect(TEST_IDLE_TIMEOUT_MS).toBeGreaterThan(0);
    expect(TEST_IDLE_TIMEOUT_MS).toBeLessThan(10_000);
  });
});
