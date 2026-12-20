// templates/pre-push under sh in a throwaway repo: tag pushes skip, a branch push runs the
// scripts only when it is the checked-out HEAD, a mixed push still runs them, and a new branch
// that only touches CI-ignored paths skips unless its feature map is stale, a run by hand with
// --manual finishes with stdin open and runs every check, and a relative PRODUCER_DIR is found
// from the main clone and from a worktree elsewhere.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanGitEnv } from "./support/git-env.mjs";

const template = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "templates", "pre-push"), "utf8");
const ZERO = "0".repeat(40);
const IDENTITY = ["-c", "user.email=t@t", "-c", "user.name=t"];
const git = (dir, ...args) => execFileSync("git", [...IDENTITY, ...args], { cwd: dir, encoding: "utf8", env: cleanGitEnv() }).trim();

// A POSIX sh: on PATH, else the one Git for Windows ships beside its exec path.
function findSh() {
  const candidates = ["sh"];
  const execPath = execFileSync("git", ["--exec-path"], { encoding: "utf8", env: cleanGitEnv() }).trim();
  for (const up of ["../../../usr/bin/sh.exe", "../../../bin/sh.exe", "../../usr/bin/sh.exe", "../../bin/sh.exe"]) {
    candidates.push(join(execPath, up));
  }
  return candidates.find((candidate) => spawnSync(candidate, ["-c", "exit 0"], { env: cleanGitEnv() }).status === 0);
}
const sh = findSh();

