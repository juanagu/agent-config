// The free-space helper shared by the docker-reclaim skill and the session-start disk nudge
// (.agents/skills/docker-reclaim/disk-space.mjs), and Docker Desktop's moved disk image location.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { configuredDiskDir, freeBytes, settingsStorePath } from "../.agents/skills/docker-reclaim/disk-space.mjs";

test("free bytes are the blocks available to a user times the block size", () => {
  assert.equal(freeBytes("/x", () => ({ bavail: 10, bsize: 4096 })), 40960);
});

test("the settings store is under APPDATA, or the home's Roaming folder without it", () => {
  assert.equal(settingsStorePath({ APPDATA: "A" }, "/h"), join("A", "Docker", "settings-store.json"));
  assert.equal(settingsStorePath({}, "/h"), join("/h", "AppData", "Roaming", "Docker", "settings-store.json"));
});

test("the configured disk image folder comes from the settings file, and anything unreadable means the default", () => {
  const read = (text) => () => text;
  assert.equal(configuredDiskDir({}, "/h", read(JSON.stringify({ CustomWslDistroDir: " D:\\Data " }))), "D:\\Data");
  assert.equal(configuredDiskDir({}, "/h", read(JSON.stringify({ dataFolder: "E:\\D" }))), "E:\\D");
  for (const text of ["{}", "nope", JSON.stringify({ CustomWslDistroDir: "" }), JSON.stringify({ CustomWslDistroDir: 7 })]) {
    assert.equal(configuredDiskDir({}, "/h", read(text)), null, text);
  }
  assert.equal(configuredDiskDir({}, "/h", () => { throw new Error("ENOENT"); }), null);
});

test("settings.json, Docker Desktop 4.34 and earlier, is read when settings-store.json is absent", () => {
  const read = (path) => {
    if (path.endsWith("settings-store.json")) throw new Error("ENOENT");
    return JSON.stringify({ CustomWslDistroDir: "F:\\Old" });
  };
  assert.equal(configuredDiskDir({}, "/h", read), "F:\\Old");
});

test("the keys are searched by priority, not by their order in the file", () => {
  const text = JSON.stringify({ DataFolder: "E:\\Data", customWslDistroDir: "D:\\Wsl" });
  assert.equal(configuredDiskDir({}, "/h", () => text), "D:\\Wsl");
});
