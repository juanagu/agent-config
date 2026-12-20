import { test } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { findServer, PLUGIN_RULE } from "../scripts/install/context7.mjs";
import { hasAllowRule } from "../scripts/install/settings.mjs";
import { freshDir } from "./support/fixture-clone.mjs";

const server = { mcpServers: { context7: { type: "http" } } };
const find = (home, current = {}, options = {}) => findServer(home, current, { env: {}, cwd: home, ...options });

test("findServer counts a user-scope server in the active config file and the enabled plugin, nothing narrower", (t) => {
  const home = freshDir(t);
  assert.equal(find(home).state, "absent");

  writeFileSync(join(home, ".claude.json"), JSON.stringify(server));
  assert.equal(find(home).state, "server");

  writeFileSync(join(home, ".claude.json"), JSON.stringify({ projects: { "/work/app": server } }));
  const local = find(home);
  assert.equal(local.state, "absent", "a local-scope entry serves one project");
  assert.equal(local.scoped.length, 1);

  writeFileSync(join(home, ".claude.json"), "{}");
  const project = freshDir(t);
  writeFileSync(join(project, ".mcp.json"), JSON.stringify(server));
  const scoped = find(home, {}, { cwd: project });
  assert.equal(scoped.state, "absent", "a project-scope entry serves one project");
  assert.deepEqual(scoped.scoped, [join(project, ".mcp.json")]);

  const configDir = freshDir(t);
  writeFileSync(join(configDir, ".claude.json"), JSON.stringify(server));
  assert.equal(find(home, {}, { env: { CLAUDE_CONFIG_DIR: configDir } }).state, "server");
  writeFileSync(join(home, ".claude.json"), JSON.stringify(server));
  assert.equal(find(home, {}, { env: { CLAUDE_CONFIG_DIR: freshDir(t) } }).state, "absent", "only the active file counts");

  assert.equal(find(home, { enabledPlugins: { "context7@official": true } }).state, "plugin");
  assert.equal(find(freshDir(t), { enabledPlugins: { "context7@official": false } }).state, "absent");
});

test("the plugin allow rule names the server and covers the plugin's real tool names", () => {
  const tool = "mcp__plugin_context7_context7__query-docs";
  assert.equal(PLUGIN_RULE, "mcp__plugin_context7_context7");
  assert.ok(tool.startsWith(`${PLUGIN_RULE}__`), "a server-wide rule matches every tool the server offers");
  assert.ok(hasAllowRule({ permissions: { allow: [PLUGIN_RULE] } }, PLUGIN_RULE));
});

test("an unreadable active file is unknown, and an unreadable project file does not matter", (t) => {
  const home = freshDir(t);
  writeFileSync(join(home, ".claude.json"), "{ nope");
  const found = find(home);
  assert.equal(found.state, "unknown");
  assert.deepEqual(found.unreadable, [join(home, ".claude.json")]);

  writeFileSync(join(home, ".claude.json"), "{}");
  const project = freshDir(t);
  writeFileSync(join(project, ".mcp.json"), "{ nope");
  assert.equal(find(home, {}, { cwd: project }).state, "absent");
});
