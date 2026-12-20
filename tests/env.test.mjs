import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { withoutGitLocalEnv } from "../scripts/install/git-env.mjs";
import { cleanGitEnv } from "./support/git-env.mjs";

const envModule = new URL("../scripts/install/env.mjs", import.meta.url).href;

// DEP0190 (args passed to a child process with shell: true) is a runtime warning from Node 24;
// --throw-deprecation turns it into a crash, so each probe runs in a child of its own.
const warnsOnShellArgs = Number(process.versions.node.split(".")[0]) >= 24;
const unlessWarns = warnsOnShellArgs ? false : "DEP0190 is not a runtime warning before Node 24";

// NODE_OPTIONS is cleared so a --no-deprecation in the environment cannot mute the warning.
const runChild = (script) => spawnSync(process.execPath, ["--throw-deprecation", "--input-type=module", "-e", script], { encoding: "utf8", env: { ...process.env, NODE_OPTIONS: "" } });
const probe = (name) => runChild(`import { hasCommand } from ${JSON.stringify(envModule)}; console.log(hasCommand(${JSON.stringify(name)}));`);

test("hasCommand finds a command on PATH", () => {
  const result = probe("node");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "true");
});

test("hasCommand reports a command missing from PATH", () => {
  const result = probe("agent-config-no-such-command");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "false");
});

// Positive control: the two tests above only pin "no args through shell: true" if this fails.
test("a probe passing args through shell: true fails under --throw-deprecation", { skip: unlessWarns }, () => {
  const result = runChild(`import { spawnSync } from "node:child_process"; spawnSync("echo", ["x"], { stdio: "ignore", shell: true });`);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DEP0190/);
});

const { hasCommand, offDefaultBranchWarning } = await import(envModule);

// An executable stub named `name` in a directory of its own, to put on PATH.
function stubDir(name) {
  const dir = mkdtempSync(join(tmpdir(), "agent-config-stub-"));
  const file = process.platform === "win32" ? `${name}.cmd` : name;
  writeFileSync(join(dir, file), "stub", { mode: 0o755 });
  return dir;
}

const withPath = (value, fn) => {
  const saved = process.env.PATH;
  process.env.PATH = value;
  try {
    return fn();
  } finally {
    process.env.PATH = saved;
  }
};

