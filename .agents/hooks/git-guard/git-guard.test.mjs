// Run with: node --test .agents/hooks/git-guard/git-guard.test.mjs
// Builds two throwaway repos (one listed as protected) and drives the hook the way each tool does: its
// payload on stdin, then the rules through Claude Code's dialect (exit 0 allows, exit 2 blocks) and each
// other tool's deny JSON once per tool.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { check, unknownShellReadings } from "./git-guard.mjs";
import { worktreeRecipe } from "./served-checkout.mjs";

const HOOK = path.join(import.meta.dirname, "git-guard.mjs");
const onWindows = process.platform === "win32";

let home;
let protectedRepo;
let plainRepo;

function sh(dir, args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function makeRepo(root, name, trunk = "main") {
  const dir = path.join(root, name);
  mkdirSync(dir);
  sh(dir, ["init", "-q", "-b", trunk]);
  sh(dir, ["config", "user.email", "t@example.com"]);
  sh(dir, ["config", "user.name", "t"]);
  writeFileSync(path.join(dir, "a.txt"), "a\n");
  sh(dir, ["add", "."]);
  sh(dir, ["commit", "-q", "-m", "init"]);
  sh(dir, ["branch", "feat/x"]);
  return dir;
}

const configFile = () => path.join(home, ".config", "agent-config", "git-guard.json");

function posix(p) {
  return p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replace(/\\/g, "/");
}

// Drives the hook with a raw payload (a string is sent as is, so a broken one can be tested) for one tool.
function runRaw(payload, tool, env = {}) {
  const input = typeof payload === "string" ? payload : JSON.stringify(payload);
  const args = tool ? [HOOK, "--tool", tool] : [HOOK];
  const result = spawnSync(process.execPath, args, {
    input,
    encoding: "utf8",
    env: { ...process.env, GIT_GUARD_HOME: home, GIT_GUARD_CONFIG: "", ...env },
  });
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function run(command, cwd, toolName = "Bash") {
  return runRaw({ tool_name: toolName, cwd, tool_input: { command } });
}

function blocked(command, cwd, toolName) {
  const r = run(command, cwd, toolName);
  assert.equal(r.code, 2, `expected block for "${command}", got ${r.code}\n${r.stderr}`);
  assert.match(r.stderr, /^git-guard: /);
}

function allowed(command, cwd, toolName) {
  const r = run(command, cwd, toolName);
  assert.equal(r.code, 0, `expected allow for "${command}", got ${r.code}\n${r.stderr}`);
}

function onBranch(repo, fn) {
  sh(repo, ["switch", "-q", "feat/x"]);
  try {
    fn();
  } finally {
    sh(repo, ["switch", "-q", "main"]);
  }
}

before(() => {
  home = mkdtempSync(path.join(tmpdir(), "git-guard-"));
  protectedRepo = makeRepo(home, "served");
  plainRepo = makeRepo(home, "plain");
  mkdirSync(path.join(home, ".config", "agent-config"), { recursive: true });
  writeFileSync(configFile(), JSON.stringify({ protectedCheckouts: [protectedRepo] }));
});

after(() => rmSync(home, { recursive: true, force: true }));

describe("trunk protection (any repo)", () => {
  it("blocks a commit on trunk", () => blocked("git commit -m x", plainRepo));
  it("blocks a commit whose line is continued with a backslash", () => {
    blocked("git commit \\\n -m x", plainRepo);
    blocked("git add . \\\r\n && git commit -m x", plainRepo);
    blocked("git \\\n commit -m x", plainRepo);
    blocked("git push origin \\\n main", plainRepo);
  });
  it("removes a backslash-newline entirely, as bash does", () => {
    blocked("git com\\\nmit -m x", plainRepo);
    blocked("git push origin ma\\\nin", plainRepo);
    blocked("g\\\nit commit -m x", plainRepo);
  });
  it("does not read an escaped backslash at a line end as a continuation", () => {
    blocked("echo foo\\\\\ngit commit -m x", plainRepo);
  });
  it("keeps a backslash-newline literal in a quoted heredoc and still closes it", () => {
    blocked("cat > f <<'EOF'\nline \\\nEOF\ngit push origin main", plainRepo);
    allowed("cat > f <<'EOF'\nline \\\ngit commit -m x\nEOF\necho done", plainRepo);
  });
  it("leaves a PowerShell path ending in a backslash alone, and reads a backtick continuation", () => {
    blocked("Write-Host C:\\repo\\\ngit commit -m x", plainRepo, "PowerShell");
    blocked("git commit `\n -m x", plainRepo, "PowerShell");
  });
  it("does not read an escaped < as a heredoc opener", () => {
    blocked("echo \\<<EOF\ngit push origin main", plainRepo);
  });
  it("reads an unknown shell as PowerShell too only on Windows", () => {
    assert.deepEqual(unknownShellReadings("win32"), ["bash", "powershell"]);
    assert.deepEqual(unknownShellReadings("darwin"), ["bash"]);
    assert.deepEqual(unknownShellReadings("linux"), ["bash"]);
  });
  describe("when the tool does not say which shell runs", () => {
    it("cursor: a beforeShellExecution payload that also carries tool_name still goes through the shell rules", () => {
      const payload = { hook_event_name: "beforeShellExecution", command: "git push origin main", tool_name: "Shell", cwd: plainRepo };
      onBranch(plainRepo, () => assert.match(runRaw(payload, "cursor").stdout, /deny/));
    });
    const viaCursor = (command, cwd) => runRaw({ command, cwd }, "cursor");
    const viaAntigravity = (command, cwd) => runRaw({ toolCall: { name: "run_command", args: { CommandLine: command, Cwd: cwd } } }, "antigravity");
    for (const [tool, via] of [["cursor", viaCursor], ["antigravity", viaAntigravity]]) {
      it(`${tool}: on Windows also reads PowerShell, so a path ending in a backslash hides nothing`, { skip: process.platform !== "win32" }, () => {
        assert.match(via("Write-Host C:\\repo\\\ngit commit -m x", plainRepo).stdout, /deny/);
        assert.match(via('Write-Host "C:\\repo\\"; git commit -m x', plainRepo).stdout, /deny/);
      });
      it(`${tool}: off Windows reads bash only, so an escaped quote in a message is not split`, { skip: process.platform === "win32" }, () => {
        onBranch(plainRepo, () => assert.equal(via('git commit -m "say \\"hi; git push origin main"', plainRepo).stdout, ""));
      });
      it(`${tool}: still reads a bash continuation and lets plain commands run`, () => {
        assert.match(via("git commit \\\n -m x", plainRepo).stdout, /deny/);
        assert.equal(via("git status", plainRepo).stdout, "");
        assert.equal(via("ls -la", plainRepo).stdout, "");
      });
    }
  });
  it("blocks a commit on trunk inside a compound command", () => blocked("git add . && git commit -m x", plainRepo));
  it("blocks a local merge on trunk", () => blocked("git merge feat/x", plainRepo));
  it("blocks an implicit push while on trunk", () => blocked("git push", plainRepo));
  it("blocks a push naming trunk", () => blocked("git push origin main", plainRepo));
  it("blocks a force-push naming trunk", () => blocked("git push --force origin main", plainRepo));
  it("blocks the + force refspec and refs/heads/ forms", () => {
    blocked("git push origin +main", plainRepo);
    blocked("git push origin refs/heads/main", plainRepo);
    blocked("git push origin HEAD:main", plainRepo);
  });
  it("lets HEAD~1 go to a feature branch from trunk", () => {
    allowed("git push origin HEAD~1:refs/heads/feat/x", plainRepo);
    allowed("git push origin +HEAD~1:feat/x", plainRepo);
    blocked("git push origin HEAD~1:main", plainRepo);
  });
  it("blocks deleting the remote trunk", () => blocked("git push origin --delete main", plainRepo));
  it("blocks --all and --mirror", () => {
    blocked("git push --all origin", plainRepo);
    blocked("git push --mirror origin", plainRepo);
  });
  it("blocks --no-verify anywhere", () => blocked("git commit --no-verify -m x", plainRepo));
  it("blocks commit -n on a branch too", () => onBranch(plainRepo, () => blocked("git commit -n -m x", plainRepo)));
  it("allows push -n (dry run) on a branch", () => onBranch(plainRepo, () => allowed("git push -n origin feat/x", plainRepo)));
  it("allows pushing only tags from trunk", () => allowed("git push --tags", plainRepo));
  it("allows a commit on a branch, and a branch push", () =>
    onBranch(plainRepo, () => {
      allowed("git commit -m x", plainRepo);
      allowed("git push -u origin feat/x", plainRepo);
      allowed("git push --force-with-lease origin feat/x", plainRepo);
    }));
  it("allows creating a branch and committing in one command", () => {
    allowed("git switch -c feat/y && git commit -m x", plainRepo);
    allowed("git checkout -b feat/y && git commit -m x && git push -u origin feat/y", plainRepo);
  });
  it("allows deleting a remote branch", () => allowed("git push origin --delete feat/x", plainRepo));
  it("blocks push origin @ and HEAD~0 while on trunk", () => {
    blocked("git push origin @", plainRepo);
    blocked("git push origin HEAD~0:main", plainRepo);
  });
  it("blocks cherry-pick, rebase and revert on trunk", () => {
    blocked("git cherry-pick feat/x", plainRepo);
    blocked("git rebase feat/x", plainRepo);
    blocked("git revert HEAD", plainRepo);
  });
  it("allows --abort and --quit on trunk: they write no commit", () => {
    for (const c of ["merge", "rebase", "cherry-pick", "revert", "am"]) {
      allowed(`git ${c} --abort`, plainRepo);
      allowed(`git ${c} --quit`, plainRepo);
    }
    allowed("git -c color.ui=never merge --abort", plainRepo);
    allowed(`git -C "${plainRepo}" merge --abort`, home);
  });
  it("blocks --continue, --skip and plain forms on trunk", () => {
    for (const c of ["merge", "rebase", "cherry-pick", "revert", "am"]) blocked(`git ${c} --continue`, plainRepo);
    for (const c of ["rebase", "cherry-pick", "revert", "am"]) blocked(`git ${c} --skip`, plainRepo);
    blocked("git am patch.mbox", plainRepo);
  });
  it("does not count --abort spelled inside another argument or after --", () => {
    blocked('git merge -m "x --abort" feat/x', plainRepo);
    blocked("git merge feat/x -- --abort", plainRepo);
    blocked("git merge -m --abort feat/x", plainRepo);
    blocked("git merge --into-name --abort feat/x", plainRepo);
    blocked("git rebase --abort main", plainRepo);
    blocked("git commit --abort -m x", plainRepo);
  });
  it("still blocks the commit chained after a merge --abort on trunk", () => {
    blocked("git merge --abort && git commit -m x", plainRepo);
    blocked("git merge --abort; git commit -m x", plainRepo);
  });
  it("blocks -c overrides that disable hooks or signing", () =>
    onBranch(plainRepo, () => {
      blocked("git -c core.hooksPath=/dev/null commit -m x", plainRepo);
      blocked("git -c commit.gpgsign=false commit -m x", plainRepo);
      allowed("git -c user.name=t commit -m x", plainRepo);
    }));
  it("does not read shell separators or flags inside a quoted commit message", () =>
    onBranch(plainRepo, () => {
      allowed('git commit -m "chore: block --no-verify; add tests"', plainRepo);
      allowed("git commit -m 'fix: a | b && git push origin main'", plainRepo);
    }));
  it("does not read a heredoc body as commands", () =>
    onBranch(plainRepo, () => {
      allowed("git commit -q -F - <<'EOF'\nfeat: x\n\ngit push origin main\n--no-verify\nEOF\ngit status", plainRepo);
    }));
  it("reads the commands after a heredoc closed with a tab, and after a quoted or here-string <<", () => {
    blocked("cat <<-EOF\n\tx\n\tEOF\ngit push origin main", plainRepo);
    blocked('echo "see <<EOF"\ngit push origin main', plainRepo);
    blocked("cat <<< x\ngit push origin main", plainRepo);
  });
  it("falls back to master when origin/HEAD is unknown", () => {
    const repo = makeRepo(home, "master-repo", "master");
    sh(repo, ["switch", "-q", "feat/x"]);
    blocked("git push origin master", repo);
    blocked("git push origin HEAD:master", repo);
    allowed("git push origin feat/x", repo);
  });
  it("allows read-only git", () => allowed("git status && git log --oneline -5", plainRepo));
  it("honours git -C <dir>", () => blocked(`git -C "${plainRepo}" commit -m x`, home));
  it("honours cd in a compound command", () => blocked(`cd "${plainRepo}" && git commit -m x`, home));
  it("applies to the PowerShell tool", () => {
    blocked("git commit -m x", plainRepo, "PowerShell");
    blocked(`Set-Location '${plainRepo}'; git commit -m x`, home, "PowerShell");
  });
  it("understands Git Bash paths on Windows", { skip: !onWindows }, () => {
    blocked(`cd ${posix(plainRepo)} && git commit -m x`, home);
    blocked(`git -C ${posix(plainRepo)} commit -m x`, home);
    blocked("git commit -m x", posix(plainRepo));
  });
});

describe("quoting and escaping forms that hide a command or trunk", () => {
  it("reads quotes and escapes inside a word: m''ain, ma\"\"in, ma\\in", () => {
    blocked("git push -f origin m''ain", plainRepo);
    blocked('git push -f origin ma""in', plainRepo);
    blocked("git push -f origin ma\\in", plainRepo);
    blocked("git push origin 'ma'in", plainRepo);
    blocked("git push origin ma'in", plainRepo);
    blocked("git pu''sh origin main", plainRepo);
    blocked("git push -f origin ma`in", plainRepo, "PowerShell");
  });
  it("splits after a PowerShell backtick-escaped quote inside double quotes", () => {
    blocked('echo "`""; git push --force origin main', plainRepo, "PowerShell");
    blocked('echo "a`"b; c"; git push --force origin main', plainRepo, "PowerShell");
    blocked('echo `"; git push --force origin main', plainRepo, "PowerShell");
  });
  it("skips PowerShell here-strings, and reads what follows them", () => {
    blocked("$m = @'\nit's\n'@; git push --force origin main", plainRepo, "PowerShell");
    blocked('$m = @"\nsay "hi"\n"@; git push --force origin main', plainRepo, "PowerShell");
    allowed("$m = @'\ngit push --force origin main\n'@\nWrite-Host $m", plainRepo, "PowerShell");
    allowed('git commit -m @"\ngit push --force origin main\n"@ --allow-empty', home, "PowerShell");
  });
  it("ends a bash $'...' string at an unescaped quote only", () => {
    blocked("echo $'\\''; git push --force origin main", plainRepo);
    blocked("echo $'a\\'b; c'; git push --force origin main", plainRepo);
    allowed("echo $'it\\'s; git push --force origin main'", plainRepo);
  });
  it("reads an escaped quote as a literal character, not a quote pair", () => {
    onBranch(plainRepo, () => {
      blocked('git push --force --push-option=\\" origin main --push-option=\\"', plainRepo);
      blocked("git push --force --push-option=\\' origin main --push-option=\\'", plainRepo);
      blocked('git push --force --push-option=`" origin main --push-option=`"', plainRepo, "PowerShell");
    });
  });
  it("removes escapes from subcommands, flags and branches", () => {
    blocked("git pu\\sh -f origin main", plainRepo);
    blocked("git push -\\f origin main", plainRepo);
    blocked("git pu`sh -f origin main", plainRepo, "PowerShell");
    blocked("git push -`f origin main", plainRepo, "PowerShell");
  });
  it("reads $'main' and $\"main\" as main", () => {
    blocked("git push -f origin $'main'", plainRepo);
    blocked('git push -f origin $"main"', plainRepo);
    blocked("git push -f origin $'ma\\'in'", plainRepo);
    blocked("git push -f origin $'ma\\\\in'", plainRepo);
  });
  it("decodes the full ANSI-C escape set in $'...' words", () => {
    blocked("git $'pu\\x73h' --force origin main", plainRepo);
    blocked("git $'\\160ush' --force origin main", plainRepo);
    blocked("git $'pu\\u0073h' --force origin main", plainRepo);
    blocked("git $'pu\\U00000073h' --force origin main", plainRepo);
    blocked("git push $'--for\\x63e' origin main", plainRepo);
    blocked("git push --force origin $'ma\\x69n'", plainRepo);
    blocked("git push --force origin $'m\\141in'", plainRepo);
  });
  it("refuses a subcommand or flag with an undecodable $'...' escape, not a message", () => {
    blocked("git $'pu\\qsh' --force origin main", plainRepo);
    blocked("git push $'--for\\qce' origin main", plainRepo);
    blocked("git push --force origin $'ma\\qin'", plainRepo);
    allowed("git commit -m $'x\\qy\\tz' --allow-empty", home);
  });
  it("ends a $'...' word at an unescaped quote, so a commit message keeps its text", () => {
    allowed("git commit -m $'it\\'s -n ok' --allow-empty", home);
    blocked("git commit -m $'it\\'s' -n --allow-empty", home);
  });
  it("reads a PowerShell here-string as one literal word", () => {
    allowed("git commit -m @'\nit's -n ok\n'@ --allow-empty", home, "PowerShell");
    allowed('git commit -m @"\nit\'s -n ok\n"@ --allow-empty', home, "PowerShell");
    blocked("git commit -m @'\nit's -n ok\n'@\ngit push --force origin main", plainRepo, "PowerShell");
    blocked("git commit -m @'\nmsg\n'@ -n --allow-empty", home, "PowerShell");
  });
  it("does not let the PID before a quote open an ANSI-C string", () => {
    blocked("echo $$'\\'; git push --force origin main", plainRepo);
    blocked("echo $$$'a'; git push --force origin main", plainRepo);
  });
  it("opens a PowerShell here-string only at the start of a token", () => {
    blocked("echo x@'\n'; git push --force origin main", plainRepo, "PowerShell");
    blocked('echo x@"\n"; git push --force origin main', plainRepo, "PowerShell");
  });
  it("keeps escaped, quoted and Windows-path commands allowed", () => {
    allowed('git commit -m "it\'s \\"q\\" C:\\\\repo `x` back\\\\slash" --allow-empty', home);
    allowed("git push origin feat/x", plainRepo);
    allowed("git push -f origin $'feat/x'", plainRepo);
    allowed("echo $$; git push origin feat/x", plainRepo);
    allowed("git push --push-option=\\\" origin feat/x", plainRepo);
    allowed("git -C C:\\repo push origin feat/x", plainRepo, "PowerShell");
    allowed("Set-Location C:\\repo; git push -f origin feat/x", plainRepo, "PowerShell");
    allowed("git commit -m 'C:\\repo `x`' --allow-empty", home, "PowerShell");
    allowed("echo x@'; git push origin feat/x", plainRepo, "PowerShell");
  });
  it("keeps common commands allowed", () => {
    allowed('git commit -m "fix: ma\\in, it\'s `x` and m\'\'ain" --allow-empty', home);
    allowed("git commit -m \"say \\\"hi\\\"\" --allow-empty", home);
    allowed("git push origin feat/x", plainRepo);
    allowed("git push -u origin 'feat/x'", plainRepo);
    allowed("git push -f origin feat/x", plainRepo);
    allowed('git push origin "feat/x"', plainRepo);
    allowed('Write-Host "a `"quoted`" word"', plainRepo, "PowerShell");
    allowed('Write-Host "tick `` and `"q`""; Get-Date', plainRepo, "PowerShell");
    allowed("echo $'tab\\there'; ls", plainRepo);
  });
  it("on Windows reads an unknown shell as bash and PowerShell both, elsewhere as bash", () => {
    assert.ok(check('echo "`""; git push --force origin main', plainRepo, "powershell"));
    assert.equal(check("git push origin feat/x", plainRepo), null);
  });
});

describe("branch switching in a protected checkout", () => {
  it("blocks git switch", () => blocked("git switch feat/x", protectedRepo));
  it("keeps guarding when the config lists a folder that does not exist", () => {
    const config = path.join(home, "missing-entry-config.json");
    writeFileSync(config, JSON.stringify({ protectedCheckouts: [path.join(home, "gone"), protectedRepo] }));
    const env = { GIT_GUARD_CONFIG: config };
    try {
      assert.equal(runRaw({ tool_name: "Bash", cwd: protectedRepo, tool_input: { command: "git switch feat/x" } }, undefined, env).code, 2);
      assert.equal(runRaw({ tool_name: "Bash", cwd: plainRepo, tool_input: { command: "git commit -m x" } }, undefined, env).code, 2);
    } finally {
      rmSync(config, { force: true });
    }
  });
  it("blocks it when the config lists the checkout through a symlink", () => {
    const link = path.join(home, "served-link");
    symlinkSync(protectedRepo, link, process.platform === "win32" ? "junction" : "dir");
    const config = path.join(home, "symlinked-config.json");
    writeFileSync(config, JSON.stringify({ protectedCheckouts: [link] }));
    const env = { GIT_GUARD_CONFIG: config };
    try {
      const viaFlag = runRaw({ tool_name: "Bash", cwd: plainRepo, tool_input: { command: `git -C "${link}" switch feat/x` } }, undefined, env);
      assert.equal(viaFlag.code, 2, viaFlag.stderr);
      const viaCwd = runRaw({ tool_name: "Bash", cwd: link, tool_input: { command: "git switch feat/x" } }, undefined, env);
      assert.equal(viaCwd.code, 2, viaCwd.stderr);
      // The real path still matches when the config names the link.
      const viaRealPath = runRaw({ tool_name: "Bash", cwd: protectedRepo, tool_input: { command: "git switch feat/x" } }, undefined, env);
      assert.equal(viaRealPath.code, 2, viaRealPath.stderr);
    } finally {
      rmSync(link, { force: true });
      rmSync(config, { force: true });
    }
  });
  it("blocks git checkout <branch>", () => blocked("git checkout feat/x", protectedRepo));
  it("blocks git checkout -b and switch -c", () => {
    blocked("git checkout -b feat/y", protectedRepo);
    blocked("git switch -c feat/y", protectedRepo);
  });
  it("allows restoring files with --", () => allowed("git checkout -- a.txt", protectedRepo));
  it("allows restoring a path that is not a ref", () => allowed("git checkout a.txt", protectedRepo));
  it("allows restoring a path from a ref", () => allowed("git checkout HEAD a.txt", protectedRepo));
  it("blocks switching back with -", () => {
    blocked("git switch -", protectedRepo);
    blocked("git checkout -", protectedRepo);
  });
  it("blocks checking out a branch that exists only on origin, and --orphan", () => {
    sh(protectedRepo, ["update-ref", "refs/remotes/origin/feat/remote", "HEAD"]);
    blocked("git checkout feat/remote", protectedRepo);
    blocked("git checkout feat/not-anywhere", protectedRepo);
    blocked("git checkout --orphan fresh", protectedRepo);
  });
  it("allows switching in a repo that is not protected", () => allowed("git switch feat/x", plainRepo));
  it("blocks gh pr checkout, which switches the branch without saying git", () => {
    blocked("gh pr checkout 99", protectedRepo);
    blocked("gh co 99", protectedRepo);
    blocked("gh pr checkout", protectedRepo);
    blocked("gh pr checkout 99 --detach", protectedRepo);
    blocked("gh -R owner/repo pr checkout 99 -b mine", protectedRepo);
    blocked("gh --repo owner/repo pr checkout 99", protectedRepo);
    blocked(`cd "${protectedRepo}" && gh pr checkout 99`, home);
  });
  it("allows gh pr checkout in a plain repo, and what follows it runs on the PR branch", () => {
    allowed("gh pr checkout 99", plainRepo);
    allowed("gh pr checkout 99 && git commit -m x && git push", plainRepo);
    allowed("gh pr list && gh pr view 99", protectedRepo);
  });
  it("follows pushd, Push-Location and the -Path forms into a protected checkout", () => {
    blocked(`pushd "${protectedRepo}" && git checkout feat/x`, home);
    blocked(`Push-Location '${protectedRepo}'; git checkout feat/x`, home, "PowerShell");
    blocked(`Push-Location -Path '${protectedRepo}'; gh pr checkout 99`, home, "PowerShell");
    blocked(`Set-Location -LiteralPath '${protectedRepo}'; git switch feat/x`, home, "PowerShell");
  });
  it("names the trunk it found in the worktree recipe", () => {
    const repo = makeRepo(home, "served-master", "master");
    const config = configFile();
    const before = readFileSync(config, "utf8");
    writeFileSync(config, JSON.stringify({ protectedCheckouts: [protectedRepo, repo] }));
    try {
      const r = run("git switch feat/x", repo);
      assert.equal(r.code, 2);
      assert.match(r.stderr, /origin\/master/);
    } finally {
      writeFileSync(config, before);
    }
  });
  it("tracks a bare Push-Location, which pushes the current location and stays", () => {
    blocked(`Push-Location; Push-Location '${home}'; Pop-Location; git checkout feat/x`, protectedRepo, "PowerShell");
    allowed(`Push-Location '${home}'; Push-Location; git checkout feat/x`, protectedRepo, "PowerShell");
  });
  it("blocks git stash branch, which switches too", () => {
    blocked("git stash branch feat/y stash@{0}", protectedRepo);
    allowed("git stash branch feat/y stash@{0}", plainRepo);
  });
  it("blocks a stash push, save, pop or apply, which rewrite the served working tree", () => {
    blocked("git stash push -u -m wip", protectedRepo);
    blocked("git stash save wip", protectedRepo);
    blocked("git stash apply stash@{0}", protectedRepo);
    blocked("git stash pop stash@{0}", protectedRepo);
    allowed("git stash push -u -m wip && git stash apply stash@{0}", plainRepo);
  });
  it("allows the stash forms that leave the served tree alone, and points a bare stash at them", () => {
    allowed("git stash list && git stash show stash@{0}", protectedRepo);
    allowed("git stash create && git stash store -m wip deadbeef", protectedRepo);
    allowed("git stash --help && git stash -h", protectedRepo);
    for (const form of ["git stash", "git stash -u", "git stash -p", "git stash pop", "git stash apply"]) {
      const r = run(form, protectedRepo);
      assert.equal(r.code, 2, form);
      assert.match(r.stderr, /git stash create, then git stash store -m <tag> <sha>/, form);
    }
    blocked("git stash push -m -h", protectedRepo);
    allowed("git stash -u -m --help", plainRepo);
  });
  it("follows popd, Pop-Location and cd - back out of, and into, a protected checkout", () => {
    allowed(`pushd "${protectedRepo}" && popd && git checkout feat/x`, home);
    blocked(`pushd "${home}" && popd && git checkout feat/x`, protectedRepo);
    blocked(`cd "${home}" && cd - && git checkout feat/x`, protectedRepo);
    allowed(`Push-Location '${protectedRepo}'; Pop-Location; git checkout feat/x`, home, "PowerShell");
  });
  it("recognises git.exe and gh.exe", () => {
    blocked("gh.exe pr checkout 99", protectedRepo, "PowerShell");
    blocked("git.exe commit -m x", plainRepo, "PowerShell");
  });
});

describe("a ref named like origin's trunk", () => {
  it("keeps main guarded when a branch or tag is called origin/main", () => {
    const upstream = makeRepo(home, "shadow-origin");
    const clone = path.join(home, "shadow-clone");
    sh(home, ["clone", "-q", upstream, clone]);
    sh(clone, ["branch", "origin/main"]);
    blocked("git commit -m x", clone);
    blocked("git push origin main", clone);
    sh(clone, ["branch", "-D", "origin/main"]);
    sh(clone, ["tag", "origin/main"]);
    blocked("git commit -m x", clone);
  });
  it("does not take a tag called main for trunk", () => {
    const tagged = makeRepo(home, "tag-main", "master");
    sh(tagged, ["tag", "main"]);
    blocked("git commit -m x", tagged);
  });
  it("keeps main guarded on main when a tag is called main", () => {
    const repo = makeRepo(home, "tag-on-main");
    sh(repo, ["tag", "main"]);
    blocked("git commit -m x", repo);
  });
  it("blocks a bare push from a branch tracking origin's trunk when a ref is called origin/main", () => {
    const upstream = makeRepo(home, "shadow-upstream");
    const clone = path.join(home, "shadow-tracking");
    sh(home, ["clone", "-q", upstream, clone]);
    sh(clone, ["switch", "-q", "-c", "feat/y"]);
    sh(clone, ["branch", "--set-upstream-to=refs/remotes/origin/main"]);
    sh(clone, ["tag", "origin/main"]);
    blocked("git push", clone);
    sh(clone, ["tag", "-d", "origin/main"]);
    sh(clone, ["branch", "origin/main"]);
    blocked("git push", clone);
  });
});

describe("a branch whose upstream is trunk", () => {
  it("blocks a bare push, and allows one that names the branch", () => {
    const repo = makeRepo(home, "tracks-trunk");
    sh(repo, ["switch", "-q", "feat/x"]);
    sh(repo, ["branch", "--set-upstream-to=main"]);
    blocked("git push", repo);
    blocked("git push origin", repo);
    allowed("git push -u origin feat/x", repo);
    sh(repo, ["switch", "-q", "main"]);
    blocked("git switch feat/x && git push", repo);
    sh(repo, ["switch", "-q", "feat/x"]);
  });
  it("tells the safe form", () => {
    const r = run("git push", path.join(home, "tracks-trunk"));
    assert.equal(r.code, 2);
    assert.match(r.stderr, /git push -u origin <branch>/);
  });
});

const writeMode = (file, mode) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof mode === "string" ? JSON.stringify({ mode }) : mode.raw);
};
const projectMode = (repo) => path.join(repo, ".agents", "mode.json");
const machineMode = () => path.join(home, ".config", "agent-config", "mode.json");

