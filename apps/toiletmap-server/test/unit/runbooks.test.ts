/**
 * The SQL runbooks in docs/runbooks/sql roll back unless `apply` is set.
 * Running them against a database is in test/integration/runbooks.spec.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const runbookSql = (name: string) =>
  readFileSync(new URL(`../../../../docs/runbooks/sql/${name}`, import.meta.url), "utf8");

describe("runbooks commit only when apply is true", () => {
  // psql's `\if :{?apply}` is true whenever apply is set, so `-v apply=0`
  // would COMMIT; the scripts default apply to 0 and test its value instead
  // (checked with psql 15: unset, 0, false, off and unreadable values roll
  // back; 1, true, yes and on commit). No psql here, so check the block.
  const GUARD = [
    "\\if :{?apply}",
    "\\else",
    "\\set apply 0",
    "\\endif",
    "\\if :apply",
    "COMMIT;",
    "\\else",
    "ROLLBACK;",
  ].join("\n");

  it.each(["revert-by-account.sql", "erase-contributor.sql"])("%s", (name) => {
    const sql = runbookSql(name);
    expect(sql).toContain(GUARD);
    expect(sql.match(/^COMMIT;$/gm)).toHaveLength(1);
    expect(sql).not.toMatch(/\\if :\{\?apply\}\nCOMMIT;/);
  });
});
