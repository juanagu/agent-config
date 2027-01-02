// templates/ci.yml's weekly npm audit: a job of its own that runs on the schedule only and opens its
// own issue on the audit step's `fixable` verdict alone. Under sh with a fake npm the step reports
// clean, fixable (a high advisory with a fix), clean with a warning (no fix, or only a downgrade),
// or unreachable (the endpoint stays down).
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { freshDir } from "./support/fixture-clone.mjs";
import { cleanGitEnv } from "./support/git-env.mjs";

const repoDir = dirname(dirname(fileURLToPath(import.meta.url)));
const template = readFileSync(join(repoDir, "templates", "ci.yml"), "utf8").replace(/\r\n/g, "\n");
const lines = template.split("\n");
const indentOf = (line) => line.match(/^ */)[0].length;

// The lines of a job, from `  <name>:` to the next job.
function jobLines(name) {
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `no ${name} job`);
  const end = lines.findIndex((line, i) => i > start && /^ {2}\S/.test(line));
  return lines.slice(start, end === -1 ? undefined : end);
}

// The literal block under `<key>: |` in some lines, de-indented.
function literalBlock(scope, key) {
  const at = scope.findIndex((line) => line.trim() === `${key}: |`);
  assert.notEqual(at, -1, `no ${key} block`);
  const indent = indentOf(scope[at + 1]);
  const body = [];
  for (const line of scope.slice(at + 1)) {
    if (line.trim() && indentOf(line) < indent) break;
    body.push(line.slice(indent));
  }
  return body.join("\n");
}

const job = jobLines("npm-audit");
const stepStart = job.findIndex((line) => line.includes("- name: npm audit (production, high and above)"));
const reportStart = job.findIndex((line) => line.includes("- name: Open the audit issue"));
const auditStep = job.slice(stepStart, reportStart);
const TRIAGE = literalBlock(auditStep, "TRIAGE");
const SCRIPT = literalBlock(auditStep, "run");

// A POSIX sh: on PATH, else the one Git for Windows ships beside its exec path.
function findSh() {
  const candidates = ["sh"];
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8", env: cleanGitEnv() }).trim();
  for (const up of ["../../../usr/bin/sh.exe", "../../../bin/sh.exe", "../../usr/bin/sh.exe", "../../bin/sh.exe"]) candidates.push(join(execPath, up));
  return candidates.find((candidate) => spawnSync(candidate, ["-c", "exit 0"]).status === 0);
}
const sh = findSh();

// A fake npm that prints the next canned answer each call; `timeout` and `sleep` that return at once.
function runStep(t, answers, lock = null) {
  const dir = freshDir(t);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(dir, "answers.json"), JSON.stringify(answers));
  if (lock) writeFileSync(join(dir, "package-lock.json"), JSON.stringify(lock));
  const node = process.execPath.replace(/\\/g, "/");
  const fakeNpm = `#!/bin/sh\nexec "${node}" -e 'const fs=require("fs");const a=JSON.parse(fs.readFileSync("answers.json","utf8"));const n=+(fs.existsSync("calls")?fs.readFileSync("calls","utf8"):0);fs.writeFileSync("calls",String(n+1));const x=a[Math.min(n,a.length-1)];process.stdout.write(x.out);process.exit(x.code)'\n`;
  const fakes = { npm: fakeNpm, sleep: "#!/bin/sh\nexit 0\n", timeout: '#!/bin/sh\nshift\nexec "$@"\n' };
  for (const [name, content] of Object.entries(fakes)) {
    writeFileSync(join(bin, name), content);
    chmodSync(join(bin, name), 0o755);
  }
  writeFileSync(join(dir, "step.sh"), SCRIPT);
  const output = join(dir, "github-output");
  writeFileSync(output, "");
  const env = cleanGitEnv({ TRIAGE, GITHUB_OUTPUT: output, PATH: `${bin}${delimiter}${dirname(process.execPath)}${delimiter}${process.env.PATH}` });
  const result = spawnSync(sh, ["-e", "step.sh"], { cwd: dir, encoding: "utf8", env });
  const verdict = readFileSync(output, "utf8").match(/^verdict=(\w+)$/m)?.[1] ?? null;
  return { ...result, verdict, calls: +readFileSync(join(dir, "calls"), "utf8") };
}

