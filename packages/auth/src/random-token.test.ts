import { expect, it, vi } from "vitest";
import { randomToken } from "./random-token";

it("makes unpredictable hex tokens of the length asked for", () => {
  const a = randomToken(32);
  expect(a).toMatch(/^[0-9a-f]{64}$/);
  expect(randomToken(32)).not.toBe(a);
  expect(randomToken(16)).toMatch(/^[0-9a-f]{32}$/);
});

it("writes every byte as two digits, in order", () => {
  const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
    (array as unknown as Uint8Array).set([0, 1, 15, 16, 255]);
    return array;
  });
  expect(randomToken(5)).toBe("00010f10ff");
  random.mockRestore();
});
