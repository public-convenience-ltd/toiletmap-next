#!/usr/bin/env tsx
/**
 * Compares the new dataset export (R2, served at /dataset/latest/) with the
 * legacy one (Vercel Blob, linked from the legacy /dataset page).
 *
 *   pnpm --filter toiletmap-server dataset:compare \
 *     --legacy-json <file or https URL> --new-json <file or https URL> \
 *     --legacy-csv <file or https URL> --new-csv <file or https URL>
 *
 * Give the JSON pair, the CSV pair, or both. A relative file path is read from
 * the directory you ran pnpm in. For each pair it prints differences in
 * format, columns, row count, ids and values. It allows only the differences
 * in "Intended differences" below.
 *
 * Exit code: 0 when every pair matches, 1 when one differs, 2 for bad
 * arguments or an input it cannot read. It only reads: it writes no files.
 */
import { realpathSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { neutraliseFormula } from "../src/services/export/format";

export type ExportFormat = "json" | "csv";

// ---------------------------------------------------------------------------
// Intended differences. The only place that excuses a difference.
// ---------------------------------------------------------------------------

/** A cell the new export changes on purpose. Counted and printed, never a failure. */
const INTENDED_CELL_DIFFERENCES: ReadonlyArray<{
  name: string;
  formats: readonly ExportFormat[];
  allows: (column: string, legacy: string, next: string) => boolean;
}> = [
  {
    // The new CSV puts `'` before text a spreadsheet would run as a formula
    // (CSV injection). The JSON keeps the text as it is. `longitude` and
    // `latitude` are numbers and are never neutralised. See format.ts.
    name: "CSV formula neutralising",
    formats: ["csv"],
    allows: (column, legacy, next) =>
      column !== "longitude" && column !== "latitude" && neutraliseFormula(legacy) === next,
  },
];

/**
 * The two exports read the database at different times, so a toilet changed
 * in between differs. Two kinds of row count as changed between the runs:
 * - edited: the new `updated_at` is later. Its other values are not
 *   compared. An edit can only move it forward, so an earlier one is a
 *   value difference. Run the comparison after the new export (00:17 UTC).
 * - verified: only `verified_at` differs, and the new one is later (or the
 *   legacy one is empty). Verifying does not bump `updated_at` on either
 *   site. Its other values are still compared.
 * More changed rows than this (10, or 1% of the shared rows if more) is a
 * failure: that points at a bug, not at edits.
 */
const changedBetweenRunsLimit = (sharedRows: number) => Math.max(10, Math.ceil(sharedRows * 0.01));

/** Columns that must never be published. Their values are never printed. */
const PRIVATE_COLUMNS = ["contributors", "removal_reason"];

// ---------------------------------------------------------------------------
// Parsing
// ---------------------------------------------------------------------------

/** One file, parsed. Every value is text: the CSV cell, or the JSON value as `JSON.stringify` writes it. */
type Dataset = {
  columns: string[];
  rows: Record<string, string>[];
  /** Facts about the encoding, compared between the two files. */
  format: Record<string, string>;
  /** Problems that make the file wrong whatever the other file holds. */
  problems: string[];
};

const BOM = "﻿";

const yesNo = (value: boolean) => (value ? "yes" : "no");

const orderedById = (rows: Record<string, string>[]) =>
  rows.every((row, index) => index === 0 || rows[index - 1].id < row.id);

/**
 * One CSV record: its cells, whether each was quoted, and the line break
 * that ended it (none for a last record without one).
 */
type CsvRecord = { cells: string[]; quoted: boolean[]; end?: "\n" | "\r\n" };

/**
 * RFC 4180 records. Quoted cells may hold commas, `""` and line breaks.
 * Records end at `\n` or `\r\n` outside quotes. A final line break adds no
 * record. Unbalanced quotes throw.
 */
export const parseCsvRecords = (text: string): CsvRecord[] => {
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let quoted: boolean[] = [];
  let cell = "";
  let cellQuoted = false;
  let inQuotes = false;
  let atRecordStart = true;
  const endCell = () => {
    cells.push(cell);
    quoted.push(cellQuoted);
    cell = "";
    cellQuoted = false;
  };
  const endRecord = (end?: CsvRecord["end"]) => {
    endCell();
    records.push(end ? { cells, quoted, end } : { cells, quoted });
    cells = [];
    quoted = [];
    atRecordStart = true;
  };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char !== '"') cell += char;
      else if (text[i + 1] === '"') {
        cell += '"';
        i++;
      } else inQuotes = false;
      continue;
    }
    atRecordStart = false;
    if (char === '"' && cell === "" && !cellQuoted) {
      inQuotes = true;
      cellQuoted = true;
    } else if (char === ",") endCell();
    else if (char === "\n") endRecord("\n");
    else if (char === "\r" && text[i + 1] === "\n") {
      endRecord("\r\n");
      i++;
    } else cell += char;
  }
  if (inQuotes) throw new Error("a quoted cell is never closed");
  if (!atRecordStart) endRecord();
  return records;
};

