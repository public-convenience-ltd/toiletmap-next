import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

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

/** The text from `start` up to (not including) `end`; throws if either marker is missing. */
const between = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start);
  if (from === -1) throw new Error(`marker ${JSON.stringify(start)} not found`);
  const to = text.indexOf(end, from + start.length);
  if (to === -1) throw new Error(`marker ${JSON.stringify(end)} not found after ${start}`);
  return text.slice(from, to);
};

/**
 * Every `run:` script in a workflow, single-line or block scalar (`|`, `>`), dedented, with
 * the name of its step ("" for a step without one). `defaults: run:` mappings are skipped.
 */
const runScripts = (workflow: string): { step: string; script: string }[] => {
  const lines = workflow.split("\n");
  const scripts: { step: string; script: string }[] = [];
  let step = "";
  lines.forEach((line, i) => {
    if (/^\s*- /.test(line)) step = "";
    const name = line.match(/^\s*(?:- )?name: (.+)$/);
    if (name) step = name[1].trim();
    const run = line.match(/^(\s*)(- )?run:(.*)$/);
    if (!run) return;
    const value = run[3].trim();
    if (value === "") return;
    if (!/^[|>]/.test(value)) {
      scripts.push({ step, script: value });
      return;
    }
    const keyIndent = run[1].length + (run[2] ? 2 : 0);
    const body: string[] = [];
    for (const next of lines.slice(i + 1)) {
      if (next.trim() !== "" && next.search(/\S/) <= keyIndent) break;
      body.push(next);
    }
    while (body.length && body[body.length - 1].trim() === "") body.pop();
    const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.search(/\S/)));
    scripts.push({ step, script: body.map((l) => l.slice(indent)).join("\n") });
  });
  return scripts;
};

/** The `run:` script of the step with this name; throws unless there is exactly one. */
const stepScript = (workflow: string, step: string): string => {
  const found = runScripts(workflow).filter((run) => run.step === step);
  if (found.length !== 1) throw new Error(`${found.length} run: scripts in step ${step}`);
  return found[0].script;
};

/** Runs a workflow script with bash and the given environment (PATH and HOME kept). */
const runBash = (script: string, env: Record<string, string>) => {
  const result = spawnSync("bash", ["-c", script], {
    encoding: "utf8",
    // Only these variables: the step sees nothing of the test run's own environment. (The
    // cast: the server's ProcessEnv declares its worker vars as always set.)
    env: {
      PATH: process.env.PATH ?? "",
      HOME: process.env.HOME ?? "",
      ...env,
    } as unknown as NodeJS.ProcessEnv,
    timeout: 20_000,
  });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
};

const MAIN_ONLY = "github.ref == 'refs/heads/main'";

