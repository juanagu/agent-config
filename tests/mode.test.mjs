// The mode (AGENTS.md, Modes): how .agents/hooks/mode.mjs resolves it, and what the session-start
// mode nudge says in each tool's answer shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_AUTONOMY, DEFAULT_MODE, GIT_UNREADABLE, findProjectDir, machineModeFile, projectModeFile, readCommittedMode, readModeFile, resolveAutonomy, resolveMode, setDeadline } from "../.agents/hooks/mode.mjs";
import { autonomyText, nudgeText, payloadFolder, run } from "../.agents/hooks/mode-nudge/mode-nudge.mjs";
import { parseChoice } from "../scripts/install/prompts.mjs";

const repoDir = dirname(dirname(fileURLToPath(import.meta.url)));
const HOOK = join(repoDir, ".agents", "hooks", "mode-nudge", "mode-nudge.mjs");

function scratch(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "agent-config-mode-")));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function write(file, content) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

const modeJson = (mode) => JSON.stringify({ mode });

test("the default is startup", () => assert.equal(DEFAULT_MODE, "startup"));

test("a mode file names a mode, is missing, or is invalid with what it holds", (t) => {
  const dir = scratch(t);
  const file = join(dir, "mode.json");
  assert.equal(readModeFile(file), null);
  for (const mode of ["poc", "startup", "enterprise"]) {
    write(file, modeJson(mode));
    assert.deepEqual(readModeFile(file), { mode });
  }
  write(file, `﻿${modeJson("poc")}`);
  assert.deepEqual(readModeFile(file), { mode: "poc" }, "a byte-order mark is dropped");
  write(file, modeJson("POC"));
  assert.deepEqual(readModeFile(file), { invalid: '"POC"' });
  write(file, "{}");
  assert.deepEqual(readModeFile(file), { invalid: "null" });
  write(file, "{oops");
  assert.deepEqual(readModeFile(file), { invalid: "not valid JSON" });
});

test("the project's file wins, then the machine's, then startup; a broken project file means startup, or the machine's enterprise", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const project = join(dir, "project");
  mkdirSync(project);
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "startup", file: null, invalid: null });

  write(machineModeFile(home), modeJson("enterprise"));
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "enterprise", file: machineModeFile(home), invalid: null });
  assert.equal(resolveMode({ projectDir: null, home }).mode, "enterprise", "no project: the machine's");

  write(projectModeFile(project), modeJson("poc"));
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "poc", file: projectModeFile(project), invalid: null });

  write(projectModeFile(project), modeJson("relaxed"));
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "enterprise", file: projectModeFile(project), invalid: '"relaxed"' }, "never laxer than the machine");
});

test("poc is never a machine default: a machine file that says poc means startup", (t) => {
  const home = join(scratch(t), "home");
  write(machineModeFile(home), modeJson("poc"));
  assert.deepEqual(resolveMode({ projectDir: null, home }), { mode: "startup", file: machineModeFile(home), invalid: '"poc"' });
});

