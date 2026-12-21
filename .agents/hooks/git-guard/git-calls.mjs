// Reads one command's words, from its program on (programs.mjs), as a git call, or as the gh call that switches
// branch the way git does.
import path from "node:path";
import { programName } from "./programs.mjs";
import { hasShortFlag, holdsUndecoded } from "./shell-parse.mjs";

const GH_VALUE_FLAGS = new Set(["-R", "--repo", "-b", "--branch"]);

const DISABLING_CONFIG = /^(core\.hookspath|commit\.gpgsign|gpg\.)/i;
// Git takes any unambiguous start of a long option; `--no-verify-signatures` is another one.
const NO_VERIFY = /^--no-veri(?:f|fy)?$/;

// `gh pr checkout <n>` (and `gh co`) switches the current checkout to the PR's branch. It is read as
// a checkout of `pr/<n>`, a name git cannot resolve yet, so the switch rules apply to it as to any branch.
export function parseGh(words) {
  if (programName(words[0]) !== "gh") return null;
  const args = [];
  for (let j = 1; j < words.length; j++) {
    if (GH_VALUE_FLAGS.has(words[j])) j++;
    else if (!words[j].startsWith("-")) args.push(words[j]);
  }
  const isCheckout = (args[0] === "pr" && args[1] === "checkout") || args[0] === "co";
  if (!isCheckout) return null;
  const pr = args[args[0] === "co" ? 1 : 2] ?? "current";
  return { sub: "checkout", rest: [`pr/${pr}`], folders: [], configs: [] };
}

const SEPARATE_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--super-prefix", "--attr-source", "--config-env"]);

// The folder whose repository `--git-dir` names: a `.git` is its checkout's, a bare one is itself.
const checkoutOf = (gitDir) => (/(?:^|[\\/])\.git[\\/]?$/.test(gitDir) ? path.dirname(gitDir) : gitDir);

// `folders` are the ones git moves through before it runs, in order: each `-C`, then `--git-dir`'s.
export function parseGit(words) {
  if (programName(words[0]) !== "git") return null;
  const folders = [];
  const configs = [];
  let gitDir = null;
  let i = 1;
  while (i < words.length && words[i].startsWith("-")) {
    const separate = SEPARATE_VALUE.has(words[i]);
    const [flag, ...inline] = separate ? [words[i]] : words[i].split("=");
    const value = separate ? (words[i + 1] ?? "") : inline.join("=");
    if (flag === "-C") folders.push(value);
    else if (flag === "-c" || flag === "--config-env") configs.push(value);
    else if (flag === "--git-dir") gitDir = checkoutOf(value);
    i += separate ? 2 : 1;
  }
  return { sub: words[i], rest: words.slice(i + 1), folders: gitDir ? [...folders, gitDir] : folders, configs };
}

export function skipsHooks(sub, rest, configs) {
  if (rest.some((arg) => NO_VERIFY.test(arg))) return true;
  if (configs.some((c) => DISABLING_CONFIG.test(c))) return true;
  return sub === "commit" && hasShortFlag(rest, "n");
}

// A subcommand or flag with a `$'…'` backslash the guard could not decode could be any git command: refused.
// A message or value holding one is not compared by any rule, so it stays allowed.
export const UNREADABLE_REASON = "A git subcommand or flag holds a $'…' escape this guard cannot decode, so it cannot tell what runs. Write the word plainly.";
export const unreadableCall = ({ sub, rest }) => [sub ?? "", ...rest.filter((a) => a.startsWith("-"))].some(holdsUndecoded);
