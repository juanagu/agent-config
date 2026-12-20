// The protected-database rule for Cloudflare MCP tools, which never reach the shell: a call whose input
// mentions a protected database's name or id anywhere (the API `execute` tool's code, `database_id`) is
// refused. The tool is picked by `protectedDatabaseMcpTools`, a case-insensitive regular expression over
// the tool's name (the server's too, where the tool's host gives it), `cloudflare` by default.
import { CONFIG_HINT } from "./config.mjs";
import { loadDatabaseRules } from "./databases.mjs";

const DEFAULT_TOOLS = /cloudflare/i;

// A pattern the config gets wrong falls back to the default rather than guarding nothing.
function toolPattern(config) {
  if (typeof config.protectedDatabaseMcpTools !== "string") return DEFAULT_TOOLS;
  try {
    return new RegExp(config.protectedDatabaseMcpTools, "i");
  } catch {
    return DEFAULT_TOOLS;
  }
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// A name inside a longer identifier (`prod-db-staging`) is another database.
const mentions = (text, name) => new RegExp(`(?<![\\w-])${escapeRegExp(name)}(?![\\w-])`, "i").test(text);

// The reason to refuse an MCP call, or null. Costs one property read when no database is protected.
export function mcpDatabaseReason(toolName, toolInput, config, hints = []) {
  const rules = loadDatabaseRules(config);
  if (!rules.length) return null;
  const pattern = toolPattern(config);
  if (![toolName ?? "", ...hints].some((text) => pattern.test(text))) return null;
  const text = typeof toolInput === "string" ? toolInput : JSON.stringify(toolInput ?? {});
  const name = rules.flatMap((r) => [...r.names]).find((n) => mentions(text, n));
  if (!name) return null;
  return `${toolName} names ${name}, a protected database (listed in ${CONFIG_HINT}), and would act on its remote. If it is meant, ask the user to run it themselves.`;
}
