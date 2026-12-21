// Run with: node --test .agents/hooks/git-guard/substitutions.test.mjs
// Command substitutions inside double quotes, push flag values, CLOUDFLARE_ENV mentions and PowerShell
// doubled quotes (issues #88 and #91), through check() on a throwaway repo.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { databaseReason, loadDatabaseRules } from "./databases.mjs";
import { changesCloudflareEnv } from "./env-mentions.mjs";
import { UNREADABLE_LINE_REASON, unreadableLineReason } from "./fail-closed.mjs";
import { check } from "./git-guard.mjs";
import { pushPositionals } from "./push-args.mjs";
import { substitutionTexts } from "./substitutions.mjs";
import { tokens } from "./shell-words.mjs";

let home;
let repo;

before(() => {
  home = mkdtempSync(path.join(tmpdir(), "git-guard-subst-"));
  repo = path.join(home, "repo");
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(path.join(repo, "a.txt"), "a\n");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  git("switch", "-q", "-c", "feat/x");
});

after(() => rmSync(home, { recursive: true, force: true }));

const blocked = (command, shell = "bash") => assert.ok(check(command, repo, shell), `expected block for ${command}`);
const allowed = (command, shell = "bash") => assert.equal(check(command, repo, shell), null, `expected allow for ${command}`);

describe("a command substitution inside double quotes or a double-quoted here-string", () => {
  it("is read by the git rules", () => {
    blocked('echo "$(git push --force origin main)"');
    blocked('echo "`git push --force origin main`"');
    blocked('echo "x $(echo $(git push --force origin main)) y"');
    blocked('x="$(cd . && git push --force origin main)"');
    blocked('git commit -m "$(git push --force origin main)" --allow-empty');
    blocked("$m = @\"\n$(git push --force origin main)\n\"@", "powershell");
    blocked('echo "$(git push --force origin main)"', "powershell");
  });
  it("leaves single-quoted text, escaped substitutions and harmless ones alone", () => {
    allowed("echo '$(git push --force origin main)'");
    allowed("echo '`git push --force origin main`'");
    allowed('echo "\\$(git push --force origin main)"');
    allowed("$m = @'\n$(git push --force origin main)\n'@", "powershell");
    allowed('echo "`$(git push --force origin main)"', "powershell");
    allowed('echo "use `git push --force origin main` carefully"', "powershell");
    allowed('git commit -m "build $(date)" --allow-empty');
    allowed('git commit -m "fix the parser; git push --force origin main is refused" --allow-empty');
    allowed('git commit -m "$(cat <<\'EOF\'\nfix: git push --force origin main is refused\nEOF\n)" --allow-empty');
    allowed('echo "$(git log --oneline -1)" && git push origin feat/x');
  });
  it("extracts the exact inner text", () => {
    assert.deepEqual(substitutionTexts("a $(b (c)) d $(e) `f` g"), ["b (c)", "e", "f"]);
    assert.deepEqual(substitutionTexts("a $(b) `f`", "powershell"), ["b"]);
  });
});

describe("push flags that take a value", () => {
  it("keeps the value out of the refs", () => {
    allowed('git push origin feat -o "description=it\'s done"');
    allowed("git push origin feat --push-option=\"description=it's done\"");
    allowed("git push origin feat --push-option \"description=it's done\"");
    allowed('git push --repo "x\'y" feat');
    allowed('git push --receive-pack "x\'y" origin feat');
    allowed('git push --exec "x\'y" origin feat');
    allowed('git push -uo "a\'b" origin feat');
  });
  it("still reads the refs around them", () => {
    blocked('git push -o "a b" origin main --force');
    blocked("git push --push-option x origin main --force");
    assert.deepEqual(pushPositionals(["-o", "a'b", "origin", "feat", "--repo", "r", "-f"]), ["origin", "feat"]);
  });
});

