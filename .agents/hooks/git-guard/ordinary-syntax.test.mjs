// Run with: node --test .agents/hooks/git-guard/ordinary-syntax.test.mjs
// A git call that ordinary shell syntax puts somewhere other than the start of a line, and git's other spellings of
// the same call (issue #101), through check() on throwaway repos. Each refused form has its allowed sibling.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { splitCommands } from "./commands.mjs";
import { environmentReason, loadEnvironmentRules } from "./environments.mjs";
import { UNREADABLE_LINE_REASON } from "./fail-closed.mjs";
import { check } from "./git-guard.mjs";
import { readRun } from "./programs.mjs";
import { callWords } from "./shell-words.mjs";

const HOOK = path.join(import.meta.dirname, "git-guard.mjs");
let home;
let trunk;
let feature;
let poc;
let served;

function makeRepo(name, { branch = "main", mode } = {}) {
  const dir = path.join(home, name);
  const git = (...args) => execFileSync("git", ["-C", dir, "-c", "user.email=t@example.com", "-c", "user.name=t", ...args], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "main", dir]);
  mkdirSync(path.join(dir, ".agents"));
  writeFileSync(path.join(dir, ".agents", "mode.json"), JSON.stringify({ mode: mode ?? "startup" }));
  git("add", ".");
  git("commit", "-q", "-m", "init");
  git("branch", "feat/x");
  if (branch !== "main") git("switch", "-q", branch);
  return dir;
}

const configFile = () => path.join(home, ".config", "agent-config", "git-guard.json");
const saved = { home: process.env.GIT_GUARD_HOME, config: process.env.GIT_GUARD_CONFIG };

before(() => {
  home = mkdtempSync(path.join(tmpdir(), "git-guard-syntax-"));
  trunk = makeRepo("trunk");
  feature = makeRepo("feature", { branch: "feat/x" });
  poc = makeRepo("poc", { mode: "poc" });
  served = makeRepo("served");
  mkdirSync(path.dirname(configFile()), { recursive: true });
  writeFileSync(configFile(), JSON.stringify({ protectedCheckouts: [served] }));
  process.env.GIT_GUARD_HOME = home;
  delete process.env.GIT_GUARD_CONFIG;
});

after(() => {
  for (const [name, value] of [["GIT_GUARD_HOME", saved.home], ["GIT_GUARD_CONFIG", saved.config]]) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(home, { recursive: true, force: true });
});

const blocked = (command, dir, shell = "bash") => {
  const reason = check(command, dir, shell);
  assert.ok(reason, `expected block for ${command}`);
  assert.notEqual(reason, UNREADABLE_LINE_REASON, `expected a rule's own reason for ${command}`);
};
const allowed = (command, dir, shell = "bash") => assert.equal(check(command, dir, shell), null, `expected allow for ${command}`);
const eachBlocked = (dir, commands, shell) => commands.forEach((command) => blocked(command, dir, shell));
const eachAllowed = (dir, commands, shell) => commands.forEach((command) => allowed(command, dir, shell));

describe("a git call after shell keywords and brackets", () => {
  it("is read inside if, for, while, functions and case", () =>
    eachBlocked(feature, [
      "if npm test; then git push origin main; fi",
      "if npm test; then\n  git push origin main\nfi",
      "if ! git push origin main; then echo no; fi",
      "if a; then b; else git push origin main; fi",
      "for i in 1; do git push origin main; done",
      "until git push origin main; do sleep 1; done",
      "deploy() { git push origin main; }; deploy",
      "function deploy { git push origin main; }; deploy",
      "case x in x) git push origin main;; esac",
      "case $a in (a|b) git push origin main;; esac",
      "case $a in a) ls;; b) git push origin main;; esac",
    ]));
  it("is read in ( … ) and { … }, glued or not", () =>
    eachBlocked(feature, [
      "(git push origin main)",
      "(cd . && git push origin main)",
      "( git push origin main ) && echo ok",
      "{ git push origin main; }",
      "((git push origin main))",
      "((git push origin main); ls)",
      "echo $((1 << 2))\ngit push origin main",
      "(( 1 << 2 ))\ngit push origin main",
      "x=$(cd .; git push origin main)",
      "a=($(git push origin main))",
      "diff <(git push origin main) a",
      "a=(1 2); git push origin main",
    ]));
  it("is read after a single &, which is not a redirection", () => {
    eachBlocked(feature, ["true & git push origin main", "npm run dev &git push origin main", "ls 2>&1 & git push origin main"]);
    eachAllowed(feature, ["git push origin feat/x 2>&1 & wait", "git push origin feat/x &> log"]);
  });
  it("leaves the same shapes around a feature push alone", () =>
    eachAllowed(feature, [
      "(git push -u origin feat/x)",
      "if npm test; then git push -u origin feat/x; fi",
      "(cd . && git commit -m x) && git push -u origin feat/x",
      "for b in a b; do git branch -d $b; done",
      "case x in x) git push origin feat/x;; esac",
      "[[ $(git branch --show-current) == main ]] && echo trunk",
      "arr=(a b) && git status",
      "args=(git push origin main); echo",
      "declare -a args+=(git push origin main)",
    ]));
});

