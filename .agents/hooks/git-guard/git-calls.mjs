// Reads one segment's words as a git call, or as the gh call that switches branch the way git does.
import { hasShortFlag, holdsUndecoded, program, skipPrefix } from "./shell-parse.mjs";

const GH_VALUE_FLAGS = new Set(["-R", "--repo", "-b", "--branch"]);

const DISABLING_CONFIG = /^(core\.hookspath|commit\.gpgsign|gpg\.)/i;

// `gh pr checkout <n>` (and `gh co`) switches the current checkout to the PR's branch. It is read as
// a checkout of `pr/<n>`, a name git cannot resolve yet, so the switch rules apply to it as to any branch.
export function parseGh(toks) {
  const i = skipPrefix(toks);
  if (program(toks[i]) !== "gh") return null;
  const args = [];
  for (let j = i + 1; j < toks.length; j++) {
    if (GH_VALUE_FLAGS.has(toks[j])) j++;
    else if (!toks[j].startsWith("-")) args.push(toks[j]);
  }
  const isCheckout = (args[0] === "pr" && args[1] === "checkout") || args[0] === "co";
  if (!isCheckout) return null;
  const pr = args[args[0] === "co" ? 1 : 2] ?? "current";
  return { sub: "checkout", rest: [`pr/${pr}`], dirOverride: null, configs: [] };
}

export function parseGit(toks) {
  let i = skipPrefix(toks);
  if (program(toks[i]) !== "git") return null;
  i++;
  let dirOverride = null;
  const configs = [];
  while (i < toks.length && toks[i].startsWith("-")) {
    if (toks[i] === "-C") dirOverride = toks[i + 1];
    if (toks[i] === "-c") configs.push(toks[i + 1] ?? "");
    i += toks[i] === "-C" || toks[i] === "-c" ? 2 : 1;
  }
  return { sub: toks[i], rest: toks.slice(i + 1), dirOverride, configs };
}

export function skipsHooks(sub, rest, configs) {
  if (rest.includes("--no-verify")) return true;
  if (configs.some((c) => DISABLING_CONFIG.test(c))) return true;
  return sub === "commit" && hasShortFlag(rest, "n");
}

// A subcommand or flag with a `$'…'` backslash the guard could not decode could be any git command: refused.
// A message or value holding one is not compared by any rule, so it stays allowed.
export const UNREADABLE_REASON = "A git subcommand or flag holds a $'…' escape this guard cannot decode, so it cannot tell what runs. Write the word plainly.";
export const unreadableCall = ({ sub, rest }) => [sub ?? "", ...rest.filter((a) => a.startsWith("-"))].some(holdsUndecoded);
