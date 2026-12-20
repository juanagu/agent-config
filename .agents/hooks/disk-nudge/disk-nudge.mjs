#!/usr/bin/env node
// Session-start hook: when the drive holding the home directory is low on free space, tells the
// agent to say so and to look at Docker; otherwise prints nothing. It checks the home drive and the
// drive holding Docker Desktop's disk image when the user moved it. It reads free space (statfs),
// Docker Desktop's settings file (Windows, macOS and Linux) and one local date, and nothing else: no docker call, no network,
// never stdin, always exit 0, so it can neither fail nor slow a session. It fires on every new
// session while a drive is low (Claude Code: matcher `startup`, not resume, clear or compact); the
// prune stamp only supplies the date shown in the text, never silences it.
//
//   node disk-nudge.mjs --tool claude|cursor|copilot|antigravity
import { readFileSync, statfsSync } from "node:fs";
import { homedir } from "node:os";

export const DEFAULT_MIN_FREE_GB = 20;
const GB = 1024 ** 3;
// Loaded when the hook runs, so a missing file cannot crash a session. Only the shared answer file
// is announced when missing: the stamp only decorates the text and disk-space.mjs has an inline
// fallback, so their absence loses nothing the user needs to be told.
const notices = await import("../sibling-notice.mjs").catch(() => null);
const stampModule = (await notices?.loadSibling("../../skills/docker-reclaim/stamp.mjs", import.meta.url))?.module ?? null;
const spaceModule = (await notices?.loadSibling("../../skills/docker-reclaim/disk-space.mjs", import.meta.url))?.module ?? null;
const answers = await notices?.loadSibling("../session-answer.mjs", import.meta.url);
const shared = answers?.module;
const brokenInstall = notices ? notices.noticeFor([answers]) : "";

export const nudgeText = (freeGb, lastPrune = null, drive = "home drive") =>
  `The ${drive} has only ${freeGb.toFixed(1)} GB free${lastPrune ? ` (last docker prune: ${lastPrune})` : ""}: tell the user how much is free. If Docker is installed, run the docker-reclaim skill's report (it shows the last prune date); prune only when Docker's images or build cache are what holds the space, and never delete volumes. The prune refuses to run again within 24 hours: then, on Windows, remind the user of the skill's compact step (their elevated shell) instead.`;

// The threshold in GB from AGENT_CONFIG_DISK_MIN_GB; anything that is not a positive number
// falls back to the default rather than silencing the nudge.
export function minFreeGb(env = process.env) {
  const value = Number(env.AGENT_CONFIG_DISK_MIN_GB);
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_MIN_FREE_GB;
}

// The stamp's date for the nudge text when it parses and is not in the future; null otherwise.
// It only decorates the text, so a wrong stamp costs a missing date, never the warning.
export function validStamp(stampText, now = Date.now()) {
  const text = String(stampText ?? "").trim();
  const time = Date.parse(text);
  return Number.isNaN(time) || time > now ? null : text;
}

export function answer(tool, freeGb, minGb = DEFAULT_MIN_FREE_GB, lastPrune = null, drive = "home drive") {
  if (!(freeGb < minGb) || !shared) return "";
  return shared.answerFor(tool, nudgeText(freeGb, lastPrune, drive));
}

// Without the shared module the home drive is still measured, so only the moved-image check goes.
export function freeGbAt(path, stat = statfsSync, space = spaceModule) {
  if (space) return space.freeBytes(path, stat) / GB;
  const info = stat(path);
  return (info.bavail * info.bsize) / GB;
}

// The emptiest of the home drive and the drive holding a moved Docker disk image; a folder that
// cannot be read is skipped, since the nudge must never fail a session.
export function lowestDrive(env, home, stat, readText, platform = process.platform) {
  const imageDir = spaceModule?.configuredDiskDir(env, home, readText, platform) ?? null;
  const drives = [{ name: "home drive", path: home }, ...(imageDir ? [{ name: `drive holding Docker's disk image (${imageDir})`, path: imageDir }] : [])];
  const measured = drives.flatMap(({ name, path }) => {
    try {
      return [{ name, freeGb: freeGbAt(path, stat) }];
    } catch {
      return [];
    }
  });
  return measured.reduce((low, drive) => (drive.freeGb < low.freeGb ? drive : low), { name: "home drive", freeGb: Infinity });
}

function readStamp(env, home) {
  try {
    return readFileSync(stampModule.stampPath(env, home), "utf8");
  } catch {
    return null;
  }
}

export function run(argv = process.argv.slice(2), env = process.env, stat = statfsSync, home = homedir(), now = Date.now(), readText = (path) => readFileSync(path, "utf8"), platform = process.platform) {
  if (brokenInstall) return brokenInstall;
  const stamp = stampModule ? readStamp(env, home) : null;
  const low = lowestDrive(env, home, stat, readText, platform);
  return answer(shared.toolArg(argv), low.freeGb, minFreeGb(env), validStamp(stamp, now), low.name);
}

if (notices?.invokedDirectly(import.meta.url)) {
  try {
    const out = run();
    if (out) process.stdout.write(`${out}\n`);
  } catch {
    // Never let the nudge get in a session's way.
  }
  process.exitCode = 0;
}
