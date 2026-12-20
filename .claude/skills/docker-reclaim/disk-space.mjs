// Free space and where Docker Desktop keeps its disk image: the one definition, used by
// `reclaim.mjs` and by the session-start disk nudge (.agents/hooks/disk-nudge/), which loads it
// from this folder the way it loads stamp.mjs. Node built-ins only.
import { readFileSync, statfsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// Docker Desktop's "Disk image location" setting; the key's casing differs between versions.
const LOCATION_KEYS = ["customwsldistrodir", "datafolder"];

export function freeBytes(path, statfs = statfsSync) {
  const info = statfs(path);
  return info.bavail * info.bsize;
}

export function settingsStorePath(env = process.env, home = homedir()) {
  return join(env.APPDATA ?? join(home, "AppData", "Roaming"), "Docker", "settings-store.json");
}

// The folder the user moved the disk image to, or null (default location, no settings file, an unreadable one).
export function configuredDiskDir(env = process.env, home = homedir(), readText = (path) => readFileSync(path, "utf8")) {
  try {
    const settings = JSON.parse(readText(settingsStorePath(env, home)));
    const key = Object.keys(settings).find((name) => LOCATION_KEYS.includes(name.toLowerCase()));
    const value = key ? settings[key] : null;
    return typeof value === "string" && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}
