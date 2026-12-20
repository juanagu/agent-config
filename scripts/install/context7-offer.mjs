// The Context7 step of the Claude Code install: the server and the rule that lets its tools run
// without a prompt are two questions with an answer of their own each, since a yes to the rule
// alone must not later read as consent to add the server.
import * as context7 from "./context7.mjs";
import { hasCommand } from "./env.mjs";
import { isRealHome } from "./paths.mjs";
import * as settings from "./settings.mjs";

const SERVER_KEY = "context7";
const RULE_KEY = "context7Rule";
// Written with the first server answer in the new format, or when an old one is carried over, so
// a "no to the server" saved from then on, which leaves the rule question open, is never read
// as an old answer again.
const MIGRATED_KEY = "context7Migrated";

// Before the rule had its own question, one answer covered both: a saved no to the server was a
// no to the rule. Carried over once, into the rule's own key; a yes may have meant the rule alone, so the server is asked again, while a no stays the server answer.
function migrateSingleAnswer(prompter) {
  const old = prompter.earlier(SERVER_KEY);
  if (old === null || prompter.earlier(MIGRATED_KEY) !== null) return;
  if (prompter.earlier(RULE_KEY) === null) prompter.decide(RULE_KEY, old);
  if (old) prompter.forget(SERVER_KEY);
  prompter.decide(MIGRATED_KEY, true);
}

// Adding the server sends queries to a third party, so it takes a yes (typed, --context7 or
// --yes). Without a terminal, only the rule is added, for a server already there. Under another
// --home the real ~/.claude.json is neither read nor written, so only the rule is offered there.
export async function offerContext7(current, prompter, flags, home) {
  warnLeftovers(home);
  migrateSingleAnswer(prompter);
  const real = isRealHome(home);
  const found = real ? context7.findServer(home, current) : { state: "elsewhere" };
  const rule = found.state === "plugin" ? context7.PLUGIN_RULE : context7.CONTEXT7_RULE;
  const allowed = settings.hasAllowRule(current, rule);
  if (allowed && found.state !== "absent") return false;

  const addsServer = found.state === "absent";
  if (addsServer && found.scoped?.length) console.log(`Context7 is configured for one project only (${found.scoped.join(", ")}), so the user-scoped server is still offered.`);
  const key = addsServer ? SERVER_KEY : RULE_KEY;
  const question = addsServer
    ? "Add Context7, an MCP server for current library docs (no key needed), and allow its tools without a prompt?"
    : "Allow the Context7 MCP tools without a prompt?";
  const known = found.state === "server" || found.state === "plugin";
  const add = flags.context7 !== null ? decideFlag(prompter, key, flags.context7) : await prompter.confirm(key, question, known);
  if (prompter.earlier(SERVER_KEY) !== null) prompter.decide(MIGRATED_KEY, true);
  if (!add) return false;

  if (addsServer && !registerServer()) {
    prompter.forget(key);
    return false;
  }
  if (!addsServer) explainWhyNoServer(found, home);
  if (allowed) return false;
  settings.addAllowRule(current, rule);
  return true;
}

// --no-context7 declines the server and the rule, whichever question is asked now.
function decideFlag(prompter, key, value) {
  if (!value) {
    prompter.decide(SERVER_KEY, false);
    prompter.decide(RULE_KEY, false);
  }
  return prompter.decide(key, value);
}

// A failure writes no rule and keeps no yes, so the next run asks again instead of failing silently.
function registerServer() {
  const manual = `Add it with: ${context7.ADD_COMMAND}`;
  if (!hasCommand("claude")) console.log(`The claude CLI is not on PATH: Context7 was not added. ${manual}`);
  else if (!context7.register()) console.log(`claude mcp add failed: Context7 was not added. ${manual}`);
  else return true;
  return false;
}

function explainWhyNoServer(found, home) {
  const manual = `Add it with: ${context7.ADD_COMMAND}`;
  if (found.state === "elsewhere") console.log(`--home is not your home directory (${home}): the Context7 server was not looked for or added in the real ~/.claude.json. ${manual}`);
  if (found.state === "unknown") console.log(`Could not read ${found.unreadable.join(", ")}, so the Context7 server was not added and may already be there. ${manual}`);
}

// The files are the user's, so they are named, never deleted.
function warnLeftovers(home) {
  const found = context7.setupLeftovers(home);
  if (found.length) console.log(`Context7's own setup left ${found.join(" and ")}: they tell the agent to always query Context7, against the standards' order. Delete them (docs/claude-code.md, Library docs).`);
}
