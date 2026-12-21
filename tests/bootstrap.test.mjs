import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { cloneTargetFromPackage, homeFromArgs, packagePinToEnforce, parseBootstrapArgs, resolvePin, resolvePinnedRef, sameRepo } from "../scripts/install/bootstrap.mjs";
import { expandHome } from "../scripts/install/paths.mjs";
import { answersFile, clearSavedPinnedRef, savedPinnedRef } from "../scripts/install/prompts.mjs";
import { cleanGitEnv } from "./support/git-env.mjs";
import { freshDir, makeFixtureClone } from "./support/fixture-clone.mjs";

const repoDir = dirname(dirname(fileURLToPath(import.meta.url)));
const bootstrap = join(repoDir, "bin", "bootstrap.mjs");

test("--dir and --repo are the bootstrapper's, the rest passes through, every -- is dropped", () => {
  const parsed = parseBootstrapArgs(["--", "--dir", "~/cfg", "--", "--yes", "--repo", "https://x/y.git", "--home", "/c"], {});
  assert.deepEqual(parsed, { dir: "~/cfg", repo: "https://x/y.git", passthrough: ["--yes", "--home", "/c"] });
});

test("the directory can come from the environment, an empty value counts as unset, and --dir without a value is an error", () => {
  assert.equal(parseBootstrapArgs([], { AGENT_CONFIG_DIR: "/opt/cfg" }).dir, "/opt/cfg");
  assert.equal(parseBootstrapArgs([], { AGENT_CONFIG_DIR: "" }).dir, null);
  assert.throws(() => parseBootstrapArgs(["--dir", "--yes"]), /--dir needs a value/);
});

test("a leading ~ expands to the home directory", () => {
  assert.equal(expandHome("~/Projects/x", "/home/me"), join("/home/me", "Projects", "x"));
  assert.equal(expandHome("~", "/home/me"), "/home/me");
  assert.equal(expandHome("/abs/~/x", "/home/me"), "/abs/~/x");
});

test("every repository spec npm accepts becomes a URL git can clone, with its ref", () => {
  const github = { url: "https://github.com/me/fork.git", ref: null };
  assert.deepEqual(cloneTargetFromPackage({ repository: "github:me/fork" }), github);
  assert.deepEqual(cloneTargetFromPackage({ repository: "github:me/fork.git" }), github);
  assert.deepEqual(cloneTargetFromPackage({ repository: "me/fork" }), github);
  assert.deepEqual(cloneTargetFromPackage({ repository: "github:me/fork#main" }), { ...github, ref: "main" });
  assert.deepEqual(cloneTargetFromPackage({ repository: { type: "git", url: "git+https://github.com/me/fork.git" } }), github);
  assert.deepEqual(cloneTargetFromPackage({ repository: "https://example.com/r.git" }), { url: "https://example.com/r.git", ref: null });
  assert.throws(() => cloneTargetFromPackage({ repository: "gitlab:me/fork" }), /not supported/);
  assert.throws(() => cloneTargetFromPackage({}), /repository/);
});

test("the same repository is recognised across URL spellings", () => {
  assert.ok(sameRepo("https://github.com/me/fork.git", "https://github.com/Me/Fork"));
  assert.ok(sameRepo("git@github.com:me/fork.git", "https://github.com/me/fork.git"));
  assert.ok(sameRepo("git@gitlab.com:me/cfg.git", "https://gitlab.com/me/cfg.git"));
  assert.ok(sameRepo("ssh://git@gitlab.com/me/cfg.git", "https://gitlab.com/me/cfg"));
  assert.ok(sameRepo("https://me@gitlab.com/me/cfg.git", "https://gitlab.com/me/cfg"));
  assert.ok(!sameRepo("https://github.com/me/fork.git", "https://github.com/me/other.git"));
});