describe("a git call behind a wrapper or another shell", () => {
  it("is read behind sudo, env, time and the like, with their options", () =>
    eachBlocked(feature, [
      "time git push origin main",
      "time -p git push origin main",
      "sudo git push origin main",
      "sudo -u me -E git push origin main",
      "sudo -iu me git push origin main",
      "env X=1 git push origin main",
      "env -u Y X=1 git push origin main",
      "timeout 60 git push origin main",
      "timeout -k 5 --signal=KILL 60s git push origin main",
      "nohup git push origin main &",
      "command git push origin main",
      "exec git push origin main",
      "echo x | xargs git push origin main",
      "echo x | xargs --replace git push origin main",
      "xargs --max-lines git push origin main",
      "sudo env X=1 nice -n 5 git push origin main",
      "/usr/bin/git push origin main",
      '"/opt/my tools/git" push origin main',
      "GIT push origin main",
    ]));
  it("is read in a shell's command string, script heredoc and eval", () =>
    eachBlocked(feature, [
      'bash -c "git push origin main"',
      "bash -lc 'cd . && git push origin main'",
      "sudo sh -e -c 'git push origin main'",
      "bash -o pipefail -c 'git push origin main'",
      "xargs -I{} sh -c 'git push origin main'",
      'eval "git push origin main"',
      "bash <<'EOF'\ngit push origin main\nEOF",
      "bash -s x <<EOF\ngit push origin main\nEOF",
      "cat <<EOF | bash\ngit push origin main\nEOF",
      "cat <<'EOF' |\ngit push origin main\nEOF\nsh",
      'pwsh -NoProfile -Command "git push origin main"',
      'cmd /c "git push origin main"',
      'cmd //c "git push origin main"',
      "bash -euo pipefail -c 'git push origin main'",
      "bash -euo pipefail <<'EOF'\ngit push origin main\nEOF",
      "flock /tmp/l -c 'git push origin main'",
      "env -S 'git push origin main'",
    ]));
  it("leaves a mention, a script file and a feature push alone", () =>
    eachAllowed(feature, [
      'grep -r "git push origin main" .',
      "sudo grep git push origin main",
      "echo git push origin main",
      "command -v git",
      "bash -c 'git push origin feat/x'",
      "bash deploy.sh <<EOF\ngit push origin main\nEOF",
      "bash -c",
      'gh pr create --title "x" --body "run (git push origin main) & then; git push origin main"',
      "git stash list | xargs git stash drop",
    ]));
});

