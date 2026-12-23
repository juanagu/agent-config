import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, cpSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, sep } from "node:path";
import { offerCodegraph, offerRtk } from "../scripts/install/global.mjs";
import { createLinker, removeLink } from "../scripts/install/link.mjs";
import { sha256 } from "../scripts/install/json.mjs";
import { samePath, toPosix } from "../scripts/install/paths.mjs";
import { skillLocks } from "../scripts/install/skills.mjs";
import { FIXTURE_FILES, FIXTURE_SKILLS, freshDir, makeFixtureClone } from "./support/fixture-clone.mjs";

const posix = (path) => path.split(sep).join("/");
const lstatOrNull = (path) => {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
};
const isLinkTo = (path, target) => lstatSync(path).isSymbolicLink() && realpathSync(path) === realpathSync(target);
// An agent is installed as a file symlink where the platform allows one, else as a copy.
const isAgentFrom = (path, target) => existsSync(path) && (isLinkTo(path, target) || (!lstatSync(path).isSymbolicLink() && readFileSync(path).equals(readFileSync(target))));
const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
const backupsIn = (dir) => (existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith("backup-")) : []);
const hookCommands = (settings) => (settings.hooks?.PreToolUse ?? []).flatMap((entry) => entry.hooks.map((hook) => hook.command));
const answersFile = (home) => join(home, ".config", "agent-config", "config-install.json");
// The answers without the bookkeeping every run records: the copy hashes and the import lines written.
const answers = (home) => {
  const { copies, imports, links, origins, ...rest } = readJson(answersFile(home));
  return rest;
};

// Every run decides each optional piece by
// flag, so it never waits on a prompt.
function install(clone, args, env = process.env) {
  return spawnSync(process.execPath, [join(clone, "scripts", "install.mjs"), ...args], { encoding: "utf8", env });
}

const global = (clone, home, ...extra) => install(clone, ["--global", "--home", home, ...extra]);
const project = (clone, dir, ...extra) => install(clone, ["--project", dir, ...extra]);
const claudeHome = (clone, home, ...extra) => global(clone, home, "--tool", "claude", ...extra);

// process.env with `bin` first on PATH, under whatever casing the platform's PATH key has.
function prependToPath(bin, env = process.env) {
  const pathKey = Object.keys(env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
  return { ...env, [pathKey]: `${bin}${process.platform === "win32" ? ";" : ":"}${env[pathKey]}` };
}

// An env whose PATH starts with a directory holding an executable stub of `name` that does nothing.
function withStubOnPath(t, name) {
  const bin = freshDir(t);
  if (process.platform === "win32") writeFileSync(join(bin, `${name}.cmd`), "@exit /b 0\r\n");
  else writeFileSync(join(bin, name), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  return prependToPath(bin);
}

const guardCommand = (clone, tool) => `node "${posix(clone)}/.agents/hooks/git-guard/git-guard.mjs" --tool ${tool}`;
const nudgeCommand = (clone, tool, name = "audit") => `node "${posix(clone)}/.agents/hooks/${name}-nudge/${name}-nudge.mjs" --tool ${tool}`;
const modeCommand = (clone, tool) => nudgeCommand(clone, tool, "mode");
// The mode nudge is essential, so --no-optional adds it too, and fires after /clear and /compact.
const modeEntry = (clone) => ({ matcher: "startup|clear|compact", hooks: [{ type: "command", command: modeCommand(clone, "claude"), timeout: 5 }] });
const ATTRIBUTION_OFF = { commit: "", pr: "", sessionUrl: false };
const GUARD_RELATIVE = "node .agents/hooks/git-guard/git-guard.mjs";

// ---- project mode ----

test("project mode with every tool copies the whole drop-in, without the skills' evals or this repo's tests", (t) => {
  const clone = makeFixtureClone(t);
  writeFileSync(join(clone, ".agents", "hooks", "git-guard", "git-guard.test.mjs"), "// tests\n");
  const dir = freshDir(t);
  const result = project(clone, dir);
  assert.equal(result.status, 0, result.stderr);
  for (const path of Object.keys(FIXTURE_FILES)) {
    if (path.includes("/evals/")) assert.ok(!existsSync(join(dir, path)), `${path} should not be copied`);
    else assert.equal(readFileSync(join(dir, path), "utf8"), FIXTURE_FILES[path], path);
  }
  assert.ok(!existsSync(join(dir, ".agents", "hooks", "git-guard", "git-guard.test.mjs")), "tests should not be copied");
  assert.match(result.stdout, /wrote {5}AGENTS\.md/);
  assert.match(result.stdout, /0 conflicting/);
});

test("project mode with --tool cursor copies AGENTS.md, the shared .agents pieces and .cursor only", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  assert.equal(project(clone, dir, "--tool", "cursor").status, 0);
  for (const path of ["AGENTS.md", ".agents/skills/demo-skill/SKILL.md", ".agents/hooks/git-guard/git-guard.mjs", ".cursor/hooks.json", ".cursor/agents/demo.md"]) {
    assert.ok(existsSync(join(dir, path)), path);
  }
  for (const path of ["CLAUDE.md", ".claude", ".github", ".agents/hooks.json", ".agents/agents"]) {
    assert.ok(!existsSync(join(dir, path)), `${path} should not be copied`);
  }
});

test("project mode leaves identical files alone, refuses a differing one without --force, and overwrites with it", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  assert.equal(project(clone, dir, "--tool", "claude").status, 0);
  const again = project(clone, dir, "--tool", "claude");
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /0 written, 0 merged/);

  writeFileSync(join(dir, "AGENTS.md"), "# mine\n");
  const conflict = project(clone, dir, "--tool", "claude");
  assert.equal(conflict.status, 1);
  assert.match(conflict.stdout, /conflict {2}AGENTS\.md \(differs; re-run with --force to overwrite\)/);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), "# mine\n");

  const forced = project(clone, dir, "--tool", "claude", "--force");
  assert.equal(forced.status, 0, forced.stderr);
  assert.equal(readFileSync(join(dir, "AGENTS.md"), "utf8"), FIXTURE_FILES["AGENTS.md"]);
});

test("project mode merges the git-guard entry into a project's own settings.json and hooks files, keeping the rest", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  mkdirSync(join(dir, ".claude"));
  writeJson(join(dir, ".claude", "settings.json"), { permissions: { allow: ["Bash(npm test)"] }, hooks: { PostToolUse: [{ matcher: "Edit", hooks: [{ type: "command", command: "prettier" }] }] } });
  mkdirSync(join(dir, ".cursor"));
  writeJson(join(dir, ".cursor", "hooks.json"), { version: 1, hooks: { beforeShellExecution: [{ command: "./mine.sh" }] } });
  const result = project(clone, dir, "--tool", "claude", "--tool", "cursor");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /merged {4}\.claude\/settings\.json/);
  assert.match(result.stdout, /merged {4}\.cursor\/hooks\.json/);

  const settings = readJson(join(dir, ".claude", "settings.json"));
  assert.deepEqual(settings.permissions.allow, ["Bash(npm test)"]);
  assert.equal(settings.hooks.PostToolUse[0].hooks[0].command, "prettier");
  assert.deepEqual(hookCommands(settings), [`node "$CLAUDE_PROJECT_DIR/.agents/hooks/git-guard/git-guard.mjs" --tool claude`]);
  const cursor = readJson(join(dir, ".cursor", "hooks.json"));
  assert.deepEqual(cursor.hooks.beforeShellExecution.map((entry) => entry.command), ["./mine.sh", `${GUARD_RELATIVE} --tool cursor`]);

  const again = project(clone, dir, "--tool", "claude", "--tool", "cursor");
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /0 written, 0 merged/);
  assert.deepEqual(readJson(join(dir, ".claude", "settings.json")), settings);
});

test("project mode re-points a git-guard entry a project registered from an older path", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  mkdirSync(join(dir, ".cursor"));
  writeJson(join(dir, ".cursor", "hooks.json"), { version: 1, hooks: { beforeShellExecution: [{ command: 'node "C:/old/hooks/git-guard.mjs"', timeout: 5 }] } });
  assert.equal(project(clone, dir, "--tool", "cursor").status, 0);
  assert.deepEqual(readJson(join(dir, ".cursor", "hooks.json")).hooks.beforeShellExecution, [{ command: `${GUARD_RELATIVE} --tool cursor`, timeout: 5 }]);
});

test("project mode refuses to run from a clone whose generated files are missing", (t) => {
  const clone = makeFixtureClone(t, { skip: [".cursor/agents"] });
  const dir = freshDir(t);
  const result = project(clone, dir, "--tool", "cursor");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Missing in .*: \.cursor\/agents\. Run npm run build first\./);
  assert.deepEqual(readdirSync(dir), []);
});

// ---- global mode: Claude Code ----