// Commits the mode file on trunk with git itself, not through the hook: only that copy counts.
function commitMode(repo, mode) {
  writeMode(projectMode(repo), mode);
  sh(repo, ["add", ".agents/mode.json"]);
  sh(repo, ["commit", "-q", "-m", "mode"]);
}

describe("a repo in poc mode (AGENTS.md, Modes)", () => {
  let poc;
  before(() => {
    poc = makeRepo(home, "poc");
    commitMode(poc, "poc");
  });

  it("allows commits, merges and plain pushes on trunk", () => {
    allowed("git commit -m x", poc);
    allowed("git merge feat/x", poc);
    allowed("git push", poc);
    allowed("git push origin main", poc);
    allowed("git push --all", poc);
  });
  it("allows a bare push from a branch that tracks trunk, but not a forced one", () => {
    sh(poc, ["switch", "-q", "feat/x"]);
    sh(poc, ["branch", "--set-upstream-to=main"]);
    try {
      allowed("git push", poc);
      blocked("git push -f", poc);
      blocked("git push --force-with-lease", poc);
    } finally {
      sh(poc, ["switch", "-q", "main"]);
    }
  });
  it("still blocks rewriting or deleting trunk, in every spelling, and --no-verify", () => {
    for (const command of [
      "git push --force origin main",
      "git push origin +main",
      "git push --mirror",
      "git push --prune origin main",
      "git push --all --prune",
      "git push origin --delete main",
      "git push origin :main",
      "git push origin :refs/heads/main",
      "git push origin +:main",
      "git push origin +:",
      "git push origin +refs/heads/*:refs/heads/*",
      "git push origin :refs/heads/*",
      "git commit --no-verify -m x",
    ]) blocked(command, poc);
  });
  it("still guards a served checkout and the shared stash stack", () => {
    blocked("git stash", poc);
    writeFileSync(configFile(), JSON.stringify({ protectedCheckouts: [protectedRepo, poc] }));
    try {
      blocked("git switch feat/x", poc);
    } finally {
      writeFileSync(configFile(), JSON.stringify({ protectedCheckouts: [protectedRepo] }));
    }
  });
  it("is the repo's own: another repo stays guarded", () => blocked("git commit -m x", plainRepo));
  it("lets a plain matching push (:) reach trunk, which a startup repo blocks", () => {
    allowed("git push origin :", poc);
    blocked("git push origin :", plainRepo);
    blocked("git push origin +:", plainRepo);
  });
  it("allows a glob that cannot reach trunk", () => allowed("git push origin 'refs/heads/feat/*:refs/heads/feat/*'", poc));
});

