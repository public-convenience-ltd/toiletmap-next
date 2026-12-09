import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Text-level guards for the deploy workflows. actionlint and zizmor
 * (the "Workflow Lint" CI job) check syntax and general hardening; these pin down the
 * project-specific rules that a later edit could quietly undo.
 */

const workflowsDir = fileURLToPath(new URL("../../../../.github/workflows/", import.meta.url));
const readWorkflow = (name: string) => readFileSync(`${workflowsDir}${name}`, "utf8");

/** The lines of one job under `jobs:` (2-space job keys), up to the next job. */
const jobBlock = (workflow: string, job: string): string => {
  const lines = workflow.split("\n");
  const start = lines.indexOf(`  ${job}:`);
  if (start === -1) throw new Error(`job ${job} not found`);
  const end = lines.findIndex((line, i) => i > start && /^ {2}[a-z0-9_-]+:\s*$/.test(line));
  return lines.slice(start, end === -1 ? undefined : end).join("\n");
};

/**
 * The job-level `if:` (4-space key) of a job block, with a folded `>-` scalar's
 * continuation lines; comments and step-level `if:`s are not part of it.
 */
const jobIf = (block: string): string => {
  const lines = block.split("\n");
  const start = lines.findIndex((line) => line.startsWith("    if:"));
  if (start === -1) return "";
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => !/^ {6,}\S/.test(line));
  return [lines[start], ...rest.slice(0, end === -1 ? undefined : end)]
    .map((line) => line.trim())
    .join(" ");
};

const MAIN_ONLY = "github.ref == 'refs/heads/main'";