// The "upstream" is a fixture clone committed on the spot, so the test needs neither the real
// repo's history nor the network, and skips npx and every question, so no terminal either.
test("bootstrap clones into --dir, installs there, updates on the second run, and refuses a dirty clone or another repo", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");

  const tmp = freshDir(t, "agent-config-bootstrap-");
  const clone = join(tmp, "clone");
  mkdirSync(clone); // an empty directory is as good as a missing one, as it is for git clone
  const home = join(tmp, "home");
  const args = ["--repo", upstream, "--dir", clone, "--", "--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"];
  const bootstrapWith = (...extra) => spawnSync(process.execPath, [bootstrap, ...extra], { encoding: "utf8", env: cleanGitEnv() });

  const first = bootstrapWith(...args);
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /Cloning/);
  assert.ok(existsSync(join(clone, ".git")));
  assert.equal(readFileSync(join(home, ".claude", "CLAUDE.md"), "utf8").trim(), `@${realpathSync(clone).split(sep).join("/")}/CLAUDE.md`);

  writeFileSync(join(clone, "untracked-notes.md"), "mine");
  const second = bootstrapWith(...args);
  assert.equal(second.status, 0, second.stderr);
  assert.match(second.stdout, /Updating/);

  const other = bootstrapWith("--repo", "https://github.com/someone-else/other.git", "--dir", clone, "--global", "--home", home, "--skip-skills", "--no-optional");
  assert.equal(other.status, 1);
  assert.match(other.stderr, /is a clone of/);

  const occupied = join(tmp, "occupied");
  mkdirSync(occupied);
  writeFileSync(join(occupied, "something.txt"), "x");
  const refused = bootstrapWith("--repo", upstream, "--dir", occupied, "--global", "--home", home, "--skip-skills", "--no-optional");
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is not empty and is not a git clone/);

  const file = join(tmp, "notes.txt");
  writeFileSync(file, "x");
  const notDir = bootstrapWith("--repo", upstream, "--dir", file, "--global", "--home", home, "--skip-skills", "--no-optional");
  assert.equal(notDir.status, 1);
  assert.match(notDir.stderr, /is a file, not a directory/);

  writeFileSync(join(clone, "AGENTS.md"), "edited");
  const dirty = bootstrapWith(...args);
  assert.equal(dirty.status, 1);
  assert.match(dirty.stderr, /uncommitted changes/);
});

test("bootstrap updates a clone pinned to a tag by checking the tag out again, under a hook's GIT_DIR", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-pinned-");
  const clone = join(tmp, "clone");
  const elsewhere = join(tmp, "elsewhere");
  execFileSync("git", ["init", "-q", elsewhere], { env: cleanGitEnv() });
  const args = ["--repo", `${upstream}#v1`, "--dir", clone, "--", "--global", "--tool", "claude", "--home", join(tmp, "home"), "--skip-skills", "--no-optional"];
  const bootstrapWith = () => spawnSync(process.execPath, [bootstrap, ...args], { encoding: "utf8", env: cleanGitEnv({ GIT_DIR: join(elsewhere, ".git") }) });

  const first = bootstrapWith();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(spawnSync("git", ["-C", clone, "symbolic-ref", "-q", "HEAD"], { env: cleanGitEnv() }).status, 1, "a pinned tag leaves HEAD detached");

  writeFileSync(join(upstream, "moved.txt"), "later");
  git("add", ".");
  git("commit", "-q", "-m", "later");
  git("tag", "-f", "v1");
  const second = bootstrapWith();
  assert.equal(second.status, 0, second.stderr);
  assert.ok(existsSync(join(clone, "moved.txt")), "the clone follows the moved tag");
  assert.doesNotMatch(second.stderr, /git pull --ff-only failed/);
});

test("bootstrap with --repo url#branch refuses to switch a clone on another branch, naming the command", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("branch", "release");

  const tmp = freshDir(t, "agent-config-branch-ref-");
  const clone = join(tmp, "clone");
  const args = (repo) => ["--repo", repo, "--dir", clone, "--", "--global", "--tool", "claude", "--home", join(tmp, "home"), "--skip-skills", "--no-optional"];
  const bootstrapWith = (repo) => spawnSync(process.execPath, [bootstrap, ...args(repo)], { encoding: "utf8", env: cleanGitEnv() });

  const first = bootstrapWith(upstream);
  assert.equal(first.status, 0, first.stderr);
  const second = bootstrapWith(`${upstream}#release`);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /is on branch main, but --repo names release.*switch release/);
});