describe("where the mode is read from", () => {
  it("only the copy committed on trunk counts: a file in the working tree, or on a branch, relaxes nothing", () => {
    const repo = makeRepo(home, "uncommitted-poc");
    writeMode(projectMode(repo), "poc");
    blocked("git commit -m x", repo);
    sh(repo, ["switch", "-q", "feat/x"]);
    sh(repo, ["add", ".agents/mode.json"]);
    sh(repo, ["commit", "-q", "-m", "mode on a branch"]);
    sh(repo, ["switch", "-q", "main"]);
    blocked("git commit -m x", repo);
    blocked("git merge feat/x", repo);
  });
  it("never takes poc from the machine's default: a repo that sets none stays guarded", () => {
    writeMode(machineMode(), "poc");
    try {
      blocked("git commit -m x", plainRepo);
    } finally {
      rmSync(machineMode());
    }
  });
  it("guards a project whose committed mode is startup, enterprise or broken", () => {
    const repo = makeRepo(home, "declared");
    for (const mode of ["startup", "enterprise", { raw: "{not json" }, { raw: JSON.stringify({ mode: "POC" }) }, { raw: JSON.stringify({}) }]) {
      commitMode(repo, mode);
      blocked("git commit -m x", repo);
    }
  });
});

describe("stash (any repo)", () => {
  it("blocks a bare stash, with or without flags", () => {
    blocked("git stash", plainRepo);
    blocked("git stash -u", plainRepo);
    blocked("git stash push", plainRepo);
    blocked("git stash push -u", plainRepo);
  });
  it("blocks pop, apply, drop and branch without a stash reference, and clear", () => {
    blocked("git stash pop", plainRepo);
    blocked("git stash apply", plainRepo);
    blocked("git stash drop", plainRepo);
    blocked("git stash branch feat/y", plainRepo);
    blocked("git stash clear", plainRepo);
  });
  it("allows the help forms", () => {
    allowed("git stash --help", plainRepo);
    allowed("git stash -h", plainRepo);
  });
  it("blocks stash save and stash store without a message", () => {
    blocked("git stash save", plainRepo);
    blocked("git stash store deadbeef", plainRepo);
    allowed("git stash store -m wip deadbeef", plainRepo);
  });
  it("reads a message that happens to be an action word as the message", () => {
    allowed("git stash -u -m pop", plainRepo);
    allowed("git stash push --message clear", plainRepo);
  });
  it("allows a tagged push, an attached message, and any action naming its entry", () => {
    allowed("git stash push -u -m wip-review", plainRepo);
    allowed("git stash push --message=wip", plainRepo);
    allowed("git stash -um wip", plainRepo);
    allowed("git stash -mwip", plainRepo);
    allowed("git stash save wip", plainRepo);
    allowed("git stash apply stash@{0}", plainRepo);
    allowed("git stash pop stash@{2} && git stash drop stash@{1}", plainRepo);
    allowed("git stash list --format='%H %s' && git stash show -p stash@{1}", plainRepo);
  });
  it("names the safe form in the reason, with a command that prints hashes", () => {
    const r = run("git stash", plainRepo);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /git stash push -u -m <tag>/);
    assert.match(r.stderr, /--format='%H %s'/);
  });
});

