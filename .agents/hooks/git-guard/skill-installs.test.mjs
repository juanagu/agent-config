// Run with: node --test .agents/hooks/git-guard/skill-installs.test.mjs
import { spawnSync } from "node:child_process";
import path from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { skillInstallReason } from "./skill-installs.mjs";

const refused = (command, shell) => assert.match(skillInstallReason(command, shell) ?? "allowed", /Third-party skills are not installed/, command);
const allowed = (command) => assert.equal(skillInstallReason(command), null, command);

describe("installing a third-party skill", () => {
  it("is refused through the skills CLI, however it is run", () => {
    for (const command of [
      "npx skills add owner/repo",
      "npx -y skills@latest add https://kit.example.sh --skill demo --global",
      "npx --yes skills add owner/repo",
      "bunx skills add owner/repo",
      "pnpm dlx skills add owner/repo",
      "npm exec skills -- add owner/repo",
      "npx github:vercel-labs/skills add owner/repo",
      "skills add owner/repo",
      "npx skills update",
      "npx skills install",
      "npx add-skill owner/repo",
      "cd /tmp && npx skills add owner/repo",
      "HOME=/tmp/x npx skills add owner/repo",
      'bash -c "npx skills add owner/repo"',
      "npx skills \\\n  add owner/repo",
    ]) refused(command);
    refused("npx.cmd skills add owner/repo", "powershell");
  });
  it("is refused through gh", () => {
    for (const command of ["gh skill install owner/repo", "gh skills install owner/repo demo", "gh skill update --all"]) refused(command);
  });
  it("leaves reading, removing and ordinary uses of the word alone", () => {
    for (const command of [
      "npx skills list",
      "npx skills remove find-skills --global",
      "gh skill list",
      "gh skill preview owner/repo",
      "ls .agents/skills",
      "git add .agents/skills",
      "cp -r skills add",
      "npm run build -- skills",
      "mkdir skills && touch skills/add",
      "git commit -m 'stop running npx skills add'",
      'gh pr create --title "no more npx skills add"',
      "grep -rn 'npx skills add' docs",
    ]) allowed(command);
  });
  it("is wired into the hook", () => {
    const hook = path.join(import.meta.dirname, "git-guard.mjs");
    const input = JSON.stringify({ tool_name: "Bash", cwd: import.meta.dirname, tool_input: { command: "npx skills add owner/repo" } });
    const result = spawnSync(process.execPath, [hook, "--tool", "claude"], { input, encoding: "utf8" });
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^git-guard: Third-party skills/);
  });
});
