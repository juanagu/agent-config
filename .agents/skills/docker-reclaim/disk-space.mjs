// Free space and where Docker Desktop keeps its disk image: the one definition, used by
// `reclaim.mjs` and by the session-start disk nudge (.agents/hooks/disk-nudge/), which loads it
// from this folder the way it loads stamp.mjs. Node built-ins only.
import { readFileSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Docker Desktop's "Disk image location" setting, in priority order, compared case-insensitively
// (casing differs between versions). Docker's docs do not name the keys: unverified against an
// installed Docker Desktop (a macOS settings file with the image in its default place holds no
// such key), taken from community reports.
const LOCATION_KEYS = ["customwsldistrodir", "datafolder"];
// Hyper-V installs hold dataFolder by default (C:\ProgramData\DockerDesktop\vm-data), not a moved WSL disk, so Windows reads only the WSL key.
const WINDOWS_LOCATION_KEYS = ["customwsldistrodir"];
// settings-store.json replaced settings.json after Docker Desktop 4.34.
const SETTINGS_FILES = ["settings-store.json", "settings.json"];

export function freeBytes(path, statfs = statfsSync) {
  const info = statfs(path);
  return info.bavail * info.bsize;
}

// Where Docker Desktop keeps its settings: Windows under APPDATA, macOS in its group container,
// Linux under ~/.docker/desktop.
export function settingsStorePath(env = process.env, home = homedir(), file = SETTINGS_FILES[0], platform = process.platform) {
  if (platform === "darwin") return join(home, "Library", "Group Containers", "group.com.docker", file);
  if (platform === "linux") return join(home, ".docker", "desktop", file);
  return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "Docker", file);
}

function locationIn(settings, keys) {
  const byLowerName = new Map(Object.entries(settings).map(([name, value]) => [name.toLowerCase(), value]));
  const value = keys.map((key) => byLowerName.get(key)).find((candidate) => typeof candidate === "string" && candidate.trim());
  return value ? value.trim() : null;
}

// The folder the user moved the disk image to, or null (default location, no settings file, an unreadable one).
export function configuredDiskDir(env = process.env, home = homedir(), readText = (path) => readFileSync(path, "utf8"), platform = process.platform) {
  for (const file of SETTINGS_FILES) {
    try {
      const found = locationIn(JSON.parse(readText(settingsStorePath(env, home, file, platform))), platform === "win32" ? WINDOWS_LOCATION_KEYS : LOCATION_KEYS);
      if (found) return found;
    } catch {
      // This file is missing or unreadable: try the next.
    }
  }
  return null;
}