test("a fresh home gets the import, one entry per agent and skill, and settings from the template for Claude Code", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  const claude = join(home, ".claude");
  assert.equal(readFileSync(join(claude, "CLAUDE.md"), "utf8"), `@${posix(clone)}/CLAUDE.md\n`);
  assert.ok(!lstatSync(join(claude, "agents")).isSymbolicLink(), "the agents folder is a real directory");
  assert.ok(isAgentFrom(join(claude, "agents", "demo.md"), join(clone, ".claude", "agents", "demo.md")));
  for (const skill of FIXTURE_SKILLS) assert.ok(isLinkTo(join(claude, "skills", skill), join(clone, ".agents", "skills", skill)), skill);
  const settings = readJson(join(claude, "settings.json"));
  assert.deepEqual(hookCommands(settings), [guardCommand(clone, "claude")]);
  assert.equal(settings.permissions, undefined, "the template carries no optional piece");
  assert.equal(settings.env.ENABLE_TOOL_SEARCH, "auto");
  assert.deepEqual(backupsIn(claude), []);
  for (const other of [".cursor", ".copilot", ".gemini"]) assert.ok(!existsSync(join(home, other)), other);
});

test("a second run changes nothing and makes no backup", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const before = readFileSync(join(home, ".claude", "settings.json"), "utf8");
  const again = claudeHome(clone, home, "--no-optional");
  assert.equal(again.status, 0, again.stderr);
  assert.equal(readFileSync(join(home, ".claude", "settings.json"), "utf8"), before);
  assert.doesNotMatch(again.stdout, /Updated the import/);
  assert.deepEqual(backupsIn(join(home, ".claude")), []);
});

test("the user's own agents and CLAUDE.md lines stay; only the import line and our agents are ours", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(join(claude, "agents"), { recursive: true });
  writeFileSync(join(claude, "agents", "mine.md"), "mine");
  writeFileSync(join(claude, "CLAUDE.md"), "@C:/Users/me/Projects/claude-code-config/CLAUDE.md\n\n# my own notes\nkeep me\n");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.deepEqual(backupsIn(claude), []);
  assert.equal(readFileSync(join(claude, "agents", "mine.md"), "utf8"), "mine");
  assert.ok(isAgentFrom(join(claude, "agents", "demo.md"), join(clone, ".claude", "agents", "demo.md")));
  assert.equal(readFileSync(join(claude, "CLAUDE.md"), "utf8"), `@${posix(clone)}/CLAUDE.md\n\n# my own notes\nkeep me\n`);
});

test("an agents folder that an older install linked whole becomes a real folder with one entry per agent", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  const oldClone = join(home, "old-clone-agents");
  mkdirSync(oldClone);
  writeFileSync(join(oldClone, "old.md"), "old");
  mkdirSync(claude);
  symlinkSync(oldClone, join(claude, "agents"), "junction");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.ok(!lstatSync(join(claude, "agents")).isSymbolicLink());
  assert.deepEqual(readdirSync(join(claude, "agents")), ["demo.md"]);
  assert.equal(readFileSync(join(oldClone, "old.md"), "utf8"), "old", "the old clone is untouched");
});

test("an agent the clone no longer has is removed from the user folder; a user's file with the same name was backed up first", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(join(claude, "agents"), { recursive: true });
  writeFileSync(join(claude, "agents", "demo.md"), "the user's own demo");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.ok(isAgentFrom(join(claude, "agents", "demo.md"), join(clone, ".claude", "agents", "demo.md")));
  const [backup] = backupsIn(claude);
  assert.ok(backup, "a differing file of the user's is kept in the backup");
  assert.equal(readFileSync(join(claude, backup, "demo.md"), "utf8"), "the user's own demo");

  rmSync(join(clone, ".claude", "agents", "demo.md"));
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(join(claude, "agents", "demo.md")));
  assert.match(result.stdout, /Removed agents the clone no longer has: demo\.md/);
});

// A link to a folder that is then removed: a dangling link to `target`.
function danglingLink(path, target) {
  mkdirSync(target, { recursive: true });
  symlinkSync(target, path, "junction");
  rmSync(target, { recursive: true });
}

test("the link to a skill the clone dropped is removed", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  rmSync(join(clone, ".agents", "skills", "other-skill"), { recursive: true });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!lstatOrNull(join(skills, "other-skill")));
  assert.match(result.stdout, /Removed broken skill links: other-skill/);
});

test("a dangling link of the user's where an agent copy was recorded neither stops the install nor is removed", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const agents = join(home, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  const path = join(agents, "dropped.md");
  danglingLink(path, join(home, "unmounted-drive", "dropped"));
  mkdirSync(dirname(answersFile(home)), { recursive: true });
  writeJson(answersFile(home), { copies: { [posix(path)]: "0".repeat(64) } });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatOrNull(path)?.isSymbolicLink());
  assert.doesNotMatch(result.stdout, /Removed agents.*dropped\.md/);
});

test("a dangling link the record does not hold is left and listed, even one shaped like an install's", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  mkdirSync(skills, { recursive: true });
  danglingLink(join(skills, "branch-skill"), join(home, "worktrees", "my-config-wt-x", ".agents", "skills", "branch-skill"));
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatOrNull(join(skills, "branch-skill"))?.isSymbolicLink());
  assert.match(result.stdout, /Left broken links the installer has no record of, in .*skills: branch-skill\./);
});

test("a link the user pointed elsewhere keeps its record's old target, so it stays theirs across runs", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const path = join(home, ".claude", "skills", "demo-skill");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  rmSync(path);
  const own = join(home, "drive", ".mine", "skills", "demo-skill");
  mkdirSync(own, { recursive: true });
  symlinkSync(own, path, "junction");
  const current = makeFixtureClone(t, { skip: [".claude/skills/demo-skill", ".agents/skills/demo-skill"] });
  assert.equal(claudeHome(current, home, "--no-optional").status, 0);
  rmSync(own, { recursive: true });
  const result = claudeHome(current, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatOrNull(path)?.isSymbolicLink());
});

test("a link the user re-pointed at a path the installer once linked is theirs, even once it dangles", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const path = join(skills, "demo-skill");
  rmSync(path);
  // Shaped like an install's link, so only the recorded target tells it apart.
  danglingLink(path, join(home, "unmounted-drive", ".my-tools", "skills", "demo-skill"));
  const current = makeFixtureClone(t, { skip: [".claude/skills/demo-skill", ".agents/skills/demo-skill"] });
  const result = claudeHome(current, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatOrNull(path)?.isSymbolicLink());
});

test("an agent copied earlier is replaced by a link without a backup once file links work", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const agents = join(home, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  const content = readFileSync(join(clone, ".claude", "agents", "demo.md"));
  writeFileSync(join(agents, "demo.md"), content);
  mkdirSync(dirname(answersFile(home)), { recursive: true });
  writeJson(answersFile(home), { copies: { [posix(join(agents, "demo.md"))]: createHash("sha256").update(content).digest("hex") } });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  if (!lstatOrNull(join(agents, "demo.md"))?.isSymbolicLink()) return t.skip("file links need a privilege here");
  assert.doesNotMatch(result.stdout, /Replaced files were moved/);
});

test("links an earlier install made from a clone since removed (a worktree, a moved clone) are swept, whatever it was named", (t) => {
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  const earlier = makeFixtureClone(t);
  assert.equal(claudeHome(earlier, home, "--no-optional").status, 0);
  assert.ok(lstatOrNull(join(skills, "other-skill"))?.isSymbolicLink());
  rmSync(earlier, { recursive: true, force: true });
  const current = makeFixtureClone(t, { skip: [".claude/skills/other-skill", ".agents/skills/other-skill"] });
  const result = claudeHome(current, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!lstatOrNull(join(skills, "other-skill")));
  assert.ok(isLinkTo(join(skills, "demo-skill"), join(current, ".agents", "skills", "demo-skill")));
  assert.match(result.stdout, /Removed broken skill links: other-skill/);
});

test("another clone's recorded skill and agent links stay when this clone lacks the name", (t) => {
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  const agents = join(home, ".claude", "agents");
  const other = makeFixtureClone(t);
  writeFileSync(join(other, ".claude", "agents", "extra.md"), "---\nname: extra\ndescription: x\nmodel: sonnet\n---\nbody\n");
  assert.equal(claudeHome(other, home, "--no-optional").status, 0);
  const current = makeFixtureClone(t, { skip: [".claude/skills/other-skill", ".agents/skills/other-skill"] });
  const result = claudeHome(current, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(isLinkTo(join(skills, "other-skill"), join(other, ".agents", "skills", "other-skill")), "the other clone's skill link stays");
  assert.ok(isAgentFrom(join(agents, "extra.md"), join(other, ".claude", "agents", "extra.md")), "the other clone's agent stays");
});

test("a link to a dropped skill that the user re-pointed, or one the record does not hold, stays", (t) => {
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  const earlier = makeFixtureClone(t);
  assert.equal(claudeHome(earlier, home, "--no-optional").status, 0);
  const own = join(home, "mine", "other-skill");
  mkdirSync(own, { recursive: true });
  rmSync(join(skills, "other-skill"));
  symlinkSync(own, join(skills, "other-skill"), "junction");
  const current = makeFixtureClone(t, { skip: [".claude/skills/other-skill", ".agents/skills/other-skill"] });
  assert.equal(claudeHome(current, home, "--no-optional").status, 0);
  assert.ok(isLinkTo(join(skills, "other-skill"), own));
});

test("a link the user re-pointed, for a skill the clone still has, is left with a message and not replaced", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const path = join(home, ".claude", "skills", "demo-skill");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const fork = join(home, "mine", "demo-skill");
  mkdirSync(fork, { recursive: true });
  rmSync(path);
  symlinkSync(fork, path, "junction");
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(isLinkTo(path, fork));
  assert.match(result.stdout, /Left .*demo-skill: you pointed it elsewhere/);
  assert.ok(!backupsIn(join(home, ".claude")).length);
});

