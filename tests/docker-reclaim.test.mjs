// The docker-reclaim skill's helper (.agents/skills/docker-reclaim/reclaim.mjs): the prune list
// never touches volumes, the engine being down stops the run, and compact names the real path.
// Docker is injected, so none of this needs it installed.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isAbsolute, join, parse } from "node:path";
import { compact, DEFAULT_OLDER_THAN, PRUNE_COOLDOWN_MS, reclaimedBytes, DF_TIMEOUT_MS, main, parseCli, parseDf, parseSize, prune, pruneSteps, report, TRIM_COMMAND, trim, vhdxCandidates } from "../.agents/skills/docker-reclaim/reclaim.mjs";

const GB = 1024 ** 3;
const NOW = Date.parse("2026-11-15T12:00:00Z");
const HOUR = 60 * 60 * 1000;
const hoursAgo = (hours) => new Date(NOW - hours * HOUR).toISOString();
const DF = [
  { Type: "Images", TotalCount: "40", Active: "3", Size: "120GB", Reclaimable: "110GB (91%)" },
  { Type: "Build Cache", TotalCount: "900", Active: "0", Size: "80GB", Reclaimable: "80GB" },
].map((row) => JSON.stringify(row)).join("\n");

// A fake host: docker answers from `replies` by its first words, and every call is recorded.
function fakeDeps({ platform = "win32", engine = "up", existing = [], free = [5 * GB, 9 * GB], df = "ok", fileSize = 300 * GB, wsl = "ok", stampFails = false, pruneFails = [], lastPrune = null, settings = null, reclaimed = "1GB", pruneError = null, pruneTimesOut = [], home = "/home/me" } = {}) {
  const calls = [];
  const timeouts = [];
  const wslCalls = [];
  const stamps = [];
  let reads = 0;
  const env = { LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" };
  return {
    calls,
    timeouts,
    wslCalls,
    stamps,
    env,
    platform,
    home,
    now: () => NOW,
    readText: () => {
      if (settings === null) throw new Error("ENOENT");
      return settings;
    },
    statfs: () => ({ bavail: free[Math.min(reads++, free.length - 1)], bsize: 1 }),
    exists: (path) => existing.includes(path),
    fileSize: () => fileSize,
    lastPrune: () => lastPrune,
    stamp() {
      if (stampFails) throw new Error("read-only");
      stamps.push(true);
    },
    wsl(args) {
      wslCalls.push(args);
      return wsl === "ok" ? { ok: true, stdout: "/mnt/docker-desktop-disk: 20 GiB trimmed\n", stderr: "" } : { ok: false, timedOut: wsl === "hung", stdout: "", stderr: "" };
    },
    docker(args, timeout) {
      calls.push(args);
      timeouts.push([args[0], timeout]);
      if (args[0] === "info") {
        if (engine === "missing") return { ok: false, missing: true, stdout: "", stderr: "" };
        if (engine === "hung") return { ok: false, timedOut: true, stdout: "", stderr: "" };
        return { ok: engine === "up", stdout: "27.0\n", stderr: "permission denied on /var/run/docker.sock\nsecond line" };
      }
      if (args[0] === "system") return df === "ok" ? { ok: true, stdout: DF, stderr: "" } : { ok: false, timedOut: true, stdout: "", stderr: "" };
      if (pruneFails === "all" || pruneFails.includes(args.join(" "))) return { ok: false, stdout: "", stderr: "boom" };
      if (pruneTimesOut.includes(args.join(" "))) return { ok: false, timedOut: true, stdout: "", stderr: "" };
      if (pruneError) return { ok: false, timedOut: false, stdout: "", stderr: "", errorMessage: pruneError };
      return { ok: true, stdout: `Total reclaimed space: ${reclaimed}\n`, stderr: "" };
    },
  };
}

test("the prune list is the safe set, with the age as a named constant, and never a volume", () => {
  assert.equal(DEFAULT_OLDER_THAN, "168h");
  assert.deepEqual(pruneSteps(), [
    ["image", "prune", "-f"],
    ["image", "prune", "-a", "-f", "--filter", "until=168h"],
    ["builder", "prune", "-a", "-f", "--filter", "until=168h"],
  ]);
  for (const hours of ["168h", "1h"]) {
    for (const step of pruneSteps(hours)) {
      assert.ok(!step.some((word) => /volume/i.test(word)), `volume in ${step.join(" ")}`);
      assert.notEqual(step[0], "system");
      assert.notEqual(step[0], "container");
    }
  }
});

test("prune runs exactly that list, never a volume command, and reports space before and after", () => {
  const deps = fakeDeps();
  const { ok, text } = prune(deps);
  assert.ok(ok);
  const pruneCalls = deps.calls.filter((args) => args[0] !== "info" && args[0] !== "system");
  assert.deepEqual(pruneCalls, pruneSteps());
  assert.ok(!deps.calls.flat().some((word) => /volume|container/i.test(word)));
  assert.equal(deps.stamps.length, 1, "prune records its run for the nudge");
  assert.match(text, /Free space before: 5\.0 GB/);
  assert.match(text, /Free space after: 9\.0 GB/);
  assert.match(text, /compact/);
});

test("--older-than changes the age, and only hours are accepted", () => {
  assert.deepEqual(parseCli(["prune", "--older-than", "72h"]), { command: "prune", olderThan: "72h", force: false });
  assert.equal(parseCli(["prune"]).olderThan, "168h");
  assert.throws(() => parseCli(["prune", "--older-than", "1d"]), /hours/);
  assert.throws(() => parseCli(["volumes"]), /Usage/);
  assert.throws(() => parseCli(["prune", "--older-than", "23h"]), /at least 24h/);
  assert.throws(() => parseCli(["prune", "--older-than", "0h"]), /at least 24h/);
  const deps = fakeDeps();
  main(["prune", "--older-than", "24h"], deps);
  assert.ok(deps.calls.some((args) => args.includes("until=24h")));
});

test("a dead, hung or missing engine stops report and prune before anything else runs", () => {
  for (const [engine, message] of [["down", /not running \(permission denied on \/var\/run\/docker.sock\)/], ["hung", /did not answer within 15s/], ["missing", /not installed/]]) {
    for (const action of [report, prune]) {
      const deps = fakeDeps({ engine });
      const result = action(deps);
      assert.equal(result.ok, false);
      assert.match(result.text, message);
      assert.deepEqual(deps.calls.map((args) => args[0]), ["info"], `${engine}: only the liveness check ran`);
    }
  }
});

test("report shows free space, the df breakdown and the Docker disk images on Windows", () => {
  const [disk] = vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText);
  const { ok, text } = report(fakeDeps({ existing: [disk] }));
  assert.ok(ok);
  assert.match(text, /Free space on the home drive: 5\.0 GB/);
  assert.match(text, /Images: 40 total, 3 active, 120GB \(reclaimable 110GB \(91%\)\)/);
  assert.match(text, /300\.0 GB/);
  assert.ok(text.includes(disk));
  assert.doesNotMatch(report(fakeDeps({ platform: "linux" })).text, /vhdx/);
});