describe("a commit or PR text that names a push", () => {
  it("is not read as one, in a string or any heredoc of the line", () =>
    eachAllowed(feature, [
      'git commit -m "never (git push origin main)"',
      "git commit -m 'if x; then git push origin main; fi'",
      "git commit -F - <<'EOF'\nfix: x\n\n(git push origin main)\nthen git push origin main\nEOF",
      "git commit -F - <<'EOF' && git push -u origin feat/x\nit's (git push origin main)\nEOF",
      "cat <<'EOF' | gh issue create -F -\ngit push origin main\nEOF",
      "cat > a <<A > b <<'B'\ngit push origin main\nA\ngit push origin main\nB\necho done",
      "git commit -m \"$(cat <<'EOF'\n(git push origin main) & git push origin main\nEOF\n)\"",
      "# (git push origin main)\ngit status",
      "cat <<'EOF' > a.md; bash -s < other\ngit push origin main\nEOF",
      "git commit -F - <<'EOF' && curl x | bash\ngit push origin main\nEOF",
      "cat > f <<'EOF'\nfoo\nEOF)\n(git push origin main)\nEOF",
      "((n<<=1))\ngit commit -m 'stop $(git push origin main) here'",
      "cat > r.md <<'END OF FILE'\ngit push origin main\nEND OF FILE",
      'git commit -F - <<"END MSG"\ngit push origin main\nEND MSG',
    ]));
  it("still reads what follows it", () =>
    eachBlocked(feature, [
      "git commit -F - <<'EOF' && git push origin main\nmsg\nEOF",
      "cat > a <<A > b <<'B'\nx\nA\ny\nB\ngit push origin main",
    ]));
});

describe("redirections beside a git call", () => {
  it("are not its arguments", () => {
    eachBlocked(trunk, [
      "git push origin 2>&1",
      "git push origin > log 2>&1 | tail -5",
      "git push origin &>log",
      "git push origin main>log",
      "git push origin main&>/dev/null",
      "git push origin main 2>/dev/null",
      "2>/dev/null git push",
      "git stash pop 2>&1",
      "git stash pop 2>/dev/null",
    ]);
    blocked("git checkout feat/x 2>&1", served);
    blocked("git switch feat/x >/dev/null", served);
  });
  it("change nothing else", () => {
    eachAllowed(feature, ["git push origin feat/x > main", "git push origin feat/x 2>&1 | tee main", "git commit -m 'a > b' --allow-empty"]);
    allowed("git checkout .agents 2>&1", feature);
    allowed("git diff --name-only | xargs git checkout", served);
  });
  it("leave the words the program gets", () => {
    assert.deepEqual(callWords("git push origin 2>&1 >log <in >>x main"), ["git", "push", "origin", "main"]);
    assert.deepEqual(callWords("echo a2>f '2>&1' \\> 3 >| g"), ["echo", "a2", "2>&1", ">", "3"]);
    assert.deepEqual(callWords("cat <<<x -"), ["cat", "-"]);
    assert.deepEqual(callWords("git -C $(git rev-parse --show-toplevel) push"), ["git", "-C", "$(…)", "push"]);
  });
});

describe("git's other spellings", () => {
  it("reads heads/main as main", () => {
    eachBlocked(feature, ["git push origin HEAD:heads/main", "git push origin :heads/main", "git push origin +HEAD:heads/main"]);
    allowed("git push origin HEAD:heads/feat/x", feature);
  });
  it("reads the subcommand after a global option with a separate value", () => {
    eachBlocked(trunk, ["git --git-dir .git push origin main", "git --work-tree . commit -m x", "git --namespace n commit -m x"]);
    allowed("git --git-dir .git push origin feat/x", trunk);
  });
  it("follows --git-dir and every -C to the repository", () => {
    eachBlocked(feature, [`git --git-dir ${trunk}/.git --work-tree ${trunk} commit -m x`, `git --git-dir=${trunk}/.git commit -m x`, "git -C .. -C trunk commit -m x"]);
    eachAllowed(trunk, [`git --git-dir=${feature}/.git commit -m x`, "git -C .. -C feature commit -m x"]);
  });
  it("reads the short form of a long option, and --config-env", () => {
    eachBlocked(feature, [
      "git push --no-verif origin feat/x",
      "git --config-env=core.hooksPath=X push origin feat/x",
      "git --config-env core.hooksPath=X push origin feat/x",
      "git push --branches",
      "git push --al",
    ]);
    eachAllowed(feature, ["git merge --no-verify-signatures feat/x", "git push --dry-run origin feat/x", "git push --atomic origin feat/x"]);
  });
  it("reads clustered and shortened delete and force flags in a poc", () => {
    eachBlocked(poc, ["git push -qd origin main", "git push --delet origin main", "git push --forc origin main", "git push -qf origin main", "git push --mirr", "git push --prun origin main"]);
    eachAllowed(poc, ["git push -q origin main", "git push -ofd origin main", "git push --follow-tags origin main"]);
  });
  it("does not read a push option's letters as flags", () => blocked("git push -odebug", trunk));
});

