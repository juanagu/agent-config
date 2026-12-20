// What the guard does when reading a command line throws (nesting past the cap, a stack overflow, a bug):
// a line that could hold a call the guard exists to stop is refused, any other runs. The check cannot say
// what such a line does, so a refusal is the only safe answer for it; a line that names none of them
// loses nothing by running.
import { loadDatabaseRules } from "./databases.mjs";
import { loadEnvironmentRules } from "./environments.mjs";

const ALWAYS_GUARDED = /\b(?:git|gh|wrangler)\b/i;

export const UNREADABLE_LINE_REASON = "This command line nests too deeply, or is built in a way this guard cannot read, so it cannot tell what runs. Split it into simpler commands.";

function declaredWords(config) {
  const environments = loadEnvironmentRules(config).flatMap((rule) => [...rule.names]);
  const scripts = loadDatabaseRules(config).flatMap((rule) => rule.scripts.map((script) => script.name));
  return [...environments, ...scripts];
}

// The reason to refuse a line the check failed on, or null when it names nothing guarded.
export function unreadableLineReason(command, config) {
  const text = command.toLowerCase();
  const guarded = ALWAYS_GUARDED.test(text) || declaredWords(config).some((word) => text.includes(word));
  return guarded ? UNREADABLE_LINE_REASON : null;
}
