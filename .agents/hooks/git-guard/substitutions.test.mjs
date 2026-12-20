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
  it("count only as shell syntax outside quotes and heredocs", () => {
    assert.equal(changesCloudflareEnv('git commit -m "document CLOUDFLARE_ENV" && wrangler d1 execute DB --remote'), false);
    assert.equal(changesCloudflareEnv("git commit -F - <<EOF\nCLOUDFLARE_ENV=x\nEOF\nwrangler d1 list"), false);
    assert.equal(changesCloudflareEnv("echo 'unset CLOUDFLARE_ENV'; wrangler d1 list"), false);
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