test("a clone the bootstrapper pinned to a tag keeps that pin for a later install.mjs --update", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-saved-pin-");
  const clone = join(tmp, "clone");
  const home = join(tmp, "home");
  const flags = ["--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"];
  const env = cleanGitEnv();
  delete env.AGENT_CONFIG_REF;
  const first = spawnSync(process.execPath, [bootstrap, "--repo", `${upstream}#v1`, "--dir", clone, "--", ...flags], { encoding: "utf8", env });
  assert.equal(first.status, 0, first.stderr);
  const saved = JSON.parse(readFileSync(join(home, ".config", "agent-config", "config-install.json"), "utf8"));
  assert.equal(saved.pinnedRefs[realpathSync(clone)], "v1", "the ref reached the installer, set before the bootstrapper's first git call");

  const update = spawnSync(process.execPath, [join(clone, "scripts", "install.mjs"), "--update", ...flags], { encoding: "utf8", env });
  assert.equal(update.status, 0, update.stderr);
  assert.doesNotMatch(update.stderr, /pins no ref/);
});

test("a ref published after the clone was made is fetched before it is judged; one that does not exist is refused by name", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");

  const tmp = freshDir(t, "agent-config-new-ref-");
  const clone = join(tmp, "clone");
  const args = (repo) => ["--repo", repo, "--dir", clone, "--", "--global", "--tool", "claude", "--home", join(tmp, "home"), "--skip-skills", "--no-optional"];
  const bootstrapWith = (repo) => spawnSync(process.execPath, [bootstrap, ...args(repo)], { encoding: "utf8", env: cleanGitEnv() });
  assert.equal(bootstrapWith(upstream).status, 0);

  git("branch", "release");
  const fetched = bootstrapWith(`${upstream}#release`);
  assert.equal(fetched.status, 1);
  assert.match(fetched.stderr, /is on branch main, but --repo names release.*switch release/);

  const missing = bootstrapWith(`${upstream}#nope`);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no branch or tag named nope/);
});

test("the saved pin is per clone, cleared by --repo without a ref, and package.json's ref is never saved", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-pin-scope-");
  const home = join(tmp, "home");
  const env = cleanGitEnv();
  delete env.AGENT_CONFIG_REF;
  const bootstrapInto = (clone, repo) => spawnSync(process.execPath, [bootstrap, "--repo", repo, "--dir", clone, "--", "--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"], { encoding: "utf8", env });
  const file = join(home, ".config", "agent-config", "config-install.json");
  const [a, b] = [join(tmp, "a"), join(tmp, "b")];

  assert.equal(bootstrapInto(a, `${upstream}#v1`).status, 0);
  assert.equal(bootstrapInto(b, `${upstream}#v1`).status, 0);
  assert.equal(savedPinnedRef(file, a), "v1");
  assert.equal(savedPinnedRef(file, b), "v1");
  assert.equal(resolvePinnedRef(a, home), "v1", "a detached clone resolves its saved pin, as install.mjs --update and the bootstrapper both do");

  clearSavedPinnedRef(file, a);
  assert.equal(savedPinnedRef(file, a), null);
  assert.equal(savedPinnedRef(file, b), "v1", "another clone's pin stays");

  const plain = bootstrapInto(b, upstream);
  assert.equal(plain.status, 1, "a clone detached at a tag, asked for no ref: nothing to return to, so the update fails");
  assert.equal(savedPinnedRef(file, b), "v1", "a failed update keeps the pin");

  execFileSync("git", ["-C", b, "switch", "-q", "main"], { env: cleanGitEnv() });
  assert.equal(bootstrapInto(b, upstream).status, 0);
  assert.equal(savedPinnedRef(file, b), null, "the pin goes once the update worked");
});