test("an edited copy of an agent the clone dropped is kept and listed, and an unedited one is removed", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const agents = join(home, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  writeFileSync(join(agents, "edited.md"), "my changes");
  writeFileSync(join(agents, "plain.md"), "as written");
  mkdirSync(dirname(answersFile(home)), { recursive: true });
  writeJson(answersFile(home), { copies: { [posix(join(agents, "edited.md"))]: hash("as written"), [posix(join(agents, "plain.md"))]: hash("as written") },
    origins: { [posix(join(agents, "edited.md"))]: posix(join(clone, ".claude", "agents", "edited.md")), [posix(join(agents, "plain.md"))]: posix(join(clone, ".claude", "agents", "plain.md")) } });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(agents, "edited.md"), "utf8"), "my changes");
  assert.ok(!existsSync(join(agents, "plain.md")));
  assert.match(result.stdout, /Left agents the clone no longer has, since you edited them, in .*agents: edited\.md/);
  const again = claudeHome(clone, home, "--no-optional");
  assert.doesNotMatch(again.stdout, /since you edited them/, "listed once, then forgotten");
});

test("a dangling link of the user's own, in the skills or agents folder, is left alone", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const skills = join(home, ".claude", "skills");
  const agents = join(home, ".claude", "agents");
  mkdirSync(skills, { recursive: true });
  mkdirSync(agents, { recursive: true });
  danglingLink(join(skills, "my-skill"), join(home, "unmounted-drive", "my-skill"));
  danglingLink(join(agents, "my-agent.md"), join(home, "unmounted-drive", "my-agent"));
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(lstatOrNull(join(skills, "my-skill"))?.isSymbolicLink());
  assert.ok(lstatOrNull(join(agents, "my-agent.md"))?.isSymbolicLink());
  assert.doesNotMatch(result.stdout, /Removed.*(my-skill|my-agent)/);
  assert.match(result.stdout, /Left broken links the installer has no record of, in .*skills: my-skill\./);
  assert.match(result.stdout, /Left broken links the installer has no record of, in .*agents: my-agent\.md\./);
});

test("an existing settings.json that already has the hook, the mode nudge and attribution is left byte for byte", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), { model: "opus", attribution: ATTRIBUTION_OFF, hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: guardCommand(clone, "claude") }] }], SessionStart: [modeEntry(clone)] } });
  const before = readFileSync(join(claude, "settings.json"), "utf8");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.equal(readFileSync(join(claude, "settings.json"), "utf8"), before);
});

test("a git-guard entry from the old claude-code-config install is re-pointed at this clone, and its shell-only matcher widened to MCP tools", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), {
    model: "opus",
    hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: 'node "C:/Users/me/.claude/hooks/git-guard.mjs"' }] }, { matcher: "Bash", hooks: [{ type: "command", command: "rtk hook claude" }] }] },
  });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  const settings = readJson(join(claude, "settings.json"));
  assert.equal(settings.model, "opus");
  assert.deepEqual(hookCommands(settings), [guardCommand(clone, "claude"), "rtk hook claude"]);
  assert.equal(settings.hooks.PreToolUse[0].matcher, "Bash|PowerShell|mcp__.*");
  assert.match(result.stdout, /Updated .*settings\.json/);
});

test("--no-optional adds only the git-guard hook to an existing settings.json, and keeps no answers", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), { model: "opus" });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const settings = readJson(join(claude, "settings.json"));
  assert.equal(settings.model, "opus");
  assert.deepEqual(hookCommands(settings), [guardCommand(clone, "claude")]);
  assert.equal(settings.permissions, undefined);
  assert.deepEqual(answers(home), {});
});

test("--yes merges the rtk hook and the CodeGraph and Context7 rules once, and keeps no answers", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), { permissions: { allow: ["Read"] } });
  // --yes adds the rtk hook only when rtk is on PATH, so the run gets a stub instead of the machine's.
  const env = withStubOnPath(t, "rtk");
  const run = () => install(clone, ["--global", "--home", home, "--tool", "claude", "--yes"], env);
  assert.equal(run().status, 0);
  assert.equal(run().status, 0);
  const settings = readJson(join(claude, "settings.json"));
  assert.deepEqual(settings.permissions.allow, ["Read", "mcp__codegraph__*", "mcp__context7__*"]);
  assert.deepEqual(hookCommands(settings).filter((command) => command.includes("rtk")), ["rtk hook claude"]);
  assert.equal(hookCommands(settings).filter((command) => command.includes("git-guard")).length, 1);
  assert.deepEqual(answers(home), {});
});

test("explicit --rtk and --no-codegraph beat the defaults and are remembered, on a fresh home too", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), {});
  assert.equal(claudeHome(clone, home, "--rtk", "--no-codegraph", "--no-context7").status, 0);
  const settings = readJson(join(claude, "settings.json"));
  assert.ok(hookCommands(settings).includes("rtk hook claude"));
  assert.equal(settings.permissions, undefined);
  assert.deepEqual(answers(home), { rtk: true, codegraph: false, context7: false, context7Rule: false, context7Migrated: true });

  const fresh = freshDir(t);
  assert.equal(claudeHome(clone, fresh, "--no-rtk", "--no-codegraph", "--no-context7").status, 0);
  const created = readJson(join(fresh, ".claude", "settings.json"));
  assert.equal(created.permissions, undefined, "--no-codegraph and --no-context7 are honoured when settings.json is created");
  assert.deepEqual(hookCommands(created), [guardCommand(clone, "claude")]);
  assert.deepEqual(answers(fresh), { rtk: false, codegraph: false, context7: false, context7Rule: false, context7Migrated: true });
});

// Every run here sets --home, so the server is never added for real: the installer prints the
// command instead, and still adds the allow rule.
test("--context7 adds the allow rule once and prints the command the server needs under another --home", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const first = claudeHome(clone, home, "--no-rtk", "--no-codegraph", "--context7");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /--home is not your home directory .*the Context7 server was not looked for or added .* claude mcp add --scope user --transport http context7 https:\/\/mcp\.context7\.com\/mcp/);
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"]);
  assert.deepEqual(answers(home), { rtk: false, codegraph: false, context7Rule: true });

  assert.equal(claudeHome(clone, home, "--no-rtk", "--no-codegraph", "--context7").status, 0);
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"]);
});

// The home is a temp dir posing as the real one, and a stub `claude` (a .cmd on Windows, the form
// an npm install leaves) records what it was called with.
function stubClaudeAtRealHome(t, exitCode = 0) {
  const home = freshDir(t);
  const bin = freshDir(t);
  const record = join(bin, "args.txt");
  if (process.platform === "win32") writeFileSync(join(bin, "claude.cmd"), `@echo %*> "${record}"\r\n@exit /b ${exitCode}\r\n`);
  else writeFileSync(join(bin, "claude"), `#!/bin/sh\necho "$@" > "${record}"\nexit ${exitCode}\n`, { mode: 0o755 });
  const env = prependToPath(bin, { ...process.env, HOME: home, USERPROFILE: home });
  const clone = makeFixtureClone(t);
  const run = (...extra) => install(clone, ["--global", "--home", home, "--tool", "claude", "--no-rtk", "--no-codegraph", ...extra], env);
  return { home, record, run };
}

test("--context7 at the real home runs claude mcp add, and names the leftovers of Context7's own setup", (t) => {
  const { home, record, run } = stubClaudeAtRealHome(t);
  mkdirSync(join(home, ".claude", "rules"), { recursive: true });
  writeFileSync(join(home, ".claude", "rules", "context7.md"), "always\n");
  const result = run("--context7");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(record, "utf8").trim(), "mcp add --scope user --transport http context7 https://mcp.context7.com/mcp");
  assert.doesNotMatch(result.stdout, /Context7 was not added/);
  assert.doesNotMatch(result.stderr, /DEP0190/);
  assert.match(result.stdout, /Context7's own setup left .*context7\.md/);
  assert.ok(existsSync(join(home, ".claude", "rules", "context7.md")), "the user's file is named, not deleted");
});

test("without a terminal or a flag, Context7 is not added; a server already there gets its allow rule", (t) => {
  const { home, record, run } = stubClaudeAtRealHome(t);
  assert.equal(run().status, 0);
  assert.ok(!existsSync(record), "claude mcp add must not run unasked");
  assert.equal(readJson(join(home, ".claude", "settings.json")).permissions, undefined);

  writeJson(join(home, ".claude.json"), { mcpServers: { context7: { type: "http", url: "https://mcp.context7.com/mcp" } } });
  assert.equal(run().status, 0);
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"]);
});

test("a Context7 server already in ~/.claude.json gets only the allow rule, and nothing once both are there", (t) => {
  const { home, record, run } = stubClaudeAtRealHome(t);
  writeJson(join(home, ".claude.json"), { mcpServers: { context7: { type: "http", url: "https://mcp.context7.com/mcp" } } });
  const result = run("--context7");
  assert.equal(result.status, 0, result.stderr);
  assert.doesNotMatch(result.stdout, /Context7 was not added/);
  assert.ok(!existsSync(record), "the server is there, so claude mcp add must not run");
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"]);

  const again = run("--no-context7");
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"], "a later no removes nothing");
});