const report = (vulnerabilities) => ({ out: JSON.stringify({ vulnerabilities }), code: Object.keys(vulnerabilities).length ? 1 : 0 });
const CLEAN = report({});
const FIXABLE = report({ vite: { name: "vite", severity: "high", range: "<6.3.6", fixAvailable: true } });
const NO_FIX = report({ tar: { name: "tar", severity: "critical", range: "*", fixAvailable: false } });
const DOWNGRADE = report({ "eslint-config-next": { name: "eslint-config-next", severity: "high", range: ">=15", fixAvailable: { name: "eslint-config-next", version: "14.2.35", isSemVerMajor: true } } });
const DOWNGRADE_LOCK = { packages: { "node_modules/eslint-config-next": { version: "16.3.8" } } };
const DOWN = { out: JSON.stringify({ error: { code: "ETIMEDOUT", summary: "timed out" } }), code: 1 };
const NO_LOCK = (code) => ({ out: JSON.stringify({ error: { code, summary: "This command requires an existing lockfile." } }), code: 1 });
const skip = !sh && "no POSIX sh";

test("the audit is its own job on the weekly schedule only, bounded, with its own issue", () => {
  const condition = job.find((line) => line.trim().startsWith("if:"));
  assert.match(condition, /github\.event_name == 'schedule'/);
  assert.doesNotMatch(condition, /pull_request|push|workflow_dispatch/);
  assert.ok(job.some((line) => /^ {4}timeout-minutes: \d+$/.test(line)), "the job has a timeout");
  assert.ok(auditStep.some((line) => /timeout-minutes: \d+/.test(line)), "the step has a timeout");
  assert.match(SCRIPT, /timeout \d+ npm audit --omit=dev --audit-level=high/);
  const report = job.slice(reportStart).join("\n");
  assert.ok(report.includes("if: ${{ steps.audit.outcome == 'failure' && steps.audit.outputs.verdict == 'fixable' }}"), "the issue opens on the audit's verdict only");
  assert.doesNotMatch(job.join("\n"), /failure\(\)/, "no step reacts to any failure, only to the audit's verdict");
  assert.match(report, /TITLE: "Weekly npm audit: high or critical in production dependencies"/);
  assert.match(report, /gh issue comment "\$existing"/);
  assert.doesNotMatch(jobLines("report-full-tier").join("\n"), /npm-audit/, "the full tier's issue never folds in the audit");
  assert.doesNotMatch(jobLines("checks").join("\n"), /npm audit/, "checks does not run the audit");
});

test("a failed checkout, setup or step timeout is a warning, never the audit issue", () => {
  const text = job.join("\n");
  for (const id of ["checkout", "node", "audit"]) assert.ok(job.some((line) => /^-? *id: /.test(line.trim()) && line.trim().endsWith(`id: ${id}`)), `no step with id ${id}`);
  assert.equal((text.match(/continue-on-error: true/g) ?? []).length, 3, "checkout, setup-node and the audit continue on error");
  assert.ok(auditStep.some((line) => line.includes("if: ${{ steps.checkout.outcome == 'success' && steps.node.outcome == 'success' }}")));
  assert.ok(text.includes("- name: Fail the run on a fixable finding\n        if: ${{ steps.audit.outputs.verdict == 'fixable' }}"));
  assert.ok(text.includes("- name: Warn when the audit did not finish\n        if: ${{ !cancelled() && steps.audit.outcome != 'success' && steps.audit.outputs.verdict != 'fixable' }}"));
});

test("a clean audit passes on the first call", { skip }, (t) => {
  const result = runStep(t, [CLEAN]);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.verdict, "clean");
  assert.equal(result.calls, 1);
});

test("a high advisory with a fix fails the step and names the package", { skip }, (t) => {
  const result = runStep(t, [FIXABLE]);
  assert.equal(result.status, 1);
  assert.equal(result.verdict, "fixable");
  assert.match(result.stdout, /high\tvite\t<6\.3\.6\tfix available/);
});

