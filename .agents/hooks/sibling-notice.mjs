// What the session-start nudges share: how each tool takes text into the session's context, which tool
// was asked for, loading a sibling file without crashing, the one-line notice when it is missing, and
// whether a script was run directly. It imports nothing
// from the nudges' other siblings, so it is the last file they depend on. A copy of a hook without
// this file prints nothing, since a script cannot tell it was run without it.
import { realpathSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Loaded when the hook runs rather than imported, so a missing or broken file cannot crash a session.
export async function loadSibling(specifier, baseUrl) {
  try {
    return { module: await import(new URL(specifier, baseUrl).href), file: basename(specifier) };
  } catch {
    return { module: null, file: basename(specifier) };
  }
}

// How each tool takes text into the session's context at start (docs/compatibility.md). Some tools read
// only their JSON form, so the notice goes through the same map as the nudges' own text.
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

export const missingNotice = (files) =>
  `agent-config's session nudges could not load ${files.join(", ")}: re-run the installer (node scripts/install.mjs --update, from the agent-config clone).`;

// The notice for the siblings that did not load, or "" when all did.
export function noticeFor(siblings) {
  const files = siblings.filter(({ module }) => !module).map(({ file }) => file);
  return files.length ? missingNotice(files) : "";
}

// realpath on both sides: a tool's user folder may reach the script through a junction or symlink.
export function invokedDirectly(scriptUrl, entry = process.argv[1]) {
  if (!entry) return false;
  try {
    return realpathSync(resolve(entry)) === realpathSync(fileURLToPath(scriptUrl));
  } catch {
    return false;
  }
}