test("a yes to the rule alone is not a yes to the server, and --no-context7 declines the server and the rule", (t) => {
  const { home, record, run } = stubClaudeAtRealHome(t);
  const claudeJson = join(home, ".claude.json");
  writeJson(claudeJson, { mcpServers: { context7: { type: "http" } } });
  assert.equal(run("--context7").status, 0);
  assert.equal(answers(home).context7Rule, true);
  assert.equal(answers(home).context7, undefined);

  writeJson(claudeJson, {});
  assert.equal(run().status, 0);
  assert.ok(!existsSync(record), "the earlier yes was to the rule, so the server is not re-added");

  const other = stubClaudeAtRealHome(t);
  assert.equal(other.run("--no-context7").status, 0);
  assert.equal(answers(other.home).context7, false);
  assert.equal(answers(other.home).context7Rule, false);
  writeJson(join(other.home, ".claude.json"), { mcpServers: { context7: { type: "http" } } });
  assert.equal(other.run().status, 0);
  assert.equal(readJson(join(other.home, ".claude", "settings.json")).permissions, undefined, "no rule against the earlier no");
});

test("an earlier no saved before the rule had its own question still reads as a no to the rule", (t) => {
  const { home, run } = stubClaudeAtRealHome(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { context7: false });
  writeJson(join(home, ".claude.json"), { mcpServers: { context7: { type: "http" } } });
  assert.equal(run().status, 0);
  assert.equal(readJson(join(home, ".claude", "settings.json")).permissions, undefined);
});
test("a no to the server saved after the migration leaves the rule question open", (t) => {
  const { home, run } = stubClaudeAtRealHome(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { context7: false, context7Migrated: true });
  writeJson(join(home, ".claude.json"), { mcpServers: { context7: { type: "http" } } });
  assert.equal(run().status, 0);
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"], "the rule is still offered, and a known server defaults it to yes");
});

test("an old single answer is copied into the rule's own key once, and marked", (t) => {
  const { home, run } = stubClaudeAtRealHome(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { context7: false });
  writeJson(join(home, ".claude.json"), { mcpServers: { context7: { type: "http" } } });
  assert.equal(run().status, 0);
  assert.deepEqual(answers(home), { rtk: false, codegraph: false, context7: false, context7Rule: false, context7Migrated: true });
});

test("an old no to the server stays the server answer, and an old yes is forgotten", (t) => {
  const { home, run } = stubClaudeAtRealHome(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { context7: false });
  assert.equal(run().status, 0);
  assert.equal(answers(home).context7, false, "the declined third-party server is not asked again");
  assert.equal(answers(home).context7Rule, false);
});

test("an old yes may have meant the rule alone: it migrates to the rule, and the absent server is not added unasked", (t) => {
  const { home, record, run } = stubClaudeAtRealHome(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { context7: true });
  assert.equal(run().status, 0);
  assert.ok(!existsSync(record), "claude mcp add must not run on an old yes");
  assert.deepEqual(answers(home), { rtk: false, codegraph: false, context7Rule: true, context7Migrated: true });
});

test("a failed claude mcp add writes no rule and keeps no yes, so the next run asks again", (t) => {
  const { home, run } = stubClaudeAtRealHome(t, 1);
  const first = run("--context7");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /claude mcp add failed: Context7 was not added/);
  assert.equal(readJson(join(home, ".claude", "settings.json")).permissions, undefined);
  assert.equal(answers(home).context7, undefined);
});

test("an unreadable ~/.claude.json is unknown: the server is not added and the rule alone is offered", (t) => {
  const { home, record, run } = stubClaudeAtRealHome(t);
  writeFileSync(join(home, ".claude.json"), "{ not json");
  const result = run("--context7");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Could not read .*\.claude\.json.*Context7 server was not added/);
  assert.ok(!existsSync(record));
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).permissions.allow, ["mcp__context7__*"]);
  assert.equal(answers(home).context7Rule, true);
});

test("an earlier no to the git-guard hook is honoured under --no-optional", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), {});
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { gitGuard: false });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.deepEqual(readJson(join(claude, "settings.json")), { attribution: ATTRIBUTION_OFF, hooks: { SessionStart: [modeEntry(clone)] } });
});

test("an existing settings.json without attribution gets it under --no-optional, and a fresh one gets it too", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), { model: "opus" });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(join(claude, "settings.json")).attribution, ATTRIBUTION_OFF);
  assert.match(result.stdout, /Updated .*settings\.json/);

  const fresh = freshDir(t);
  assert.equal(claudeHome(clone, fresh, "--no-optional").status, 0);
  assert.deepEqual(readJson(join(fresh, ".claude", "settings.json")).attribution, ATTRIBUTION_OFF);
});

test("attribution values the user set are kept, and only the missing keys are added", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), { attribution: { commit: "Reviewed-by: me" } });
  assert.equal(claudeHome(clone, home, "--yes", "--no-codegraph", "--no-context7").status, 0);
  assert.deepEqual(readJson(join(claude, "settings.json")).attribution, { commit: "Reviewed-by: me", pr: "", sessionUrl: false });
});

test("an includeCoAuthoredBy the user set, true or false, is their choice: no attribution is added", (t) => {
  const clone = makeFixtureClone(t);
  for (const value of [true, false]) {
    const home = freshDir(t);
    mkdirSync(join(home, ".claude"));
    writeJson(join(home, ".claude", "settings.json"), { includeCoAuthoredBy: value });
    assert.equal(claudeHome(clone, home, "--yes", "--no-codegraph", "--no-context7").status, 0);
    const written = readJson(join(home, ".claude", "settings.json"));
    assert.equal(written.attribution, undefined, String(value));
    assert.equal(written.includeCoAuthoredBy, value);
  }
});

test("an earlier no to attribution is honoured under --no-optional", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".claude"));
  writeJson(join(home, ".claude", "settings.json"), { model: "opus" });
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { attribution: false });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.equal(readJson(join(home, ".claude", "settings.json")).attribution, undefined);
});

test("a global run warns about a missing git user.email with the noreply command, and is not failed by it", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  for (const flag of ["--no-optional", "--yes"]) {
    const result = claudeHome(clone, home, flag);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /git has no global user\.email/);
    assert.match(result.stderr, /git config --global user\.email "<id>\+<login>@users\.noreply\.github\.com"/);
    assert.ok(!existsSync(join(home, ".gitconfig")), `${flag} never writes .gitconfig`);
  }

  const named = freshDir(t);
  writeFileSync(join(named, ".gitconfig"), "[user]\n\temail = 1+me@users.noreply.github.com\n");
  assert.doesNotMatch(claudeHome(clone, named, "--no-optional").stderr, /user\.email/);
});

test("a settings.json with a BOM is read; one that is not JSON stops the run before anything is moved or linked", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(join(claude, "agents"), { recursive: true });
  writeFileSync(join(claude, "agents", "mine.md"), "mine");
  writeFileSync(join(claude, "settings.json"), "\ufeff{}");
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);

  const home2 = freshDir(t);
  const claude2 = join(home2, ".claude");
  mkdirSync(join(claude2, "agents"), { recursive: true });
  writeFileSync(join(claude2, "agents", "mine.md"), "mine");
  writeFileSync(join(claude2, "settings.json"), "{ oops");
  const result = claudeHome(clone, home2, "--no-optional");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /settings\.json is not valid JSON/);
  assert.deepEqual(readdirSync(join(claude2, "agents")), ["mine.md"]);
  assert.ok(!existsSync(join(claude2, "CLAUDE.md")));
  assert.deepEqual(backupsIn(claude2), []);
});

test("--yes adds no rtk hook when rtk is not on PATH; an explicit --rtk adds it and says so", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeJson(join(claude, "settings.json"), {});
  const noPath = { ...process.env, PATH: "", Path: "" };
  const quiet = install(clone, ["--global", "--home", home, "--tool", "claude", "--yes"], noPath);
  assert.equal(quiet.status, 0, quiet.stderr);
  assert.ok(!hookCommands(readJson(join(claude, "settings.json"))).includes("rtk hook claude"));
  assert.ok(hookCommands(readJson(join(claude, "settings.json"))).some((command) => command.includes("git-guard")));

  const explicit = install(clone, ["--global", "--home", home, "--tool", "claude", "--rtk", "--no-codegraph"], noPath);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.ok(hookCommands(readJson(join(claude, "settings.json"))).includes("rtk hook claude"));
  assert.match(explicit.stdout, /rtk is not on PATH/);
});

// ---- global mode: the other tools ----

test("Cursor gets one entry per agent and skill and an absolute beforeShellExecution hook, merged once", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const cursor = join(home, ".cursor");
  mkdirSync(cursor);
  writeJson(join(cursor, "hooks.json"), { version: 1, hooks: { beforeShellExecution: [{ command: "./mine.sh" }], stop: [{ command: "./done.sh" }] } });
  const result = global(clone, home, "--tool", "cursor");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(isAgentFrom(join(cursor, "agents", "demo.md"), join(clone, ".cursor", "agents", "demo.md")));
  for (const skill of FIXTURE_SKILLS) assert.ok(isLinkTo(join(cursor, "skills", skill), join(clone, ".agents", "skills", skill)), skill);
  const hooks = readJson(join(cursor, "hooks.json"));
  assert.equal(hooks.version, 1);
  assert.deepEqual(hooks.hooks.stop, [{ command: "./done.sh" }]);
  assert.deepEqual(hooks.hooks.beforeShellExecution, [{ command: "./mine.sh" }, { command: guardCommand(clone, "cursor"), timeout: 30 }]);
  assert.match(result.stdout, /User Rules/);

  const before = readFileSync(join(cursor, "hooks.json"), "utf8");
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  assert.equal(readFileSync(join(cursor, "hooks.json"), "utf8"), before);
  assert.ok(!existsSync(join(home, ".claude")));
});