describe("runScripts", () => {
  it("finds single-line and block run: scripts, and skips defaults: run:", () => {
    const workflow = [
      "jobs:",
      "  a:",
      "    defaults:",
      "      run:",
      "        working-directory: x",
      "    steps:",
      "      - name: One",
      `        run: echo \${{ github.event.one }}`,
      "      - run: |",
      "          echo safe",
      `            echo \${{ inputs.two }}`,
      "",
      "      - uses: x/y@0000000000000000000000000000000000000000 # v1.0.0",
      "        name: Three",
      "        run: >-",
      "          echo three",
    ].join("\n");
    expect(runScripts(workflow)).toEqual([
      { step: "One", script: `echo \${{ github.event.one }}` },
      { step: "", script: `echo safe\n  echo \${{ inputs.two }}` },
      { step: "Three", script: "echo three" },
    ]);
  });
});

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

  it("smoke fails when a production page says noindex", () => {
    const script = stepScript(
      jobBlock(workflow, "smoke"),
      "Client pages can be indexed by search engines",
    );
    expect(script).toContain("for path in / /about;");
    expect(script).toContain('grep -qi noindex <<<"$page"');
  });

  it("smoke checks the map's data through the client, with a floor on its rows", () => {
    const script = stepScript(
      jobBlock(workflow, "smoke"),
      "Client pages, server health, map data, proximity API and legacy GraphQL",
    );
    expect(script).toMatch(/^check "\$\{client\}\/api\/loos\/dump" /m);
    expect(script).toContain("(.count == (.data | length)) and (.count >= 5000)");
  });

  it("does not require SITE_PROXY_SECRET: it is optional, and deploys work before it is set", () => {
    expect(workflow).not.toContain("SITE_PROXY_SECRET");
  });

  it("runs on push to main and by hand, and migrates only after CI passed", () => {
    const triggers = between(workflow, "\non:", "\npermissions:");
    expect(triggers).toMatch(/^ {2}push:\n {4}branches:\n {6}- main$/m);
    expect(triggers).toMatch(/^ {2}workflow_dispatch:$/m);
    expect(triggers).not.toMatch(/workflow_run|pull_request/);
    // migrate needs the CI wait; both deploys need migrate, so nothing deploys without it.
    expect(jobBlock(workflow, "migrate")).toMatch(/^ {4}needs: wait-for-ci$/m);
    expect(jobBlock(workflow, "deploy-server")).toMatch(/^ {4}needs: \[changes, migrate\]$/m);
    expect(jobIf(jobBlock(workflow, "deploy-server"))).not.toContain("always()");
    expect(jobIf(jobBlock(workflow, "deploy-client"))).toContain(
      "needs.migrate.result == 'success'",
    );
    const wait = jobBlock(workflow, "wait-for-ci");
    expect(wait).not.toMatch(/^ {4}environment:/m);
    expect(wait).not.toMatch(/\$\{\{\s*secrets\./);
    expect(wait).toMatch(/^ {4}permissions:\n {6}# .*\n {6}checks: read$/m);
  });

  describe("wait-for-ci", () => {
    const wait = jobBlock(workflow, "wait-for-ci");
    const script = stepScript(wait, "Wait for the CI checks on this commit");
    const checks = (wait.match(/^ {10}CHECKS: \|-\n((?: {12}.+\n)+)/m)?.[1] ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
    const sha = "0123456789abcdef0123456789abcdef01234567";
    // Runs real bash and jq (as on the runner); outside CI, only where jq is installed.
    const canRun = Boolean(process.env.CI) || runBash("command -v jq", {}).status === 0;
    let dir = "";

    afterEach(() => {
      if (dir) rmSync(dir, { recursive: true, force: true });
      dir = "";
    });

    type CheckRun = {
      name: string;
      status: string;
      conclusion: string | null;
      started_at: string;
      app: { slug: string };
    };
    const checkRun = (
      name: string,
      conclusion: string | null,
      startedAt = "2026-01-01T00:00:00Z",
    ): CheckRun => ({
      name,
      status: conclusion === null ? "in_progress" : "completed",
      conclusion,
      started_at: startedAt,
      app: { slug: "github-actions" },
    });
    const allPassed = () => checks.map((name) => checkRun(name, "success"));
    const withRun = (run: CheckRun) => [...allPassed().filter((r) => r.name !== run.name), run];

    /**
     * Runs the step with a fake `gh` on PATH that answers its N-th call with responses[N-1]
     * (the last one after that; "error" fails the call), through the step's own --jq filter
     * as gh does. No network.
     */
    const waitFor = (responses: (CheckRun[] | "error")[], waitSeconds = 60) => {
      dir = mkdtempSync(join(tmpdir(), "wait-for-ci-"));
      responses.forEach((response, i) => {
        const body = response === "error" ? "error" : JSON.stringify({ check_runs: response });
        writeFileSync(join(dir, `response-${i + 1}`), body);
      });
      writeFileSync(
        join(dir, "gh"),
        [
          "#!/usr/bin/env bash",
          'calls=$(( $(cat "$FAKE_GH/calls" 2>/dev/null || echo 0) + 1 ))',
          'echo "$calls" > "$FAKE_GH/calls"',
          'echo "$*" >> "$FAKE_GH/args"',
          'response="$FAKE_GH/response-$calls"',
          `[ -f "$response" ] || response="$FAKE_GH/response-${responses.length}"`,
          'if [ "$(cat "$response")" = error ]; then echo "HTTP 502" >&2; exit 1; fi',
          'filter=""',
          'while [ $# -gt 0 ]; do if [ "$1" = --jq ]; then filter="$2"; fi; shift; done',
          'jq -r "$filter" "$response"',
        ].join("\n"),
      );
      chmodSync(join(dir, "gh"), 0o755);
      const result = runBash(script, {
        PATH: `${dir}:${process.env.PATH ?? ""}`,
        FAKE_GH: dir,
        GITHUB_SHA: sha,
        REPO: "owner/repo",
        CHECKS: checks.join("\n"),
        WAIT_SECONDS: String(waitSeconds),
        POLL_SECONDS: "0",
      });
      return {
        ...result,
        calls: Number(readFileSync(join(dir, "calls"), "utf8")),
        args: readFileSync(join(dir, "args"), "utf8"),
      };
    };

    it("waits for the required checks and the client's build and tests, by their ci.yml names", () => {
      expect(checks).toEqual([
        "Biome (Lint & Format)",
        "Type Check",
        "Integration Tests",
        "Client Checks",
        "Cloudflare Build Check",
      ]);
      const jobNames = (file: string) =>
        [...readWorkflow(file).matchAll(/^ {4}name: (.+)$/gm)].map((m) => m[1]);
      for (const name of checks) expect(jobNames("ci.yml"), name).toContain(name);
      // No other workflow has a job of the same name that could stand in for it.
      for (const file of readdirSync(workflowsDir).filter((f) => f !== "ci.yml")) {
        for (const name of checks) expect(jobNames(file), file).not.toContain(name);
      }
    });

    it.skipIf(!canRun)("passes once every check has passed on this commit", () => {
      const passed = waitFor([allPassed()]);
      expect(passed.status, passed.output).toBe(0);
      expect(passed.args).toContain(`api repos/owner/repo/commits/${sha}/check-runs`);
      expect(passed.calls).toBe(1);

      // Running, then a failed lookup, then one not created yet, then all done.
      const slow = waitFor([
        withRun(checkRun("Integration Tests", null)),
        "error",
        allPassed().slice(1),
        allPassed(),
      ]);
      expect(slow.status, slow.output).toBe(0);
      expect(slow.calls).toBe(4);

      // Only the newest run of a check counts (a re-run after an older failure).
      const rerun = waitFor([
        [...allPassed(), checkRun("Type Check", "failure", "2025-12-31T00:00:00Z")],
      ]);
      expect(rerun.status, rerun.output).toBe(0);
    });

    it.skipIf(!canRun)("fails as soon as a check has any outcome but success", () => {
      for (const conclusion of ["failure", "cancelled", "skipped", "timed_out", "neutral"]) {
        const failed = waitFor([withRun(checkRun("Integration Tests", conclusion))]);
        expect(failed.status, conclusion).toBe(1);
        expect(failed.output).toContain(
          `::error::CI check "Integration Tests" finished as ${conclusion} on this commit`,
        );
      }
      const newerFailure = waitFor([
        [...allPassed(), checkRun("Type Check", "failure", "2026-01-02T00:00:00Z")],
      ]);
      expect(newerFailure.status).toBe(1);
    });

    it.skipIf(!canRun)("fails when CI has not finished within WAIT_SECONDS", () => {
      const running = waitFor([withRun(checkRun("Client Checks", null))], 0);
      expect(running.status).toBe(1);
      expect(running.output).toContain("::error::CI did not finish on this commit");
      // Another app's check run of the same name does not count.
      const otherApp = waitFor(
        [withRun({ ...checkRun("Type Check", "success"), app: { slug: "another-app" } })],
        0,
      );
      expect(otherApp.status).toBe(1);
      expect(otherApp.output).toContain("Waiting for Type Check (not started)");
    });
  });

  it("smoke runs after a failed client deploy too, and then fails", () => {
    const smoke = jobBlock(workflow, "smoke");
    expect(jobIf(smoke)).toContain("needs.deploy-client.result == 'failure'");
    expect(smoke).toContain(
      [
        "      - name: Client deploy succeeded or was not needed",
        `        if: \${{ !cancelled() }}`,
        "        env:",
        `          DEPLOY_CLIENT_RESULT: \${{ needs.deploy-client.result }}`,
      ].join("\n"),
    );
    const script = stepScript(smoke, "Client deploy succeeded or was not needed");
    for (const [result, status] of [
      ["success", 0],
      ["skipped", 0],
      ["failure", 1],
      ["cancelled", 1],
    ] as const) {
      expect(runBash(script, { DEPLOY_CLIENT_RESULT: result }).status, result).toBe(status);
    }
    expect(runBash(script, { DEPLOY_CLIENT_RESULT: "failure" }).output).toContain(
      "::error::The client deploy finished as failure",
    );
  });
});

describe("deploy-preview.yml", () => {
  const workflow = readWorkflow("deploy-preview.yml");

  it("never deploys dependency-update branches (their install shares a job with the token)", () => {
    const ignored = between(workflow, "branches-ignore:", "\n\n");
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
    const triggers = between(workflow, "\non:", "\npermissions:");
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
  const triggers = between(workflow, "\non:", "\npermissions:");

  it("runs on every closed pull request, whatever its base, and on branch delete", () => {
    expect(triggers).toMatch(/pull_request:\n\s+types: \[closed\]/);
    expect(triggers).not.toMatch(/branches:/);
    expect(triggers).toMatch(/^ {2}delete:/m);
  });

  it("passes the branch name through env, not into any run: script", () => {
    const scripts = runScripts(workflow);
    // "Install wrangler" (single-line) and "Delete preview workers" (block).
    expect(scripts.map((run) => run.step)).toEqual(["Install wrangler", "Delete preview workers"]);
    for (const { step, script } of scripts) {
      expect(script, step).not.toMatch(/\$\{\{/);
    }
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