describe("deploy-production.yml", () => {
  const workflow = readWorkflow("deploy-production.yml");

  it.each(["migrate", "deploy-server", "deploy-client"])(
    "%s runs only from main (workflow_dispatch from a branch deploys nothing)",
    (job) => {
      const block = jobBlock(workflow, job);
      expect(block).toMatch(/^ {4}environment: production$/m);
      expect(jobIf(block)).toContain(MAIN_ONLY);
    },
  );

  it("smoke is outside the production environment and checks the API through the client", () => {
    const smoke = jobBlock(workflow, "smoke");
    expect(smoke).not.toMatch(/^ {4}environment:/m);
    expect(smoke).toMatch(/^ {4}permissions: \{\}$/m);
    expect(smoke).not.toMatch(/\$\{\{\s*secrets\./);
    expect(smoke).toContain("/api/loos/proximity?lat=51.5072&lng=-0.1276");
    expect(smoke).toContain(
      "{loosByProximity(from:{lat:51.5072,lng:-0.1276,maxDistance:500}){id name}}",
    );
    expect(smoke).toContain('has("errors") | not');
  });

  it("does not require SITE_PROXY_SECRET: it is optional, and deploys work before it is set", () => {
    expect(workflow).not.toContain("SITE_PROXY_SECRET");
  });
});

describe("deploy-preview.yml", () => {
  const workflow = readWorkflow("deploy-preview.yml");

  it("never deploys dependency-update branches (their install shares a job with the token)", () => {
    const start = workflow.indexOf("branches-ignore:");
    const ignored = workflow.slice(start, workflow.indexOf("\n\n", start));
    expect(ignored).toContain('- "renovate/**"');
    expect(ignored).toContain('- "dependabot/**"');
  });

  it("never passes the Auth0 credentials as plain-text --var bindings", () => {
    expect(workflow).not.toMatch(/--var\s+"?AUTH0_CLIENT_(ID|SECRET)/);
    const client = jobBlock(workflow, "deploy-client");
    expect(client).toMatch(/\| pnpm exec wrangler secret put AUTH0_CLIENT_SECRET /);
    expect(client).toMatch(/\| pnpm exec wrangler secret put AUTH0_CLIENT_ID /);
  });

  it("gives the server preview the preview-only Auth0 Management credentials as secrets", () => {
    const server = jobBlock(workflow, "deploy-server");
    expect(server).toMatch(
      /AUTH0_MANAGEMENT_CLIENT_ID: \$\{\{ secrets\.PREVIEW_AUTH0_MANAGEMENT_CLIENT_ID \}\}/,
    );
    expect(server).toMatch(
      /AUTH0_MANAGEMENT_CLIENT_SECRET: \$\{\{ secrets\.PREVIEW_AUTH0_MANAGEMENT_CLIENT_SECRET \}\}/,
    );
    // Never production's Management app.
    expect(workflow).not.toMatch(/secrets\.AUTH0_MANAGEMENT_CLIENT_(ID|SECRET)\b/);
    expect(workflow).not.toMatch(/--var\s+"?AUTH0_MANAGEMENT/);
    expect(server).toMatch(/\| pnpm exec wrangler secret put AUTH0_MANAGEMENT_CLIENT_ID /);
    expect(server).toMatch(/\| pnpm exec wrangler secret put AUTH0_MANAGEMENT_CLIENT_SECRET /);
    // Without them the deploy still succeeds, with a warning, and removes any
    // that an earlier deploy set.
    expect(server).toMatch(/::warning::PREVIEW_AUTH0_MANAGEMENT_CLIENT_ID/);
    expect(server).toMatch(/wrangler secret delete AUTH0_MANAGEMENT_CLIENT_ID --env="" --name /);
    expect(server).toMatch(
      /wrangler secret delete AUTH0_MANAGEMENT_CLIENT_SECRET --env="" --name /,
    );
    // The client worker never needs them.
    expect(jobBlock(workflow, "deploy-client")).not.toContain("AUTH0_MANAGEMENT");
  });

  it("gives each branch's server and client the same derived SITE_PROXY_SECRET, as a masked secret", () => {
    expect(workflow).not.toMatch(/--var\s+"?SITE_PROXY_SECRET/);
    const derivations = ["deploy-server", "deploy-client"].map((job) => {
      const block = jobBlock(workflow, job);
      const worker = job === "deploy-server" ? "toiletmap-server" : "toiletmap-client";
      const lines = block.split("\n").map((line) => line.trim());
      const derive = lines.findIndex((line) => line.startsWith("SITE_PROXY_SECRET=$("));
      const mask = lines.indexOf(['echo "::add-mask::$', '{SITE_PROXY_SECRET}"'].join(""));
      const put = lines.findIndex((line) =>
        line.startsWith("printf '%s' \"$SITE_PROXY_SECRET\" | pnpm exec wrangler secret put"),
      );
      expect(derive, job).toBeGreaterThan(-1);
      // Masked before anything could print it, then set from stdin.
      expect(mask, job).toBe(derive + 1);
      expect(put, job).toBe(mask + 1);
      expect(lines[put], job).toContain(`SITE_PROXY_SECRET --env="" --name "$\{BRANCH}-${worker}"`);
      // Only from a secret the job already has; without it the preview stays open.
      expect(block, job).toContain('if [ -n "$AUTH0_CLIENT_SECRET" ]; then');
      expect(block, job).toMatch(
        new RegExp(
          `wrangler secret delete SITE_PROXY_SECRET --env="" --name "\\$\\{BRANCH\\}-${worker}" \\|\\| true`,
        ),
      );
      // Never printed.
      expect(block, job).not.toMatch(/echo "?\$\{?SITE_PROXY_SECRET/);
      return lines[derive];
    });
    expect(derivations[0]).toBe(derivations[1]);
    // The key stays out of the command line: node reads it from the step's env.
    expect(derivations[0]).toContain("process.env.AUTH0_CLIENT_SECRET");
    expect(derivations[0]).not.toContain("$AUTH0_CLIENT_SECRET");
  });

  it("runs on push only, so forks never get the preview secrets", () => {
    const triggers = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\npermissions:"));
    expect(triggers).toMatch(/^ {2}push:/m);
    expect(triggers).not.toMatch(/pull_request/);
  });

  it("keeps secrets out of job-level env", () => {
    for (const job of ["deploy-server", "deploy-client"]) {
      const block = jobBlock(workflow, job);
      expect(block, job).not.toMatch(/^ {4}env:/m);
    }
  });

  it("grants pull-requests: write only to the comment job", () => {
    expect(workflow).toMatch(/^permissions: \{\}$/m);
    const writes = workflow.match(/pull-requests: write/g) ?? [];
    expect(writes).toHaveLength(1);
    expect(jobBlock(workflow, "comment-preview-urls")).toContain("pull-requests: write");
  });

  it("serialises runs per branch in the group teardown-preview.yml uses", () => {
    expect(workflow).toMatch(/group: preview-\$\{\{ github\.ref_name \}\}/);
    expect(readWorkflow("teardown-preview.yml")).toMatch(
      /group: preview-\$\{\{ github\.event\.pull_request\.head\.ref \|\| github\.event\.ref \}\}/,
    );
  });
});

describe("teardown-preview.yml", () => {
  const workflow = readWorkflow("teardown-preview.yml");
  const triggers = workflow.slice(workflow.indexOf("\non:"), workflow.indexOf("\npermissions:"));

  it("runs on every closed pull request, whatever its base, and on branch delete", () => {
    expect(triggers).toMatch(/pull_request:\n\s+types: \[closed\]/);
    expect(triggers).not.toMatch(/branches:/);
    expect(triggers).toMatch(/^ {2}delete:/m);
  });

  it("passes the branch name through env, not into the script", () => {
    const run = workflow.slice(workflow.indexOf("run: |"));
    expect(run).not.toMatch(/\$\{\{/);
  });

  it("fails on errors other than a worker that is already gone", () => {
    expect(workflow).not.toMatch(/\|\| echo/);
    expect(workflow).toContain('exit "$failed"');
  });

  it("counts only wrangler's worker-missing errors as already gone", () => {
    const pattern = workflow.match(/elif printf .*\| grep -Eq '([^']+)'; then/)?.[1];
    expect(pattern).toBeDefined();
    const alreadyGone = new RegExp(pattern ?? "");
    expect(pattern).not.toMatch(/not found|404/i);
    expect(alreadyGone.test("This Worker does not exist on your account. [code: 10007]")).toBe(
      true,
    );
    expect(alreadyGone.test("workers.api.error.service_not_found [code: 10090]")).toBe(true);
    for (const unrelated of [
      "npm error 404 Not Found - GET https://registry.npmjs.org/wrangler",
      "sh: npx: command not found",
      "Authentication error [code: 10000]",
    ]) {
      expect(alreadyGone.test(unrelated), unrelated).toBe(false);
    }
  });

  it("reports a delete only when wrangler says it deleted the worker", () => {
    expect(workflow).toMatch(/&& printf '%s\\n' "\$out" \| grep -q 'Successfully deleted'; then/);
  });

  it("runs the default branch's locked wrangler, never one fetched at run time", () => {
    expect(workflow).not.toMatch(/\bnpx\b/);
    expect(workflow).toMatch(/ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    expect(workflow).toContain("pnpm install --frozen-lockfile --ignore-scripts");
    expect(workflow).toContain('pnpm exec wrangler delete --name "$worker"');
  });
});

describe("all workflows", () => {
  const files = readdirSync(workflowsDir).filter((file) => /\.ya?ml$/.test(file));

  it.each(files)("%s uses no Supabase account token (db push --db-url needs none)", (file) => {
    const workflow = readWorkflow(file);
    expect(workflow).not.toContain("secrets.SUPABASE_ACCESS_TOKEN");
    expect(workflow).not.toMatch(/^\s*supabase link\b/m);
  });

  it.each(files)("%s pins every action to a full commit SHA with a version comment", (file) => {
    const uses = readWorkflow(file).match(/^\s*(?:- )?uses: .+$/gm) ?? [];
    for (const line of uses) {
      expect(line.trim()).toMatch(/uses: [\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
    }
  });

  it.each(files)("%s never persists checkout credentials", (file) => {
    const workflow = readWorkflow(file);
    const checkouts = workflow.match(/uses: actions\/checkout@/g) ?? [];
    const disabled = workflow.match(/persist-credentials: false/g) ?? [];
    expect(disabled.length).toBeGreaterThanOrEqual(checkouts.length);
  });
});