async function withRepo({ headFile = "src.txt", templateEdit = (text) => text }, fn) {
  const dir = mkdtempSync(join(tmpdir(), "pre-push-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    mkdirSync(join(dir, "node_modules"));
    const touch = "node -e \"require('fs').appendFileSync('ran','x')\"";
    const scripts = Object.fromEntries(["lint", "typecheck", "test"].map((name) => [name, touch]));
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts, devDependencies: { x: "1" } }));
    writeFileSync(join(dir, ".gitignore"), "ran\nnode_modules\npre-push\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "base");
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    mkdirSync(join(dir, dirname(headFile)), { recursive: true });
    writeFileSync(join(dir, headFile), "x");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "head");
    const head = git(dir, "rev-parse", "HEAD");
    git(dir, "commit", "-q", "--allow-empty", "-m", "other");
    const other = git(dir, "rev-parse", "HEAD");
    git(dir, "reset", "-q", "--hard", head);
    writeFileSync(join(dir, "pre-push"), templateEdit(template));
    await fn({ dir, head, other, ran: () => existsSync(join(dir, "ran")) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const push = (dir, lines, env = {}) =>
  spawnSync(sh, ["pre-push", "origin"], { cwd: dir, input: lines.join("\n") + "\n", encoding: "utf8", env: cleanGitEnv({ CI: "", ...env }) });

function pushTest(name, options, body) {
  test(name, { skip: sh ? false : "sh not available" }, () => withRepo(options, body));
}

const ignoreDocs = (text) => text.replace("CI_IGNORED=''", "CI_IGNORED='^docs/'");

// Run by hand with stdin left open, as an agent's shell does; a hook that reads stdin never exits.
// A run takes about a second; the timeout only has to tell a hang from a slow, loaded machine.
const HANG_TIMEOUT_MS = 30_000;

function runByHand(dir, { subdir = ".", env = {}, args = ["--manual"] } = {}, timeoutMs = HANG_TIMEOUT_MS) {
  return new Promise((resolve) => {
    const cwd = join(dir, subdir);
    const child = spawn(sh, [join(dir, "pre-push"), ...args], { cwd, env: cleanGitEnv({ CI: "", ...env }) });
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const timer = setTimeout(() => {
      child.kill();
      resolve({ status: "timed out", output });
    }, timeoutMs);
    child.on("close", (status) => {
      clearTimeout(timer);
      resolve({ status, output });
    });
  });
}

// Each of lint, typecheck and test appends one "x" to the `ran` file.
const ALL_THREE = "xxx";

async function assertRanEveryCheck(dir, options) {
  const { status, output } = await runByHand(dir, options);
  assert.equal(status, 0, output);
  assert.equal(readFileSync(join(dir, "ran"), "utf8"), ALL_THREE, output);
}

pushTest("run by hand with --manual, it finishes with stdin open and runs every check", {}, ({ dir }) => assertRanEveryCheck(dir));

pushTest("with no arguments and nothing on stdin it fails closed and says how to run it by hand", {}, async ({ dir, ran }) => {
  const { status, output } = await runByHand(dir, { args: [] });
  assert.equal(status, 1, output);
  assert.match(output, /pre-push --manual/);
  assert.equal(ran(), false);
});

pushTest("a runner that drops git's arguments cannot turn a push of another branch into a manual run", {}, ({ dir, other, ran }) => {
  const result = spawnSync(sh, ["pre-push"], { cwd: dir, input: `refs/heads/f ${other} refs/heads/f ${ZERO}\n`, encoding: "utf8", env: cleanGitEnv({ CI: "" }) });
  assert.equal(result.status, 1);
  assert.equal(ran(), false);
});

pushTest("run by hand, it runs every check even when only CI-ignored paths changed", { headFile: "docs/a.md", templateEdit: ignoreDocs }, ({ dir }) =>
  assertRanEveryCheck(dir),
);

pushTest("run by hand with CI set, it still runs every check", {}, ({ dir }) => assertRanEveryCheck(dir, { env: { CI: "1" } }));

pushTest("run by hand from a subdirectory, it runs every check from the top level", { headFile: "src/a.txt" }, ({ dir }) =>
  assertRanEveryCheck(dir, { subdir: "src" }),
);

pushTest("a push from CI skips the checks", {}, ({ dir, head, ran }) => {
  assert.equal(push(dir, [`refs/heads/f ${head} refs/heads/f ${ZERO}`], { CI: "1" }).status, 0);
  assert.equal(ran(), false);
});

pushTest("a tag-only push exits 0 without running the scripts", {}, ({ dir, head, ran }) => {
  assert.equal(push(dir, [`refs/tags/v1 ${head} refs/tags/v1 ${ZERO}`]).status, 0);
  assert.equal(ran(), false);
});

pushTest("a branch push of HEAD runs the scripts", {}, ({ dir, head, ran }) => {
  assert.equal(push(dir, [`refs/heads/f ${head} refs/heads/f ${ZERO}`]).status, 0);
  assert.equal(ran(), true);
});

pushTest("a branch push of a sha that is not HEAD fails closed", {}, ({ dir, other, ran }) => {
  assert.equal(push(dir, [`refs/heads/f ${other} refs/heads/f ${ZERO}`]).status, 1);
  assert.equal(ran(), false);
});

pushTest("a tag mixed with HEAD's branch still runs the scripts", {}, ({ dir, head, ran }) => {
  const result = push(dir, [`refs/tags/v1 ${head} refs/tags/v1 ${ZERO}`, `refs/heads/f ${head} refs/heads/f ${ZERO}`]);
  assert.equal(result.status, 0);
  assert.equal(ran(), true);
});


pushTest("a new branch that only touches CI-ignored paths skips the checks", { headFile: "docs/a.md", templateEdit: ignoreDocs }, ({ dir, head, ran }) => {
  const result = push(dir, [`refs/heads/f ${head} refs/heads/f ${ZERO}`]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /only files CI ignores changed/);
  assert.equal(ran(), false);
});

pushTest("a new branch touching a path CI runs on is not skipped", { headFile: "src.txt", templateEdit: ignoreDocs }, ({ dir, head, ran }) => {
  assert.equal(push(dir, [`refs/heads/f ${head} refs/heads/f ${ZERO}`]).status, 0);
  assert.equal(ran(), true);
});

// The feature map is checked before the CI-ignored skip: a readme edit alone must not leave it stale.
const featureMapScript = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "templates", "feature-map.mjs"), "utf8");

pushTest("a stale feature map fails the push, even when only CI-ignored paths changed", { headFile: "docs/a.md", templateEdit: ignoreDocs }, ({ dir, ran }) => {
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "feature-map.mjs"), featureMapScript);
  git(dir, "add", "scripts");
  git(dir, "commit", "-q", "-m", "script");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  mkdirSync(join(dir, "docs", "sites"));
  writeFileSync(join(dir, "docs", "sites", "feature_readme.md"), "Sites.\n");
  git(dir, "add", "docs");
  git(dir, "commit", "-q", "-m", "readme");
  const readmeOnly = git(dir, "rev-parse", "HEAD");
  const stale = push(dir, [`refs/heads/f ${readmeOnly} refs/heads/f ${ZERO}`]);
  assert.equal(stale.status, 1, stale.stdout);
  assert.match(stale.stderr, /FAILED at the feature map/);
  assert.equal(ran(), false);

  execFileSync(process.execPath, ["scripts/feature-map.mjs"], { cwd: dir, env: cleanGitEnv() });
  assert.equal(push(dir, [`refs/heads/f ${readmeOnly} refs/heads/f ${ZERO}`]).status, 1, "a map regenerated but not committed");
  git(dir, "add", "docs");
  git(dir, "commit", "-q", "-m", "map");
  const fresh = push(dir, [`refs/heads/f ${git(dir, "rev-parse", "HEAD")} refs/heads/f ${ZERO}`]);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /only files CI ignores changed/);
});

