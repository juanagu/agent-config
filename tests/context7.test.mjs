import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findServer } from "../scripts/install/context7.mjs";
import { freshDir } from "./support/fixture-clone.mjs";

const server = { mcpServers: { context7: { type: "http" } } };
const find = (home, current = {}, options = {}) => findServer(home, current, { env: {}, cwd: home, ...options });

test("findServer sees user, local and project scope, the config directory and the plugin", (t) => {
  const home = freshDir(t);
  assert.equal(find(home).state, "absent");

  writeFileSync(join(home, ".claude.json"), JSON.stringify(server));
  assert.equal(find(home).state, "server");

  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { "/work/app": server } }));
  assert.equal(find(home).state, "server", "a local-scope entry counts");

  writeFileSync(join(home, ".claude.json"), "{}");
  const project = freshDir(t);
  writeFileSync(join(project, ".mcp.json"), JSON.stringify(server));
  assert.equal(find(home, {}, { cwd: project }).state, "server", "a project-scope entry counts");

  const configDir = freshDir(t);
  writeFileSync(join(configDir, ".claude.json"), JSON.stringify(server));
  assert.equal(find(home, {}, { env: { CLAUDE_CONFIG_DIR: configDir } }).state, "server");

  assert.equal(find(home, { enabledPlugins: { "context7@official": true } }).state, "plugin");
  assert.equal(find(home, { enabledPlugins: { "context7@official": false } }).state, "absent");
});

test("an unreadable file is unknown unless another file settles it", (t) => {
  const home = freshDir(t);
  writeFileSync(join(home, ".claude.json"), "{ nope");
  const found = find(home);
  assert.equal(found.state, "unknown");
  assert.deepEqual(found.unreadable, [join(home, ".claude.json")]);

  const project = freshDir(t);
  mkdirSync(project, { recursive: true });
  writeFileSync(join(project, ".mcp.json"), JSON.stringify(server));
  assert.equal(find(home, {}, { cwd: project }).state, "server");
});
