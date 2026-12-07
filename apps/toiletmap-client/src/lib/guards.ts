/** True for a plain object: not null, not an array. Safe in the browser and the worker. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
