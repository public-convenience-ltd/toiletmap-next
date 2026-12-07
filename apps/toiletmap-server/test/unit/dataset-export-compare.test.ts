import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  compareExports,
  loadSource,
  main,
  parseCsvRecords,
} from "../../scripts/compare-dataset-export";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/dataset-export/${name}`, import.meta.url), "utf8");

/** The live legacy files' first bytes (see test/fixtures/dataset-export/README.md). */
const legacyJson = fixture("legacy-sample.json");
const legacyCsv = fixture("legacy-sample.csv");

type Toilet = Record<string, unknown>;

/** The JSON fixture changed by `edit`, written as the export writes it. */
const editJson = (edit: (toilets: Toilet[]) => Toilet[]) =>
  JSON.stringify(edit(JSON.parse(legacyJson) as Toilet[]));

/** The CSV fixture changed by `edit` (header first), written as the export writes it. */
const editCsv = (edit: (records: string[][]) => string[][]) => {
  const [header, ...rows] = edit(parseCsvRecords(legacyCsv).map((record) => record.cells));
  const quote = (cell: string) => `"${cell.replace(/"/g, '""')}"`;
  return [header.join(","), ...rows.map((row) => row.map(quote).join(","))].join("\n");
};

const NAME = "St George's hall";
const SECOND_ID = "0008810c8a58ea5f7d41c04a";
const THIRD_ID = "000b4c533fc82eff2d5e212f";

const output = (result: { lines: string[] }) => result.lines.join("\n");

