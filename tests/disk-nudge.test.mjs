// The session-start disk nudge (.agents/hooks/disk-nudge/): warns only when the home drive's free
// space is under the threshold, in each tool's answer shape, reads nothing else, and always exits 0.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { answer, DEFAULT_MIN_FREE_GB, freeGbAt, lowestDrive, minFreeGb, nudgeText, run, validStamp } from "../.agents/hooks/disk-nudge/disk-nudge.mjs";

const repoDir = dirname(dirname(fileURLToPath(import.meta.url)));
const HOOK = join(repoDir, ".agents", "hooks", "disk-nudge", "disk-nudge.mjs");
const GB = 1024 ** 3;
const statOf = (freeGb) => () => ({ bavail: freeGb, bsize: GB });

test("the threshold is 20 GB, and AGENT_CONFIG_DISK_MIN_GB overrides it unless it is not a positive number", () => {
  assert.equal(DEFAULT_MIN_FREE_GB, 20);
  assert.equal(minFreeGb({}), 20);
  assert.equal(minFreeGb({ AGENT_CONFIG_DISK_MIN_GB: "50" }), 50);
  for (const bad of ["", "abc", "0", "-3"]) assert.equal(minFreeGb({ AGENT_CONFIG_DISK_MIN_GB: bad }), 20, bad);
});

test("free space is read from statfs in GB", () => {
  assert.equal(freeGbAt("/x", statOf(8)), 8);
});

test("below the threshold the nudge is printed; at or above it, nothing", () => {
  assert.equal(answer("claude", 8), nudgeText(8));
  assert.equal(answer("claude", 19.9), nudgeText(19.9));
  assert.equal(answer("claude", 20), "");
  assert.equal(answer("claude", 300), "");
  assert.equal(answer("claude", 30, 50), nudgeText(30));
});