test("a clone moved onto a branch drops its saved pin on a plain run, with no refusal; a fresh clone inherits none", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-pin-moved-");
  const home = join(tmp, "home");
  const env = cleanGitEnv();
  delete env.AGENT_CONFIG_REF;
  const file = join(home, ".config", "agent-config", "config-install.json");
  const clone = join(tmp, "a");
  const bootstrapPlain = (repo) => spawnSync(process.execPath, [bootstrap, "--repo", repo, "--dir", clone, "--", "--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"], { encoding: "utf8", env: { ...env, AGENT_CONFIG_DIR: "" } });

  assert.equal(bootstrapPlain(`${upstream}#v1`).status, 0);
  assert.equal(savedPinnedRef(file, clone), "v1");
  execFileSync("git", ["-C", clone, "switch", "-q", "main"], { env: cleanGitEnv() });
  delete process.env.AGENT_CONFIG_REF;
  assert.equal(resolvePinnedRef(clone, home), null, "on a branch, the saved pin neither refuses nor warns");
  assert.equal(savedPinnedRef(file, clone), null);

  execFileSync("git", ["-C", clone, "switch", "-q", "--detach", "v1"], { env: cleanGitEnv() });
  assert.equal(bootstrapPlain(`${upstream}#v1`).status, 0, "back on the tag, pinned again");
  assert.equal(savedPinnedRef(file, clone), "v1");
  rmSync(clone, { recursive: true, force: true });
  assert.equal(spawnSync(process.execPath, [bootstrap, "--repo", upstream, "--dir", clone, "--", "--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"], { encoding: "utf8", env }).status, 0);
  assert.equal(savedPinnedRef(file, clone), null, "a fresh clone at the path starts with no pin");
});

test("the bootstrapper reads only --home from the installer's flags", () => {
  assert.equal(homeFromArgs(["--global", "--future-flag", "--home", "/h", "--yes"]), "/h");
  assert.equal(homeFromArgs(["--home=/h2"]), null, "the installer rejects --home=, so the bootstrapper does not read it");
  assert.equal(homeFromArgs(["--home", "/first", "--home", "/last"]), "/last", "the last one wins, as in the installer");
  assert.equal(homeFromArgs(["--home", "~/h"]), expandHome("~/h"));
  assert.equal(homeFromArgs(["--home", "--yes"]), null);
  assert.equal(homeFromArgs(["--global", "--future-flag"]), null);
  assert.equal(homeFromArgs(["--home"]), null);
});

test("a clone on another branch than its package.json pins is refused, naming where the pin came from; a saved pin alone is not", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-package-pin-");
  const home = join(tmp, "home");
  const env = cleanGitEnv();
  delete env.AGENT_CONFIG_REF;
  const bootstrapInto = (clone, repo) => spawnSync(process.execPath, [bootstrap, "--repo", repo, "--dir", clone, "--", "--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"], { encoding: "utf8", env: { ...env, AGENT_CONFIG_DIR: "" } });

  const saved = join(tmp, "saved");
  assert.equal(bootstrapInto(saved, `${upstream}#v1`).status, 0);
  execFileSync("git", ["-C", saved, "switch", "-q", "main"], { env: cleanGitEnv() });
  const plain = bootstrapInto(saved, upstream);
  assert.equal(plain.status, 0, "a saved pin alone never refuses a clone moved onto a branch");

  const pkg = JSON.parse(readFileSync(join(upstream, "package.json"), "utf8"));
  writeFileSync(join(upstream, "package.json"), JSON.stringify({ ...pkg, repository: "github:owner/agent-config#v1" }));
  git("commit", "-q", "-am", "pin v1 in package.json");
  const pinned = join(tmp, "pinned");
  assert.equal(bootstrapInto(pinned, upstream).status, 0);
  const refused = bootstrapInto(pinned, upstream);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /is on branch main, but package\.json pins v1.*switch --detach v1/);
});

test("a saved pin that resolved is not held against package.json's pin; with no saved pin the package.json pin is enforced", (t) => {
  const tmp = freshDir(t, "agent-config-saved-vs-package-pin-");
  const clone = join(tmp, "clone");
  mkdirSync(clone);
  const git = (...args) => execFileSync("git", ["-C", clone, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { env: cleanGitEnv(), stdio: "ignore" });
  git("init", "-q", "-b", "dev");
  writeFileSync(join(clone, "package.json"), JSON.stringify({ repository: "github:owner/agent-config#stable" }));
  git("add", ".");
  git("commit", "-q", "-m", "fixture");

  const home = join(tmp, "home");
  const file = answersFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ pinnedRefs: { [realpathSync(clone)]: "dev" } }));
  const saved = resolvePin(clone, home);
  assert.deepEqual(saved, { ref: "dev", source: "saved" }, "the clone sits on its saved pin");
  assert.equal(packagePinToEnforce(clone, saved.source), null, "so package.json's different pin is not enforced");

  clearSavedPinnedRef(file, clone);
  const plain = resolvePin(clone, home);
  assert.deepEqual(plain, { ref: "stable", source: "package" });
  assert.equal(packagePinToEnforce(clone, plain.source), "stable", "with no saved pin the package.json pin still applies");
});

