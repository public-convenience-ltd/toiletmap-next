import { useEffect, useState } from "preact/hooks";

const matches = (query: string) => {
  try {
    return typeof window !== "undefined" && !!window.matchMedia?.(query).matches;
  } catch {
    return false;
  }
};

/** Whether a media query matches; follows it as the window resizes. */
export function useMediaQuery(query: string): boolean {
  const [match, setMatch] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const list = window.matchMedia(query);
    const onChange = () => setMatch(list.matches);
    onChange();
    list.addEventListener?.("change", onChange);
    return () => list.removeEventListener?.("change", onChange);
  }, [query]);
  return match;
}