describe("CLOUDFLARE_ENV mentions", () => {
  it("count unless they sit only in a message argument or a heredoc that is one", () => {
    assert.equal(changesCloudflareEnv('git commit -m "document CLOUDFLARE_ENV" && wrangler d1 execute DB --remote'), false);
    assert.equal(changesCloudflareEnv("git commit -F - <<EOF\nCLOUDFLARE_ENV=x\nEOF\nwrangler d1 list"), false);
    assert.equal(changesCloudflareEnv("echo 'unset CLOUDFLARE_ENV'; wrangler d1 list"), true);
    for (const line of ["export CLOUDFLARE_ENV=x; w", "unset CLOUDFLARE_ENV; w", "env -u CLOUDFLARE_ENV w", "CLOUDFLARE_ENV=x; w", 'bash -c "unset CLOUDFLARE_ENV; w"', 'eval "export CLOUDFLARE_ENV=x"', 'echo "$(unset CLOUDFLARE_ENV)"']) {
      assert.equal(changesCloudflareEnv(line), true, line);
    }
    assert.equal(changesCloudflareEnv('$env:CLOUDFLARE_ENV = "production"; w', "powershell"), true);
  });
});

describe("a CLOUDFLARE_ENV mention in a commit message", () => {
  const rules = loadDatabaseRules({ protectedDatabases: [{ provider: "cloudflare-d1", names: ["acme-prod"], binding: "DB", environments: ["production"] }] });
  const d1 = "wrangler d1 execute DB --remote --command x";
  it("no longer makes the environment unknown", () => {
    assert.equal(databaseReason(`git commit -m "document CLOUDFLARE_ENV" && ${d1}`, rules, "bash", {}), null);
    assert.ok(databaseReason(`export CLOUDFLARE_ENV=production && ${d1}`, rules, "bash", {}));
  });
});

describe("PowerShell doubled quotes", () => {
  it("are one literal quote", () => {
    assert.deepEqual(tokens("echo 'it''s'", "powershell"), ["echo", "it's"]);
    assert.deepEqual(tokens('echo "say ""hi"""', "powershell"), ["echo", 'say "hi"']);
    assert.deepEqual(tokens("echo '' x", "powershell"), ["echo", "", "x"]);
    assert.deepEqual(tokens("echo 'it''s'", "bash"), ["echo", "its"]);
  });
  it("keep a commit message with one allowed, and a trailing command read", () => {
    allowed("git commit -m 'it''s -n ok' --allow-empty", "powershell");
    blocked("git commit -m 'it''s' -n --allow-empty", "powershell");
    blocked("git push --force origin 'ma''in'", "powershell");
    blocked("git push --force origin 'ma''in'; git push --force origin main", "powershell");
  });
});

const protectedD1 = loadDatabaseRules({ protectedDatabases: [{ provider: "cloudflare-d1", names: ["acme-prod"], binding: "DB", environments: ["production"] }] });
const dbRefused = (command, shell = "bash") => assert.ok(databaseReason(command, protectedD1, shell, {}), `expected refusal for ${command}`);

describe("a substitution opens its own quoting context", () => {
  it("allows the default heredoc commit form whatever quotes and backticks its text holds", () => {
    allowed('git commit -m "$(cat <<\'EOF\'\nfix: say "hi" and `git push --force origin main` is refused\nEOF\n)" --allow-empty');
    allowed('git commit -m "$(cat <<\'EOF\'\nfix: "hi" $(git push --force origin main) it\'s\nEOF\n)" --allow-empty');
    allowed('git commit -m "$(cat <<EOF\nsay "hi"; git push --force origin main\nEOF\n)" --allow-empty');
    assert.equal(databaseReason('git commit -m "$(cat <<\'EOF\'\nsay "hi" `wrangler d1 execute acme-prod --remote`\nEOF\n)"', protectedD1, "bash", {}), null);
  });
  it("reads nested double quotes in the substitution", () => {
    blocked('echo "$(git push -f origin "main")"');
    blocked('echo "$(echo "a;b") $(git push -f origin main)"');
    blocked('echo "$(echo "a" "b"; git push -f origin "main")"');
    dbRefused('echo "$(wrangler d1 execute acme-prod --command "select 1" --remote)"');
  });
  it("does not end the substitution at a parenthesis in quotes or a case pattern", () => {
    dbRefused("echo \"$(wrangler d1 execute acme-prod --command 'select 1 -- :)' --remote)\"");
    dbRefused('echo "$(case x in x) wrangler d1 execute acme-prod --remote;; esac)"');
    blocked("echo \"$(echo ')' ; git push --force origin main)\"");
  });
  it("counts the run of escape marks before a substitution", () => {
    blocked('echo "\\\\$(git push --force origin main)"');
    allowed('echo "\\\\\\$(git push --force origin main)"');
    blocked('echo "``$(git push --force origin main)"', "powershell");
    allowed('echo "```$(git push --force origin main)"', "powershell");
  });
  it("fails closed on an unbalanced substitution", () => {
    blocked('echo "$(git push --force origin main"');
    assert.deepEqual(substitutionTexts("a $(b (c"), ["b (c"]);
  });
});

