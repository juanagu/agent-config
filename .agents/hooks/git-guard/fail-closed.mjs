// What the guard does when reading a command line throws (nesting past the cap, a stack overflow, a bug):
// a line that could hold a call the guard exists to stop is refused, any other runs. The check cannot say
// what such a line does, so a refusal is the only safe answer for it; a line that names none of them
// loses nothing by running.
import { loadDatabaseRules } from "./databases.mjs";
import { loadEnvironmentRules } from "./environments.mjs";
import { mayInstallSkill } from "./skill-installs.mjs";

const isAlwaysGuarded = (command) => /\b(?:git|gh|wrangler)\b/i.test(command) || mayInstallSkill(command);

export const UNREADABLE_LINE_REASON = "This command line is too long, nests too deeply, holds too many commands, or is built in a way this guard cannot read, so it cannot tell what runs. Split it into simpler commands.";

function declaredWords(config) {
  const environments = loadEnvironmentRules(config).flatMap((rule) => [...rule.names]);
  const scripts = loadDatabaseRules(config).flatMap((rule) => rule.scripts.map((script) => script.name));
  return [...environments, ...scripts].map((word) => word.toLowerCase());
}

// The reason to refuse a line the check failed on, or null when it names nothing guarded. `loadConfig` is
// called here, inside the guard, because reading the config and its rules can be what failed: then only a
// line that names git, gh or wrangler can be told apart, and it is refused.
export function unreadableLineReason(command, loadConfig) {
  const text = command.toLowerCase();
  if (isAlwaysGuarded(text)) return UNREADABLE_LINE_REASON;
  try {
    return declaredWords(loadConfig()).some((word) => text.includes(word)) ? UNREADABLE_LINE_REASON : null;
  } catch {
    return null;
  }
}

export const configErrorMessage = (what, error) =>
  `The guard's config file cannot be read, so it cannot tell what ${what} may do: ${error.message}. Fix or move that file (the user does this; do not edit it unless asked), then try again.`;

// The reason to refuse a line when the config file cannot be read, or null when the line names no
// git, gh, wrangler or skill install: without the config only those can be told apart, and the rest still runs.
export function configErrorReason(command, error) {
  return isAlwaysGuarded(command) ? configErrorMessage("this command", error) : null;
}