describe("the folder a command runs in", () => {
  it("goes back to where it was after a subshell or a background list", () => {
    blocked(`(cd ${feature}); git commit -m x`, trunk);
    blocked(`cd ${feature} && npm run dev & git commit -m x`, trunk);
    blocked(`(cd ${trunk} && git commit -m x)`, feature);
    blocked(`if true; then cd ${trunk}; git commit -m x; fi`, feature);
    allowed(`(cd ${trunk}); git commit -m x`, feature);
    allowed(`(cd ${feature} && git commit -m x)`, trunk);
    allowed(`{ cd ${feature}; }; git commit -m x`, trunk);
  });
  it("judges a push by the names in it when only the shell knows the folder", () => {
    eachBlocked(feature, ['cd "$(git rev-parse --show-toplevel)" && git push origin main', 'git -C "$REPO" push origin main', 'cd "$REPO" && git push origin HEAD:master']);
    eachAllowed(feature, ['cd "$REPO" && git push -u origin feat/x', 'git -C "$REPO" push', 'git -C "$REPO" commit -m x']);
    assert.match(check('git -C "$REPO" push origin main', feature, "bash"), /write the folder's path literally/);
  });
  it("does not lose track when the path steps up from an unknown folder", () => {
    eachBlocked(home, ['cd "$(dirname "$0")/.." && git push origin main', 'git -C "$REPO/.." push origin main', 'cd "$REPO" && cd .. && git push origin main']);
  });
  it("stays put after a cd another process ran", () => {
    eachBlocked(trunk, [
      "sudo cd /tmp; git commit -m x",
      "env cd /tmp; git commit -m x",
      "coproc cd /tmp; git commit -m x",
      `{ cd ${feature}; ls; } | cat; git commit -m x`,
      `cd ${feature} | cat; git commit -m x`,
      `for i in 1; do cd ${feature}; done | cat; git commit -m x`,
    ]);
    eachAllowed(trunk, [`command cd ${feature} && git commit -m x`, `cd ${feature} && ls | cat; git commit -m x`, `{ cd ${feature} && ls | cat; }; git commit -m x`]);
  });
  it("may really hold a $ in its name", () => {
    mkdirSync(path.join(trunk, "src", "$id"), { recursive: true });
    eachBlocked(trunk, ["cd 'src/$id' && git commit -m x", "git -C 'src/$id' commit -m x"]);
  });
  it("is the one an eval moved to", () => {
    blocked(`eval "cd ${trunk}"; git commit -m x`, feature);
    allowed(`eval "cd ${feature}"; git commit -m x`, trunk);
    allowed(`bash -c "cd ${trunk}"; git commit -m x`, feature);
  });
  it("is the wrapper's when it names one", () => {
    allowed(`env -C ${feature} git commit -m x`, trunk);
    blocked(`env -C ${trunk} git commit -m x`, feature);
    blocked(`sudo --chdir=${trunk} git commit -m x`, feature);
  });
  it("is the command's own when --git-dir names no checkout", () => {
    eachBlocked(feature, ["git --git-dir=/repos/bare.git push origin main", `git --git-dir=${trunk}/.git/worktrees/wt push origin main`]);
    blocked('git --git-dir="$(git rev-parse --git-dir)" commit -m x', trunk);
    blocked("git --git-dir=/repos/bare.git push origin main", home);
  });
  it("reads $PWD", () => blocked('cd "$PWD" && git commit -m x', trunk));
});

describe("a cd or a switch that may not run", () => {
  it("does not hide trunk from what follows an if, a loop, a case or a function", () => {
    eachBlocked(trunk, [
      "if [ -d app ]; then cd app; fi; git commit -m x",
      'if [ -n "$X" ]; then git switch feat/x; fi; git commit -m x',
      'for p in a b; do cd "$p"; ls; done; git commit -m x',
      "case $x in a) git switch feat/x;; esac; git commit -m x",
      `go() { cd ${feature}; }; git commit -m x`,
      "f() { git switch feat/x; }; git commit -m x",
      "function f { git switch feat/x; }; git commit -m x",
      "x=$(if a; then git switch feat/x; fi); git commit -m x",
      "git diff --name-only | xargs git checkout && git commit -m x",
      "f() ( git switch feat/x ); git commit -m x",
      "if a; then case $f in z) git switch feat/x;; esac; git commit -m x; fi",
      "{ case $f in z) git switch feat/x;; esac; git commit -m x; }",
      "if a; then git switch feat/x; else case $f in z) ls;; esac; git commit -m x; fi",
      "case $x in a) git switch feat/x;; b|if|c) ls;; esac; git commit -m x",
      '[ -n "$X" ] && { git switch feat/x; }; git commit -m x',
      '[ -n "$X" ] &&\n{ git switch feat/x; }; git commit -m x',
      `a || { cd ${feature}; }; git commit -m x`,
      "true && if a; then git switch feat/x; else git switch -c b; fi; git commit -m x",
      "true && (git switch feat/x); git commit -m x",
    ]);
    blocked("if ($a) { git switch feat/x }; git commit -m x", trunk, "powershell");
  });
  it("is followed inside the block, and after one whose every branch does it", () => {
    eachAllowed(trunk, [
      "if a; then git switch feat/x; git commit -m x; fi",
      "if a; then git switch feat/x; else git switch -c feat/y; fi; git commit -m x",
      "case $x in a) git switch feat/x;; *) git switch -c feat/y;; esac; git commit -m x",
      `if a; then cd ${feature}; else cd ${feature}; fi; git commit -m x`,
      `for d in ${feature}; do cd ${feature} && git commit -m x; done`,
      "{ git switch feat/x; }; git commit -m x",
      `a=(); { cd ${feature}; }; git commit -m x`,
      "if ! git switch feat/x; then git switch -c feat/x; fi; git commit -m x",
      "git switch feat/y || { git switch -c feat/y; }; git commit -m x",
    ]);
    eachBlocked(feature, [`if ! cd ${trunk}; then exit 1; else git commit -m x; fi`, "if ! git switch main; then exit 1; else git commit -m x; fi"]);
    blocked("if a; then git switch feat/x; else git commit -m x; fi", trunk);
  });
  it("tells a case pattern's bracket from a group's", () => {
    blocked(`( cd ${trunk}\ncase $x in a) ls;; (b) ls;; esac\ngit commit -m x )`, feature);
    allowed(`( cd ${feature}\ncase $x in a) ls;; b|c) ls;; esac\ngit commit -m x )`, trunk);
    blocked(`( cd ${feature}; case $x in a) ls;; esac ); git commit -m x`, trunk);
  });
  it("goes with a { … } group sent to the background", () => {
    blocked(`{ cd ${feature}; npm start; } &\ngit commit -m x`, trunk);
    blocked(`for i in 1; do cd ${feature}; ls; done &\ngit commit -m x`, trunk);
  });
  it("refuses a line with too many ways to go", () => {
    const line = Array.from({ length: 8 }, (_, i) => `if a; then cd d${i}; fi`).join("; ");
    assert.equal(check(`${line}; git commit -m x`, feature, "bash"), UNREADABLE_LINE_REASON);
  });
});

describe("PowerShell", () => {
  it("reads a git call in a block, a group, an assignment and after the call operator", () =>
    eachBlocked(feature, [
      "if ($?) { git push origin main }",
      "if ($?) {git push origin main}",
      "if ($a) { ls } else { git push origin main }",
      "1..3 | ForEach-Object { git push origin main }",
      "$out = git push origin main",
      "$out=git push origin main",
      "$r[0] = git push origin main",
      "$h['a'] = git push origin main",
      "[string] $x = git push origin main",
      "[string]$x=git push origin main",
      "$a, $b = git push origin main",
      "[void](git push origin main)",
      "Write-Host (git push origin main)",
      "& git push origin main",
      "if ($ok) { git -C ${repo} push origin main }",
      "& 'C:\\Program Files\\Git\\cmd\\git.exe' push origin main",
    ], "powershell"));
  it("keeps the arguments after a ( … ), and feature pushes allowed", () => {
    blocked("git commit -m (Get-Content m.txt) --no-verify", feature, "powershell");
    blocked("if ($ok) { git log -1 --format=@{u}; git push origin }", trunk, "powershell");
    eachAllowed(feature, ["if ($?) { git push origin feat/x }", "$b = git branch --show-current", "<# (git push origin main) #>\ngit status", "<#\nnote { git push origin main }\n#>\ngit status", "git commit -m (Get-Content m.txt)", "git stash apply 'stash@{0}'"], "powershell");
  });
});

describe("the parts a line is read in", () => {
  it("splits commands and says what ended each", () => {
    const parts = (command, shell) => splitCommands(command, shell).filter((c) => c.text).map(({ text, endedBy }) => [text, endedBy]);
    assert.deepEqual(parts("a && (b; c) & d | e"), [["a", "chain"], ["b", ";"], ["c", ")"], ["d", "pipe"], ["e", ";"]]);
    assert.deepEqual(parts("a 2>&1 &> f"), [["a 2>&1 &> f", ";"]]);
    assert.deepEqual(parts("if (x) { a } else { b }", "powershell"), [["if (x)", "{"], ["a", "}"], ["else", "{"], ["b", "}"]]);
  });
  it("finds the program", () => {
    const run = (...words) => readRun(words);
    assert.deepEqual(run("sudo", "-iu", "me", "env", "A=1", "git", "push").words, ["git", "push"]);
    assert.deepEqual(run("xargs", "-n1", "git", "push").words, ["git", "push", "{}"]);
    assert.deepEqual(run("xargs", "-I", "%", "git", "push", "%").words, ["git", "push", "{}"]);
    assert.deepEqual(run("env", "-C", "a", "sudo", "--chdir=b", "git").folders, ["a", "b"]);
    assert.deepEqual(run("then").words, []);
  });
});

describe("the time a line may take", () => {
  const hostile = {
    groups: `${"a (b) ".repeat(8000)}; git push origin main`,
    "nested groups": `${"(".repeat(4000)}git push origin main${")".repeat(4000)}`,
    "nested arguments": `x ${"(x ".repeat(3000)}git push origin main${")".repeat(3000)}`,
    "unclosed case": `${"case x in ".repeat(5000)}(git push origin main)`,
    heredocs: `${"cat <<A <<B; ".repeat(3000)}\ngit push origin main`,
    redirections: `${"> a ".repeat(20000)}git push origin main`,
  };
  for (const [name, command] of Object.entries(hostile)) {
    it(`is bounded for ${name}`, () => {
      const started = Date.now();
      check(command, feature, "bash", 1000);
      assert.ok(Date.now() - started < 5000, `${name} took ${Date.now() - started} ms`);
    });
  }
  const rules = loadEnvironmentRules({ protectedEnvironments: [{ command: "cli", environmentFlags: ["-e"], protected: ["production"] }] });
  it("is bounded for the shell heredocs the environment rule reads", () => {
    for (const unit of ["bash <<A ", "bash <<A\n", "bash "]) {
      const started = Date.now();
      environmentReason(`cli -e dev ${unit.repeat(5000)}`, rules);
      assert.ok(Date.now() - started < 5000, `${unit} took ${Date.now() - started} ms`);
    }
    assert.ok(environmentReason("cat x\nbash <<A <<'B'\nls\nA\ncli up\nB\n", rules));
  });
  it("refuses a very long line that names a declared CLI, and lets any other long line run", () => {
    assert.throws(() => environmentReason(`cli ${"bash ".repeat(20_000)}`, rules));
    assert.equal(environmentReason("x".repeat(100_000), rules), null);
    assert.equal(environmentReason(`cat > f.md <<'EOF'\n${"the cli runs up\n".repeat(6000)}EOF`, rules), null);
  });
});

describe("a database MCP tool while the config cannot be read", () => {
  const call = (tool) => spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: tool, tool_input: { sql: "select 1" } }), encoding: "utf8", env: { ...process.env, GIT_GUARD_CONFIG: path.join(home, "broken.json") } });
  it("is refused with the config error; any other MCP tool runs", () => {
    writeFileSync(path.join(home, "broken.json"), "{ nope");
    const refused = call("mcp__cloudflare__execute");
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /config file cannot be read/);
    assert.equal(call("mcp__slack__post").status, 0);
  });
});