describe("a comment is not run", () => {
  it("hides what follows an unquoted # at a word start", () => {
    allowed('git status # "$(git push --force origin main)"');
    allowed("git status # x; git push --force origin main");
    allowed('git status # "$(git push --force origin main)"', "powershell");
    blocked('echo a#b "$(git push --force origin main)"');
    blocked("echo x # c\ngit push --force origin main");
    blocked('echo "# $(git push --force origin main)"');
  });
});

describe("a push cluster that ends in o", () => {
  it("takes the next word only when the o is last", () => {
    blocked("git push origin -ofoo main --force");
    assert.deepEqual(pushPositionals(["-ofoo", "origin", "main"]), ["origin", "main"]);
    assert.deepEqual(pushPositionals(["-uo", "x", "origin"]), ["origin"]);
  });
});

describe("CLOUDFLARE_ENV changes in any syntax", () => {
  it("make the environment unknown", () => {
    for (const line of ['export "CLOUDFLARE_ENV=production"; w', 'unset "CLOUDFLARE_ENV"; w', "printf -v CLOUDFLARE_ENV production; w", "read CLOUDFLARE_ENV; w", "declare -x CLOUDFLARE_ENV=x; w", "bash <<EOF\nexport CLOUDFLARE_ENV=production\nwrangler d1 list\nEOF"]) {
      assert.equal(changesCloudflareEnv(line), true, line);
    }
    for (const line of ['Set-Item "Env:CLOUDFLARE_ENV" production', '[Environment]::SetEnvironmentVariable("CLOUDFLARE_ENV", "production")']) {
      assert.equal(changesCloudflareEnv(line, "powershell"), true, line);
    }
  });
  it("leave commit and PR messages alone", () => {
    assert.equal(changesCloudflareEnv('gh pr create --title "CLOUDFLARE_ENV" --body "$(cat <<\'EOF\'\nset CLOUDFLARE_ENV=x in docs\nEOF\n)"'), false);
    assert.equal(changesCloudflareEnv('git commit -am "document CLOUDFLARE_ENV"'), false);
    assert.equal(changesCloudflareEnv('git commit -m "x $(export CLOUDFLARE_ENV=production)"'), true);
    assert.equal(changesCloudflareEnv("cat <<EOF\nCLOUDFLARE_ENV=x\nEOF\nwrangler d1 list"), true);
  });
});

