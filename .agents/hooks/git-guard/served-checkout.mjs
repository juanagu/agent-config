// A checkout listed in protectedCheckouts serves a running dev server: nothing may switch its branch or
// rewrite its working tree. This holds the list lookup, the branch a switch lands on, and the messages.
import { existsSync } from "node:fs";
import path from "node:path";
import { CONFIG_HINT } from "./config.mjs";
import { FROM_INPUT } from "./programs.mjs";
import { pathKey } from "./path-key.mjs";
import { isRef } from "./repo.mjs";
import { positionals } from "./shell-parse.mjs";

const CREATE_FLAGS = new Set(["-b", "-B", "-c", "-C", "--orphan"]);

// Normalized on the first git segment that asks, and a list that isn't one guards no checkout, so it
// cannot fail the environment rule open with it.
export function isServed(state, key) {
  const listed = state.config.protectedCheckouts;
  state.served ??= Array.isArray(listed) ? listed.map((p) => pathKey(p)) : [];
  return state.served.includes(key);
}

// The one worktree recipe. AGENTS.md's Workflow section quotes it; keep the two equal.
export function worktreeRecipe(trunk) {
  return `git worktree add ../worktrees/<repo>-wt-<name> --no-track -b <type>/<name> origin/${trunk}`;
}

const servedPreamble = (toplevel) => `${toplevel} serves a running dev server (it is listed in ${CONFIG_HINT}); `;

export function switchReason(toplevel, trunk) {
  return (
    servedPreamble(toplevel) +
    "switching its branch hot-reloads other code under whoever is using the app. " +
    `Use a worktree instead: ${worktreeRecipe(trunk)}, then copy the env files and run npm ci there (AGENTS.md, Workflow).`
  );
}

// Stashing is the parking move before a switch, and it rewrites the served working tree the same way.
// `stash create` + `stash store` record the change without touching the tree.
export function stashInServedReason(toplevel, trunk) {
  return (
    servedPreamble(toplevel) +
    "a stash push, save, pop or apply rewrites its working tree under whoever is using the app. " +
    "Record the change without a second rewrite: git stash create, then git stash store -m <tag> <sha> " +
    `(tracked changes only; copy untracked files by hand), and git stash apply <sha> in a worktree (${worktreeRecipe(trunk)}). ` +
    "The served tree keeps its uncommitted edits; tell the user, since cleaning it is their call."
  );
}

// The branch a `switch`/`checkout` lands on, or null when it only touches files.
// What xargs hands to `git checkout` is read as file names (`git diff --name-only | xargs git checkout`).
// "-" (the previous branch) and a branch that exists only on origin both count as a switch.
export function switchTarget(dir, sub, rest) {
  if (rest.includes("--") || rest.includes("-p") || rest.includes("--patch")) return null;
  const create = rest.findIndex((a) => CREATE_FLAGS.has(a));
  if (create !== -1) return rest[create + 1] ?? "-";
  const args = positionals(rest);
  if (sub === "switch") return args[0] ?? null;
  if (args.length !== 1) return null;
  const [arg] = args;
  if (arg === FROM_INPUT) return null;
  const looksLikeBranch = arg === "-" || isRef(dir, arg) || isRef(dir, `origin/${arg}`) || !existsSync(path.resolve(dir, arg));
  return looksLikeBranch ? arg : null;
}