test("a hook registration from a previous clone location is re-pointed for Cursor, Copilot and Antigravity", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".cursor"));
  writeJson(join(home, ".cursor", "hooks.json"), { version: 1, hooks: { beforeShellExecution: [{ command: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool cursor', timeout: 30 }] } });
  mkdirSync(join(home, ".copilot", "hooks"), { recursive: true });
  writeJson(join(home, ".copilot", "hooks", "git-guard.json"), { version: 1, hooks: { preToolUse: [{ type: "command", bash: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool copilot', powershell: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool copilot' }] } });
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeJson(join(home, ".gemini", "config", "hooks.json"), { "git-guard": { PreToolUse: [{ matcher: "run_command", hooks: [{ type: "command", command: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool antigravity' }] }] } });
  const result = global(clone, home, "--tool", "cursor", "--tool", "copilot", "--tool", "antigravity");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(join(home, ".cursor", "hooks.json")).hooks.beforeShellExecution, [{ command: guardCommand(clone, "cursor"), timeout: 30 }]);
  const copilot = readJson(join(home, ".copilot", "hooks", "git-guard.json")).hooks.preToolUse[0];
  assert.equal(copilot.bash, guardCommand(clone, "copilot"));
  assert.equal(copilot.powershell, guardCommand(clone, "copilot"));
  assert.equal(readJson(join(home, ".gemini", "config", "hooks.json"))["git-guard"].PreToolUse[0].hooks[0].command, guardCommand(clone, "antigravity"));
});

test("a Cursor guard entry loses the git-and-gh-only matcher it was installed with, and keeps any other", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const file = join(home, ".cursor", "hooks.json");
  mkdirSync(join(home, ".cursor"));
  const entry = (matcher) => ({ command: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool cursor', matcher, timeout: 15 });
  writeJson(file, { version: 1, hooks: { beforeShellExecution: [entry(String.raw`\b(git|gh)\b`)] } });
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  assert.deepEqual(readJson(file).hooks.beforeShellExecution, [{ command: guardCommand(clone, "cursor"), timeout: 15 }]);

  writeJson(file, { version: 1, hooks: { beforeShellExecution: [entry("git")] } });
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  assert.equal(readJson(file).hooks.beforeShellExecution[0].matcher, "git", "a matcher the user chose is theirs");
});

test("a Cursor install that predates the MCP hook gets beforeMCPExecution, and keeps its own", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const file = join(home, ".cursor", "hooks.json");
  mkdirSync(join(home, ".cursor"));
  const old = { command: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool cursor', timeout: 15 };
  writeJson(file, { version: 1, hooks: { beforeShellExecution: [old] } });
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  assert.deepEqual(readJson(file).hooks.beforeMCPExecution, [{ command: guardCommand(clone, "cursor"), timeout: 30 }]);
});

test("a Cursor user's own beforeMCPExecution hook keeps its place and the guard is appended", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const file = join(home, ".cursor", "hooks.json");
  mkdirSync(join(home, ".cursor"));
  const old = { command: 'node "C:/old/.agents/hooks/git-guard/git-guard.mjs" --tool cursor', timeout: 15 };
  const own = { command: "node my-audit.js" };
  writeJson(file, { version: 1, hooks: { beforeShellExecution: [old], beforeMCPExecution: [own] } });
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  const guard = { command: guardCommand(clone, "cursor"), timeout: 30 };
  assert.deepEqual(readJson(file).hooks.beforeMCPExecution, [own, guard]);
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  assert.deepEqual(readJson(file).hooks.beforeMCPExecution, [own, guard], "a second run adds nothing");
});

test("Copilot gets a copy of AGENTS.md that follows the clone until the user edits it, the agents and skills, and its hook file", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const copilot = join(home, ".copilot");
  const instructions = join(copilot, "copilot-instructions.md");
  assert.equal(global(clone, home, "--tool", "copilot").status, 0);
  assert.equal(readFileSync(instructions, "utf8"), FIXTURE_FILES["AGENTS.md"]);
  assert.ok(isAgentFrom(join(copilot, "agents", "demo.agent.md"), join(clone, ".github", "agents", "demo.agent.md")));
  for (const skill of FIXTURE_SKILLS) assert.ok(isLinkTo(join(copilot, "skills", skill), join(clone, ".agents", "skills", skill)), skill);
  const hooks = readJson(join(copilot, "hooks", "git-guard.json"));
  assert.deepEqual(hooks, { version: 1, hooks: { preToolUse: [{ type: "command", bash: guardCommand(clone, "copilot"), powershell: guardCommand(clone, "copilot") }] } });

  writeFileSync(join(clone, "AGENTS.md"), "# Standards v2\n");
  const refreshed = global(clone, home, "--tool", "copilot");
  assert.equal(refreshed.status, 0, refreshed.stderr);
  assert.equal(readFileSync(instructions, "utf8"), "# Standards v2\n", "an unedited copy follows the clone");
  assert.match(refreshed.stdout, /Updated .*copilot-instructions\.md/);

  writeFileSync(instructions, "# mine\n");
  writeFileSync(join(clone, "AGENTS.md"), "# Standards v3\n");
  const kept = global(clone, home, "--tool", "copilot");
  assert.equal(kept.status, 0, kept.stderr);
  assert.equal(readFileSync(instructions, "utf8"), "# mine\n", "an edited copy is the user's");
  assert.match(kept.stdout, /copilot-instructions\.md was edited by you and is left alone/);
});

test("Antigravity gets ~/.gemini/AGENTS.md, one entry per agent under config/agents, antigravity-cli/skills links and the merged hook", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const gemini = join(home, ".gemini");
  assert.equal(global(clone, home, "--tool", "antigravity").status, 0);
  assert.equal(readFileSync(join(gemini, "AGENTS.md"), "utf8"), FIXTURE_FILES["AGENTS.md"]);
  assert.ok(isAgentFrom(join(gemini, "config", "agents", "demo.md"), join(clone, ".agents", "agents", "demo.md")));
  for (const skill of FIXTURE_SKILLS) assert.ok(isLinkTo(join(gemini, "antigravity-cli", "skills", skill), join(clone, ".agents", "skills", skill)), skill);
  const hooks = readJson(join(gemini, "config", "hooks.json"));
  assert.deepEqual(hooks["git-guard"].PreToolUse[0].hooks[0].command, guardCommand(clone, "antigravity"));
});

test("with no --tool every tool is installed, and a Claude-style $VAR path is made absolute too", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const result = global(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  for (const dir of [".claude", ".cursor", ".copilot", ".gemini"]) assert.ok(existsSync(join(home, dir)), dir);
  assert.deepEqual(hookCommands(readJson(join(home, ".claude", "settings.json"))), [guardCommand(clone, "claude")]);
});

// ---- arguments ----

test("--global with --project, an unknown tool and an unknown option each fail with a message and touch nothing", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  for (const [args, message] of [
    [["--global", "--project", home], /--global and --project cannot be combined/],
    [["--global", "--home", home, "--tool", "codex"], /Unknown tool codex/],
    [["--global", "--home", home, "--bogus"], /Unknown option --bogus/],
  ]) {
    const result = install(clone, args);
    assert.equal(result.status, 1, args.join(" "));
    assert.match(result.stderr, message);
  }
  assert.deepEqual(readdirSync(home), []);
});

test("--help prints both modes", (t) => {
  const clone = makeFixtureClone(t);
  const result = install(clone, ["--help"]);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /--project \[dir\]/);
  assert.match(result.stdout, /--global/);
  assert.match(result.stdout, /--tool <name>/);
});

// ---- the second review pass ----

test("re-pointing touches only the guard's own hook event: a permission rule and a Stop hook that name the script are kept", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  const allow = ["Bash(node ~/.claude/hooks/git-guard.mjs:*)", "Read"];
  const stop = [{ matcher: "", hooks: [{ type: "command", command: "node ~/.claude/hooks/git-guard.mjs --log" }] }];
  writeJson(join(claude, "settings.json"), {
    permissions: { allow },
    hooks: { PreToolUse: [{ matcher: "Bash|PowerShell", hooks: [{ type: "command", command: 'node "C:/Users/me/.claude/hooks/git-guard.mjs"' }] }], Stop: stop },
  });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const settings = readJson(join(claude, "settings.json"));
  assert.deepEqual(settings.permissions.allow, allow);
  assert.deepEqual(settings.hooks.Stop, stop);
  assert.deepEqual(hookCommands(settings), [guardCommand(clone, "claude")]);
});

test("a Cursor hooks.json whose only mention of the guard is a stop hook still gets the beforeShellExecution entry", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const cursor = join(home, ".cursor");
  mkdirSync(cursor);
  const stop = [{ command: "node C:/old/.agents/hooks/git-guard/git-guard.mjs --report" }];
  writeJson(join(cursor, "hooks.json"), { version: 1, hooks: { stop } });
  assert.equal(global(clone, home, "--tool", "cursor").status, 0);
  const hooks = readJson(join(cursor, "hooks.json"));
  assert.deepEqual(hooks.hooks.stop, stop);
  assert.deepEqual(hooks.hooks.beforeShellExecution, [{ command: guardCommand(clone, "cursor"), timeout: 30 }]);
});

test("a clone at a directory not named after the repo keeps one import line across runs, and a path with a space is replaced", (t) => {
  const source = makeFixtureClone(t);
  const clone = join(freshDir(t, "cfg-"), "my cfg");
  cpSync(source, clone, { recursive: true });
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  writeFileSync(join(claude, "CLAUDE.md"), "@C:/Users/John Smith/Projects/claude-code-config/CLAUDE.md\n# notes\n");
  for (let i = 0; i < 2; i++) assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const content = readFileSync(join(claude, "CLAUDE.md"), "utf8");
  assert.equal(content, `@${posix(clone)}/CLAUDE.md\n# notes\n`);
  assert.equal(readJson(answersFile(home)).imports[posix(join(claude, "CLAUDE.md"))], `@${posix(clone)}/CLAUDE.md`);
});

test("a run that fails on a later tool keeps the hashes of the copies an earlier tool wrote", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeFileSync(join(home, ".gemini", "config", "hooks.json"), "{ oops");
  const result = global(clone, home, "--tool", "copilot", "--tool", "antigravity");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /hooks\.json is not valid JSON/);
  const instructions = posix(join(home, ".copilot", "copilot-instructions.md"));
  assert.ok(readJson(answersFile(home)).copies[instructions], "the Copilot copy's hash was saved before Antigravity failed");
});

test("a fresh settings.json honours an earlier no to the git guard, and gets the hook under --yes", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(answersFile(home), { gitGuard: false });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const declined = readJson(join(home, ".claude", "settings.json"));
  assert.deepEqual(hookCommands(declined), []);
  assert.equal(declined.env.ENABLE_TOOL_SEARCH, "auto", "the template's other settings are still written");

  const fresh = freshDir(t);
  assert.equal(claudeHome(clone, fresh, "--yes", "--no-codegraph").status, 0);
  assert.ok(hookCommands(readJson(join(fresh, ".claude", "settings.json"))).includes(guardCommand(clone, "claude")));
});