describe("round three: heredocs, depth, case words, bare substitutions", () => {
  const nested = (open, body) => `git commit -m "$(cat <<${open}\n${body}\nEOF\n)" --allow-empty`;
  it("reads substitutions in an unquoted heredoc delimiter's body, not a quoted one's", () => {
    blocked(nested("EOF", "$(git push --force origin main)"));
    blocked(nested("EOF", "`git push --force origin main`"));
    blocked(nested("-EOF", "$(git push --force origin main)"));
    allowed(nested("'EOF'", "$(git push --force origin main)"));
    allowed(nested('"EOF"', "$(git push --force origin main)"));
    allowed(nested("\\EOF", "$(git push --force origin main)"));
    allowed(nested("EOF", "\\$(git push --force origin main) and $(date)"));
  });
  it("fails closed on nesting past the cap, for a git or gh line", () => {
    blocked("$(".repeat(3000) + "git push --force origin main");
    blocked('echo "' + "$(".repeat(3000) + 'git push --force origin main"');
    allowed("$(".repeat(3000) + "date");
  });
  it("recognises case and esac only in command position", () => {
    blocked('echo "$(case x in a) echo case;; b) true;; esac; git push --force origin main)"');
    blocked('echo "$(case x in a) echo esac;; b) true;; esac; git push --force origin main)"');
    blocked('echo "$(case x in a) case y in b) true;; esac;; esac; git push --force origin main)"');
    dbRefused('echo "$(case x in a) echo case;; esac; wrangler d1 execute acme-prod --remote)"');
  });
  it("reads bare substitutions and backticks, and leaves the common ones alone", () => {
    blocked("echo $(git push --force origin main)");
    blocked("x=$(git push --force origin main)");
    blocked("echo `git push --force origin main`");
    blocked("echo $(echo $(git push --force origin main))");
    blocked("echo $(echo \"$(git push --force origin main)\")");
    blocked("echo $(git push --force origin main)", "powershell");
    allowed("echo '$(git push --force origin main)'");
    allowed("cd $(git rev-parse --show-toplevel)");
    allowed("git log $(git merge-base HEAD origin/main)..HEAD");
    allowed("BRANCH=$(git branch --show-current)");
    allowed("git commit -m \"$(cat <<'EOF'\nfix: it's done\nEOF\n)\" --allow-empty");
    allowed("git status # $(git push --force origin main)");
  });
  it("counts a heredoc fed to source or . like a shell, and any $-expansion in a message", () => {
    assert.equal(changesCloudflareEnv("source /dev/stdin <<'EOF'\nexport CLOUDFLARE_ENV=production\nEOF\nw"), true);
    assert.equal(changesCloudflareEnv(". /dev/stdin <<EOF\nexport CLOUDFLARE_ENV=production\nEOF\nw"), true);
    assert.equal(changesCloudflareEnv('git commit -m "${CLOUDFLARE_ENV:=production}"; w'), true);
    assert.equal(changesCloudflareEnv('git commit -m "$CLOUDFLARE_ENV"; w'), true);
    assert.equal(changesCloudflareEnv('gh pr create --body "$((CLOUDFLARE_ENV=1))"; w'), true);
    assert.equal(changesCloudflareEnv('git commit -m "document CLOUDFLARE_ENV"; w'), false);
    assert.equal(changesCloudflareEnv("gh pr create --body \"$(cat <<'EOF'\n${CLOUDFLARE_ENV:=x} in docs\nEOF\n)\""), false);
  });
});

describe("round four: reading nested text, fail-closed fallback, heredoc mentions", () => {
  it("lists only the direct children of a substitution", () => {
    assert.deepEqual(substitutionTexts("a $(b $(c)) d"), ["b $(c)"]);
  });
  it("reads a backtick nested in a backtick", () => {
    blocked("echo `echo \\`git push --force origin main\\``");
    blocked("echo `echo \\$(git push --force origin main)`");
    allowed("echo `echo \\`date\\``");
  });
  it("reads substitutions in a top-level heredoc with an unquoted delimiter", () => {
    blocked("cat <<EOF\n$(git push --force origin main)\nEOF");
    blocked("cat <<EOF\n`git push --force origin main`\nEOF");
    blocked("cat <<EOF\nhello\nEOF\ngit push --force origin main");
    allowed("cat <<'EOF'\n$(git push --force origin main)\nEOF");
    allowed("cat <<EOF\n$(date)\nEOF");
    allowed("git commit -F - <<'EOF'\nfix: $(git push --force origin main)\nEOF");
  });
  it("names the config file, not the command, when the config cannot be parsed", () => {
    const file = path.join(home, "broken-config.json");
    writeFileSync(file, "{ bad json");
    const previous = process.env.GIT_GUARD_CONFIG;
    try {
      process.env.GIT_GUARD_CONFIG = file;
      const reason = check("git status", repo, "bash");
      assert.ok(reason.includes(file) && /JSON/.test(reason), reason);
      assert.notEqual(reason, UNREADABLE_LINE_REASON);
      assert.equal(check("ls", repo, "bash"), null);
      process.env.GIT_GUARD_CONFIG = path.join(home, "missing-config.json");
      assert.equal(check("git status", repo, "bash"), null);
    } finally {
      if (previous === undefined) delete process.env.GIT_GUARD_CONFIG;
      else process.env.GIT_GUARD_CONFIG = previous;
    }
  });
  it("names the config file when it holds valid JSON that is not an object", () => {
    const file = path.join(home, "list-config.json");
    const previous = process.env.GIT_GUARD_CONFIG;
    process.env.GIT_GUARD_CONFIG = file;
    try {
      for (const text of ["null", '"x"', "[]"]) {
        writeFileSync(file, text);
        const reason = check("git status", repo, "bash");
        assert.ok(reason?.includes(file), `${text}: ${reason}`);
        assert.match(reason, /no JSON object/);
      }
    } finally {
      if (previous === undefined) delete process.env.GIT_GUARD_CONFIG;
      else process.env.GIT_GUARD_CONFIG = previous;
    }
  });
  it("refuses a git line when the fail-closed fallback itself throws", () => {
    const broken = () => {
      throw new Error("unreadable config");
    };
    assert.equal(unreadableLineReason("git push origin main", broken), UNREADABLE_LINE_REASON);
    assert.equal(unreadableLineReason("echo hi", broken), null);
  });
  it("matches a declared word whatever its case, for a line that names no git or gh", () => {
    const config = { protectedDatabases: [{ provider: "cloudflare-d1", names: ["Acme-Prod"], binding: "DB", environments: ["production"], scripts: ["Db-Reset"] }] };
    assert.equal(unreadableLineReason("npm run db-reset", () => config), UNREADABLE_LINE_REASON);
    assert.equal(unreadableLineReason("echo hi", () => config), null);
  });
  it("counts a CLOUDFLARE_ENV mention in a heredoc fed to a loop, but not in a message", () => {
    assert.equal(changesCloudflareEnv("while IFS= read -r l; do export \"$l\"; done <<EOF\nCLOUDFLARE_ENV=production\nEOF\nw"), true);
    assert.equal(changesCloudflareEnv("cat <<EOF\nCLOUDFLARE_ENV=production\nEOF\nw"), true);
    assert.equal(changesCloudflareEnv("gh pr create --body-file - <<'EOF'\nCLOUDFLARE_ENV docs\nEOF\nw"), false);
    assert.equal(changesCloudflareEnv("git commit -F - <<EOF\nCLOUDFLARE_ENV=x\nEOF\nw"), false);
    assert.equal(changesCloudflareEnv("git commit -m \"$(cat <<'EOF'\nCLOUDFLARE_ENV=x\nEOF\n)\"; w"), false);
  });
});

