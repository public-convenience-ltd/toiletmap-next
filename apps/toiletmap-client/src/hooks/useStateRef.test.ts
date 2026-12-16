import { act, renderHook } from "@testing-library/preact";
import { describe, expect, it } from "vitest";
import { useStateRef } from "./useStateRef";

describe("useStateRef", () => {
  it("starts from a value or an initialiser, in both the state and the ref", () => {
    const plain = renderHook(() => useStateRef(3));
    expect(plain.result.current[0]).toBe(3);
    expect(plain.result.current[2].current).toBe(3);
    const lazy = renderHook(() => useStateRef(() => "a"));
    expect(lazy.result.current[0]).toBe("a");
    expect(lazy.result.current[2].current).toBe("a");
  });

  it("updates the ref at once and the state on the next render", () => {
    const { result } = renderHook(() => useStateRef<number | null>(null));
    const [, set, ref] = result.current;
    let seen: number | null = null;
    act(() => {
      set(5);
      seen = ref.current; // a handler reading the ref straight after setting it
    });
    expect(seen).toBe(5);
    expect(result.current[0]).toBe(5);
    expect(result.current[2]).toBe(ref); // the same ref object on every render
  });
});
