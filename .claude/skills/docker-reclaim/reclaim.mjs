#!/usr/bin/env node
// Frees Docker's disk space without touching volumes (local databases live there) or stopped
// containers (a stopped compose stack keeps its state).
//
//   node reclaim.mjs report
//   node reclaim.mjs prune [--older-than <hours>h] [--force]
//   node reclaim.mjs trim
//   node reclaim.mjs compact
//
// `report`, `prune` and `trim` talk to docker or wsl; `compact` only prints what the user runs,
// because compacting a Windows disk needs an elevated shell an agent cannot open. Node built-ins only.
import { existsSync, readFileSync, realpathSync, statSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, parse, resolve, sep, win32 } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { configuredDiskDir, freeBytes } from "./disk-space.mjs";
import { stampPath, writeStamp } from "./stamp.mjs";

export const DEFAULT_OLDER_THAN = "168h";
export const ENGINE_TIMEOUT_MS = 15_000;
// `docker system df` walks every image and cache record, which takes far longer than a liveness check.
export const DF_TIMEOUT_MS = 120_000;
// Image `until` filters by creation time, so a shorter age would also take images built today; build cache goes by last use.
export const MIN_OLDER_THAN_HOURS = 24;
// A prune this recent has already taken what a prune can; `--force` overrides, for a shorter --older-than.
export const PRUNE_COOLDOWN_MS = 24 * 60 * 60 * 1000;
// A disk image this many times larger than what Docker uses is mostly space only compact returns.
export const OVERSIZE_FACTOR = 2;
// Through sh: `wsl -e` runs without a shell, and fstrim (in /sbin) is not on its search path.
export const TRIM_COMMAND = ["-d", "docker-desktop", "-u", "root", "-e", "sh", "-c", "fstrim -av"];
const PRUNE_TIMEOUT_MS = 10 * 60_000;
const TRIM_TIMEOUT_MS = 5 * 60_000;
const GB = 1024 ** 3;
const DURATION = /^\d+h$/;
const DOCKER_UNITS = { b: 1, kb: 1e3, mb: 1e6, gb: 1e9, tb: 1e12, pb: 1e15 };

// The only commands `prune` ever runs. No volume, container or system prune belongs here, and the
// test that reads this list fails if one is added. An image a stopped container uses is kept.
export const pruneSteps = (olderThan = DEFAULT_OLDER_THAN) => [
  ["image", "prune", "-f"],
  ["image", "prune", "-a", "-f", "--filter", `until=${olderThan}`],
  // -a: without it builder prune removes only dangling cache, which is rarely where the space is.
  ["builder", "prune", "-a", "-f", "--filter", `until=${olderThan}`],
];

const diskFilesUnder = (base) => [join(base, "disk", "docker_data.vhdx"), join(base, "main", "ext4.vhdx"), join(base, "data", "ext4.vhdx")];

// Docker Desktop's disk images on Windows; whichever exist are what grows and what compact shrinks.
// A location set in Docker Desktop comes first (it may hold the files directly or in DockerDesktopWSL), then the default.
export const vhdxCandidates = (env, home = homedir(), readText) => {
  const moved = configuredDiskDir(env, home, readText, "win32");
  const bases = moved ? [moved, join(moved, "DockerDesktopWSL")] : [];
  bases.push(join(env.LOCALAPPDATA ?? join(home, "AppData", "Local"), "Docker", "wsl"));
  return bases.flatMap(diskFilesUnder);
};

export const formatGb = (bytes) => `${(bytes / GB).toFixed(1)} GB`;

function runCommand(program, args, timeout) {
  // WSL_UTF8: wsl.exe writes its own messages in UTF-16 unless told otherwise, which garbles a failure's reason.
  const env = { ...process.env, WSL_UTF8: "1" };
  const result = spawnSync(program, args, { encoding: "utf8", timeout, env, maxBuffer: 64 * 1024 * 1024 });
  const missing = result.error?.code === "ENOENT";
  // Only the timeout's own error: a SIGTERM with no status is also what an over-`maxBuffer` kill looks like.
  const timedOut = result.error?.code === "ETIMEDOUT";
  return { ok: result.status === 0, missing, timedOut, stdout: result.stdout ?? "", stderr: result.stderr ?? "", errorMessage: result.error?.message ?? "" };
}

export function realDeps() {
  return {
    env: process.env,
    platform: process.platform,
    home: homedir(),
    statfs: statfsSync,
    exists: existsSync,
    fileSize: allocatedSize,
    readText: (path) => readFileSync(path, "utf8"),
    now: () => Date.now(),
    docker: (args, timeout) => runCommand("docker", args, timeout),
    wsl: (args, timeout) => runCommand("wsl", args, timeout),
    stamp: () => writeStamp(),
    lastPrune: () => readStampText(),
  };
}

