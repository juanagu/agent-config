// The only place a tool's hook payload appears: how each tool names the shell call and its command, and
// how it is told no (docs/architecture.md, "The git guard"). `read` returns { command, cwd } or null when
// the call is not a shell command; `deny` writes the answer and returns the exit code.
const CLAUDE_SHELLS = new Set(["Bash", "PowerShell"]);
const COPILOT_SHELLS = new Set(["bash", "powershell", "Bash"]);
const ANTIGRAVITY_SHELL = "run_command";
const CLAUDE_MCP_PREFIX = "mcp__";
// Cursor's two events share one payload shape; only the event name says which call it is, so anything
// else goes through the shell rules.
const CURSOR_MCP_EVENT = "beforeMCPExecution";

// An MCP call as the database rule reads it: the tool's full name, its input, and other text that names
// the server (a URL, a launch command) which the tool pattern is tested against too.
const mcpCall = (name, input, hints = []) => ({ mcp: { name, input, hints: hints.filter((h) => typeof h === "string" && h) } });

// Copilot may hand the tool arguments over as a JSON string rather than an object.
function asObject(value) {
  if (typeof value !== "string") return value ?? {};
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

// Only PowerShell reads a line differently (backtick continuation, backslash as a path separator).
const shellOf = (toolName) => (/^powershell$/i.test(toolName ?? "") ? "powershell" : "bash");

function denyJson(payload) {
  process.stdout.write(JSON.stringify(payload));
  return 0;
}

export const ADAPTERS = {
  // PreToolUse on Bash|PowerShell. Exit 2 blocks and the stderr text is shown to the model.
  claude: {
    read: (input) => {
      if (input.tool_name?.startsWith(CLAUDE_MCP_PREFIX)) return mcpCall(input.tool_name, input.tool_input);
      if (!CLAUDE_SHELLS.has(input.tool_name)) return null;
      return { command: input.tool_input?.command ?? "", cwd: input.cwd, shell: shellOf(input.tool_name) };
    },
    deny: (reason) => {
      process.stderr.write(`${reason}\n`);
      return 2;
    },
  },
  // beforeShellExecution (`command`) and beforeMCPExecution (`tool_name`, `tool_input`, `mcp_server_name`).
  // `continue` stays true: deny this command, not the agent.
  cursor: {
    read: (input) => {
      if (input.hook_event_name === CURSOR_MCP_EVENT) return mcpCall(`${input.mcp_server_name ?? ""}__${input.tool_name}`, input.tool_input, [input.url, input.mcp_server_url, input.command]);
      return { command: input.command ?? "", cwd: input.cwd };
    },
    deny: (reason) => denyJson({ continue: true, permission: "deny", user_message: reason, agent_message: reason }),
  },
  // preToolUse (camelCase: toolName bash|powershell, toolArgs) or the PascalCase PreToolUse form, which
  // carries the Claude-shaped payload (tool_name Bash, tool_input).
  copilot: {
    read: (input) => {
      const name = input.toolName ?? input.tool_name;
      if (!COPILOT_SHELLS.has(name)) return null;
      const args = asObject(input.toolArgs ?? input.tool_input);
      return { command: args.command ?? "", cwd: input.cwd, shell: shellOf(name) };
    },
    deny: (reason) => denyJson({ permissionDecision: "deny", permissionDecisionReason: reason }),
  },
  // PreToolUse on run_command: the command is toolCall.args.CommandLine, the directory its Cwd.
  antigravity: {
    read: (input) => {
      const call = input.toolCall;
      if (call?.name !== ANTIGRAVITY_SHELL) return null;
      const args = asObject(call.args);
      return { command: args.CommandLine ?? "", cwd: args.Cwd ?? input.workspacePaths?.[0] };
    },
    deny: (reason) => denyJson({ decision: "deny", reason }),
  },
};