test("samePath treats a trailing slash, and on Windows a case difference, as the same directory; --home uses it", (t) => {
  assert.ok(samePath(`${homedir()}${sep}`, homedir()));
  assert.ok(samePath(join(homedir(), "x", ".."), homedir()));
  if (process.platform === "win32") assert.ok(samePath(homedir().toLowerCase(), homedir().toUpperCase()));
  assert.ok(!samePath(join(homedir(), "elsewhere"), homedir()));

  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const result = install(clone, ["--global", "--home", `${home}${sep}`, "--tool", "claude", "--no-optional"]);
  assert.equal(result.status, 0, result.stderr);
});

test("samePath sees through a symlink, and compares a path that does not exist by its spelling", (t) => {
  const real = realpathSync(freshDir(t));
  const link = join(freshDir(t), "home-link");
  symlinkSync(real, link, "junction");
  assert.ok(samePath(link, real));
  assert.ok(samePath(`${link}${sep}`, real));
  assert.ok(!samePath(link, join(real, "elsewhere")));
  assert.ok(samePath(join(real, "missing"), `${join(real, "missing")}${sep}`));
  assert.ok(!samePath(join(real, "missing"), join(real, "other")));
});

test("a third-party skill gives way to the clone's of that name; the rest, linked ones included, and the CLI's list are named, never removed", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const skillsDir = join(home, ".claude", "skills");
  const shared = join(home, ".agents", "skills");
  const [ours] = FIXTURE_SKILLS;
  for (const folder of [join(skillsDir, ours), join(skillsDir, "copied"), join(shared, "linked"), join(shared, ours)]) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "third party");
  }
  symlinkSync(join(shared, "linked"), join(skillsDir, "linked"), "junction");
  const lock = join(home, ".agents", ".skill-lock.json");
  writeJson(lock, { skills: { [ours]: {}, copied: {}, linked: {}, "already-gone": {} } });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(isLinkTo(join(skillsDir, ours), join(clone, ".agents", "skills", ours)));
  assert.equal(readFileSync(join(home, ".claude", backupsIn(join(home, ".claude"))[0], ours, "SKILL.md"), "utf8"), "third party");
  const listed = result.stderr.split("\n").map((line) => line.trim()).filter((line) => line.startsWith(home));
  assert.deepEqual(listed.sort(), [join(skillsDir, "copied"), join(shared, "linked"), join(shared, ours), lock].sort());
  for (const path of listed) assert.ok(existsSync(path), path);
});

test("leftover third-party skills are found whatever --tool says, and a skill the user pointed at their fork is not one", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const fork = join(freshDir(t), "forked");
  const copied = join(home, ".claude", "skills", "copied");
  for (const folder of [fork, copied, join(home, ".cursor", "skills"), join(home, ".agents")]) mkdirSync(folder, { recursive: true });
  symlinkSync(fork, join(home, ".cursor", "skills", "forked"), "junction");
  writeJson(join(home, ".agents", ".skill-lock.json"), { skills: { copied: {}, forked: {} } });
  const result = global(clone, home, "--tool", "cursor", "--no-optional", "--skip-skills");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /--skip-skills does nothing now/);
  assert.ok(result.stderr.includes(copied), result.stderr);
  assert.ok(!result.stderr.includes(fork), result.stderr);
});

test("the skills CLI's list is also read from the XDG state folder", (t) => {
  const stateHome = freshDir(t);
  mkdirSync(join(stateHome, "skills"));
  const file = join(stateHome, "skills", ".skill-lock.json");
  writeJson(file, { skills: { demo: {} } });
  assert.deepEqual(skillLocks(freshDir(t), stateHome), [{ file, names: ["demo"] }]);
  assert.deepEqual(skillLocks(freshDir(t), undefined), []);
});

test("removeLink removes a symlink to a directory, and nothing it points at", (t) => {
  const target = freshDir(t);
  writeFileSync(join(target, "kept.md"), "x");
  const link = join(freshDir(t), "agents");
  symlinkSync(target, link, "junction");
  removeLink(link);
  assert.equal(lstatOrNull(link), null);
  assert.deepEqual(readdirSync(target), ["kept.md"]);
});

test("a null attribution counts as absent, so it is offered and filled in", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".claude"));
  writeJson(join(home, ".claude", "settings.json"), { attribution: null });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  assert.deepEqual(readJson(join(home, ".claude", "settings.json")).attribution, ATTRIBUTION_OFF);
});

test("the git identity warning is the last thing a run prints, after the closing line", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const log = join(freshDir(t), "out.log");
  const fd = openSync(log, "w");
  let status;
  try {
    ({ status } = spawnSync(process.execPath, [join(clone, "scripts", "install.mjs"), "--global", "--home", home, "--tool", "claude", "--no-optional"], { stdio: ["ignore", fd, fd] }));
  } finally {
    closeSync(fd);
  }
  assert.equal(status, 0);
  const output = readFileSync(log, "utf8");
  assert.ok(output.indexOf("Start a new session") < output.indexOf("git has no global user.email"), output);
});

test("a decided --rtk or --codegraph never probes PATH; an undecided one does", async () => {
  const probed = [];
  const probe = (name) => (probed.push(name), true);
  const prompter = { decide: (_key, value) => value, confirm: async (_key, _question, fallback) => fallback };
  await offerRtk({}, prompter, { rtk: false, yes: false }, probe);
  await offerCodegraph({}, prompter, { codegraph: false }, probe);
  assert.deepEqual(probed, []);
  await offerCodegraph({}, prompter, { codegraph: null }, probe);
  await offerRtk({}, prompter, { rtk: null, yes: false }, probe);
  assert.deepEqual(probed, ["codegraph", "rtk"]);
});

// ---- the weekly dependency-audit nudge ----

const diskCommand = (clone, tool) => nudgeCommand(clone, tool, "disk");
const diskEntry = (clone) => ({ matcher: "startup", hooks: [{ type: "command", command: diskCommand(clone, "claude"), timeout: 5 }] });
const sessionStartCommands = (settings) => (settings.hooks?.SessionStart ?? []).flatMap((entry) => entry.hooks.map((hook) => hook.command));

test("Claude Code gets the nudge as a SessionStart hook once, beside the user's own, under --yes", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  const mine = { matcher: "startup", hooks: [{ type: "command", command: "echo hello" }] };
  writeJson(join(claude, "settings.json"), { hooks: { SessionStart: [mine] } });
  for (let i = 0; i < 2; i++) assert.equal(claudeHome(clone, home, "--yes", "--no-codegraph").status, 0);
  const settings = readJson(join(claude, "settings.json"));
  assert.deepEqual(sessionStartCommands(settings), ["echo hello", nudgeCommand(clone, "claude"), diskCommand(clone, "claude"), modeCommand(clone, "claude")]);
  assert.deepEqual(settings.hooks.SessionStart[1], { matcher: "startup", hooks: [{ type: "command", command: nudgeCommand(clone, "claude"), timeout: 5 }] });
  assert.deepEqual(settings.hooks.SessionStart[2], diskEntry(clone));
  assert.deepEqual(settings.hooks.SessionStart[3], modeEntry(clone));
  assert.ok(hookCommands(settings).includes(guardCommand(clone, "claude")), "the git guard is still added");
});