const describeQuoting = (flags: boolean[]) =>
  flags.every(Boolean) ? "all" : flags.some(Boolean) ? "some" : "none";

/** The line breaks between records (not those inside quoted cells). */
const describeLineBreaks = (records: CsvRecord[]) => {
  const ends = new Set(records.map((record) => record.end).filter(Boolean));
  const shown = [...ends].map((end) => (end === "\n" ? "\\n" : "\\r\\n"));
  return shown.length ? shown.join(" and ") : "none";
};

const parseCsvDataset = (raw: string): Dataset => {
  const text = raw.startsWith(BOM) ? raw.slice(BOM.length) : raw;
  const format: Record<string, string> = { "byte order mark": yesNo(raw.startsWith(BOM)) };
  let records: CsvRecord[];
  try {
    records = parseCsvRecords(text);
  } catch (error) {
    return { columns: [], rows: [], format, problems: [`not valid CSV: ${String(error)}`] };
  }
  format["line breaks"] = describeLineBreaks(records);
  format["trailing line break"] = yesNo(Boolean(records.at(-1)?.end));
  const [header, ...data] = records;
  if (!header) return { columns: [], rows: [], format, problems: ["the file is empty"] };
  const columns = header.cells;
  const problems: string[] = [];
  const rows: Record<string, string>[] = [];
  let badLength = 0;
  for (const record of data) {
    if (record.cells.length !== columns.length) {
      badLength++;
      continue;
    }
    rows.push(Object.fromEntries(columns.map((column, i) => [column, record.cells[i]])));
  }
  if (badLength) problems.push(`${badLength} row(s) do not have ${columns.length} cells`);
  format["header cells quoted"] = describeQuoting(header.quoted);
  format["data cells quoted"] = describeQuoting(data.flatMap((record) => record.quoted));
  format["ordered by id"] = yesNo(orderedById(rows));
  return { columns, rows, format, problems };
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseJsonDataset = (raw: string): Dataset => {
  const text = raw.startsWith(BOM) ? raw.slice(BOM.length) : raw;
  const format: Record<string, string> = { "byte order mark": yesNo(raw.startsWith(BOM)) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { columns: [], rows: [], format, problems: [`not valid JSON: ${String(error)}`] };
  }
  if (!Array.isArray(parsed) || !parsed.every(isPlainObject)) {
    return { columns: [], rows: [], format, problems: ["not an array of objects"] };
  }
  // Legacy wrote `JSON.stringify(toilets)`: no whitespace, no trailing line break.
  format["exactly JSON.stringify output"] = yesNo(JSON.stringify(parsed) === text);
  const columns = parsed.length ? Object.keys(parsed[0]) : [];
  const expectedKeys = columns.join(",");
  const problems: string[] = [];
  let otherKeys = 0;
  const rows = parsed.map((object) => {
    if (Object.keys(object).join(",") !== expectedKeys) otherKeys++;
    return Object.fromEntries(
      Object.entries(object).map(([key, value]) => [key, JSON.stringify(value)]),
    );
  });
  if (otherKeys) {
    problems.push(
      `${otherKeys} object(s) have other keys, or keys in another order, than the first`,
    );
  }
  // Compare ids as text, like the CSV.
  for (const row of rows) if (row.id !== undefined) row.id = String(JSON.parse(row.id));
  format["ordered by id"] = yesNo(orderedById(rows));
  return { columns, rows, format, problems };
};

/** A date column as milliseconds, or null when missing, empty or not a date. */
const instantMs = (
  row: Record<string, string>,
  column: "updated_at" | "verified_at",
  format: ExportFormat,
): number | null => {
  const cell = row[column];
  if (!cell) return null;
  const text = format === "json" ? (JSON.parse(cell) as unknown) : cell;
  if (typeof text !== "string" || !text) return null;
  const ms = Date.parse(text);
  return Number.isNaN(ms) ? null : ms;
};

// ---------------------------------------------------------------------------
// Comparing
// ---------------------------------------------------------------------------

const LIST_LIMIT = 20;
const EXAMPLE_LIMIT = 3;

/** A cell for printing. JSON cells are already JSON text; CSV cells are quoted here. */
const shorten = (text: string, format: ExportFormat, max = 80) => {
  const shown = format === "json" ? text : JSON.stringify(text);
  return shown.length > max ? `${shown.slice(0, max - 1)}…` : shown;
};

const listIds = (ids: string[], describe: (id: string) => string = (id) => id) => {
  const shown = ids.slice(0, LIST_LIMIT).map((id) => `    ${describe(id)}`);
  if (ids.length > LIST_LIMIT) shown.push(`    … and ${ids.length - LIST_LIMIT} more`);
  return shown;
};

export type Comparison = { equivalent: boolean; lines: string[] };

/** Compares one format's legacy and new files. Pure: no input or output. */
export const compareExports = (
  exportFormat: ExportFormat,
  legacyText: string,
  newText: string,
): Comparison => {
  const parse = exportFormat === "json" ? parseJsonDataset : parseCsvDataset;
  const legacy = parse(legacyText);
  const next = parse(newText);
  const lines: string[] = [];
  let equivalent = true;
  const fail = (line: string) => {
    equivalent = false;
    lines.push(`FAIL ${line}`);
  };

  for (const [side, data] of [
    ["legacy", legacy],
    ["new", next],
  ] as const) {
    for (const problem of data.problems) fail(`${side}: ${problem}`);
    const leaked = data.columns.filter((column) => PRIVATE_COLUMNS.includes(column));
    if (leaked.length) fail(`${side}: has private column(s) ${leaked.join(", ")}`);
    if (data.columns.length && !data.columns.includes("id")) fail(`${side}: no id column`);
  }

  // Format.
  const facts = [...new Set([...Object.keys(legacy.format), ...Object.keys(next.format)])];
  const formatDiffs = facts.filter((fact) => legacy.format[fact] !== next.format[fact]);
  for (const fact of formatDiffs) {
    fail(`format: ${fact}: legacy ${legacy.format[fact] ?? "-"}, new ${next.format[fact] ?? "-"}`);
  }
  if (!formatDiffs.length) {
    lines.push(`ok   format: ${facts.map((fact) => `${fact} ${legacy.format[fact]}`).join("; ")}`);
  }

  // Columns.
  const onlyLegacyColumns = legacy.columns.filter((column) => !next.columns.includes(column));
  const onlyNewColumns = next.columns.filter((column) => !legacy.columns.includes(column));
  const sharedColumns = legacy.columns.filter((column) => next.columns.includes(column));
  const newOrder = next.columns.filter((column) => legacy.columns.includes(column));
  if (onlyLegacyColumns.length) fail(`columns only in legacy: ${onlyLegacyColumns.join(", ")}`);
  if (onlyNewColumns.length) fail(`columns only in new: ${onlyNewColumns.join(", ")}`);
  if (sharedColumns.join(",") !== newOrder.join(",")) {
    fail(
      `columns in a different order:\n    legacy ${sharedColumns.join(",")}\n    new    ${newOrder.join(",")}`,
    );
  }
  if (legacy.columns.join(",") === next.columns.join(",")) {
    lines.push(`ok   columns: the same ${legacy.columns.length}, in the same order`);
  }

  // Rows and ids.
  const indexById = (data: Dataset, side: string) => {
    const byId = new Map<string, Record<string, string>>();
    const duplicates: string[] = [];
    for (const row of data.rows) {
      if (byId.has(row.id)) duplicates.push(row.id);
      else byId.set(row.id, row);
    }
    if (duplicates.length) {
      fail(`${side}: ${duplicates.length} duplicate id(s):`);
      lines.push(...listIds(duplicates));
    }
    return byId;
  };
  const legacyById = indexById(legacy, "legacy");
  const newById = indexById(next, "new");
  const rowsLine = `rows: legacy ${legacy.rows.length}, new ${next.rows.length}`;
  if (legacy.rows.length === next.rows.length) lines.push(`ok   ${rowsLine}`);
  else fail(rowsLine);

  const withUpdatedAt = (byId: Map<string, Record<string, string>>) => (id: string) => {
    const ms = instantMs(byId.get(id) ?? {}, "updated_at", exportFormat);
    return ms === null ? id : `${id} (updated_at ${new Date(ms).toISOString()})`;
  };
  const onlyLegacyIds = [...legacyById.keys()].filter((id) => !newById.has(id));
  const onlyNewIds = [...newById.keys()].filter((id) => !legacyById.has(id));
  if (onlyLegacyIds.length) {
    fail(`ids only in legacy: ${onlyLegacyIds.length}`);
    lines.push(...listIds(onlyLegacyIds, withUpdatedAt(legacyById)));
  }
  if (onlyNewIds.length) {
    fail(`ids only in new: ${onlyNewIds.length}`);
    lines.push(...listIds(onlyNewIds, withUpdatedAt(newById)));
  }
  if (!onlyLegacyIds.length && !onlyNewIds.length) lines.push("ok   ids: the same");

  // Values of shared ids.
  const edited: string[] = [];
  const verified: string[] = [];
  const diffs = new Map<string, { count: number; examples: string[] }>();
  const intended = new Map<string, number>();
  const cellRules = INTENDED_CELL_DIFFERENCES.filter((rule) => rule.formats.includes(exportFormat));
  let sharedRows = 0;
  for (const [id, legacyRow] of legacyById) {
    const newRow = newById.get(id);
    if (!newRow) continue;
    sharedRows++;
    const legacyMs = instantMs(legacyRow, "updated_at", exportFormat);
    const newMs = instantMs(newRow, "updated_at", exportFormat);
    if (legacyMs !== null && newMs !== null && newMs > legacyMs) {
      edited.push(id);
      continue;
    }
    const legacyVerifiedMs = instantMs(legacyRow, "verified_at", exportFormat);
    const newVerifiedMs = instantMs(newRow, "verified_at", exportFormat);
    const verifiedLater =
      newVerifiedMs !== null && (legacyVerifiedMs === null || newVerifiedMs > legacyVerifiedMs);
    if (verifiedLater) verified.push(id);
    for (const column of sharedColumns) {
      if (PRIVATE_COLUMNS.includes(column)) continue;
      if (verifiedLater && column === "verified_at") continue;
      const a = legacyRow[column];
      const b = newRow[column];
      if (a === b) continue;
      const rule = cellRules.find((candidate) => candidate.allows(column, a, b));
      if (rule) {
        intended.set(rule.name, (intended.get(rule.name) ?? 0) + 1);
        continue;
      }
      const diff = diffs.get(column) ?? { count: 0, examples: [] };
      diff.count++;
      if (diff.examples.length < EXAMPLE_LIMIT) {
        diff.examples.push(
          `    ${id}: legacy ${shorten(a, exportFormat)}, new ${shorten(b, exportFormat)}`,
        );
      }
      diffs.set(column, diff);
    }
  }
  for (const [column, diff] of diffs) {
    fail(`values differ in ${column}: ${diff.count} of ${sharedRows - edited.length} row(s)`);
    lines.push(...diff.examples);
  }
  if (!diffs.size)
    lines.push(`ok   values: the same in ${sharedRows - edited.length} shared row(s)`);
  for (const [name, count] of intended)
    lines.push(`note intended difference, ${name}: ${count} cell(s)`);
  if (edited.length) {
    lines.push(
      `note rows edited between the two runs (new updated_at is later; values not compared): ${edited.length}`,
    );
    lines.push(...listIds(edited));
  }
  if (verified.length) {
    lines.push(
      `note rows verified between the two runs (new verified_at is later): ${verified.length}`,
    );
    lines.push(...listIds(verified));
  }
  const changed = edited.length + verified.length;
  const limit = changedBetweenRunsLimit(sharedRows);
  if (changed > limit) {
    fail(`rows changed between the two runs: ${changed}, more than the ${limit} allowed`);
  }

  lines.push(equivalent ? "Equivalent." : "Different.");
  return { equivalent, lines };
};

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

const USAGE = `Usage: pnpm --filter toiletmap-server dataset:compare \\
  --legacy-json <file|https URL> --new-json <file|https URL> \\
  --legacy-csv <file|https URL> --new-csv <file|https URL>
Give the JSON pair, the CSV pair, or both. Exit 0: equivalent; 1: different; 2: bad input.`;

/** A local file or an https URL, as UTF-8 text (a byte order mark is kept). */
export const loadSource = async (source: string): Promise<string> => {
  const decode = (bytes: ArrayBuffer | Uint8Array) =>
    new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    if (!source.startsWith("https://")) throw new Error(`only https URLs are allowed: ${source}`);
    const response = await fetch(source);
    if (!response.ok) throw new Error(`${source}: HTTP ${response.status}`);
    return decode(await response.arrayBuffer());
  }
  // pnpm runs the script in apps/toiletmap-server and sets INIT_CWD to where
  // it was run, so a relative path means what the caller expects.
  return decode(await readFile(resolve(process.env.INIT_CWD ?? process.cwd(), source)));
};