// A sparse VHDX's logical size says nothing about the drive; null when the allocation is unknown.
function allocatedSize(path) {
  const { blocks } = statSync(path);
  return Number.isFinite(blocks) && blocks > 0 ? blocks * 512 : null;
}

function readStampText() {
  try {
    return readFileSync(stampPath(), "utf8").trim() || null;
  } catch {
    return null;
  }
}

// Why a call failed: a timeout says so (stderr is empty then), otherwise stderr's first line.
const failureReason = (result, timeoutMs) =>
  result.timedOut ? `timed out after ${timeoutMs / 1000}s` : result.stderr.trim().split(/\r?\n/)[0] || result.errorMessage || "no error output";

const homeFree = (deps) => freeBytes(deps.home, deps.statfs);

// `docker system df --format json` prints one object per line (older versions, a JSON array); a line that is not JSON is skipped.
export function parseDf(text) {
  const trimmed = text.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  return trimmed.split(/\r?\n/).flatMap((line) => {
    try {
      return line.trim() ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}

// Docker prints sizes like "120GB" or "1.5kB" in decimal units; NaN when it is not one.
export function parseSize(text) {
  const match = /^([\d.]+)\s*([a-z]+)$/i.exec(String(text ?? "").trim());
  const unit = match ? DOCKER_UNITS[match[2].toLowerCase()] : undefined;
  return unit ? Number(match[1]) * unit : NaN;
}

const dfLines = (rows) => rows.map((row) => `  ${row.Type}: ${row.TotalCount} total, ${row.Active} active, ${row.Size} (reclaimable ${row.Reclaimable})`);

// Says whether the engine answers, within the timeout, so nothing below hangs on a dead one.
function engineStatus(deps) {
  const info = deps.docker(["info", "--format", "{{.ServerVersion}}"], ENGINE_TIMEOUT_MS);
  if (info.ok) return null;
  if (info.missing) return "Docker is not installed (no `docker` on PATH). Nothing to reclaim.";
  const why = info.timedOut ? `did not answer within ${ENGINE_TIMEOUT_MS / 1000}s` : "is not running";
  const detail = info.timedOut ? "" : info.stderr.trim().split(/\r?\n/)[0];
  return `The Docker engine ${why}${detail ? ` (${detail})` : ""}. Start Docker Desktop, or if it died with the disk full, free space on the drive first. Stopping here.`;
}

function dfRows(deps) {
  const result = deps.docker(["system", "df", "--format", "{{json .}}"], DF_TIMEOUT_MS);
  if (!result.ok) return { error: `  docker system df failed: ${failureReason(result, DF_TIMEOUT_MS)}` };
  return { rows: parseDf(result.stdout) };
}

const systemDf = (deps, df = dfRows(deps)) => (df.error ? [df.error] : dfLines(df.rows));

const candidates = (deps) => vhdxCandidates(deps.env, deps.home, deps.readText);
const existingDisks = (deps) => candidates(deps).filter((path) => deps.exists(path));

function vhdxLines(deps, df) {
  if (deps.platform !== "win32") return [];
  const found = existingDisks(deps);
  if (!found.length) return ["Docker Desktop disk images: none found in its configured disk image location or under %LOCALAPPDATA%\\Docker\\wsl."];
  const sizes = found.map((path) => [path, deps.fileSize(path)]);
  const lines = ["Docker Desktop disk images (these only shrink after `compact`):", ...sizes.map(([path, size]) => `  ${size === null ? "size unknown" : formatGb(size)}  ${path}`)];
  const used = (df.rows ?? []).reduce((sum, row) => sum + (parseSize(row.Size) || 0), 0);
  const known = sizes.map(([, size]) => size).filter((size) => size !== null);
  const largest = known.length ? Math.max(...known) : 0;
  if (used > 0 && largest > OVERSIZE_FACTOR * used) {
    lines.push(`The largest disk image is ${formatGb(largest)} but Docker uses ${formatGb(used)}: pruning will not shrink the file, compacting it (\`compact\`, after \`trim\`) is what frees that space.`);
  }
  return lines;
}

const imageDriveLine = (folder, deps) => {
  const label = `Free space on ${folder} (holds the disk image)`;
  try {
    return `${label}: ${formatGb(freeBytes(folder, deps.statfs))}`;
  } catch {
    return `${label}: unknown, the folder cannot be read.`;
  }
};

// The drive holding a disk image moved off the home drive is the one that fills up.
function imageDriveLines(deps) {
  if (deps.platform === "win32") {
    // win32 paths on purpose: drive letters are only a root there, whatever runs this.
    const root = (path) => win32.parse(path).root.toLowerCase();
    const folder = existingDisks(deps).map((path) => win32.dirname(path)).find((dir) => root(dir) !== root(deps.home));
    return folder ? [imageDriveLine(win32.parse(folder).root, deps)] : [];
  }
  // macOS and Linux: a folder outside the home directory is another volume.
  const folder = configuredDiskDir(deps.env, deps.home, deps.readText, deps.platform);
  if (!folder || !isAbsolute(folder) || folder === deps.home || folder.startsWith(join(deps.home, sep))) return [];
  return [imageDriveLine(folder, deps)];
}

export function report(deps) {
  const lines = [`Free space on the home drive: ${formatGb(homeFree(deps))}`, ...imageDriveLines(deps), `Last docker prune: ${deps.lastPrune?.() || "never"}`];
  const down = engineStatus(deps);
  if (down) return { ok: false, text: [...lines, down].join("\n") };
  const df = dfRows(deps);
  return { ok: true, text: [...lines, "docker system df:", ...systemDf(deps, df), ...vhdxLines(deps, df)].join("\n") };
}

// Hands the blocks the engine freed back to the disk image, while Docker still runs; compact can
// only return blocks the filesystem inside has discarded. A failure is a warning, not an error.
export function trim(deps) {
  if (deps.platform !== "win32") return { ok: true, text: "No trim step is needed outside Windows: the engine's disk is not a separate disk image." };
  const result = deps.wsl(TRIM_COMMAND, TRIM_TIMEOUT_MS);
  if (!result.ok) return { ok: true, text: `Warning: wsl fstrim did not run (${failureReason(result, TRIM_TIMEOUT_MS)}); compact may free less.` };
  return { ok: true, text: `wsl fstrim -av: ok\n${result.stdout.trim()}` };
}

// Records the run for `report` and the disk nudge's text. A stamp that cannot be written is no reason to fail.
function recordPrune(deps) {
  try {
    deps.stamp();
  } catch {
    // The nudge may fire again; nothing was lost.
  }
  return true;
}

// Docker ends a prune with "Total reclaimed space: 1.2GB", and buildx (Docker Desktop's `builder prune`)
// with "Total:\t1.2GB"; null when the output has neither.
export function reclaimedBytes(stdout) {
  const match = /^Total(?: reclaimed space)?:\s*(\S+)/im.exec(stdout);
  const bytes = match ? parseSize(match[1]) : NaN;
  return Number.isNaN(bytes) ? null : bytes;
}

// The last prune's date when it is under the cooldown old; null for none, garbage or a future date.
export function recentPrune(deps) {
  const stamped = Date.parse(deps.lastPrune?.() ?? "");
  const age = deps.now() - stamped;
  return Number.isNaN(stamped) || age < 0 || age >= PRUNE_COOLDOWN_MS ? null : deps.lastPrune();
}

export function prune(deps, olderThan = DEFAULT_OLDER_THAN, force = false) {
  const recent = force ? null : recentPrune(deps);
  if (recent) {
    return { ok: false, text: `A prune ran at ${recent}, less than 24 hours ago: another gains little. On Windows the space comes back with \`compact\`; to prune again anyway (a shorter --older-than), pass --force.` };
  }
  const down = engineStatus(deps);
  if (down) return { ok: false, text: down };
  const before = homeFree(deps);
  const lines = [`Free space before: ${formatGb(before)}`];
  let succeeded = 0;
  let timedOut = false;
  let freedAny = false;
  let amountsKnown = 0;
  for (const args of pruneSteps(olderThan)) {
    const result = deps.docker(args, PRUNE_TIMEOUT_MS);
    if (result.ok) succeeded += 1;
    if (result.timedOut) timedOut = true;
    const tail = result.ok ? result.stdout.trim().split(/\r?\n/).pop() : failureReason(result, PRUNE_TIMEOUT_MS);
    lines.push(`docker ${args.join(" ")}: ${result.ok ? "ok" : "FAILED"}${tail ? ` (${tail})` : ""}`);
    const freed = result.ok ? reclaimedBytes(result.stdout) : null;
    if (freed !== null) amountsKnown += 1;
    if (freed > 0) freedAny = true;
  }
  // Recorded only after the last step, so a run cut off by the shell's timeout starts no cooldown and runs again
  // (each step removes only what is still old and unused); a run that freed nothing is not recorded either, or it
  // would block the retry with a shorter --older-than. An unreadable amount is unknown, not zero: if no step's
  // amount could be read, record anyway, or the cooldown is lost for good. A step that timed out did not finish
  // (often `builder prune`, which holds the most space), so the run is not recorded and the retry is not blocked.
  const recorded = succeeded > 0 && !timedOut && (freedAny || amountsKnown === 0) && recordPrune(deps);
  if (!succeeded) {
    lines.push("Every prune step failed: nothing was recorded and no trim ran.");
    return { ok: false, text: lines.join("\n") };
  }
  if (timedOut) lines.push("A step timed out, so this run was not recorded: run prune again to finish it.");
  else if (!recorded) lines.push("Nothing was freed, so this run was not recorded: a shorter --older-than may still free space.");
  if (deps.platform === "win32") lines.push(trim(deps).text);
  const after = homeFree(deps);
  const gained = deps.platform === "win32" ? "the drive gains only after `compact`" : `${formatGb(Math.max(0, after - before))} gained on the drive`;
  lines.push("docker system df after:", ...systemDf(deps), `Free space after: ${formatGb(after)} (${gained})`);
  if (deps.platform === "win32") lines.push("Windows only gets the space back after `compact`: run it and follow its steps.");
  return { ok: true, text: lines.join("\n") };
}

function windowsSteps(deps) {
  const found = existingDisks(deps);
  const targets = found.length ? found : [candidates(deps)[0]];
  const lines = [
    "Compacting is yours to do: it needs an elevated shell, which an agent cannot open.",
    `1. Trim first, while Docker still runs: \`node "${fileURLToPath(import.meta.url)}" trim\` (a prune already ran it; skip this if it printed ok).`,
    "2. Quit Docker Desktop (tray icon, Quit Docker Desktop).",
    "3. In any terminal: wsl --shutdown",
    "4. Open PowerShell as Administrator and run, for each disk image below, one of:",
  ];
  if (!found.length) lines.push("   (no disk image found; this is Docker Desktop's usual path, check it exists)");
  for (const path of targets) {
    lines.push(
      `   ${path}`,
      // Full mode needs the image mounted read-only; unmounted it silently falls back to a mode that frees little.
      `   a) With the Hyper-V module:  Mount-VHD -Path "${path}" -ReadOnly; Optimize-VHD -Path "${path}" -Mode Full; Dismount-VHD -Path "${path}"`,
      "   b) Without it, in diskpart (the sequence must end with detach vdisk):",
      `        select vdisk file="${path}"`,
      "        attach vdisk readonly",
      "        compact vdisk",
      "        detach vdisk",
      "        exit",
      `   Then check it let go:  (Get-DiskImage -ImagePath "${path}").Attached   (must print False)`,
    );
  }
  lines.push(
    "5. Start Docker Desktop only once every check printed False: a disk image left attached to Windows makes Docker fail to start with ERROR_SHARING_VIOLATION.",
    `   Free space on ${parse(targets[0]).root || "the drive that holds the disk image"} grows by what the prune freed inside the disk image.`,
  );
  return lines;
}

export function compact(deps) {
  if (deps.platform === "win32") return { ok: true, text: windowsSteps(deps).join("\n") };
  if (deps.platform === "darwin") {
    return { ok: true, text: "No compaction step is needed on macOS: Docker Desktop keeps its disk image sparse and returns freed space to the drive after a prune. If free space does not come back, restart Docker Desktop." };
  }
  return { ok: true, text: "No compaction step is needed on Linux: the engine writes to the host's own disk, so a prune frees space directly." };
}

const USAGE = "Usage: reclaim.mjs report | prune [--older-than <hours>h] [--force] | trim | compact";

// Reads `--older-than 72h` and `--older-than=72h`, and `--force`; any other argument is an error rather than silently ignored.
function parseOptions(rest) {
  const options = { olderThan: DEFAULT_OLDER_THAN, force: false };
  for (let i = 0; i < rest.length; i += 1) {
    const [flag, inline] = rest[i].split(/=(.*)/s);
    if (flag === "--force" && inline === undefined) options.force = true;
    else if (flag === "--older-than") options.olderThan = inline ?? rest[(i += 1)];
    else throw new Error(USAGE);
  }
  return options;
}

export function parseCli(argv) {
  const [command, ...rest] = argv;
  if (!["report", "prune", "trim", "compact"].includes(command)) throw new Error(USAGE);
  const { olderThan, force } = parseOptions(rest);
  if (!DURATION.test(olderThan ?? "")) throw new Error("--older-than takes hours, like 72h.");
  if (parseInt(olderThan, 10) < MIN_OLDER_THAN_HOURS) {
    throw new Error(`--older-than must be at least ${MIN_OLDER_THAN_HOURS}h: the image filter goes by creation time, so less would also remove images built today.`);
  }
  return { command, olderThan, force };
}

export function main(argv, deps = realDeps()) {
  const { command, olderThan, force } = parseCli(argv);
  if (command === "report") return report(deps);
  if (command === "prune") return prune(deps, olderThan, force);
  if (command === "trim") return trim(deps);
  return compact(deps);
}

// Duplicated from .agents/hooks/session-answer.mjs: this skill folder is copied or linked on its own, so it cannot import from the hooks folder.
function invokedDirectly() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    const { ok, text } = main(process.argv.slice(2));
    console.log(text);
    process.exitCode = ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