test("a run without a terminal adds the nudges by default; --no-optional keeps only the mode nudge, a --no-*-nudge leaves its nudge out, and the no is remembered", (t) => {
  const clone = makeFixtureClone(t);
  const byDefault = freshDir(t);
  assert.equal(claudeHome(clone, byDefault, "--no-rtk", "--no-codegraph").status, 0);
  assert.deepEqual(sessionStartCommands(readJson(join(byDefault, ".claude", "settings.json"))), [nudgeCommand(clone, "claude"), diskCommand(clone, "claude"), modeCommand(clone, "claude")]);

  const core = freshDir(t);
  assert.equal(claudeHome(clone, core, "--no-optional").status, 0);
  assert.deepEqual(readJson(join(core, ".claude", "settings.json")).hooks.SessionStart, [modeEntry(clone)]);

  const declined = freshDir(t);
  assert.equal(claudeHome(clone, declined, "--no-audit-nudge", "--no-disk-nudge", "--no-mode-nudge", "--no-rtk", "--no-codegraph").status, 0);
  assert.equal(answers(declined).auditNudge, false);
  assert.equal(answers(declined).diskNudge, false);
  assert.equal(answers(declined).modeNudge, false);
  assert.equal(claudeHome(clone, declined).status, 0, "a later run without the flag");
  assert.equal(readJson(join(declined, ".claude", "settings.json")).hooks.SessionStart, undefined);
});

test("a nudge entry from an earlier clone is re-pointed at this one, even under --no-optional", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  const old = 'node "C:/old/.agents/hooks/audit-nudge/audit-nudge.mjs" --tool claude';
  const oldDisk = 'node "C:/old/.agents/hooks/disk-nudge/disk-nudge.mjs" --tool claude';
  const oldMode = 'node "C:/old/.agents/hooks/mode-nudge/mode-nudge.mjs" --tool claude';
  const hooks = (...commands) => commands.map((command) => ({ type: "command", command, timeout: 9 }));
  writeJson(join(claude, "settings.json"), { hooks: { SessionStart: [{ matcher: "startup", hooks: hooks(old, oldDisk, oldMode) }] } });
  assert.equal(claudeHome(clone, home, "--no-optional").status, 0);
  const settings = readJson(join(claude, "settings.json"));
  assert.deepEqual(settings.hooks.SessionStart, [{ matcher: "startup", hooks: hooks(nudgeCommand(clone, "claude"), diskCommand(clone, "claude"), modeCommand(clone, "claude")) }]);
});

test("Cursor, Copilot and Antigravity get the nudge in their own session-start shape, once, keeping the rest", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".cursor"));
  writeJson(join(home, ".cursor", "hooks.json"), { version: 1, hooks: { sessionStart: [{ command: "./mine.sh" }] } });
  const tools = ["--tool", "cursor", "--tool", "copilot", "--tool", "antigravity"];
  for (let i = 0; i < 2; i++) assert.equal(global(clone, home, ...tools).status, 0);

  const cursor = readJson(join(home, ".cursor", "hooks.json"));
  assert.deepEqual(cursor.hooks.sessionStart, [{ command: "./mine.sh" }, { command: nudgeCommand(clone, "cursor"), timeout: 5 }, { command: diskCommand(clone, "cursor"), timeout: 5 }, { command: modeCommand(clone, "cursor"), timeout: 5 }]);
  assert.equal(cursor.hooks.beforeShellExecution[0].command, guardCommand(clone, "cursor"));

  const copilot = readJson(join(home, ".copilot", "hooks", "audit-nudge.json"));
  const command = nudgeCommand(clone, "copilot");
  assert.deepEqual(copilot, { version: 1, hooks: { sessionStart: [{ type: "command", bash: command, powershell: command, timeoutSec: 5 }] } });
  const diskCopilot = diskCommand(clone, "copilot");
  assert.deepEqual(readJson(join(home, ".copilot", "hooks", "disk-nudge.json")), { version: 1, hooks: { sessionStart: [{ type: "command", bash: diskCopilot, powershell: diskCopilot, timeoutSec: 5 }] } });
  const modeCopilot = modeCommand(clone, "copilot");
  assert.deepEqual(readJson(join(home, ".copilot", "hooks", "mode-nudge.json")), { version: 1, hooks: { sessionStart: [{ type: "command", bash: modeCopilot, powershell: modeCopilot, timeoutSec: 5 }] } });
  assert.equal(readJson(join(home, ".copilot", "hooks", "git-guard.json")).hooks.sessionStart, undefined, "the guard's file stays the guard's");

  const antigravity = readJson(join(home, ".gemini", "config", "hooks.json"));
  assert.deepEqual(antigravity["audit-nudge"], { SessionStart: [{ type: "command", command: nudgeCommand(clone, "antigravity"), timeout: 5 }] });
  assert.deepEqual(antigravity["disk-nudge"], { SessionStart: [{ type: "command", command: diskCommand(clone, "antigravity"), timeout: 5 }] });
  assert.deepEqual(antigravity["mode-nudge"], { SessionStart: [{ type: "command", command: modeCommand(clone, "antigravity"), timeout: 5 }] });
  assert.equal(antigravity["git-guard"].PreToolUse[0].hooks[0].command, guardCommand(clone, "antigravity"));
});

test("--no-audit-nudge takes out only the nudge's own hook from a group the user shares, and keeps the group", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const claude = join(home, ".claude");
  mkdirSync(claude);
  const mine = { type: "command", command: "echo mine" };
  const nudgeHook = { type: "command", command: 'node "C:/old/.agents/hooks/audit-nudge/audit-nudge.mjs" --tool claude' };
  writeJson(join(claude, "settings.json"), { hooks: { SessionStart: [{ matcher: "startup", hooks: [nudgeHook, mine] }, { matcher: "startup", hooks: [nudgeHook] }] } });
  mkdirSync(join(home, ".gemini", "config"), { recursive: true });
  writeJson(join(home, ".gemini", "config", "hooks.json"), { "audit-nudge": { SessionStart: [{ hooks: [{ ...nudgeHook }, { type: "command", command: "./mine.sh" }] }] } });
  const result = global(clone, home, "--tool", "claude", "--tool", "antigravity", "--no-audit-nudge", "--no-disk-nudge", "--no-mode-nudge", "--no-rtk", "--no-codegraph");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(join(claude, "settings.json")).hooks.SessionStart, [{ matcher: "startup", hooks: [mine] }]);
  assert.deepEqual(readJson(join(home, ".gemini", "config", "hooks.json"))["audit-nudge"], { SessionStart: [{ hooks: [{ type: "command", command: "./mine.sh" }] }] });
});

test("--no-audit-nudge keeps Copilot's nudge file when the user added hooks of their own to it", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  assert.equal(global(clone, home, "--tool", "copilot").status, 0);
  const file = join(home, ".copilot", "hooks", "audit-nudge.json");
  const withMine = readJson(file);
  const mine = { type: "command", bash: "./mine.sh", powershell: "./mine.ps1" };
  withMine.hooks.sessionStart.push(mine);
  withMine.hooks.sessionEnd = [mine];
  writeJson(file, withMine);
  assert.equal(global(clone, home, "--tool", "copilot", "--no-audit-nudge").status, 0);
  assert.deepEqual(readJson(file), { version: 1, hooks: { sessionStart: [mine], sessionEnd: [mine] } });
  assert.ok(existsSync(join(home, ".copilot", "hooks", "disk-nudge.json")), "the disk nudge's own file is untouched");
});

test("--no-disk-nudge takes out only the disk nudge, everywhere, and records the no", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  assert.equal(global(clone, home, "--no-rtk", "--no-codegraph").status, 0);
  const result = global(clone, home, "--no-disk-nudge", "--no-rtk", "--no-codegraph");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(sessionStartCommands(readJson(join(home, ".claude", "settings.json"))), [nudgeCommand(clone, "claude"), modeCommand(clone, "claude")]);
  assert.deepEqual(readJson(join(home, ".cursor", "hooks.json")).hooks.sessionStart, [{ command: nudgeCommand(clone, "cursor"), timeout: 5 }, { command: modeCommand(clone, "cursor"), timeout: 5 }]);
  assert.ok(!existsSync(join(home, ".copilot", "hooks", "disk-nudge.json")), "Copilot's disk nudge file is deleted");
  assert.ok(existsSync(join(home, ".copilot", "hooks", "audit-nudge.json")));
  const antigravity = readJson(join(home, ".gemini", "config", "hooks.json"));
  assert.equal(antigravity["disk-nudge"], undefined);
  assert.ok(antigravity["audit-nudge"]);
  assert.equal(answers(home).diskNudge, false);
  assert.equal(global(clone, home, "--no-rtk", "--no-codegraph").status, 0);
  assert.deepEqual(sessionStartCommands(readJson(join(home, ".claude", "settings.json"))), [nudgeCommand(clone, "claude"), modeCommand(clone, "claude")], "the remembered no keeps it out");
});