/** Runs the comparison. Returns the exit code. */
export const main = async (
  args: string[],
  load: (source: string) => Promise<string> = loadSource,
  print: (line: string) => void = console.log,
): Promise<number> => {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args,
      options: {
        "legacy-json": { type: "string" },
        "new-json": { type: "string" },
        "legacy-csv": { type: "string" },
        "new-csv": { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    print(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
    return 2;
  }
  if (values.help) {
    print(USAGE);
    return 0;
  }
  const pairs: { format: ExportFormat; legacy: string; next: string }[] = [];
  for (const format of ["json", "csv"] as const) {
    const legacy = values[`legacy-${format}`];
    const next = values[`new-${format}`];
    if (typeof legacy === "string" && typeof next === "string") {
      pairs.push({ format, legacy, next });
    } else if (legacy || next) {
      print(`Give both --legacy-${format} and --new-${format}.\n${USAGE}`);
      return 2;
    }
  }
  if (!pairs.length) {
    print(USAGE);
    return 2;
  }

  let allEquivalent = true;
  // One format at a time, so only two files are in memory at once.
  for (const { format, legacy, next } of pairs) {
    let texts: [string, string];
    try {
      texts = [await load(legacy), await load(next)];
    } catch (error) {
      print(
        `Cannot read ${format.toUpperCase()}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 2;
    }
    print(`== ${format.toUpperCase()}\n   legacy ${legacy}\n   new    ${next}`);
    const result = compareExports(format, ...texts);
    for (const line of result.lines) print(line);
    print("");
    allEquivalent &&= result.equivalent;
  }
  return allEquivalent ? 0 : 1;
};

// Compare real paths: argv[1] may go through a symlink, import.meta.url does not.
if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 2;
    },
  );
}
