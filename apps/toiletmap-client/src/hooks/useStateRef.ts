import { useRef, useState } from "preact/hooks";

/**
 * State with a ref that always holds its latest value, for handlers and async callbacks that
 * outlive a render. The setter writes the ref at once (so code later in the same handler reads
 * the new value) and then sets the state.
 */
export function useStateRef<T>(
  initial: T | (() => T),
): [value: T, set: (next: T) => void, ref: { current: T }] {
  const [value, setValue] = useState<T>(initial);
  const ref = useRef(value);
  ref.current = value;
  const set = (next: T) => {
    ref.current = next;
    setValue(next);
  };
  return [value, set, ref];
}