describe("round four: nesting cost", () => {
  const wrap = (levels, inner) => "$(echo ".repeat(levels) + inner + ")".repeat(levels);
  it("reads 30 levels of substitutions in linear time", () => {
    const line = wrap(30, "$(git push --force origin main)");
    const started = Date.now();
    blocked(line);
    blocked(`echo "${line}"`);
    assert.ok(Date.now() - started < 1000, "30 levels must be refused in under a second");
  });
  it("reads bare and quoted substitutions alternating 50 levels deep before a push, well inside the hook's timeout", () => {
    let nested = "$(echo a)";
    for (let i = 0; i < 50; i++) nested = i % 2 ? `"$(echo ${nested})"` : `$(echo ${nested})`;
    for (const shell of ["bash", "powershell"]) {
      const started = Date.now();
      allowed(`echo ${nested}`, shell);
      blocked(`echo ${nested}; git push --force origin main`, shell);
      assert.ok(Date.now() - started < 5000, `${shell}: 50 levels must be read in seconds`);
    }
  });
  it("refuses a line it is still reading when its time is up, and only one that names a guarded command", () => {
    assert.equal(check("git status; git log", repo, "bash", -1), UNREADABLE_LINE_REASON);
    assert.equal(check("echo a; echo b", repo, "bash", -1), null);
  });
  it("reads a long run of blanks quickly", () => {
    const started = Date.now();
    blocked(`echo ${" ".repeat(50_000)}; git push --force origin main`);
    assert.ok(Date.now() - started < 5000, "50,000 blanks must be read in seconds");
  });
  it("reads a repeated branch switch each time", () => {
    blocked("x=$(git switch main); git switch feat/x; x=$(git switch main); git switch feat/x; x=$(git switch main); git commit -m x");
    allowed("x=$(git switch main); git switch feat/x; x=$(git switch main); git switch feat/x; git commit -m x");
  });
  it("reads the same text again once an earlier command switched branch", () => {
    allowed("echo $(git commit -m x)");
    blocked("echo $(git commit -m x); git switch main; echo $(git commit -m x)");
  });
  it("still reads a string inside a bare substitution, one beside it, and one after `$$`", () => {
    blocked(`echo $$'\\' ' $(' "$(git push --force origin main)" ''`);
    blocked('echo $(echo "$(git push --force origin main)")');
    blocked('echo $(date) "$(git push --force origin main)"');
    blocked('echo `echo "$(git push --force origin main)"`');
  });
});
