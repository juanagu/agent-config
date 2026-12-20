// What the session-start nudges (audit-nudge, disk-nudge, mode-nudge) share: how each tool takes text into
// the session's context, and which tool was asked for. The hooks load this file when they run, so a
// missing one makes them print sibling-notice.mjs's notice instead of crashing a session.

// How each tool takes text into the session's context at start (docs/compatibility.md).
const ANSWERS = {
  claude: (text) => text,
  cursor: (text) => JSON.stringify({ additional_context: text }),
  copilot: (text) => JSON.stringify({ additionalContext: text }),
  antigravity: (text) => JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] }),
};

export const answerFor = (tool, text) => (ANSWERS[tool] ?? ANSWERS.claude)(text);

export function toolArg(argv) {
  const at = argv.indexOf("--tool");
  return at === -1 ? "claude" : argv[at + 1];
}