describe("fail open", () => {
  it("ignores non-git commands", () => allowed("npm test", plainRepo));
  it("ignores other tools", () => allowed("git commit -m x", plainRepo, "Read"));
  it("allows on malformed input", () => {
    const r = spawnSync(process.execPath, [HOOK], { input: "not json", encoding: "utf8" });
    assert.equal(r.status, 0);
  });
  it("allows outside a repository", () => allowed("git commit -m x", home));
  it("still refuses the unsafe stash forms where the repo cannot be located", () => {
    blocked("git stash", home);
    blocked('cd "$REPO" && git stash pop', home);
  });
});

describe("the worktree recipe", () => {
  it("is quoted verbatim in AGENTS.md, so the hook's message and the rule cannot drift", () => {
    const standards = readFileSync(path.join(import.meta.dirname, "..", "..", "..", "AGENTS.md"), "utf8");
    assert.ok(standards.includes(worktreeRecipe("main")), `AGENTS.md does not contain: ${worktreeRecipe("main")}`);
  });
});

describe("where the protected checkouts are read from", () => {
  it("names the config file and the standards in the block message", () => {
    const r = run("git switch feat/x", protectedRepo);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /~\/\.config\/agent-config\/git-guard\.json/);
    assert.match(r.stderr, /\(AGENTS\.md, Workflow\)/);
  });
  it("falls back to the file claude-code-config wrote when the current one is absent", () => {
    const current = configFile();
    const legacy = path.join(home, ".claude", "git-guard.json");
    const saved = readFileSync(current, "utf8");
    rmSync(current);
    mkdirSync(path.dirname(legacy), { recursive: true });
    writeFileSync(legacy, saved);
    try {
      blocked("git switch feat/x", protectedRepo);
    } finally {
      writeFileSync(current, saved);
      rmSync(legacy);
    }
  });
  it("lets GIT_GUARD_CONFIG name the file", () => {
    const other = path.join(home, "elsewhere.json");
    writeFileSync(other, JSON.stringify({ protectedCheckouts: [plainRepo] }));
    const r = runRaw({ tool_name: "Bash", cwd: plainRepo, tool_input: { command: "git switch feat/x" } }, null, { GIT_GUARD_CONFIG: other });
    assert.equal(r.code, 2, r.stderr);
    const unaffected = runRaw({ tool_name: "Bash", cwd: protectedRepo, tool_input: { command: "git switch feat/x" } }, null, { GIT_GUARD_CONFIG: other });
    assert.equal(unaffected.code, 0, unaffected.stderr);
  });
});