// A real repository with one commit on main, as the guard and the nudge read trunk through git.
function gitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(join(dir, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return git;
}

function commitMode(dir, git, mode) {
  write(projectModeFile(dir), modeJson(mode));
  git("add", ".agents/mode.json");
  git("commit", "-q", "-m", "mode");
}

test("the project is its repository's root, where the guard reads the mode; outside a repo, the nearest folder with a file", (t) => {
  const dir = scratch(t);
  const outer = join(dir, "outer");
  const repo = join(outer, "repo");
  const deep = join(repo, "src", "feature");
  mkdirSync(deep, { recursive: true });
  write(projectModeFile(outer), modeJson("poc"));
  assert.equal(findProjectDir(deep), outer, "no repo: the nearest file");
  mkdirSync(join(repo, ".git"));
  assert.equal(findProjectDir(deep), repo, "the outer folder's mode does not leak into the repo");
  write(projectModeFile(join(repo, "src")), modeJson("enterprise"));
  assert.equal(findProjectDir(deep), repo, "a file in a subfolder is not the repo's");
  rmSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git"), "gitdir: elsewhere\n");
  assert.equal(findProjectDir(deep), repo, "a worktree's .git file is a root too");
  assert.equal(findProjectDir(join(dir, "nowhere")), null);
});

test("the walk stops below the home directory, which some keep in git for their dotfiles", (t) => {
  const home = join(scratch(t), "home");
  gitRepo(home);
  mkdirSync(join(home, "new-idea"));
  assert.equal(findProjectDir(join(home, "new-idea"), home), null);
  assert.equal(findProjectDir(join(home, "new-idea"), `${home}/`), null, "a trailing slash on home");
  write(projectModeFile(join(home, "new-idea")), modeJson("poc"));
  assert.equal(findProjectDir(join(home, "new-idea"), home), join(home, "new-idea"));
});

test("a tag or branch named origin/main cannot stand in for origin's trunk", (t) => {
  const repo = join(scratch(t), "repo");
  const git = gitRepo(repo);
  git("switch", "-q", "-c", "feat/x");
  commitMode(repo, git, "poc");
  git("switch", "-q", "main");
  git("tag", "origin/main", "feat/x");
  assert.equal(readCommittedMode(repo), null, "a tag");
  git("tag", "-d", "origin/main");
  git("branch", "origin/main", "feat/x");
  assert.equal(readCommittedMode(repo), null, "a local branch");
});

test("in a repository only trunk's committed copy counts, origin's before the local one", (t) => {
  const dir = scratch(t);
  const repo = join(dir, "repo");
  const git = gitRepo(repo);
  assert.equal(readCommittedMode(repo), null, "trunk has no file");
  write(projectModeFile(repo), modeJson("poc"));
  assert.equal(readCommittedMode(repo), null, "a working-tree file is not committed");
  commitMode(repo, git, "poc");
  assert.deepEqual(readCommittedMode(repo), { mode: "poc", source: "main:.agents/mode.json" });

  const clone = join(dir, "clone");
  execFileSync("git", ["clone", "-q", repo, clone]);
  const cloneGit = (...args) => execFileSync("git", ["-C", clone, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  cloneGit("config", "user.email", "t@example.com");
  cloneGit("config", "user.name", "t");
  commitMode(clone, cloneGit, "enterprise");
  assert.deepEqual(readCommittedMode(clone), { mode: "poc", source: "origin/main:.agents/mode.json" }, "origin's trunk, which only a guarded push moves");
});

test("the nudge is quiet for startup and names poc, enterprise, a broken file and a change not yet on trunk", () => {
  assert.equal(nudgeText({ mode: "startup", file: null, invalid: null }), "");
  assert.equal(nudgeText({ mode: "startup", file: "/p/.agents/mode.json", invalid: null }), "");
  const poc = nudgeText({ mode: "poc", file: "/p/.agents/mode.json", invalid: null });
  assert.match(poc, /poc mode \(from \/p\/\.agents\/mode\.json\)/);
  assert.match(poc, /AGENTS\.md → Modes/);
  assert.match(poc, /force-pushing or deleting trunk is not/);
  assert.match(poc, /outgrown poc/);
  assert.match(poc, /the user's call/);
  assert.match(nudgeText({ mode: "enterprise", file: "/m.json", invalid: null }), /enterprise column .* on top of every other rule/);
  const broken = nudgeText({ mode: "startup", file: "/p/.agents/mode.json", invalid: '"POC"' });
  assert.match(broken, /holds "POC", which is not a mode it can set .* so startup applies: tell the user/);
  const slowGit = nudgeText({ mode: "startup", file: "/p/.agents/mode.json", invalid: "unreadable (git did not answer)" });
  assert.match(slowGit, /^git could not read this project's mode from trunk \(an error or a timeout\), so startup applies for this session/);
  assert.match(nudgeText({ mode: "enterprise", file: "/p", invalid: '"x"' }), /so enterprise applies/, "a machine's enterprise survives a broken project file");
  assert.doesNotMatch(slowGit, /tell the user/, "a slow git is not a broken file");
  const pending = nudgeText({ mode: "startup", file: null, invalid: null }, "poc");
  assert.match(pending, /says poc, but trunk's copy does not: startup applies until that change lands on trunk/);
});

test("the session's folder comes from each tool's payload", () => {
  assert.equal(payloadFolder({ cwd: "/a" }), "/a");
  assert.equal(payloadFolder({ workspace_roots: ["/b"] }), "/b");
  assert.equal(payloadFolder({ workspacePaths: ["/c"] }), "/c");
  assert.equal(payloadFolder({}), null);
  assert.equal(payloadFolder(null), null);
});

test("the hook reads trunk's copy, answers in each tool's shape, and never fails", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const project = join(dir, "project");
  const git = gitRepo(project);
  const env = { AGENT_CONFIG_MODE_HOME: home, CLAUDE_PROJECT_DIR: "" };
  assert.equal(run(["--tool", "claude"], env, project), "", "startup by default");

  write(projectModeFile(project), modeJson("poc"));
  assert.match(run(["--tool", "claude"], env, project), /^The working tree's \.agents\/mode\.json says poc, but trunk's copy does not/);

  commitMode(project, git, "poc");
  assert.match(run(["--tool", "claude"], env, project), /^This project runs in poc mode/);
  assert.match(JSON.parse(run(["--tool", "cursor"], env, project)).additional_context, /poc mode/);
  assert.match(JSON.parse(run(["--tool", "copilot"], env, project)).additionalContext, /poc mode/);
  assert.match(JSON.parse(run(["--tool", "antigravity"], env, project)).injectSteps[0].systemMessage.systemMessage, /poc mode/);
  assert.match(run([], { ...env, CLAUDE_PROJECT_DIR: project }, dir), /poc mode/, "CLAUDE_PROJECT_DIR beats the process's folder");
  assert.match(run([], env, dir, { workspace_roots: [project] }), /poc mode/, "the payload's folder beats both");
  assert.equal(run([], { GIT_GUARD_HOME: home, CLAUDE_PROJECT_DIR: "" }, dir), "", "GIT_GUARD_HOME is the same home as the guard's");

  const script = spawnSync(process.execPath, [HOOK, "--tool", "cursor"], { cwd: dir, input: JSON.stringify({ workspace_roots: [project] }), encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(script.status, 0);
  assert.match(JSON.parse(script.stdout).additional_context, /^This project runs in poc mode/);
});

test("a typed mode is a full name or its start, empty is the default, anything else is asked again", () => {
  const modes = ["poc", "startup", "enterprise"];
  assert.equal(parseChoice("", modes, "startup"), "startup");
  assert.equal(parseChoice(" POC ", modes, "startup"), "poc");
  assert.equal(parseChoice("e", modes, "startup"), "enterprise");
  assert.equal(parseChoice("st", modes, "poc"), "startup");
  assert.equal(parseChoice("x", modes, "startup"), null);
});

test("a git that does not answer, or answers with an error, makes the committed mode unreadable: startup, not the machine's default", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const repo = join(dir, "repo");
  const git = gitRepo(repo);
  commitMode(repo, git, "poc");
  write(machineModeFile(home), modeJson("enterprise"));
  const path = process.env.PATH;
  process.env.PATH = "";
  try {
    const found = readCommittedMode(repo, "main");
    assert.equal(found.invalid, GIT_UNREADABLE);
    assert.equal(resolveMode({ projectDir: repo, home, readProject: () => found }).mode, "enterprise", "the machine's enterprise, never poc");
    assert.equal(resolveMode({ projectDir: repo, home: join(dir, "other"), readProject: () => found }).mode, "startup");
  } finally {
    process.env.PATH = path;
  }
  const notARepo = join(dir, "plain");
  mkdirSync(notARepo);
  assert.equal(readCommittedMode(notARepo, "main").invalid, GIT_UNREADABLE, "git's 128 is not a missing ref");
});

test("the git calls stop at the deadline a hook sets", (t) => {
  const repo = join(scratch(t), "repo");
  commitMode(repo, gitRepo(repo), "poc");
  setDeadline(0);
  try {
    assert.equal(readCommittedMode(repo, "main").invalid, GIT_UNREADABLE);
  } finally {
    setDeadline(Infinity);
  }
  assert.deepEqual(readCommittedMode(repo, "main"), { mode: "poc", source: "main:.agents/mode.json" });
});

test("the nudge names trunk's copy as its source, and reports a project file trunk lacks even when it matches the machine", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const project = join(dir, "project");
  const git = gitRepo(project);
  const env = { AGENT_CONFIG_MODE_HOME: home, CLAUDE_PROJECT_DIR: "" };
  commitMode(project, git, "poc");
  assert.match(run([], env, project), /poc mode \(from main:\.agents\/mode\.json\)/);

  const other = join(dir, "other");
  gitRepo(other);
  write(machineModeFile(home), modeJson("enterprise"));
  write(projectModeFile(other), modeJson("enterprise"));
  assert.match(run([], env, other), /enterprise mode .* The working tree's \.agents\/mode\.json says enterprise, but trunk's copy does not/);
});

// ---- merge autonomy (docs/adr/0010-merge-autonomy.md) ----

test("autonomy is a second key, asked by default, and a broken mode grants nothing", (t) => {
  const file = join(scratch(t), "mode.json");
  assert.equal(DEFAULT_AUTONOMY, "ask");
  write(file, JSON.stringify({ mode: "startup", autonomy: "merge" }));
  assert.deepEqual(readModeFile(file), { mode: "startup", autonomy: "merge" });
  assert.deepEqual(resolveAutonomy(readModeFile(file)), { autonomy: "merge", invalid: null });
  write(file, JSON.stringify({ mode: "startup", autonomy: "yes" }));
  assert.deepEqual(readModeFile(file), { mode: "startup", autonomyInvalid: '"yes"' });
  assert.deepEqual(resolveAutonomy(readModeFile(file)), { autonomy: "ask", invalid: '"yes"' });
  write(file, JSON.stringify({ mode: "relaxed", autonomy: "merge" }));
  assert.deepEqual(resolveAutonomy(readModeFile(file)), { autonomy: "ask", invalid: null }, "a broken file grants nothing");
  write(file, JSON.stringify({ autonomy: "merge" }));
  assert.deepEqual(readModeFile(file), { autonomy: "merge" });
  assert.deepEqual(resolveAutonomy(readModeFile(file)), { autonomy: "merge", invalid: null }, "a file may set autonomy alone");
  assert.deepEqual(resolveAutonomy(null), { autonomy: "ask", invalid: null });
  assert.deepEqual(resolveAutonomy({ invalid: GIT_UNREADABLE }), { autonomy: "ask", invalid: null }, "an unreadable trunk grants nothing");
});

test("the machine's file never grants autonomy, and without a mode it is still broken", (t) => {
  const home = join(scratch(t), "home");
  write(machineModeFile(home), JSON.stringify({ autonomy: "merge" }));
  assert.deepEqual(resolveMode({ projectDir: null, home }), { mode: "startup", file: machineModeFile(home), invalid: "null" });
  write(machineModeFile(home), JSON.stringify({ mode: "enterprise", autonomy: "merge" }));
  assert.deepEqual(readModeFile(machineModeFile(home), ["startup", "enterprise"]), { mode: "enterprise" });
});

test("a file that sets only autonomy leaves the mode to the machine, enterprise included", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const project = join(dir, "project");
  write(projectModeFile(project), JSON.stringify({ autonomy: "merge" }));
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "startup", file: null, invalid: null });
  write(machineModeFile(home), modeJson("enterprise"));
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "enterprise", file: machineModeFile(home), invalid: null });
  assert.match(run(["--tool", "claude"], { AGENT_CONFIG_MODE_HOME: home, CLAUDE_PROJECT_DIR: "" }, project), /enterprise mode.*grants the agent merge autonomy.*still waits for a human's approval/);
});

test("the nudge names a grant, enterprise's human approval, a bad level and a grant not yet on trunk; nothing in a poc", () => {
  const merge = { autonomy: "merge", invalid: null };
  const granted = autonomyText(merge, "startup", "origin/main:.agents/mode.json");
  assert.match(granted, /grants the agent merge autonomy \(from origin\/main:\.agents\/mode\.json\): push, open, review and merge its own PRs without asking/);
  assert.match(granted, /merge-gate/);
  assert.match(granted, /deploys to production still waits for the user/);
  assert.match(granted, /the user's call/);
  assert.doesNotMatch(granted, /human's approval/);
  assert.match(autonomyText(merge, "enterprise", "f"), /still waits for a human's approval/);
  assert.equal(autonomyText(merge, "poc", "f"), "");
  assert.equal(autonomyText({ autonomy: "ask", invalid: null }, "startup", "f"), "");
  assert.match(autonomyText({ autonomy: "ask", invalid: '"yes"' }, "startup", "f"), /sets autonomy to "yes", which is not a level it can set \(ask or merge\), so merging stays the user's call: tell the user/);
  assert.match(autonomyText({ autonomy: "ask", invalid: null }, "startup", "f", "merge"), /sets autonomy to merge, but trunk's copy does not: it applies once that change lands on trunk/);
});

test("the hook reads the grant from trunk's copy only", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const project = join(dir, "project");
  const git = gitRepo(project);
  const env = { AGENT_CONFIG_MODE_HOME: home, CLAUDE_PROJECT_DIR: "" };
  write(projectModeFile(project), JSON.stringify({ autonomy: "merge" }));
  const pending = run(["--tool", "claude"], env, project);
  assert.match(pending, /sets autonomy to merge, but trunk's copy does not/);
  assert.doesNotMatch(pending, /grants the agent/);
  git("add", ".agents/mode.json");
  git("commit", "-q", "-m", "grant");
  const granted = run(["--tool", "claude"], env, project);
  assert.match(granted, /^This project grants the agent merge autonomy \(from main:\.agents\/mode\.json\)/);
  assert.doesNotMatch(granted, /runs in/, "startup itself stays unnamed");
  write(projectModeFile(project), modeJson("startup"));
  assert.match(run(["--tool", "claude"], env, project), /grants the agent merge autonomy.*sets autonomy to ask, but trunk's copy does not/);
});
