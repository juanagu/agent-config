import { existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { readJson, writeJson } from "./json.mjs";

const CHOICE_ATTEMPTS = 3;

export const answersFile = (home) => join(home, ".config", "agent-config", "config-install.json");

// The ref the bootstrapper pinned this clone to (--repo url#tag), kept so a later `--update`,
// run without the bootstrapper, still knows what to return to.
const PINNED_REF_KEY = "pinnedRef";

export function savedPinnedRef(file) {
  const ref = existsSync(file) ? readJson(file)[PINNED_REF_KEY] : null;
  return typeof ref === "string" && ref ? ref : null;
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

  const rememberPinnedRef = (ref) => {
    saved[PINNED_REF_KEY] = ref;
  };

  const earlier = (key) => (typeof saved[key] === "boolean" ? saved[key] : null);

  function save() {
    for (const [key, value] of [["copies", copies], ["imports", imports], ["links", links]]) {
      if (Object.keys(value).length) saved[key] = value;
      else delete saved[key];
    }
    mkdirSync(dirname(file), { recursive: true });
    writeJson(file, saved);
  }

  return { confirm, decide, forget, earlier, rememberPinnedRef, save, copies, imports, links };
}