test("parseDf reads one object per line or a JSON array", () => {
  assert.equal(parseDf(DF).length, 2);
  assert.equal(parseDf(`[${DF.split("\n").join(",")}]`).length, 2);
  assert.deepEqual(parseDf("  "), []);
  const [first, second] = DF.split("\n");
  const noisy = [first, "WARNING: not json", second].join("\n");
  assert.equal(parseDf(noisy).length, 2, "a non-JSON line is skipped");
  assert.deepEqual(parseDf("[broken"), []);
});

test("compact prints the steps with the real path, for both ways, and runs nothing", () => {
  const [disk, main_] = vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText);
  const deps = fakeDeps({ existing: [disk, main_] });
  const { text } = compact(deps);
  for (const path of [disk, main_]) {
    assert.ok(text.includes(`Mount-VHD -Path "${path}" -ReadOnly; Optimize-VHD -Path "${path}" -Mode Full; Dismount-VHD -Path "${path}"`), path);
    for (const line of [`select vdisk file="${path}"`, "attach vdisk readonly", "compact vdisk", "detach vdisk"]) assert.ok(text.includes(line), line);
  }
  assert.match(text, /wsl --shutdown/);
  assert.match(text, /Quit Docker Desktop/);
  assert.match(text, /Administrator/);
  assert.deepEqual(deps.calls, []);
});

