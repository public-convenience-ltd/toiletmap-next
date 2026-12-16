/**
 * Reading the `issues` of a 400 from the API: Zod's `error.format()` tree
 * ({ _errors: string[], field: {...} }) or a flat issue array ({ path, message }[]).
 */

/**
 * Calls `visit` with each message in an `issues` payload and its path: the tree's keys, or an
 * array issue's `path` as sent ([] when it has none). Anything else is ignored.
 */
function forEachIssue(
  issues: unknown,
  visit: (path: readonly unknown[], message: string) => void,
): void {
  const walk = (node: unknown, path: string[]) => {
    if (!node || typeof node !== "object") return;
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "_errors") {
        if (Array.isArray(value)) {
          for (const msg of value) if (typeof msg === "string") visit(path, msg);
        }
      } else {
        walk(value, [...path, key]);
      }
    }
  };

  if (Array.isArray(issues)) {
    for (const issue of issues) {
      if (!issue || typeof issue !== "object") continue;
      const { path, message } = issue as { path?: unknown; message?: unknown };
      if (typeof message !== "string") continue;
      visit(Array.isArray(path) ? path : [], message);
    }
  } else {
    walk(issues, []);
  }
}

/** Flatten a validation `issues` payload from the API into readable lines ("name: Too long"). */
export function describeIssues(issues: unknown, limit = 5): string[] {
  const lines: string[] = [];
  forEachIssue(issues, (path, message) => {
    lines.push(path.length ? `${path.join(".")}: ${message}` : message);
  });
  return lines.slice(0, limit);
}

export interface MappedIssues<F extends string> {
  /** The first message for each recognised form field. */
  fields: Partial<Record<F, string>>;
  /** Readable lines for issues that don't belong to a known field. */
  other: string[];
}

/**
 * Map a validation `issues` payload onto form fields, using the first path segment as the
 * field name (the API's payload keys are the form's field names, e.g. `openingTimes.2` →
 * `openingTimes`). Issues for unknown keys, or with no path, are returned in `other`.
 */
export function fieldErrorsFromIssues<F extends string>(
  issues: unknown,
  knownFields: readonly F[],
): MappedIssues<F> {
  const known = new Set<string>(knownFields);
  const fields: Partial<Record<F, string>> = {};
  const other: string[] = [];

  forEachIssue(issues, (rawPath, message) => {
    const path = rawPath.map(String);
    const [head] = path;
    if (head !== undefined && known.has(head)) {
      if (!fields[head as F]) fields[head as F] = message;
    } else {
      other.push(path.length ? `${path.join(".")}: ${message}` : message);
    }
  });

  return { fields, other };
}
