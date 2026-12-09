/**
 * Console capture for tests that check what the server logs (and that it never
 * logs personal data). The spies stay until `vi.restoreAllMocks()`.
 */
import { vi } from "vitest";

const METHODS = ["log", "info", "warn", "error", "debug"] as const;

type ConsoleMethod = (typeof METHODS)[number];

/** One console call: strings as they are, anything else as JSON, joined by spaces. */
const toText = (args: unknown[]) =>
  args.map((arg) => (typeof arg === "string" ? arg : JSON.stringify(arg))).join(" ");

/** Every console line written from now on, with the console method that wrote it. */
export const captureLogEntries = (): { level: ConsoleMethod; text: string }[] => {
  const entries: { level: ConsoleMethod; text: string }[] = [];
  for (const level of METHODS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      entries.push({ level, text: toText(args) });
    });
  }
  return entries;
};

/** Every console line written from now on, as text. */
export const captureLogs = (): string[] => {
  const lines: string[] = [];
  for (const level of METHODS) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(toText(args));
    });
  }
  return lines;
};