test("an AGENT_CONFIG_REF inherited from the shell is ignored: nothing is refused and no pin is saved from it", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-env-pin-");
  const home = join(tmp, "home");
  const env = { ...cleanGitEnv(), AGENT_CONFIG_DIR: "" };
  delete env.AGENT_CONFIG_REF;
  const bootstrapInto = (clone, extraEnv) => spawnSync(process.execPath, [bootstrap, "--repo", upstream, "--dir", clone, "--", "--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"], { encoding: "utf8", env: { ...env, ...extraEnv } });

  const pkg = JSON.parse(readFileSync(join(upstream, "package.json"), "utf8"));
  writeFileSync(join(upstream, "package.json"), JSON.stringify({ ...pkg, repository: "github:owner/agent-config#main" }));
  git("commit", "-q", "-am", "pin main in package.json");
  const clone = join(tmp, "clone");
  assert.equal(bootstrapInto(clone, {}).status, 0);

  const inherited = bootstrapInto(clone, { AGENT_CONFIG_REF: "v1" });
  assert.equal(inherited.status, 0, inherited.stderr);
  assert.doesNotMatch(inherited.stderr, /AGENT_CONFIG_REF/);
  const fresh = bootstrapInto(join(tmp, "fresh"), { AGENT_CONFIG_REF: "v1" });
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.equal(bootstrapInto(join(tmp, "fresh"), {}).status, 0, "the next run is not refused either");
  assert.equal(savedPinnedRef(answersFile(home), realpathSync(join(tmp, "fresh"))), null);
});

test("a direct install.mjs --update ignores an inherited AGENT_CONFIG_REF: a clone on its tag stays there, pinned to it", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");
  git("commit", "-q", "--allow-empty", "-m", "next");
  git("tag", "v2");

  const tmp = freshDir(t, "agent-config-env-update-");
  const home = join(tmp, "home");
  const clone = join(tmp, "clone");
  const flags = ["--global", "--tool", "claude", "--home", home, "--skip-skills", "--no-optional"];
  const env = { ...cleanGitEnv(), AGENT_CONFIG_DIR: "" };
  delete env.AGENT_CONFIG_REF;
  const first = spawnSync(process.execPath, [bootstrap, "--repo", `${upstream}#v1`, "--dir", clone, "--", ...flags], { encoding: "utf8", env });
  assert.equal(first.status, 0, first.stderr);

  const update = spawnSync(process.execPath, [join(clone, "scripts", "install.mjs"), "--update", ...flags], { encoding: "utf8", env: { ...env, AGENT_CONFIG_REF: "v2" } });
  assert.equal(update.status, 0, update.stderr);
  assert.equal(execFileSync("git", ["-C", clone, "describe", "--tags"], { encoding: "utf8", env: cleanGitEnv() }).trim(), "v1");
  assert.equal(savedPinnedRef(answersFile(home), clone), "v1");
});

test("a pin that cannot be saved warns and the project install still runs, --update included", (t) => {
  const upstream = makeFixtureClone(t);
  const git = (...args) => execFileSync("git", ["-C", upstream, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { encoding: "utf8", env: cleanGitEnv(), stdio: ["ignore", "pipe", "pipe"] });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "fixture");
  git("tag", "v1");

  const tmp = freshDir(t, "agent-config-pin-unsaved-");
  const [home, project] = [join(tmp, "home"), join(tmp, "project")];
  mkdirSync(home);
  mkdirSync(project);
  writeFileSync(join(home, ".config"), "a file where the folder should be");
  const result = spawnSync(process.execPath, [bootstrap, "--repo", `${upstream}#v1`, "--dir", join(tmp, "clone"), "--", "--project", project, "--tool", "claude", "--home", home, "--mode", "startup", "--update"], { encoding: "utf8", env: { ...cleanGitEnv(), AGENT_CONFIG_DIR: "" } });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stderr, /could not save v1 as the pin/);
  assert.ok(existsSync(join(project, "AGENTS.md")));
});
