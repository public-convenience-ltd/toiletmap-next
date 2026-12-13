/**
 * AGENTS.md: migrations are Supabase SQL files named `YYYYMMDDHHMMSS_description.sql`, with
 * rollback steps in a comment.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const migrationsDir = fileURLToPath(new URL("../../supabase/migrations/", import.meta.url));
const migrations = readdirSync(migrationsDir).sort();

/** Written before the rule. No other migration may go without a rollback comment. */
const WITHOUT_ROLLBACK = [
  "20240816164300_initial_database_setup.sql",
  "20240823182342_feedback_table.sql",
  "20251124205133_toilets_indexes.sql",
  "20260501000000_add_pending_change.sql",
];

/** A `--` comment line that names the rollback, e.g. `-- Rollback:`. */
const hasRollbackComment = (sql: string) => /^\s*--.*\brollback\b/im.test(sql);

describe("migrations", () => {
  it("are named YYYYMMDDHHMMSS_description.sql", () => {
    expect(migrations.length).toBeGreaterThan(0);
    for (const name of migrations) {
      expect(name, "YYYYMMDDHHMMSS_description.sql, lower case").toMatch(
        /^\d{14}_[a-z0-9]+(_[a-z0-9]+)*\.sql$/,
      );
    }
  });

  it("each have their own version", () => {
    const versions = migrations.map((name) => name.split("_")[0]);
    expect(new Set(versions).size, "two migrations share a timestamp").toBe(versions.length);
  });

  it("carry rollback steps in a comment", () => {
    for (const name of migrations) {
      if (WITHOUT_ROLLBACK.includes(name)) continue;
      const sql = readFileSync(`${migrationsDir}${name}`, "utf8");
      expect(hasRollbackComment(sql), `${name}: add a "-- Rollback:" comment`).toBe(true);
    }
  });

  it("list as exceptions only old ones that still have no rollback comment", () => {
    for (const name of WITHOUT_ROLLBACK) {
      expect(migrations, name).toContain(name);
      const sql = readFileSync(`${migrationsDir}${name}`, "utf8");
      expect(hasRollbackComment(sql), `${name} has one now: drop it from the list`).toBe(false);
    }
  });
});