test("--no-audit-nudge takes an installed nudge out of every tool's file, keeps the rest, and records the no", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  assert.equal(global(clone, home, "--no-rtk", "--no-codegraph").status, 0);
  const claudeSettings = join(home, ".claude", "settings.json");
  assert.deepEqual(sessionStartCommands(readJson(claudeSettings)), [nudgeCommand(clone, "claude"), diskCommand(clone, "claude"), modeCommand(clone, "claude")]);
  const copilotNudge = join(home, ".copilot", "hooks", "audit-nudge.json");
  assert.ok(existsSync(copilotNudge));

  const result = global(clone, home, "--no-audit-nudge", "--no-disk-nudge", "--no-mode-nudge", "--no-rtk", "--no-codegraph");
  assert.equal(result.status, 0, result.stderr);
  const settings = readJson(claudeSettings);
  assert.equal(settings.hooks.SessionStart, undefined);
  assert.deepEqual(hookCommands(settings), [guardCommand(clone, "claude")]);
  const cursor = readJson(join(home, ".cursor", "hooks.json"));
  assert.equal(cursor.hooks.sessionStart, undefined);
  assert.equal(cursor.hooks.beforeShellExecution[0].command, guardCommand(clone, "cursor"));
  assert.ok(!existsSync(copilotNudge), "Copilot's nudge-only file is deleted");
  const antigravity = readJson(join(home, ".gemini", "config", "hooks.json"));
  assert.equal(antigravity["audit-nudge"], undefined);
  assert.ok(antigravity["git-guard"]);
  assert.equal(answers(home).auditNudge, false);

  assert.equal(global(clone, home, "--no-rtk", "--no-codegraph").status, 0);
  assert.equal(readJson(claudeSettings).hooks.SessionStart, undefined, "the remembered no keeps it out");
});

// ---- the mode (AGENTS.md, Modes) ----

const modeFileIn = (dir) => join(dir, ".agents", "mode.json");
const machineModeIn = (home) => join(home, ".config", "agent-config", "mode.json");

test("--project --mode writes the project's mode and copies the resolver the guard reads it with", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  const result = project(clone, dir, "--tool", "claude", "--mode", "poc");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readJson(modeFileIn(dir)), { mode: "poc" });
  assert.ok(existsSync(join(dir, ".agents", "hooks", "mode.mjs")));
  assert.match(result.stdout, /Set the project's mode to poc/);
  assert.doesNotMatch(result.stdout, /copy does not/, "no trunk to land on outside a repository");

  assert.equal(project(clone, dir, "--tool", "claude").status, 0, "a run without --mode");
  assert.deepEqual(readJson(modeFileIn(dir)), { mode: "poc" }, "keeps the mode");
  assert.equal(project(clone, dir, "--tool", "claude", "--mode", "enterprise").status, 0);
  assert.deepEqual(readJson(modeFileIn(dir)), { mode: "enterprise" }, "--mode changes it");

  writeFileSync(modeFileIn(dir), JSON.stringify({ mode: "enterprise", autonomy: "merge" }));
  assert.equal(project(clone, dir, "--tool", "claude", "--mode", "startup").status, 0);
  assert.deepEqual(readJson(modeFileIn(dir)), { mode: "startup", autonomy: "merge" }, "a new mode keeps the merge autonomy");
});

test("--project into a folder inside a repository writes the mode at the repository's root, where it is read", (t) => {
  const clone = makeFixtureClone(t);
  const repo = freshDir(t);
  mkdirSync(join(repo, ".git"));
  const sub = join(repo, "packages", "app");
  mkdirSync(sub, { recursive: true });
  const result = project(clone, sub, "--tool", "claude", "--mode", "poc");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /is inside the repository at .*: its mode lives at the root/);
  assert.deepEqual(readJson(modeFileIn(repo)), { mode: "poc" });
  assert.ok(!existsSync(modeFileIn(sub)));
});

test("in a repository, every run says how to land a mode trunk does not have yet, until it lands", (t) => {
  const clone = makeFixtureClone(t);
  const repo = freshDir(t);
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "init");
  const first = project(clone, repo, "--tool", "claude", "--mode", "poc");
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /says poc, but main's copy does not: commit it on main\. Until then, the mode on main applies/);
  assert.match(project(clone, repo, "--tool", "claude").stdout, /says poc, but main's copy does not/, "a re-run still says it");
  git("add", ".agents/mode.json");
  git("commit", "-q", "-m", "mode");
  assert.doesNotMatch(project(clone, repo, "--tool", "claude").stdout, /copy does not/);
});

test("poc is never the machine default: --global --mode poc fails before anything is touched", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const result = claudeHome(clone, home, "--mode", "poc");
  assert.equal(result.status, 1);
  assert.match(result.stderr, /poc is set per project \(--project\), never as the machine default/);
  assert.deepEqual(readdirSync(home), []);
});

test("a mode file that names no mode is reported, and --mode replaces it", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  mkdirSync(join(dir, ".agents"));
  writeFileSync(modeFileIn(dir), '{"mode":"POC"}');
  const result = project(clone, dir, "--tool", "claude");
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /holds "POC", not a mode it can set, so startup applies until it is fixed/);
  assert.equal(project(clone, dir, "--tool", "claude", "--mode", "poc").status, 0);
  assert.deepEqual(readJson(modeFileIn(dir)), { mode: "poc" });
});

test("without --mode or a terminal nothing is written, and the run says startup applies", (t) => {
  const clone = makeFixtureClone(t);
  const dir = freshDir(t);
  const result = project(clone, dir, "--tool", "claude");
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!existsSync(modeFileIn(dir)));
  assert.match(result.stdout, /No file sets the project's mode, so startup applies; --mode <poc\|startup\|enterprise> sets it/);

  const home = freshDir(t);
  const global_ = claudeHome(clone, home, "--no-optional");
  assert.equal(global_.status, 0, global_.stderr);
  assert.ok(!existsSync(machineModeIn(home)));
  assert.match(global_.stdout, /No file sets this machine's default mode, so startup applies/);
});

test("a project run without an answer names the mode that applies: the machine's enterprise, not startup", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  mkdirSync(join(home, ".config", "agent-config"), { recursive: true });
  writeJson(join(home, ".config", "agent-config", "mode.json"), { mode: "enterprise" });
  const result = install(clone, ["--project", freshDir(t), "--yes"], { ...process.env, AGENT_CONFIG_MODE_HOME: home });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No file sets the project's mode, so enterprise applies/);
});

test("--global --mode writes the machine's default, and an unknown mode fails before anything is touched", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  assert.equal(claudeHome(clone, home, "--no-optional", "--mode", "enterprise").status, 0);
  assert.deepEqual(readJson(machineModeIn(home)), { mode: "enterprise" });

  const untouched = freshDir(t);
  const bad = claudeHome(clone, untouched, "--mode", "relaxed");
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /Unknown mode relaxed\. Known: poc, startup, enterprise/);
  assert.deepEqual(readdirSync(untouched), []);
});

test("a copy with no recorded origin is never removed, whoever made it, and keeps its record", (t) => {
  const dir = freshDir(t);
  const source = join(freshDir(t), "agents");
  mkdirSync(source);
  writeFileSync(join(dir, "old.md"), "old");
  const copies = { [toPosix(join(dir, "old.md"))]: sha256("old") };
  const linker = createLinker(dir, copies, {}, {}, {});
  assert.equal(linker.forgetCopy(join(dir, "old.md"), source), "unattributed");
  assert.ok(existsSync(join(dir, "old.md")));
  assert.ok(toPosix(join(dir, "old.md")) in copies, "its record stays");
  assert.equal(linker.forgetCopy(join(dir, "unrecorded.md"), source), false);
});

test("two clones sharing the answers file: one run leaves the other's legacy copy and lists it", (t) => {
  const clone = makeFixtureClone(t);
  const home = freshDir(t);
  const agents = join(home, ".claude", "agents");
  mkdirSync(agents, { recursive: true });
  const hash = (text) => createHash("sha256").update(text).digest("hex");
  writeFileSync(join(agents, "legacy.md"), "as written");
  mkdirSync(dirname(answersFile(home)), { recursive: true });
  writeJson(answersFile(home), { copies: { [posix(join(agents, "legacy.md"))]: hash("as written") } });
  const result = claudeHome(clone, home, "--no-optional");
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(agents, "legacy.md"), "utf8"), "as written");
  assert.match(result.stdout, /Copies with no recorded clone, left in place, in .*agents: legacy\.md/);
  assert.ok(posix(join(agents, "legacy.md")) in readJson(answersFile(home)).copies, "its record stays");
});

test("a copy is forgotten only by the clone that made it", (t) => {
  const dir = freshDir(t);
  const [mine, theirs] = [join(freshDir(t), "agents"), join(freshDir(t), "agents")];
  for (const folder of [mine, theirs]) mkdirSync(folder);
  writeFileSync(join(mine, "a.md"), "a");
  writeFileSync(join(theirs, "b.md"), "b");
  const [copies, origins] = [{}, {}];
  const linker = createLinker(dir, copies, {}, {}, origins);
  linker.copy(join(dir, "a.md"), join(mine, "a.md"));
  linker.copy(join(dir, "b.md"), join(theirs, "b.md"));
  assert.equal(linker.forgetCopy(join(dir, "b.md"), mine), false);
  assert.ok(existsSync(join(dir, "b.md")), "another clone's copy stays");
  assert.equal(linker.forgetCopy(join(dir, "a.md"), mine), "removed");
  assert.ok(!existsSync(join(dir, "a.md")));
});