test("compact falls back to the usual path when no disk image is found, and says so", () => {
  const { text } = compact(fakeDeps());
  assert.ok(text.includes(vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText)[0]));
  assert.match(text, /no disk image found/);
});

test("compact says no step is needed on macOS and Linux", () => {
  for (const platform of ["darwin", "linux"]) {
    const { text } = compact(fakeDeps({ platform }));
    assert.match(text, /No compaction step is needed/);
    assert.doesNotMatch(text, /Optimize-VHD/);
  }
});

test("docker system df gets its own long timeout, and a timeout is named instead of an empty reason", () => {
  const deps = fakeDeps({ df: "hung" });
  const { text } = report(deps);
  assert.match(text, /docker system df failed: timed out after 120s/);
  assert.equal(DF_TIMEOUT_MS, 120_000);
  assert.deepEqual(deps.timeouts.find(([name]) => name === "system"), ["system", DF_TIMEOUT_MS]);
});

test("a prune whose stamp cannot be written still finishes", () => {
  const { ok, text } = prune(fakeDeps({ stampFails: true }));
  assert.ok(ok);
  assert.match(text, /Free space after/);
});

test("on Windows prune ends with an fstrim of the Docker disk, and a failure is only a warning", () => {
  const deps = fakeDeps();
  assert.match(prune(deps).text, /wsl fstrim -av: ok/);
  assert.deepEqual(deps.wslCalls, [TRIM_COMMAND]);
  assert.deepEqual(TRIM_COMMAND, ["-d", "docker-desktop", "-u", "root", "-e", "sh", "-c", "fstrim -av"]);
  const result = prune(fakeDeps({ wsl: "hung" }));
  assert.ok(result.ok);
  assert.match(result.text, /Warning: wsl fstrim did not run \(timed out after 300s\)/);
  const linux = fakeDeps({ platform: "linux" });
  prune(linux);
  assert.deepEqual(linux.wslCalls, []);
});

test("the trim subcommand runs the same command on Windows and nothing elsewhere", () => {
  const deps = fakeDeps();
  assert.match(main(["trim"], deps).text, /fstrim -av: ok/);
  assert.deepEqual(deps.wslCalls, [TRIM_COMMAND]);
  assert.match(trim(fakeDeps({ platform: "darwin" })).text, /No trim step/);
});

test("compact says trim first, ends diskpart with detach and checks the image is detached", () => {
  const [disk] = vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText);
  const { text } = compact(fakeDeps({ existing: [disk] }));
  assert.ok(text.indexOf("Trim first") !== -1 && text.indexOf("Trim first") < text.indexOf("wsl --shutdown"));
  assert.ok(text.indexOf("detach vdisk") < text.indexOf("exit"));
  assert.ok(text.includes(`(Get-DiskImage -ImagePath "${disk}").Attached`));
  assert.match(text, /must print False/);
  assert.match(text, /ERROR_SHARING_VIOLATION/);
});

test("report says compacting, not pruning, frees the space when the disk image is far larger than Docker's use", () => {
  const [disk] = vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText);
  assert.match(report(fakeDeps({ existing: [disk], fileSize: 1000 * GB })).text, /pruning will not shrink the file, compacting it/);
  assert.doesNotMatch(report(fakeDeps({ existing: [disk], fileSize: 150 * GB })).text, /compacting it/);
  assert.doesNotMatch(report(fakeDeps({ existing: [disk], df: "hung", fileSize: 1000 * GB })).text, /compacting it/);
});

test("parseSize reads Docker's decimal sizes", () => {
  assert.equal(parseSize("120GB"), 120e9);
  assert.equal(parseSize("1.5kB"), 1500);
  assert.equal(parseSize("0B"), 0);
  assert.ok(Number.isNaN(parseSize("n/a")));
});

test("vhdxCandidates falls back to the injected home, not the real one", () => {
  const [disk] = vhdxCandidates({}, join("injected", "home"));
  assert.ok(disk.startsWith(join("injected", "home", "AppData")));
});