// So are the docs: an edit to a doc alone can leave it listing code that is gone.
const docsCheckScript = readFileSync(join(dirname(dirname(fileURLToPath(import.meta.url))), "templates", "docs-check.mjs"), "utf8");

pushTest("a doc listing code that is gone fails the push, and one that may be stale only warns", { headFile: "docs/a.md", templateEdit: ignoreDocs }, ({ dir, ran }) => {
  mkdirSync(join(dir, "scripts"));
  writeFileSync(join(dir, "scripts", "feature-map.mjs"), featureMapScript);
  writeFileSync(join(dir, "scripts", "docs-check.mjs"), docsCheckScript);
  const commitDoc = (path, message) => {
    writeFileSync(join(dir, "docs", "a.md"), `---\ncode:\n  - ${path}\n---\n# A\n`);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", message);
    return `refs/heads/f ${git(dir, "rev-parse", "HEAD")} refs/heads/f ${ZERO}`;
  };
  const gone = push(dir, [commitDoc("gone.txt", "gone")]);
  assert.equal(gone.status, 1, gone.stdout);
  assert.match(gone.stderr, /FAILED at the docs check/);
  assert.equal(ran(), false);

  commitDoc("package.json", "fixed");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  writeFileSync(join(dir, "package.json"), readFileSync(join(dir, "package.json"), "utf8") + "\n");
  git(dir, "commit", "-qam", "code");
  const stale = push(dir, [`refs/heads/f ${git(dir, "rev-parse", "HEAD")} refs/heads/f ${ZERO}`]);
  assert.equal(stale.status, 0, stale.stderr);
  assert.match(stale.stderr, /docs\/a\.md may be out of date; this branch changed package\.json/);
  assert.equal(ran(), true);
});

test("a relative PRODUCER_DIR is found from the main clone and from a worktree elsewhere", { skip: sh ? false : "sh not available" }, () => {
  const root = mkdtempSync(join(tmpdir(), "pre-push-producer-"));
  try {
    const main = join(root, "clones", "consumer");
    const producer = join(root, "clones", "producer");
    const worktree = join(root, "worktrees", "consumer-wt");
    mkdirSync(producer, { recursive: true });
    git(producer, "init", "-q", "-b", "main");
    mkdirSync(main, { recursive: true });
    git(main, "init", "-q", "-b", "main");
    const touch = "node -e \"require('fs').appendFileSync('ran','x')\"";
    const scripts = { lint: touch, "contracts:check": "node -e \"require('fs').writeFileSync('checked','x')\"" };
    writeFileSync(join(main, "package.json"), JSON.stringify({ scripts }));
    writeFileSync(join(main, ".gitignore"), "ran\nchecked\npre-push\n");
    git(main, "add", "-A");
    git(main, "commit", "-q", "-m", "base");
    git(main, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(main, "worktree", "add", "-q", "-b", "f", worktree);
    writeFileSync(join(worktree, "src.txt"), "x");
    git(worktree, "add", "-A");
    git(worktree, "commit", "-q", "-m", "head");
    const head = git(worktree, "rev-parse", "HEAD");
    writeFileSync(join(worktree, "pre-push"), template.replace('PRODUCER_DIR=""', 'PRODUCER_DIR="../producer"'));
    const fromWorktree = push(worktree, [`refs/heads/f ${head} refs/heads/f ${ZERO}`]);
    assert.equal(fromWorktree.status, 0, fromWorktree.stderr);
    assert.equal(existsSync(join(worktree, "checked")), true, fromWorktree.stdout);

    writeFileSync(join(main, "pre-push"), template.replace('PRODUCER_DIR=""', 'PRODUCER_DIR="../producer"'));
    writeFileSync(join(main, "main.txt"), "x");
    git(main, "add", "main.txt");
    git(main, "commit", "-q", "-m", "main head");
    const mainHead = git(main, "rev-parse", "HEAD");
    const fromMain = push(main, [`refs/heads/g ${mainHead} refs/heads/g ${ZERO}`]);
    assert.equal(fromMain.status, 0, fromMain.stderr);
    assert.equal(existsSync(join(main, "checked")), true, fromMain.stdout);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