// One suite per tool dialect: the same rules, read from that tool's payload and answered in its shape.
// BLOCK is a command the protected repo refuses; PASS is one every repo allows.
const BLOCK = "git switch feat/x";
const PASS = "git status";
const DIALECTS = [
  {
    tool: "cursor",
    shell: (command, cwd) => ({ command, cwd }),
    other: () => null,
    deny: (reason) => ({ continue: true, permission: "deny", user_message: reason, agent_message: reason }),
  },
  {
    tool: "copilot",
    shell: (command, cwd) => ({ toolName: "bash", toolArgs: { command }, cwd }),
    other: (cwd) => ({ toolName: "edit", toolArgs: { command: BLOCK }, cwd }),
    deny: (reason) => ({ permissionDecision: "deny", permissionDecisionReason: reason }),
  },
  {
    tool: "antigravity",
    shell: (command, cwd) => ({ toolCall: { name: "run_command", args: { CommandLine: command, Cwd: cwd } }, workspacePaths: [home] }),
    other: (cwd) => ({ toolCall: { name: "view_file", args: { CommandLine: BLOCK, Cwd: cwd } }, workspacePaths: [cwd] }),
    deny: (reason) => ({ decision: "deny", reason }),
  },
];

for (const d of DIALECTS) {
  describe(`the ${d.tool} dialect`, () => {
    it("denies in the tool's JSON, with the reason, exit 0", () => {
      const r = runRaw(d.shell(BLOCK, protectedRepo), d.tool);
      assert.equal(r.code, 0, r.stderr);
      const answer = JSON.parse(r.stdout);
      const reason = Object.values(answer).find((v) => typeof v === "string" && v.startsWith("git-guard: "));
      assert.ok(reason, `no reason in ${r.stdout}`);
      assert.match(reason, /serves a running dev server/);
      assert.deepEqual(answer, d.deny(reason));
      assert.equal(r.stderr, "");
    });
    it("allows with exit 0 and nothing on stdout", () => {
      const r = runRaw(d.shell(PASS, protectedRepo), d.tool);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, "");
    });
    if (d.other(protectedRepo)) {
      it("ignores a call to a tool that is not the shell", () => {
        const r = runRaw(d.other(protectedRepo), d.tool);
        assert.equal(r.code, 0, r.stderr);
        assert.equal(r.stdout, "");
      });
    }
    it("fails open on a payload that does not parse", () => {
      const r = runRaw("{not json", d.tool);
      assert.equal(r.code, 0);
      assert.equal(r.stdout, "");
    });
  });
}

describe("the copilot PascalCase form and string arguments", () => {
  it("reads the Claude-shaped payload Copilot sends under PreToolUse", () => {
    const r = runRaw({ tool_name: "Bash", tool_input: { command: BLOCK }, cwd: protectedRepo }, "copilot");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).permissionDecision, "deny");
  });
  it("reads toolArgs handed over as a JSON string", () => {
    const r = runRaw({ toolName: "powershell", toolArgs: JSON.stringify({ command: BLOCK }), cwd: protectedRepo }, "copilot");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).permissionDecision, "deny");
  });
});

describe("the antigravity working directory", () => {
  it("falls back to the first workspace path when the call names no Cwd", () => {
    const r = runRaw({ toolCall: { name: "run_command", args: { CommandLine: BLOCK } }, workspacePaths: [protectedRepo] }, "antigravity");
    assert.equal(r.code, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).decision, "deny");
  });
});

describe("an unknown tool, and a broken payload for claude", () => {
  it("fails open on a tool the hook does not know", () => {
    const r = runRaw({ tool_name: "Bash", tool_input: { command: BLOCK }, cwd: protectedRepo }, "codex");
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "");
  });
  it("fails open on a payload that does not parse", () => {
    const r = runRaw("{not json", null);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "");
  });
});