describe("compareExports", () => {
  it("the CSV round-trip helper rebuilds the fixture byte for byte", () => {
    expect(editCsv((records) => records)).toBe(legacyCsv);
    expect(editJson((toilets) => toilets)).toBe(legacyJson);
  });

  it.each([
    ["json", legacyJson],
    ["csv", legacyCsv],
  ] as const)("identical %s files are equivalent", (format, text) => {
    const result = compareExports(format, text, text);
    expect(result.equivalent).toBe(true);
    expect(output(result)).not.toContain("FAIL");
    expect(result.lines.at(-1)).toBe("Equivalent.");
  });

  it("reports a changed value with the column, count and example", () => {
    const changed = editJson((toilets) =>
      toilets.map((toilet) => (toilet.name === NAME ? { ...toilet, name: "Renamed" } : toilet)),
    );
    const result = compareExports("json", legacyJson, changed);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL values differ in name: 1 of 3 row(s)");
    expect(output(result)).toContain(`${SECOND_ID}: legacy "${NAME}", new "Renamed"`);
  });

  it("reports a changed CSV cell", () => {
    // Column 2 is `accessible`; the first toilet's is "false".
    const changed = editCsv((records) =>
      records.map((row, i) => (i === 1 ? row.map((cell, j) => (j === 2 ? "true" : cell)) : row)),
    );
    const result = compareExports("csv", legacyCsv, changed);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL values differ in accessible: 1 of 3 row(s)");
  });

  it("reports a missing row by id", () => {
    const missing = editJson((toilets) => toilets.filter((toilet) => toilet.id !== THIRD_ID));
    const result = compareExports("json", legacyJson, missing);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL rows: legacy 3, new 2");
    expect(output(result)).toContain("FAIL ids only in legacy: 1");
    expect(output(result)).toContain(`    ${THIRD_ID} (updated_at 2019-01-11T09:29:37.456Z)`);
  });

  it("reports a missing CSV row and an extra one", () => {
    const swapped = editCsv(([header, ...rows]) => [
      header,
      ...rows.slice(0, 2),
      rows[2].map((cell) => (cell === THIRD_ID ? "ffff00000000000000000000" : cell)),
    ]);
    const result = compareExports("csv", legacyCsv, swapped);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("ok   rows: legacy 3, new 3");
    expect(output(result)).toContain("FAIL ids only in legacy: 1");
    expect(output(result)).toContain("FAIL ids only in new: 1");
    expect(output(result)).toContain("    ffff00000000000000000000");
  });

  it("reports JSON keys in another order", () => {
    const reordered = editJson((toilets) =>
      toilets.map(({ id, created_at, ...rest }) => ({ created_at, id, ...rest })),
    );
    const result = compareExports("json", legacyJson, reordered);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL columns in a different order:");
    expect(output(result)).toContain("new    created_at,id,");
    expect(output(result)).not.toContain("values differ");
  });

  it("reports CSV columns in another order", () => {
    const swap = (row: string[]) => [row[1], row[0], ...row.slice(2)];
    const reordered = editCsv((records) => records.map(swap));
    const result = compareExports("csv", legacyCsv, reordered);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL columns in a different order:");
    expect(output(result)).not.toContain("ok   columns");
  });

  it("reports a missing column and a private one, without its values", () => {
    const changed = editJson((toilets) =>
      toilets.map(({ notes: _notes, ...rest }) => ({ ...rest, contributors: ["secret-handle"] })),
    );
    const result = compareExports("json", legacyJson, changed);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL columns only in legacy: notes");
    expect(output(result)).toContain("FAIL columns only in new: contributors");
    expect(output(result)).toContain("FAIL new: has private column(s) contributors");
    expect(output(result)).not.toContain("secret-handle");
  });

  it("reports format differences", () => {
    const pretty = JSON.stringify(JSON.parse(legacyJson), null, 2);
    const json = compareExports("json", legacyJson, pretty);
    expect(json.equivalent).toBe(false);
    expect(output(json)).toContain(
      "FAIL format: exactly JSON.stringify output: legacy yes, new no",
    );
    expect(output(json)).toContain("ok   values: the same in 3 shared row(s)");

    const crlf = compareExports("csv", legacyCsv, `${legacyCsv.replace(/\n(?=")/g, "\r\n")}\r\n`);
    expect(crlf.equivalent).toBe(false);
    expect(output(crlf)).toContain("FAIL format: line breaks: legacy \\n, new \\r\\n");
    expect(output(crlf)).toContain("FAIL format: trailing line break: legacy no, new yes");
  });

  it("reads line breaks between records only, not inside quoted cells", () => {
    // A note typed into a form often holds \r\n.
    const notes = parseCsvRecords(legacyCsv)[0].cells.indexOf("notes");
    const withCrlfNotes = editCsv((records) =>
      records.map((row, i) =>
        i === 1 ? row.map((cell, j) => (j === notes ? "a\r\nb" : cell)) : row,
      ),
    );
    const same = compareExports("csv", withCrlfNotes, withCrlfNotes);
    expect(output(same)).toContain("line breaks \\n;");
    expect(same.equivalent).toBe(true);

    // Only the breaks between records change: the one in the note is followed by `b`.
    const crlf = compareExports("csv", withCrlfNotes, withCrlfNotes.replace(/\n(?=")/g, "\r\n"));
    expect(crlf.equivalent).toBe(false);
    expect(output(crlf)).toContain("FAIL format: line breaks: legacy \\n, new \\r\\n");
  });

  it("reports duplicate ids", () => {
    const duplicated = editJson((toilets) => [...toilets, toilets[2]]);
    const result = compareExports("json", legacyJson, duplicated);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL new: 1 duplicate id(s):");
  });

  it("reports a file that does not parse", () => {
    const result = compareExports("csv", legacyCsv, `${legacyCsv}\n"unclosed`);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL new: not valid CSV");
  });

  it("allows CSV formula neutralising, and counts it", () => {
    const formula = '=HYPERLINK("https://example.com")';
    const legacy = editCsv((records) =>
      records.map((row) => row.map((cell) => (cell === NAME ? formula : cell))),
    );
    const neutralised = editCsv((records) =>
      records.map((row) => row.map((cell) => (cell === NAME ? `'${formula}` : cell))),
    );
    const result = compareExports("csv", legacy, neutralised);
    expect(result.equivalent).toBe(true);
    expect(output(result)).toContain(
      "note intended difference, CSV formula neutralising: 1 cell(s)",
    );

    // The JSON keeps the text as it is.
    const json = compareExports(
      "json",
      editJson((toilets) => toilets.map((t) => (t.name === NAME ? { ...t, name: formula } : t))),
      editJson((toilets) =>
        toilets.map((t) => (t.name === NAME ? { ...t, name: `'${formula}` } : t)),
      ),
    );
    expect(json.equivalent).toBe(false);
  });

  it("does not excuse a neutralised longitude or latitude", () => {
    const [header] = parseCsvRecords(legacyCsv);
    const longitude = header.cells.indexOf("longitude");
    const neutralised = editCsv((records) =>
      records.map((row, i) =>
        i === 1 ? row.map((cell, j) => (j === longitude ? `'-${cell}` : cell)) : row,
      ),
    );
    const legacy = editCsv((records) =>
      records.map((row, i) =>
        i === 1 ? row.map((cell, j) => (j === longitude ? `-${cell}` : cell)) : row,
      ),
    );
    const result = compareExports("csv", legacy, neutralised);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL values differ in longitude: 1 of 3 row(s)");
    expect(output(result)).not.toContain("formula neutralising");
  });

  it("allows a row edited between the runs, and lists it", () => {
    const edited = editJson((toilets) =>
      toilets.map((toilet) =>
        toilet.id === SECOND_ID
          ? { ...toilet, name: "Renamed", updated_at: "2026-12-07T00:05:00.000Z" }
          : toilet,
      ),
    );
    const result = compareExports("json", legacyJson, edited);
    expect(result.equivalent).toBe(true);
    expect(output(result)).toContain("note rows edited between the two runs");
    expect(output(result)).toContain(`    ${SECOND_ID}`);
    expect(output(result)).toContain("ok   values: the same in 2 shared row(s)");
  });

  it("fails when the new updated_at is earlier, since an edit only moves it forward", () => {
    const earlier = editJson((toilets) =>
      toilets.map((toilet) =>
        toilet.id === SECOND_ID
          ? { ...toilet, name: "Renamed", updated_at: "2010-01-01T00:00:00.000Z" }
          : toilet,
      ),
    );
    const result = compareExports("json", legacyJson, earlier);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL values differ in updated_at: 1 of 3 row(s)");
    expect(output(result)).toContain("FAIL values differ in name: 1 of 3 row(s)");
    expect(output(result)).not.toContain("note rows edited between the two runs");
  });

  it("fails when too many rows look edited", () => {
    const base = JSON.parse(legacyJson) as Toilet[];
    const many = Array.from({ length: 20 }, (_, i) => ({
      ...base[0],
      id: i.toString(16).padStart(24, "0"),
    }));
    const shifted = many.map((toilet) => ({ ...toilet, updated_at: "2030-01-01T00:00:00.000Z" }));
    const result = compareExports("json", JSON.stringify(many), JSON.stringify(shifted));
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain(
      "FAIL rows changed between the two runs: 20, more than the 10 allowed",
    );
  });

  it("allows a row verified between the runs, and still compares its other values", () => {
    // Verifying sets only verified_at, on both sites.
    const verify = (toilet: Toilet, at: string, extra: Toilet = {}) =>
      toilet.id === SECOND_ID ? { ...toilet, verified_at: at, ...extra } : toilet;
    const legacy = editJson((toilets) => toilets.map((t) => verify(t, "2026-12-01T10:00:00.000Z")));

    const later = editJson((toilets) => toilets.map((t) => verify(t, "2026-12-07T00:10:00.000Z")));
    const result = compareExports("json", legacy, later);
    expect(result.equivalent).toBe(true);
    expect(output(result)).toContain("note rows verified between the two runs");
    expect(output(result)).toContain(`    ${SECOND_ID}`);

    // First verification: legacy had none.
    const first = compareExports("json", legacyJson, later);
    expect(first.equivalent).toBe(true);

    // An earlier verified_at on the new side is not a verification.
    const earlier = editJson((toilets) =>
      toilets.map((t) => verify(t, "2020-01-01T00:00:00.000Z")),
    );
    const backwards = compareExports("json", legacy, earlier);
    expect(backwards.equivalent).toBe(false);
    expect(output(backwards)).toContain(
      `${SECOND_ID}: legacy "2026-12-01T10:00:00.000Z", new "2020-01-01T00:00:00.000Z"`,
    );

    const renamed = editJson((toilets) =>
      toilets.map((t) => verify(t, "2026-12-07T00:10:00.000Z", { name: "Renamed" })),
    );
    const other = compareExports("json", legacy, renamed);
    expect(other.equivalent).toBe(false);
    expect(output(other)).toContain("FAIL values differ in name: 1 of 3 row(s)");
  });

  it("does not treat a differently written but equal updated_at as an edit", () => {
    const rewritten = editJson((toilets) =>
      toilets.map((toilet) =>
        toilet.id === SECOND_ID
          ? { ...toilet, updated_at: "2016-09-14T08:29:33.237+00:00" }
          : toilet,
      ),
    );
    const result = compareExports("json", legacyJson, rewritten);
    expect(result.equivalent).toBe(false);
    expect(output(result)).toContain("FAIL values differ in updated_at: 1 of 3 row(s)");
  });
});

describe("main", () => {
  afterEach(() => vi.unstubAllGlobals());

  const files: Record<string, string> = {
    "legacy.json": legacyJson,
    "legacy.csv": legacyCsv,
    "missing-row.json": editJson((toilets) => toilets.slice(0, 2)),
  };
  const load = (source: string) =>
    source in files
      ? Promise.resolve(files[source])
      : Promise.reject(new Error(`no such file: ${source}`));
  const run = async (args: string[]) => {
    const lines: string[] = [];
    const code = await main(args, load, (line) => lines.push(line));
    return { code, out: lines.join("\n") };
  };

  it("exits 0 when both pairs are equivalent", async () => {
    const { code, out } = await run([
      "--legacy-json=legacy.json",
      "--new-json=legacy.json",
      "--legacy-csv=legacy.csv",
      "--new-csv=legacy.csv",
    ]);
    expect(code).toBe(0);
    expect(out).toContain("== JSON");
    expect(out).toContain("== CSV");
  });

  it("exits 1 when a pair differs", async () => {
    const { code } = await run(["--legacy-json=legacy.json", "--new-json=missing-row.json"]);
    expect(code).toBe(1);
  });

  it("exits 2 for half a pair, no pair, an unknown option or an unreadable input", async () => {
    expect((await run(["--legacy-json=legacy.json"])).code).toBe(2);
    expect((await run([])).code).toBe(2);
    expect((await run(["--legacy=legacy.json"])).code).toBe(2);
    const unreadable = await run(["--legacy-csv=legacy.csv", "--new-csv=nope.csv"]);
    expect(unreadable.code).toBe(2);
    expect(unreadable.out).toContain("no such file: nope.csv");
  });

  it("loadSource refuses plain http without fetching", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(loadSource("http://example.com/toilets.json")).rejects.toThrow(
      "only https URLs are allowed",
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("loadSource reads a relative path from where pnpm was run (INIT_CWD)", async () => {
    vi.stubEnv("INIT_CWD", fileURLToPath(new URL("../fixtures/dataset-export/", import.meta.url)));
    try {
      await expect(loadSource("legacy-sample.json")).resolves.toBe(legacyJson);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("loadSource reads an https URL through fetch (stubbed)", async () => {
    const fetchSpy = vi.fn(async () => new Response(legacyJson));
    vi.stubGlobal("fetch", fetchSpy);
    await expect(loadSource("https://example.com/toilets.json")).resolves.toBe(legacyJson);
    expect(fetchSpy).toHaveBeenCalledWith("https://example.com/toilets.json");
  });
});