test("an advisory with no fix, or only an older major, warns and passes", { skip }, (t) => {
  const none = runStep(t, [NO_FIX]);
  assert.equal(none.status, 0, none.stderr);
  assert.match(none.stdout, /::warning::critical tar/);
  assert.equal(none.verdict, "clean");
  const downgrade = runStep(t, [DOWNGRADE], DOWNGRADE_LOCK);
  assert.equal(downgrade.status, 0, downgrade.stderr);
  assert.match(downgrade.stdout, /::warning::high eslint-config-next/);
  assert.equal(runStep(t, [DOWNGRADE]).status, 1, "without a lockfile a major is still a fix");
  const nestedOnly = { packages: { "node_modules/a/node_modules/eslint-config-next": { version: "16.3.8" } } };
  assert.equal(runStep(t, [DOWNGRADE], nestedOnly).status, 0, "a copy installed only nested is judged too");
  const olderCopy = { packages: { ...nestedOnly.packages, "node_modules/b/node_modules/eslint-config-next": { version: "13.0.0" } } };
  assert.equal(runStep(t, [DOWNGRADE], olderCopy).status, 1, "with no top-level copy, an older nested one makes the move a fix");
  const topNewer = { packages: { "node_modules/eslint-config-next": { version: "16.3.8" }, "node_modules/b/node_modules/eslint-config-next": { version: "13.0.0" } } };
  assert.equal(runStep(t, [DOWNGRADE], topNewer).status, 0, "the top-level copy decides");
  const topOlder = { packages: { "node_modules/eslint-config-next": { version: "13.0.0" } } };
  assert.equal(runStep(t, [DOWNGRADE], topOlder).status, 1, "a top-level copy older than the fix makes it a fix");
});

test("a repo npm cannot audit is a warning naming the code, at once and without retries", { skip }, (t) => {
  for (const code of ["ENOLOCK", "ENOAUDIT", "EAUDITNOLOCK"]) {
    const result = runStep(t, [NO_LOCK(code)]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.calls, 1, code);
    assert.equal(result.verdict, "misconfigured");
    assert.match(result.stdout, new RegExp(`::warning::npm audit cannot run in this repo \\(${code}\\)`));
    assert.doesNotMatch(result.stdout, /could not reach|attempt/);
  }
});

