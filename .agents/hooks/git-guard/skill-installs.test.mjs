// Run with: node --test .agents/hooks/git-guard/skill-installs.test.mjs
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { check } from "./git-guard.mjs";

const HOOK = path.join(import.meta.dirname, "git-guard.mjs");
const REFUSAL = /Third-party skills are not installed/;
let dir;
const originalConfig = process.env.GIT_GUARD_CONFIG;

before(() => {
  dir = mkdtempSync(path.join(tmpdir(), "skill-guard-"));
  process.env.GIT_GUARD_CONFIG = path.join(dir, "none.json");
});
after(() => {
  if (originalConfig === undefined) delete process.env.GIT_GUARD_CONFIG;
  else process.env.GIT_GUARD_CONFIG = originalConfig;
  rmSync(dir, { recursive: true, force: true });
});

const refused = (command, shell = "bash") => assert.match(check(command, dir, shell) ?? "allowed", REFUSAL, command);
const allowed = (command) => assert.equal(check(command, dir, "bash"), null, command);

describe("a third-party skill", () => {
  it("is not installed through a package runner, whatever the package is written as", () => {
    for (const command of [
      "npx skills add owner/repo",
      "npx -y skills@latest add https://kit.example.sh --skill demo --global",
      "npx -p skills skills add owner/repo",
      'npx -c "skills add owner/repo"',
      "npx github:vercel-labs/skills#main add owner/repo",
      "npx https://github.com/vercel-labs/skills.git add owner/repo",
      "npx add-skill owner/repo",
      "bunx skills add owner/repo",
      "bun x skills add owner/repo",
      "pnpm dlx skills add owner/repo",
      "pnpm --silent dlx skills add owner/repo",
      "npm exec skills -- add owner/repo",
      "npm --yes exec skills -- add owner/repo",
      "npm exec -- skills add owner/repo",
      "npm exec -c='skills add owner/repo'",
      "npx --call='skills add owner/repo'",
      "npx --package=skills skills add owner/repo",
      "pnpm skills add owner/repo",
      "pnpm --filter web exec skills add owner/repo",
      "yarn skills add owner/repo",
      "corepack pnpm dlx skills add owner/repo",
      "deno run -A npm:skills add owner/repo",
    ]) refused(command);
    refused("npx.cmd skills add owner/repo", "powershell");
  });
  it("is not updated, synced or run in place either", () => {
    for (const verb of ["update", "upgrade", "install", "sync -y", "experimental_sync", "use owner/repo@demo"]) refused(`npx skills ${verb}`);
  });
  it("is not installed by the CLI itself or by gh", () => {
    for (const command of ["skills add owner/repo", "/opt/bin/skills add owner/repo", "gh skill install owner/repo", "gh skills install owner/repo demo", "gh skill update --all"]) refused(command);
  });
  it("is not installed from inside the shell syntax docs/git-guard.md lists", () => {
    for (const command of [
      "cd /tmp && npx skills add owner/repo",
      "HOME=/tmp/x skills add owner/repo",
      "sudo skills add owner/repo",
      "if true; then skills add owner/repo; fi",
      "(npx -y skills add owner/repo)",
      "(gh skill install owner/repo)",
      "x=$(npx skills add owner/repo)",
      'eval "npx skills add owner/repo"',
      'bash -c "npx skills add owner/repo"',
      "bash <<EOF\nnpx skills add owner/repo\nEOF",
      "npx skills \\\n  add owner/repo",
    ]) refused(command);
  });
  it("can be listed, previewed, removed and talked about", () => {
    for (const command of [
      "npx skills list",
      "npx skills remove find-skills --global",
      "gh skill list",
      "gh skill preview owner/repo",
      "ls .agents/skills",
      "git add .agents/skills",
      "cp -r skills add",
      "npm run build -- skills",
      "npx vitest run skills update",
      "npx vitest run .agents/skills use",
      "npx tsx scripts/x.ts skills use",
      "pnpm add skills",
      "npm run skills update",
      "mkdir skills && touch skills/add",
      "git commit -m 'stop running npx skills add'",
      'gh pr create --title "no more npx skills add"',
      "grep -rn 'npx skills add' docs",
    ]) allowed(command);
  });
  it("is refused by the hook, a config file that does not parse included", () => {
    const config = path.join(dir, "broken.json");
    writeFileSync(config, "{ oops");
    const run = (GIT_GUARD_CONFIG, command) => {
      const input = JSON.stringify({ tool_name: "Bash", cwd: dir, tool_input: { command } });
      return spawnSync(process.execPath, [HOOK, "--tool", "claude"], { input, encoding: "utf8", env: { ...process.env, GIT_GUARD_CONFIG } });
    };
    const refusal = run(path.join(dir, "none.json"), "npx skills add owner/repo");
    assert.equal(refusal.status, 2);
    assert.match(refusal.stderr, REFUSAL);
    for (const command of ["npx skills add owner/repo", "bun x skills@latest add owner/repo", "npm x skills@latest add owner/repo"]) assert.equal(run(config, command).status, 2, command);
    assert.equal(run(config, "ls .agents/skills").status, 0);
  });
});
