#!/usr/bin/env node
// `npx -y github:juanagu/agent-config [--dir <path>] [--repo <clone URL or path>] [install options]`
// clones a permanent copy of the repo, or fast-forwards the one it finds, then runs that
// copy's scripts/install.mjs. npx's own copy is a cache entry npm replaces at will, so no
// tool's folder must ever link into it. The clone URL comes from package.json's `repository`,
// so a fork that edits that one field bootstraps itself.
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { cloneTargetFromPackage, homeFromArgs, parseBootstrapArgs, parseRepoArg, packagePinToEnforce, resolvePin, sameRepo } from "../scripts/install/bootstrap.mjs";
import { gitOriginUrl, gitPull, refuseOtherBranch, run, runNode } from "../scripts/install/env.mjs";
import { scrubGitLocalEnv } from "../scripts/install/git-env.mjs";
import { readJson } from "../scripts/install/json.mjs";
import { expandHome } from "../scripts/install/paths.mjs";
import { answersFile, clearSavedPinnedRef, savePinnedRef } from "../scripts/install/prompts.mjs";

const DEFAULT_DIR = join(homedir(), "Projects", "agent-config");
const INSTALLER = join("scripts", "install.mjs");
const packageJson = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");

scrubGitLocalEnv();
// Set below from --repo url#ref only, for the installer of an older tag: a value inherited from the shell is not a setting.
delete process.env.AGENT_CONFIG_REF;

try {
  const { dir: dirArg, repo: repoArg, passthrough } = parseBootstrapArgs(process.argv.slice(2), process.env);
  const target = repoArg ? parseRepoArg(repoArg) : cloneTargetFromPackage(readJson(packageJson));
  const dir = resolve(expandHome(dirArg ?? (await chooseDir())));

  // Only a ref typed in --repo is saved for the clone; package.json's is read again whenever it
  // is needed. The variable is for an installer up to v1.4.0, which reads its ref from there.
  const home = homeFromArgs(passthrough) ?? homedir();
  const namedRef = repoArg ? target.ref : null;
  if (namedRef) process.env.AGENT_CONFIG_REF = namedRef;

  if (existsSync(join(dir, ".git"))) {
    update(dir, target, home, { namedRef, repoNamed: Boolean(repoArg) });
  } else {
    clone(dir, target);
    // A fresh clone never inherits what an earlier clone at this path was pinned to.
    clearSavedPinnedRef(answersFile(home), dir);
  }
  // Saved once the clone is at the ref: the installer's branch warning and --update expect it.
  if (namedRef) savePin(home, dir, namedRef);

  if (!existsSync(join(dir, INSTALLER))) fail(`${dir} has no ${INSTALLER}. Is it a clone of this repo?`);
  // The clone is already up to date, so the installer has nothing to pull.
  process.exit(runNode(join(dir, INSTALLER), passthrough.filter((arg) => arg !== "--update")));
} catch (error) {
  fail(error.message);
}

// The pull happens here, in the always-fresh npx copy, so an older clone is brought up to
// date before its installer is run.
function update(dir, { url }, home, { namedRef, repoNamed }) {
  const origin = gitOriginUrl(dir);
  if (origin && !sameRepo(origin, url)) fail(`${dir} is a clone of ${origin}, not ${url}. Pass --dir <path> for a second clone.`);
  const pin = resolvePin(dir, home, { namedRef, ignoreSaved: repoNamed && !namedRef });
  refuseOtherBranchPin(dir, namedRef, pin);
  console.log(`Updating ${dir}${origin ? ` from ${origin}` : ""}`);
  gitPull(dir, pin.ref);
  // --repo without a ref asks for the default branch: the saved pin goes once the update worked.
  if (repoNamed && !namedRef) clearSavedPinnedRef(answersFile(home), dir);
}

// A home that can't be written (a read-only CI container) costs the next --update its ref, never
// this install: --project writes nothing there.
function savePin(home, dir, ref) {
  try {
    savePinnedRef(answersFile(home), dir, ref);
  } catch (error) {
    console.warn(`Warning: could not save ${ref} as the pin of ${dir} (${error.message}); pass --repo with the ref again to update.`);
  }
}

// A ref typed in --repo, else the one package.json pins, is never
// switched to for the user. A saved pin that resolved wins over package.json's, and one on a
// clone that moved on is already dropped.
function refuseOtherBranchPin(dir, namedRef, { source }) {
  if (namedRef) return refuseOtherBranch(dir, namedRef);
  const packagePin = packagePinToEnforce(dir, source);
  if (packagePin) refuseOtherBranch(dir, packagePin, "package.json pins");
}

// A `#ref` in package.json is a branch or tag, honoured on this first clone. An empty
// directory is fine, as it is for git clone itself.
function clone(dir, { url, ref }) {
  if (existsSync(dir) && !statSync(dir).isDirectory()) fail(`${dir} is a file, not a directory. Pass --dir <path> to use another location.`);
  if (existsSync(dir) && readdirSync(dir).length) fail(`${dir} exists, is not empty and is not a git clone. Pass --dir <path> to use another location.`);
  console.log(`Cloning ${url}${ref ? ` (${ref})` : ""} into ${dir}`);
  const status = run("git", ["clone", ...(ref ? ["--branch", ref] : []), url, dir]);
  if (status !== 0) process.exit(status);
}

async function chooseDir() {
  if (existsSync(join(DEFAULT_DIR, ".git")) || !stdin.isTTY || !stdout.isTTY) return DEFAULT_DIR;
  const rl = createInterface({ input: stdin, output: stdout });
  const answer = (await rl.question(`Where should the clone live? The tools' folders will point into it. [${DEFAULT_DIR}] `)).trim();
  rl.close();
  return answer || DEFAULT_DIR;
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