test("the service-repo instructions leave only npm-audit on the weekly schedule", () => {
  const header = lines.slice(0, lines.findIndex((line) => line.startsWith("on:"))).join(" ").replace(/#\s*/g, "").replace(/\s+/g, " ");
  assert.match(header, /A service repo .* delete, together, .* the `e2e-full` and `report-full-tier` jobs, and give `checks` `if: github\.event_name != 'schedule'`, so only `npm-audit` runs on the `schedule` trigger you keep/);
  assert.ok(!jobLines("checks").some((line) => /^ {4}if:/.test(line)), "checks itself still runs weekly where the full tier reports for it");
  assert.ok(jobLines("report-full-tier").some((line) => line.includes("needs: [checks, e2e-full]")), "in a web repo a red weekly checks still reports");
});

test("an endpoint that recovers is retried; one that stays down is a warning, not a failure", { skip }, (t) => {
  const recovered = runStep(t, [DOWN, FIXABLE]);
  assert.equal(recovered.status, 1);
  assert.equal(recovered.calls, 2);
  assert.equal(recovered.verdict, "fixable");
  const down = runStep(t, [DOWN]);
  assert.equal(down.status, 0, down.stderr);
  assert.equal(down.calls, 3);
  assert.equal(down.verdict, "unreachable");
  assert.match(down.stdout, /::warning::npm audit could not reach/);
});

test("checks runs the feature map's check where the repo has the script", () => {
  assert.match(jobLines("checks").join("\n"), /- run: node scripts\/feature-map\.mjs --check\n\s+if: hashFiles\('scripts\/feature-map\.mjs'\) != ''/);
});

test("dev deploys from trunk behind the fast tier, production from a tag behind the full one", () => {
  const dev = jobLines("deploy-dev").join("\n");
  assert.match(dev, /^ {4}needs: checks$/m);
  assert.match(dev, /^ {4}if: .*github\.ref == 'refs\/heads\/main'/m);
  assert.match(dev, /^ {4}environment: dev$/m);
  const prod = jobLines("deploy-prod").join("\n");
  assert.match(prod, /^ {4}needs: \[checks, e2e-full\]$/m);
  assert.match(prod, /^ {4}if: .*startsWith\(github\.ref, 'refs\/tags\/v'\)/m);
  assert.match(prod, /^ {4}environment: production$/m);
  // A status function in the condition would drop the implicit success() and deploy on red.
  for (const job of [dev, prod]) assert.doesNotMatch(job, /always\(\)|cancelled\(\)|failure\(\)/);
});

// A clone whose origin has main at a code commit, as a deploy job's checkout sees it.
function deployClone(t) {
  const dir = freshDir(t);
  const origin = join(dir, "origin");
  const clone = join(dir, "clone");
  const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8", env: cleanGitEnv() }).trim();
  mkdirSync(origin);
  git(origin, "init", "-q", "-b", "main");
  const commit = (path) => {
    mkdirSync(dirname(join(origin, path)), { recursive: true });
    writeFileSync(join(origin, path), `${Math.random()}`);
    git(origin, "add", "-A");
    git(origin, "commit", "-q", "-m", path);
    return git(origin, "rev-parse", "HEAD");
  };
  const first = commit("src/a.ts");
  git(dir, "clone", "-q", origin, clone);
  const run = (script, env) => {
    const output = join(dir, "github-output");
    writeFileSync(output, "");
    const result = spawnSync(sh, ["-e", "-c", script], { cwd: clone, encoding: "utf8", env: cleanGitEnv({ GITHUB_OUTPUT: output, ...env }) });
    return { ...result, deploy: readFileSync(output, "utf8").match(/^deploy=(\w+)$/m)?.[1] ?? null };
  };
  return { first, commit, run, git: (...args) => git(origin, ...args) };
}

test("an older run never deploys over a newer one, and a docs-only commit doesn't hold it back", { skip }, (t) => {
  const script = literalBlock(jobLines("deploy-dev"), "run");
  const { first, commit, run } = deployClone(t);
  const deploys = () => run(script, { GITHUB_SHA: first }).deploy;
  assert.equal(deploys(), "true", "the tip of main");
  for (const path of ["docs/plan.md", "src/cart/feature_readme.md", "README.md"]) commit(path);
  assert.equal(deploys(), "true", "later commits that start no run");
  commit("docs/contracts/api.json");
  assert.equal(deploys(), "false", "a contract starts a run");
  const tip = commit("src/b.ts");
  assert.equal(deploys(), "false", "a later code commit");
  assert.equal(run(script, { GITHUB_SHA: tip }).deploy, "true");
});

test("deploy-dev skips the same paths as the push filter", () => {
  const filter = lines.slice(lines.indexOf("  push:"), lines.indexOf("  pull_request:"));
  const ignored = filter.map((line) => line.match(/- '!(.+?)(?:\/\*\*)?'$/)?.[1]).filter(Boolean);
  const excluded = [...literalBlock(jobLines("deploy-dev"), "run").matchAll(/':\(exclude(?:,glob)?\)([^']+)'/g)].map((match) => match[1]);
  assert.ok(ignored.length > 0);
  assert.deepEqual(excluded, ignored);
});

test("production takes only a vX.Y.Z tag whose commit is on main", { skip }, (t) => {
  const script = literalBlock(jobLines("deploy-prod"), "run");
  const { first, commit, run, git } = deployClone(t);
  assert.equal(run(script, { GITHUB_SHA: first, GITHUB_REF_NAME: "v1.4.0" }).status, 0);
  for (const name of ["vnext-test", "v1.4", "v1.4.0-rc.1"]) assert.equal(run(script, { GITHUB_SHA: first, GITHUB_REF_NAME: name }).status, 1, name);
  git("checkout", "-q", "-b", "feat/x");
  const unmerged = commit("src/x.ts");
  git("tag", "v1.5.0");
  const clone = run('git fetch --quiet origin --tags', {});
  assert.equal(clone.status, 0, clone.stderr);
  const refused = run(script, { GITHUB_SHA: unmerged, GITHUB_REF_NAME: "v1.5.0" });
  assert.equal(refused.status, 1);
  assert.match(refused.stdout, /not on main/);
});