test("a prune with a step that timed out is not recorded, so the cooldown does not block the retry", () => {
  const deps = fakeDeps({ pruneTimesOut: [pruneSteps()[2].join(" ")] });
  const result = prune(deps);
  assert.equal(result.ok, true);
  assert.equal(deps.stamps.length, 0);
  assert.match(result.text, /timed out, so this run was not recorded/);
});

test("prune stamps when at least one step succeeded, and neither stamps nor reports ok when all failed", () => {
  const partial = fakeDeps({ pruneFails: [pruneSteps()[0].join(" ")] });
  assert.equal(prune(partial).ok, true);
  assert.equal(partial.stamps.length, 1);
  const failed = fakeDeps({ pruneFails: "all" });
  const result = prune(failed);
  assert.equal(result.ok, false);
  assert.equal(failed.stamps.length, 0, "every step failed, so nothing is recorded");
  assert.match(result.text, /Every prune step failed/);
});

test("prune runs docker system df once, after the steps", () => {
  const deps = fakeDeps();
  const { text } = prune(deps);
  assert.equal(deps.calls.filter((args) => args[0] === "system").length, 1);
  assert.doesNotMatch(text, /df before/);
  assert.match(text, /docker system df after:/);
});

test("report prints the last prune date from the stamp, or never", () => {
  assert.match(report(fakeDeps({ lastPrune: "2026-11-14T10:00:00.000Z" })).text, /Last docker prune: 2026-11-14T10:00:00.000Z/);
  assert.match(report(fakeDeps()).text, /Last docker prune: never/);
});

test("compact prints the absolute path of reclaim.mjs and the drive of the disk image", () => {
  const [disk] = vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText);
  const { text } = compact(fakeDeps({ existing: [disk] }));
  const command = /node "([^"]+reclaim.mjs)" trim/.exec(text);
  assert.ok(command, "quoted node command");
  assert.ok(isAbsolute(command[1]), command[1]);
  assert.ok(text.includes(`Free space on ${parse(disk).root || "the drive that holds the disk image"} grows`));
  assert.doesNotMatch(text, /on C: grows/);
});

const MOVED = "D:\\DockerData";
const movedSettings = JSON.stringify({ CustomWslDistroDir: MOVED });

test("a disk image moved with Docker Desktop's setting is found first, and the default is the fallback", () => {
  const moved = join(MOVED, "disk", "docker_data.vhdx");
  const deps = fakeDeps({ settings: movedSettings, existing: [moved] });
  const { text } = report(deps);
  assert.ok(text.includes(moved));
  assert.ok(vhdxCandidates(deps.env, deps.home, deps.readText).includes(join(MOVED, "DockerDesktopWSL", "disk", "docker_data.vhdx")));
  assert.equal(vhdxCandidates(deps.env, deps.home, deps.readText).at(-3), vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText)[0]);
  for (const bad of [null, "not json", "{}", JSON.stringify({ CustomWslDistroDir: "" }), JSON.stringify({ customWslDistroDir: 3 })]) {
    const plain = fakeDeps({ settings: bad });
    assert.equal(vhdxCandidates(plain.env, plain.home, plain.readText).length, 3, String(bad));
  }
  const hyperV = fakeDeps({ settings: JSON.stringify({ dataFolder: MOVED }) });
  assert.equal(vhdxCandidates(hyperV.env, hyperV.home, hyperV.readText).length, 3);
  assert.ok(compact(fakeDeps({ settings: movedSettings })).text.includes(join(MOVED, "disk", "docker_data.vhdx")));
});

test("report says a moved image's drive is unreadable and carries on, on Windows too", () => {
  const moved = join(MOVED, "disk", "docker_data.vhdx");
  const deps = fakeDeps({ settings: movedSettings, existing: [moved], home: "C:\\Users\\me" });
  const readable = deps.statfs;
  let reads = 0;
  deps.statfs = (path) => {
    if (reads++ > 0) throw new Error("EPERM");
    return readable(path);
  };
  const result = report(deps);
  assert.match(result.text, /Free space on D:\\ \(holds the disk image\): unknown, the folder cannot be read\./);
  assert.match(result.text, /Last docker prune/);
  assert.match(result.text, /docker system df:/);
});

