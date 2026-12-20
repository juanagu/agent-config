// Context7, the MCP server the standards send an agent to for current library docs. Claude Code
// keeps user-scoped servers in ~/.claude.json, a file it rewrites while running, so the server
// is added through `claude mcp add` and the file is only ever read here.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readJson } from "./json.mjs";

export const CONTEXT7_RULE = "mcp__context7__*";
const NAME = "context7";
const URL = "https://mcp.context7.com/mcp";
const ADD_ARGS = ["mcp", "add", "--scope", "user", "--transport", "http", NAME, URL];
// What Context7's own `npx ctx7 setup` writes: an "always query Context7" rule the standards
// contradict, and a skill repeating the instructions the server already sends.
const SETUP_LEFTOVERS = [join(".claude", "rules", "context7.md"), join(".claude", "skills", "context7-mcp")];

export const ADD_COMMAND = `claude ${ADD_ARGS.join(" ")}`;

// A plugin's tools are mcp__plugin_<plugin>_<server>__<tool>; a rule names the whole server, never a partial glob.
export const PLUGIN_RULE = "mcp__plugin_context7_context7";

// Only what serves every project counts as installed: a top-level server in the active config
// file (the one under CLAUDE_CONFIG_DIR when set, else ~/.claude.json) or the enabled Context7
// plugin. A project-scope (.mcp.json) or local-scope entry serves one project, so it is reported
// as `scoped` and never stops the offer. "unknown" when the active file exists but cannot be
// read: adding a second server on a guess is worse than asking.
export function findServer(home, current, { env = process.env, cwd = process.cwd() } = {}) {
  if (Object.entries(current.enabledPlugins ?? {}).some(([id, on]) => on && id.startsWith(`${NAME}@`))) return { state: "plugin" };
  const active = join(env.CLAUDE_CONFIG_DIR || home, ".claude.json");
  const scoped = [];
  let state = "absent";
  let unreadable = null;
  if (existsSync(active)) {
    try {
      const config = readJson(active);
      if (config.mcpServers?.[NAME]) state = "server";
      if (Object.values(config.projects ?? {}).some((project) => project?.mcpServers?.[NAME])) scoped.push(`local scope in ${active}`);
    } catch {
      unreadable = [active];
    }
  }
  if (hasProjectServer(cwd)) scoped.push(join(cwd, ".mcp.json"));
  if (unreadable) return { state: "unknown", unreadable, scoped };
  return { state, scoped };
}

function hasProjectServer(cwd) {
  const file = join(cwd, ".mcp.json");
  if (!existsSync(file)) return false;
  try {
    return Boolean(readJson(file).mcpServers?.[NAME]);
  } catch {
    return false;
  }
}

// Writes the real ~/.claude.json whatever --home says; true when the server was added. On Windows an npm-installed claude is a
// .cmd that only a shell starts, and Node deprecates an args array with a shell (DEP0190), so
// it gets the command as one string.
export function register() {
  const stdio = ["ignore", "inherit", "inherit"];
  const result = process.platform === "win32" ? spawnSync(ADD_COMMAND, { stdio, shell: true }) : spawnSync("claude", ADD_ARGS, { stdio });
  return result.status === 0;
}

export function setupLeftovers(home) {
  return SETUP_LEFTOVERS.map((path) => join(home, path)).filter((path) => existsSync(path));
}
