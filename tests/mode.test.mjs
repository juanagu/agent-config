// The mode (AGENTS.md, Modes): how .agents/hooks/mode.mjs resolves it, and what the session-start
// mode nudge says in each tool's answer shape.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_MODE, findProjectDir, machineModeFile, projectModeFile, readModeFile, resolveMode } from "../.agents/hooks/mode.mjs";
import { nudgeText, run } from "../.agents/hooks/mode-nudge/mode-nudge.mjs";
import { parseChoice } from "../scripts/install/prompts.mjs";

const repoDir = dirname(dirname(fileURLToPath(import.meta.url)));
const HOOK = join(repoDir, ".agents", "hooks", "mode-nudge", "mode-nudge.mjs");

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), "agent-config-mode-"));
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

test("the project's file wins, then the machine's, then startup; a broken project file means startup", (t) => {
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
  assert.deepEqual(resolveMode({ projectDir: project, home }), { mode: "startup", file: projectModeFile(project), invalid: '"relaxed"' });
});

test("the project is the nearest folder with a mode file, never above the repository's root", (t) => {
  const dir = scratch(t);
  const outer = join(dir, "outer");
  const repo = join(outer, "repo");
  const deep = join(repo, "src", "feature");
  mkdirSync(deep, { recursive: true });
  write(projectModeFile(outer), modeJson("poc"));
  mkdirSync(join(repo, ".git"));
  assert.equal(findProjectDir(deep), null, "the outer folder's mode does not leak into the repo");
  write(projectModeFile(repo), modeJson("enterprise"));
  assert.equal(findProjectDir(deep), repo);
  rmSync(join(repo, ".git"), { recursive: true });
  writeFileSync(join(repo, ".git"), "gitdir: elsewhere\n");
  assert.equal(findProjectDir(deep), repo, "a worktree's .git file is a root too");
});

test("the nudge is quiet for startup and names poc, enterprise and a broken file", () => {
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
  assert.match(broken, /holds "POC", so startup applies: tell the user/);
});

test("the hook answers in each tool's shape from the session's folder, and never fails", (t) => {
  const dir = scratch(t);
  const home = join(dir, "home");
  const project = join(dir, "project");
  mkdirSync(join(project, ".git"), { recursive: true });
  const env = { AGENT_CONFIG_MODE_HOME: home, CLAUDE_PROJECT_DIR: "" };
  assert.equal(run(["--tool", "claude"], env, project), "", "startup by default");

  write(projectModeFile(project), modeJson("poc"));
  assert.match(run(["--tool", "claude"], env, project), /^This project runs in poc mode/);
  assert.match(JSON.parse(run(["--tool", "cursor"], env, project)).additional_context, /poc mode/);
  assert.match(JSON.parse(run(["--tool", "copilot"], env, project)).additionalContext, /poc mode/);
  assert.match(JSON.parse(run(["--tool", "antigravity"], env, project)).injectSteps[0].systemMessage.systemMessage, /poc mode/);
  assert.match(run([], { ...env, CLAUDE_PROJECT_DIR: project }, dir), /poc mode/, "CLAUDE_PROJECT_DIR beats the folder");

  const script = spawnSync(process.execPath, [HOOK, "--tool", "claude"], { cwd: project, encoding: "utf8", env: { ...process.env, ...env } });
  assert.equal(script.status, 0);
  assert.match(script.stdout, /^This project runs in poc mode/);
});

test("a typed mode is a full name or its start, empty is the default, anything else is asked again", () => {
  const modes = ["poc", "startup", "enterprise"];
  assert.equal(parseChoice("", modes, "startup"), "startup");
  assert.equal(parseChoice(" POC ", modes, "startup"), "poc");
  assert.equal(parseChoice("e", modes, "startup"), "enterprise");
  assert.equal(parseChoice("st", modes, "poc"), "startup");
  assert.equal(parseChoice("x", modes, "startup"), null);
});