test("report names the free space of the drive that holds a moved disk image", () => {
  const moved = join(MOVED, "disk", "docker_data.vhdx");
  const text = report(fakeDeps({ settings: movedSettings, existing: [moved], home: "C:\\Users\\me" })).text;
  assert.match(text, /Free space on D:\\ \(holds the disk image\): 9\.0 GB/);
  assert.doesNotMatch(report(fakeDeps({ existing: [vhdxCandidates({}, "C:\\Users\\me", () => { throw new Error("none"); })[0]], home: "C:\\Users\\me" })).text, /holds the disk image/);
});

test("the reclaimed amount is read from docker's last line, null when absent", () => {
  assert.equal(reclaimedBytes("Total reclaimed space: 0B\n"), 0);
  assert.equal(reclaimedBytes("deleted: x\nTotal reclaimed space: 1.5GB"), 1.5e9);
  assert.equal(reclaimedBytes("nothing here"), null);
});

test("a prune that frees 0 B is not recorded, so a shorter --older-than can retry", () => {
  const deps = fakeDeps({ reclaimed: "0B" });
  const result = prune(deps);
  assert.ok(result.ok);
  assert.equal(deps.stamps.length, 0);
  assert.match(result.text, /Nothing was freed, so this run was not recorded/);
  const unknown = fakeDeps();
  unknown.docker = (args) => (args[0] === "info" || args[0] === "system" ? fakeDeps().docker(args) : { ok: true, stdout: "done\n", stderr: "" });
  prune(unknown);
  assert.equal(unknown.stamps.length, 1, "an unreadable amount is recorded rather than lost");
});

// Docker Desktop's `builder prune` is buildx: it ends with "Total:\t0B", not "Total reclaimed space:".
const buildxReply = (freed) => ({ ok: true, stdout: `ID\tRECLAIMABLE\nTotal:\t${freed}\n`, stderr: "" });
const withBuildx = (freed, options) => {
  const deps = fakeDeps(options);
  const { docker } = deps;
  deps.docker = (args, timeout) => (args[0] === "builder" ? (deps.calls.push(args), buildxReply(freed)) : docker(args, timeout));
  return deps;
};

test("buildx's Total line is read like docker's reclaimed-space line", () => {
  assert.equal(reclaimedBytes("ID\tRECLAIMABLE\nTotal:\t0B\n"), 0);
  assert.equal(reclaimedBytes("Total:\t2.5GB"), 2.5e9);
});

test("a run where only buildx's Total: 0B is known and nothing else freed is not recorded", () => {
  const deps = withBuildx("0B", { reclaimed: "0B" });
  const result = prune(deps);
  assert.equal(deps.stamps.length, 0);
  assert.match(result.text, /was not recorded/);
});

test("a buildx step that freed space records the run, an unreadable step beside zero ones does not", () => {
  const freed = withBuildx("3GB", { reclaimed: "0B" });
  prune(freed);
  assert.equal(freed.stamps.length, 1);
  const mixed = withBuildx("0B", { reclaimed: "0B" });
  const { docker } = mixed;
  mixed.docker = (args, timeout) => (args.join(" ") === "image prune -f" ? { ok: true, stdout: "done\n", stderr: "" } : docker(args, timeout));
  prune(mixed);
  assert.equal(mixed.stamps.length, 0, "an unknown step beside known zeros proves nothing freed");
});

test("the stamp is written once, after the last step has run", () => {
  const deps = fakeDeps();
  const order = [];
  const { docker, stamp } = deps;
  deps.docker = (args, timeout) => (order.push(args.join(" ")), docker(args, timeout));
  deps.stamp = () => (order.push("STAMP"), stamp());
  prune(deps);
  assert.equal(order.filter((entry) => entry === "STAMP").length, 1);
  assert.equal(order.indexOf("STAMP"), order.findIndex((entry) => entry.startsWith("builder prune")) + 1);
});

test("a run cut off after a step freed space records nothing, so it can run again", () => {
  const deps = fakeDeps();
  const { docker } = deps;
  deps.docker = (args, timeout) => {
    if (args[0] === "builder") throw new Error("killed by the shell's timeout");
    return docker(args, timeout);
  };
  assert.throws(() => prune(deps), /killed/);
  assert.equal(deps.stamps.length, 0);
});