test("the text names the amount, the skill, the user and the volume rule", () => {
  const text = nudgeText(8.04);
  assert.match(text, /8\.0 GB/);
  assert.match(text, /docker-reclaim/);
  assert.match(text, /tell the user/);
  assert.match(text, /never delete volumes/);
  assert.match(text, /only when Docker's images or build cache/);
  assert.match(text, /compact step/);
});

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-11-15T12:00:00Z");
const iso = (offsetMs) => new Date(NOW + offsetMs).toISOString();

test("validStamp keeps a past date and drops missing, garbage and future ones", () => {
  assert.equal(validStamp(iso(-HOUR), NOW), iso(-HOUR));
  assert.equal(validStamp(null, NOW), null);
  assert.equal(validStamp("not a date", NOW), null);
  assert.equal(validStamp(iso(30 * HOUR), NOW), null);
});

test("run() never goes quiet because of the stamp: a fresh one still nudges and names its date", () => {
  const dir = mkdtempSync(join(tmpdir(), "disk-nudge-"));
  const stamp = join(dir, "stamp");
  const env = { AGENT_CONFIG_DOCKER_PRUNE_STAMP: stamp };
  const nudge = (free = 5) => run(["--tool", "claude"], env, statOf(free), dir, NOW);
  assert.equal(nudge(), nudgeText(5), "no stamp: nudges");
  writeFileSync(stamp, `${iso(-2 * HOUR)}
`);
  assert.equal(nudge(), nudgeText(5, iso(-2 * HOUR)), "pruned two hours ago: nudges with the date");
  assert.equal(nudge(0.5), nudgeText(0.5, iso(-2 * HOUR)), "a disk that dropped right after a prune still nudges");
  assert.equal(nudge(50), "", "above the threshold: silent");
  writeFileSync(stamp, "garbage");
  assert.equal(nudge(), nudgeText(5), "garbage: nudges without a date");
  writeFileSync(stamp, `${iso(60 * HOUR)}
`);
  assert.equal(nudge(), nudgeText(5), "future stamp: nudges without a date");
});

test("each tool gets its own answer shape", () => {
  const text = nudgeText(5);
  assert.deepEqual(JSON.parse(answer("cursor", 5)), { additional_context: text });
  assert.deepEqual(JSON.parse(answer("copilot", 5)), { additionalContext: text });
  assert.deepEqual(JSON.parse(answer("antigravity", 5)), { injectSteps: [{ systemMessage: { systemMessage: text } }] });
});

test("run() applies the env override to the home drive's free space", () => {
  assert.equal(run(["--tool", "claude"], {}, statOf(10), "/home"), nudgeText(10));
  assert.equal(run(["--tool", "claude"], { AGENT_CONFIG_DISK_MIN_GB: "5" }, statOf(10), "/home"), "");
  assert.equal(run(["--tool", "copilot"], { AGENT_CONFIG_DISK_MIN_GB: "11" }, statOf(10), "/home"), JSON.stringify({ additionalContext: nudgeText(10) }));
});

function runHook(minGb, ...args) {
  return spawnSync(process.execPath, [HOOK, ...args], { encoding: "utf8", env: { ...process.env, AGENT_CONFIG_DISK_MIN_GB: minGb, AGENT_CONFIG_DOCKER_PRUNE_STAMP: join(tmpdir(), "agent-config-no-such-prune-stamp") }, timeout: 10_000 });
}

test("as a script: a huge threshold prints the nudge, a tiny one prints nothing, both exit 0", () => {
  const low = runHook("100000000", "--tool", "claude");
  assert.equal(low.status, 0);
  assert.match(low.stdout, /docker-reclaim skill/);
  const cursor = runHook("100000000", "--tool", "cursor");
  assert.match(JSON.parse(cursor.stdout).additional_context, /docker-reclaim/);
  const fine = runHook("0.000001");
  assert.equal(fine.status, 0);
  assert.equal(fine.stdout, "");
});

// A hook copied with only the notice helper: every other sibling is missing, as in a half-copied install.
function runLoneCopy(name, tool = "claude", keep = ["sibling-notice.mjs"]) {
  const root = mkdtempSync(join(tmpdir(), "lone-hook-"));
  mkdirSync(join(root, "hooks", name), { recursive: true });
  copyFileSync(join(repoDir, ".agents", "hooks", name, `${name}.mjs`), join(root, "hooks", name, `${name}.mjs`));
  for (const file of keep) copyFileSync(join(repoDir, ".agents", "hooks", file), join(root, "hooks", file));
  return spawnSync(process.execPath, [join(root, "hooks", name, `${name}.mjs`), "--tool", tool], { encoding: "utf8", env: { ...process.env, AGENT_CONFIG_DISK_MIN_GB: "100000000" }, timeout: 10_000 });
}

test("each nudge, missing its sibling files, exits 0 and prints one plain notice naming them and the installer", () => {
  const expected = {
    "disk-nudge": /could not load session-answer\.mjs: re-run the installer \(node scripts\/install\.mjs --update/,
    "audit-nudge": /could not load stamp\.mjs, session-answer\.mjs: re-run the installer/,
    "mode-nudge": /could not load mode\.mjs, session-answer\.mjs: re-run the installer/,
  };
  for (const [name, pattern] of Object.entries(expected)) {
    for (const tool of ["claude", "cursor"]) {
      const result = runLoneCopy(name, tool);
      assert.equal(result.status, 0, name);
      assert.match(result.stdout, pattern, name);
      assert.equal(result.stdout.trim().split("\n").length, 1, `${name}: one line`);
      assert.doesNotMatch(result.stdout, /^\{/, `${name}: plain text, not a tool's JSON`);
    }
  }
});

test("with the answer file present, a missing stamp or disk-space file stays silent about itself", () => {
  const result = runLoneCopy("disk-nudge", "claude", ["sibling-notice.mjs", "session-answer.mjs"]);
  assert.equal(result.status, 0);
  assert.doesNotMatch(result.stdout, /could not load/);
  assert.match(result.stdout, /home drive has only/);
});

test("a copy of a hook without the notice helper exits 0 and prints nothing", () => {
  for (const name of ["disk-nudge", "audit-nudge", "mode-nudge"]) {
    const result = runLoneCopy(name, "claude", []);
    assert.equal(result.status, 0, name);
    assert.equal(result.stdout, "", name);
  }
});

test("a nudge names the last prune date; without a stamp it does not", () => {
  const date = iso(-72 * HOUR);
  assert.match(nudgeText(5, date), new RegExp(`last docker prune: ${date}`));
  assert.doesNotMatch(nudgeText(5), /last docker prune/);
  assert.match(answer("claude", 5, 20, date), new RegExp(date));
});

const movedTo = JSON.stringify({ CustomWslDistroDir: "D:\\DockerData" });
// Free space by path, so the home drive and the moved image's drive can differ.
const statByPath = (freeGbByPath) => (path) => ({ bavail: freeGbByPath[path] ?? 500, bsize: GB });

test("the drive holding a moved Docker disk image nudges too, and the text says which drive", () => {
  const stat = statByPath({ "/home": 300, "D:\\DockerData": 4 });
  const text = run(["--tool", "claude"], {}, stat, "/home", NOW, () => movedTo);
  assert.match(text, /drive holding Docker's disk image \(D:\\DockerData\) has only 4\.0 GB free/);
  assert.equal(run(["--tool", "claude"], {}, statByPath({ "/home": 300, "D:\\DockerData": 60 }), "/home", NOW, () => movedTo), "");
  assert.match(run(["--tool", "claude"], {}, statByPath({ "/home": 3, "D:\\DockerData": 60 }), "/home", NOW, () => movedTo), /home drive has only 3\.0 GB/);
});

test("a missing settings file or an unreadable image drive leaves the home drive's check alone", () => {
  const noFile = () => { throw new Error("ENOENT"); };
  assert.equal(lowestDrive({}, "/home", statOf(7), noFile).freeGb, 7);
  const failing = (path) => { if (path !== "/home") throw new Error("gone"); return { bavail: 7, bsize: GB }; };
  assert.deepEqual(lowestDrive({}, "/home", failing, () => movedTo), { name: "home drive", freeGb: 7 });
});

test("without the disk-space module the home drive is still measured, so the warning still fires", () => {
  assert.equal(freeGbAt("/home", statOf(3), null), 3);
  const root = mkdtempSync(join(tmpdir(), "no-space-module-"));
  mkdirSync(join(root, "hooks", "disk-nudge"), { recursive: true });
  copyFileSync(HOOK, join(root, "hooks", "disk-nudge", "disk-nudge.mjs"));
  copyFileSync(join(repoDir, ".agents", "hooks", "session-answer.mjs"), join(root, "hooks", "session-answer.mjs"));
  copyFileSync(join(repoDir, ".agents", "hooks", "sibling-notice.mjs"), join(root, "hooks", "sibling-notice.mjs"));
  const result = spawnSync(process.execPath, [join(root, "hooks", "disk-nudge", "disk-nudge.mjs"), "--tool", "claude"], { encoding: "utf8", env: { ...process.env, AGENT_CONFIG_DISK_MIN_GB: "100000000" }, timeout: 10_000 });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /home drive has only/);
});

test("on macOS the drive holding a moved Docker disk image nudges too", () => {
  const moved = JSON.stringify({ DataFolder: "/Volumes/Ext/Docker" });
  const stat = statByPath({ "/Users/me": 300, "/Volumes/Ext/Docker": 3 });
  assert.match(run(["--tool", "claude"], {}, stat, "/Users/me", NOW, () => moved, "darwin"), /drive holding Docker's disk image \(\/Volumes\/Ext\/Docker\) has only 3\.0 GB/);
  assert.equal(run(["--tool", "claude"], {}, stat, "/Users/me", NOW, () => { throw new Error("ENOENT"); }, "darwin"), "");
});