test("hasCommand finds a stub in a PATH entry and no longer once the entry is gone", () => {
  const dir = stubDir("agent-config-stub-cmd");
  try {
    assert.equal(withPath(dir, () => hasCommand("agent-config-stub-cmd")), true);
    assert.equal(withPath(join(dir, "elsewhere"), () => hasCommand("agent-config-stub-cmd")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hasCommand does not search the current directory, empty or relative PATH entries included", () => {
  const dir = stubDir("agent-config-stub-cwd");
  const script = `import { hasCommand } from ${JSON.stringify(envModule)}; console.log(hasCommand("agent-config-stub-cwd"));`;
  try {
    for (const path of ["", ".", `${delimiter}`]) {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { cwd: dir, encoding: "utf8", env: { ...process.env, PATH: path } });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(result.stdout.trim(), "false", `PATH=${JSON.stringify(path)}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hasCommand skips a directory of that name on PATH", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-config-stub-"));
  try {
    mkdirSync(join(dir, "agent-config-stub-dir"));
    assert.equal(withPath(dir, () => hasCommand("agent-config-stub-dir")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

const gitIn = (dir, ...args) => {
  const result = spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8", env: cleanGitEnv() });
  assert.equal(result.status, 0, result.stderr);
};

// An origin with one commit on main and a clone of it, so origin/HEAD is set as in a real clone.
function withClone(fn) {
  const root = mkdtempSync(join(tmpdir(), "agent-config-branch-"));
  try {
    const origin = join(root, "origin");
    const clone = join(root, "clone");
    gitIn(root, "init", "-q", "-b", "main", origin);
    writeFileSync(join(origin, "a.txt"), "x");
    gitIn(origin, "add", "a.txt");
    gitIn(origin, "commit", "-q", "-m", "base");
    gitIn(root, "clone", "-q", origin, clone);
    fn(clone);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("offDefaultBranchWarning names a clone on a branch other than origin's default, and not one on it or detached", () => {
  withClone((clone) => {
    assert.equal(offDefaultBranchWarning(clone), null);
    gitIn(clone, "switch", "-q", "-c", "feat/x");
    assert.match(offDefaultBranchWarning(clone), /on branch feat\/x, not main/);
    gitIn(clone, "switch", "-q", "--detach");
    assert.equal(offDefaultBranchWarning(clone), null);
  });
});

test("gitPull warns about the branch before a pull that then fails on a branch without an upstream", () => {
  withClone((clone) => {
    gitIn(clone, "switch", "-q", "-c", "feat/x");
    const call = "import { gitPull } from " + JSON.stringify(envModule) + ";" +
      "try { gitPull(" + JSON.stringify(clone) + "); } catch (error) { console.error(error.message); process.exit(3); }";
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", call], { encoding: "utf8", env: cleanGitEnv() });
    assert.equal(result.status, 3);
    assert.match(result.stderr, /on branch feat\/x, not main[\s\S]*git pull --ff-only failed/);
  });
});

const gitPullIn = (clone, ref = null) => {
  const call = "import { gitPull } from " + JSON.stringify(envModule) + ";" +
    "try { gitPull(" + JSON.stringify(clone) + ", " + JSON.stringify(ref) + "); } catch (error) { console.error(error.message); process.exit(3); }";
  return spawnSync(process.execPath, ["--input-type=module", "-e", call], { encoding: "utf8", env: cleanGitEnv() });
};

test("a ref pinned in package.json is the expected branch, in place of origin's default", () => {
  withClone((clone) => {
    gitIn(clone, "switch", "-q", "-c", "feat/x");
    assert.equal(offDefaultBranchWarning(clone, "feat/x"), null);
    assert.match(offDefaultBranchWarning(clone, "main"), /on branch feat\/x, not main/);
  });
});

test("a stale local origin/HEAD does not warn once the remote says the clone is on its default", () => {
  withClone((clone) => {
    const origin = join(clone, "..", "origin");
    gitIn(origin, "branch", "-m", "main", "trunk");
    gitIn(clone, "fetch", "-q", "origin");
    gitIn(clone, "switch", "-q", "-c", "trunk", "--track", "origin/trunk");
    assert.equal(offDefaultBranchWarning(clone), null);
    gitIn(clone, "switch", "-q", "-c", "feat/x");
    assert.match(offDefaultBranchWarning(clone), /on branch feat\/x, not trunk/);
  });
});

test("gitPull stays quiet about the branch when the pull works, and the warning comes only with a failure", () => {
  withClone((clone) => {
    gitIn(clone, "switch", "-q", "-c", "feat/x", "--track", "origin/main");
    const worked = gitPullIn(clone);
    assert.equal(worked.status, 0, worked.stderr);
    assert.doesNotMatch(worked.stderr, /Warning/);
  });
});

test("gitPull on a detached HEAD checks the pinned ref out again, and without a pin says why it cannot", () => {
  withClone((clone) => {
    const origin = join(clone, "..", "origin");
    gitIn(origin, "tag", "v1");
    gitIn(clone, "fetch", "-q", "--tags", "origin");
    gitIn(clone, "checkout", "-q", "v1");
    writeFileSync(join(origin, "b.txt"), "y");
    gitIn(origin, "add", "b.txt");
    gitIn(origin, "commit", "-q", "-m", "moved");
    gitIn(origin, "tag", "-f", "v1");
    const pinned = gitPullIn(clone, "v1");
    assert.equal(pinned.status, 0, pinned.stderr);
    assert.ok(existsSync(join(clone, "b.txt")), "the moved tag is fetched and checked out");
    const unpinned = gitPullIn(clone);
    assert.equal(unpinned.status, 3);
    assert.match(unpinned.stderr, /detached HEAD and package\.json pins no ref/);
  });
});

test("gitPull and offDefaultBranchWarning act on the clone even when a hook's GIT_DIR points elsewhere", () => {
  withClone((clone) => {
    const other = mkdtempSync(join(tmpdir(), "agent-config-other-"));
    try {
      gitIn(other, "init", "-q");
      gitIn(clone, "switch", "-q", "-c", "feat/x");
      const call = "import { gitPull, offDefaultBranchWarning } from " + JSON.stringify(envModule) + ";" +
        "console.log(offDefaultBranchWarning(" + JSON.stringify(clone) + ")); gitPull(" + JSON.stringify(clone) + ");";
      const env = { ...cleanGitEnv(), GIT_DIR: join(other, ".git") };
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", call], { encoding: "utf8", env });
      assert.match(result.stdout, /on branch feat\/x, not main/, "the warning reads the clone, not GIT_DIR's repository");
      assert.match(result.stderr, /git pull --ff-only failed|no tracking/, "the pull ran in the clone, which has no upstream for feat/x");
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });
});

test("gitPull on a detached clone pinned to a branch fast-forwards the local branch", () => {
  withClone((clone) => {
    const origin = join(clone, "..", "origin");
    gitIn(clone, "checkout", "-q", "--detach");
    writeFileSync(join(origin, "b.txt"), "y");
    gitIn(origin, "add", "b.txt");
    gitIn(origin, "commit", "-q", "-m", "moved");
    const result = gitPullIn(clone, "main");
    assert.equal(result.status, 0, result.stderr);
    assert.ok(existsSync(join(clone, "b.txt")), "the stale local tip was pulled, not just checked out");
  });
});

test("gitPull refuses a detached clone mid-bisect, mid-merge, or whose commits the pinned ref would leave behind", () => {
  withClone((clone) => {
    const origin = join(clone, "..", "origin");
    gitIn(origin, "tag", "v1");
    gitIn(clone, "fetch", "-q", "--tags", "origin");
    gitIn(clone, "checkout", "-q", "v1");

    writeFileSync(join(clone, ".git", "BISECT_LOG"), "");
    const bisecting = gitPullIn(clone, "v1");
    assert.equal(bisecting.status, 3);
    assert.match(bisecting.stderr, /middle of a bisect/);
    rmSync(join(clone, ".git", "BISECT_LOG"));

    writeFileSync(join(clone, "mine.txt"), "work");
    gitIn(clone, "add", "mine.txt");
    gitIn(clone, "commit", "-q", "-m", "detached work");
    const orphaning = gitPullIn(clone, "v1");
    assert.equal(orphaning.status, 3);
    assert.match(orphaning.stderr, /no branch or tag holds: updating to v1 would leave its commits behind/);
    assert.ok(existsSync(join(clone, "mine.txt")));
  });
});

test("withoutGitLocalEnv drops what git lists as repository-local, and nothing else", () => {
  const env = withoutGitLocalEnv({ GIT_DIR: "/x", GIT_OBJECT_DIRECTORY: "/y", GIT_CONFIG_GLOBAL: "/g", PATH: "/bin" });
  assert.deepEqual(env, { GIT_CONFIG_GLOBAL: "/g", PATH: "/bin" });
});

test("hasCommand accepts a PATH entry wrapped in double quotes", () => {
  const dir = stubDir("agent-config-quoted-cmd");
  try {
    assert.equal(withPath(`"${dir}"`, () => hasCommand("agent-config-quoted-cmd")), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("withoutGitLocalEnv keeps the config git reads from the environment", () => {
  const env = withoutGitLocalEnv({ GIT_DIR: "/x", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "url.a.insteadOf", GIT_CONFIG_VALUE_0: "b", GIT_CONFIG_PARAMETERS: "'a.b=c'", PATH: "/bin" });
  assert.deepEqual(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "url.a.insteadOf", GIT_CONFIG_VALUE_0: "b", GIT_CONFIG_PARAMETERS: "'a.b=c'", PATH: "/bin" });
});

test("a child started after a variable is set sees it, even when git already ran", () => {
  const script = "import { gitOriginUrl, run } from " + JSON.stringify(envModule) + ";" +
    "gitOriginUrl(process.cwd()); process.env.LATE_VARIABLE = 'late';" +
    "process.exit(run(process.execPath, ['-e', 'process.exit(process.env.LATE_VARIABLE === \"late\" ? 0 : 7)']));";
  const result = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8", env: cleanGitEnv() });
  assert.equal(result.status, 0, result.stderr);
});

test("a tag pin on a clone that is on a branch is refused, with the command git accepts for a tag", () => {
  withClone((clone) => {
    const origin = join(clone, "..", "origin");
    gitIn(origin, "tag", "v1");
    gitIn(clone, "fetch", "-q", "--tags", "origin");
    const call = "import { refuseOtherBranch, offDefaultBranchWarning } from " + JSON.stringify(envModule) + ";" +
      "console.log(offDefaultBranchWarning(" + JSON.stringify(clone) + ", 'v1'));" +
      "try { refuseOtherBranch(" + JSON.stringify(clone) + ", 'v1'); } catch (error) { console.error(error.message); process.exit(3); }";
    const result = spawnSync(process.execPath, ["--input-type=module", "-e", call], { encoding: "utf8", env: cleanGitEnv() });
    assert.equal(result.status, 3);
    assert.match(result.stderr, /on branch main, but --repo names v1/);
    assert.match(result.stderr, /switch --detach v1/);
    assert.match(result.stdout, /switch --detach v1/);
    assert.doesNotMatch(result.stdout, /switch v1/);
  });
});

test("gitPull leaves a detached HEAD that another branch still holds, and refuses one nothing holds", () => {
  withClone((clone) => {
    const origin = join(clone, "..", "origin");
    gitIn(origin, "tag", "v1");
    gitIn(clone, "fetch", "-q", "--tags", "origin");
    writeFileSync(join(clone, "kept.txt"), "work");
    gitIn(clone, "add", "kept.txt");
    gitIn(clone, "commit", "-q", "-m", "on a branch");
    gitIn(clone, "switch", "-q", "--detach");
    const held = gitPullIn(clone, "v1");
    assert.equal(held.status, 0, held.stderr);
    assert.ok(!existsSync(join(clone, "kept.txt")), "v1 is checked out; main still holds the commit");
  });
});
