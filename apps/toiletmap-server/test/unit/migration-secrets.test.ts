import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Migrations run on every environment and the repository is public, so a
 * password written in one is public and reaches production. The local
 * password for `toiletmap_web` lives in a seed file instead, and seed files
 * must never be pushed to a remote database.
 */

const supabaseDir = fileURLToPath(new URL("../../supabase/", import.meta.url));
const workflowsDir = fileURLToPath(new URL("../../../../.github/workflows/", import.meta.url));

describe("database passwords", () => {
  it("are never set in a migration", () => {
    for (const name of readdirSync(`${supabaseDir}migrations`)) {
      const sql = readFileSync(`${supabaseDir}migrations/${name}`, "utf8");
      expect(sql, name).not.toMatch(/\bPASSWORD\b\s+'/i);
    }
  });

  it("local development sets its own from a seed file", () => {
    const config = readFileSync(`${supabaseDir}config.toml`, "utf8");
    expect(config).toContain('sql_paths = ["./local-role.sql", "./seed.sql"]');
    expect(readFileSync(`${supabaseDir}local-role.sql`, "utf8")).toMatch(
      /ALTER ROLE toiletmap_web WITH PASSWORD/,
    );
  });

  it("no workflow pushes seed or role files to a remote database", () => {
    for (const name of readdirSync(workflowsDir)) {
      const workflow = readFileSync(`${workflowsDir}${name}`, "utf8");
      expect(workflow, name).not.toMatch(/--include-(seed|roles|all)/);
    }
  });
});