test("--older-than accepts both forms, --force is a flag, anything else is a usage error", () => {
  assert.equal(parseCli(["prune", "--older-than=72h"]).olderThan, "72h");
  assert.equal(parseCli(["prune", "--older-than", "72h"]).olderThan, "72h");
  assert.equal(parseCli(["prune", "--force"]).force, true);
  assert.equal(parseCli(["prune"]).force, false);
  assert.throws(() => parseCli(["prune", "--older-than=1d"]), /hours/);
  assert.throws(() => parseCli(["prune", "--older-than=23h"]), /at least 24h/);
  assert.throws(() => parseCli(["prune", "--olderr-than=72h"]), /Usage/);
  assert.throws(() => parseCli(["prune", "--force=1"]), /Usage/);
  assert.throws(() => parseCli(["prune", "--older-than"]), /hours/);
});

test("prune refuses within 24 hours of the last one, in code, unless --force", () => {
  assert.equal(PRUNE_COOLDOWN_MS, 24 * HOUR);
  const recent = fakeDeps({ lastPrune: hoursAgo(2) });
  const refused = main(["prune"], recent);
  assert.equal(refused.ok, false);
  assert.match(refused.text, /less than 24 hours ago/);
  assert.match(refused.text, /--force/);
  assert.deepEqual(recent.calls, [], "nothing ran, not even the liveness check");
  const forced = fakeDeps({ lastPrune: hoursAgo(2) });
  assert.ok(main(["prune", "--force", "--older-than=72h"], forced).ok);
  assert.ok(forced.calls.some((args) => args.includes("until=72h")));
  for (const lastPrune of [hoursAgo(25), "garbage", hoursAgo(-5), null]) assert.ok(prune(fakeDeps({ lastPrune })).ok, String(lastPrune));
});

test("a failure with no stderr says what the OS said, and only a real timeout is called one", () => {
  const { text } = prune(fakeDeps({ pruneFails: [], pruneError: "spawnSync docker ENOBUFS" }));
  assert.match(text, /FAILED \(spawnSync docker ENOBUFS\)/);
  assert.doesNotMatch(text, /timed out/);
});

test("when every prune step failed no trim runs and no compact hint is printed", () => {
  const deps = fakeDeps({ pruneFails: "all" });
  const result = prune(deps);
  assert.equal(result.ok, false);
  assert.deepEqual(deps.wslCalls, []);
  assert.doesNotMatch(result.text, /compact|fstrim/);
});

test("on Windows prune prints no gained figure; elsewhere it prints it, never negative", () => {
  assert.doesNotMatch(prune(fakeDeps()).text, /gained on the drive/);
  assert.match(prune(fakeDeps()).text, /the drive gains only after `compact`/);
  assert.match(prune(fakeDeps({ platform: "linux" })).text, /4\.0 GB gained on the drive/);
  assert.match(prune(fakeDeps({ platform: "linux", free: [9 * GB, 5 * GB] })).text, /0\.0 GB gained/);
});

test("a disk image whose allocated size is unknown is listed without advice", () => {
  const [disk] = vhdxCandidates(fakeDeps().env, "/home/me", fakeDeps().readText);
  const { text } = report(fakeDeps({ existing: [disk], fileSize: null }));
  assert.match(text, /size unknown/);
  assert.doesNotMatch(text, /compacting it/);
});

test("on macOS the report names the free space of a volume holding a moved disk image, and says nothing for the default or a folder under home", () => {
  const settings = (dir) => JSON.stringify({ DataFolder: dir });
  const deps = (dir) => fakeDeps({ platform: "darwin", home: "/Users/me", settings: dir && settings(dir) });
  assert.match(report(deps("/Volumes/Ext/Docker")).text, /Free space on \/Volumes\/Ext\/Docker \(holds the disk image\)/);
  assert.doesNotMatch(report(deps(null)).text, /holds the disk image/);
  assert.doesNotMatch(report(deps("/Users/me/Docker")).text, /holds the disk image/);
});
