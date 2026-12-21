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

// Cursor hands the input over as a JSON string; one that does not parse is read as the text it is.
function parseInput(input) {
  if (typeof input !== "string") return input ?? {};
  try {
    return JSON.parse(input);
  } catch {
    return input;
  }
}

// Every string value and key, parsed, so an escape such as `\n` is no word character before a name.
function stringsIn(value) {
  if (typeof value === "string") return [value];
  if (typeof value === "number") return [String(value)];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  if (value && typeof value === "object") return Object.entries(value).flatMap(([k, v]) => [k, ...stringsIn(v)]);
  return [];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const message = (tool, name) =>
  `${tool} names ${name}, a protected database (listed in ${CONFIG_HINT}), and would act on its remote. If it is meant, ask the user to run it themselves.`;

const isPicked = (pattern, toolName, hints) => [toolName ?? "", ...hints].some((text) => pattern.test(text));

// Whether a call is one the rule would read with no config to say which: the default pattern's tools.
export const isDatabaseTool = (toolName, hints = []) => isPicked(DEFAULT_TOOLS, toolName, hints);

// The reason to refuse an MCP call, or null. Costs one property read when no database is protected. A
// database id is a UUID that appears nowhere by accident, so it is refused in the input of any MCP tool, which
// also covers a Cloudflare server added under a key the pattern does not match; a name is a word that can
// appear legitimately elsewhere, so it is read only in the tools the pattern picks.
export function mcpDatabaseReason(toolName, toolInput, config, hints = []) {
  const rules = loadDatabaseRules(config);
  if (!rules.length) return null;
  const texts = stringsIn(parseInput(toolInput));
  const ids = rules.flatMap((r) => [...r.names]).filter((n) => UUID.test(n));
  const id = ids.find((n) => texts.some((t) => mentions(t, n)));
  if (id) return message(toolName, id);
  if (!isPicked(toolPattern(config), toolName, hints)) return null;
  const name = rules.flatMap((r) => [...r.names]).find((n) => texts.some((t) => mentions(t, n)));
  return name ? message(toolName, name) : null;
}
