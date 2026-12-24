import { existsSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { readJson, writeJson } from "./json.mjs";
import { toPosix } from "./paths.mjs";

const CHOICE_ATTEMPTS = 3;

export const answersFile = (home) => join(home, ".config", "agent-config", "config-install.json");

// The ref the bootstrapper pinned a clone to (--repo url#tag), kept per clone, keyed by its real
// path, so a later `--update`, run without the bootstrapper, still knows what to return to and
// another clone sharing this file keeps its own.
const PINNED_REFS_KEY = "pinnedRefs";

const cloneKey = (cloneDir) => {
  try {
    return toPosix(realpathSync(cloneDir));
  } catch {
    return toPosix(resolve(cloneDir));
  }
};

export function savedPinnedRef(file, cloneDir) {
  const ref = existsSync(file) ? readJson(file)[PINNED_REFS_KEY]?.[cloneKey(cloneDir)] : null;
  return typeof ref === "string" && ref ? ref : null;
}

// The bootstrapper run with --repo url#ref, once the clone is at that ref.
export function savePinnedRef(file, cloneDir, ref) {
  const saved = existsSync(file) ? readJson(file) : {};
  saved[PINNED_REFS_KEY] = { ...saved[PINNED_REFS_KEY], [cloneKey(cloneDir)]: ref };
  mkdirSync(dirname(file), { recursive: true });
  writeJson(file, saved);
}

// The bootstrapper run with --repo and no ref: that clone's saved pin no longer applies.
export function clearSavedPinnedRef(file, cloneDir) {
  if (!existsSync(file)) return;
  const saved = readJson(file);
  const pins = saved[PINNED_REFS_KEY];
  const key = cloneKey(cloneDir);
  if (!pins || !(key in pins)) return;
  delete pins[key];
  if (!Object.keys(pins).length) delete saved[PINNED_REFS_KEY];
  writeJson(file, saved);
}

export const canPrompt = () => Boolean(stdin.isTTY && stdout.isTTY);

// The choice an answer names: empty is the fallback, otherwise a choice it spells out or starts
// (`p` for poc); null for anything else.
export function parseChoice(answer, choices, fallback) {
  const text = answer.trim().toLowerCase();
  if (text === "") return fallback;
  return choices.find((choice) => choice === text) ?? choices.find((choice) => choice.startsWith(text)) ?? null;
}

// One of `choices`, asked at the terminal until an answer names one; null after a few answers
// that name none, so nobody's choice is recorded by default. Callers check canPrompt() first:
// there is no saved answer here.
export async function askChoice(question, choices, fallback) {
  const rl = createInterface({ input: stdin, output: stdout });
  try {
    for (let attempt = 0; attempt < CHOICE_ATTEMPTS; attempt++) {
      const choice = parseChoice(await rl.question(`${question} [${choices.join("/")}, default ${fallback}] `), choices, fallback);
      if (choice) return choice;
    }
    return null;
  } finally {
    rl.close();
  }
}

// Yes/no questions. An answer given at the prompt, or by an explicit flag through
// decide(), is kept in ~/.config/agent-config/config-install.json so a re-run or --update
// asks only what it has not asked before. --yes and --no-optional apply to one run and are
// not kept; without a terminal the default is used and not kept either. The same file holds
// `copies`, the hash of every file the installer wrote as a copy, `imports`, the import
// line it wrote into each CLAUDE.md, and `links`, the target each link it made or found in place had then (see link.mjs).
export function createPrompter({ file, yes, noOptional, ask }) {
  const saved = existsSync(file) ? readJson(file) : {};
  const interactive = Boolean(stdin.isTTY && stdout.isTTY);
  const copies = saved.copies ?? {};
  const imports = saved.imports ?? {};
  const links = saved.links ?? {};
  const origins = saved.origins ?? {};

  // An essential piece (the git-guard hook, the attribution keys) is still added under
  // --no-optional, unless an earlier run said no to it.
  async function confirm(key, question, fallback = false, { essential = false } = {}) {
    const earlier = typeof saved[key] === "boolean" ? saved[key] : null;
    if (yes) return true;
    if (noOptional) return essential ? (earlier ?? fallback) : false;
    if (!ask && earlier !== null) return earlier;
    if (!interactive) return fallback;
    const rl = createInterface({ input: stdin, output: stdout });
    const answer = (await rl.question(`${question} ${fallback ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
    rl.close();
    return decide(key, answer === "" ? fallback : answer.startsWith("y"));
  }

  function decide(key, value) {
    saved[key] = value;
    return value;
  }

  // Takes back a yes whose action failed, so the next run asks again.
  function forget(key) {
    delete saved[key];
  }

  const earlier = (key) => (typeof saved[key] === "boolean" ? saved[key] : null);

  function save() {
    for (const [key, value] of [["copies", copies], ["imports", imports], ["links", links], ["origins", origins]]) {
      if (Object.keys(value).length) saved[key] = value;
      else delete saved[key];
    }
    delete saved.pinnedRef;
    delete saved.rtk;
    mkdirSync(dirname(file), { recursive: true });
    writeJson(file, saved);
  }

  return { confirm, decide, forget, earlier, save, copies, imports, links, origins };
}
