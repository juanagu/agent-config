// Run with: node --test .agents/hooks/git-guard/path-key.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { isCaseInsensitive, pathKey } from "./path-key.mjs";

// Paths that do not exist keep their spelling, so the case handling is what is under test.
describe("pathKey", () => {
  it("keeps two spellings apart on a case-sensitive platform", () => {
    assert.notEqual(pathKey("/nonexistent/src/App", "linux", () => false), pathKey("/nonexistent/src/app", "linux", () => false));
    assert.notEqual(pathKey("/nonexistent/src/App", "darwin", () => false), pathKey("/nonexistent/src/app", "darwin", () => false));
  });
  it("joins them on win32, where the filesystem ignores case", () => {
    assert.equal(pathKey("C:\\nonexistent\\src\\App", "win32"), pathKey("C:\\nonexistent\\src\\app\\", "win32"));
  });
  it("ignores a trailing slash everywhere", () => {
    assert.equal(pathKey("/nonexistent/src/app/", "linux"), pathKey("/nonexistent/src/app", "linux"));
  });
});

describe("pathKey on a case-insensitive filesystem", () => {
  const insensitive = () => true;
  const sensitive = () => false;
  it("joins two spellings when the probe says the filesystem ignores case", () => {
    assert.equal(pathKey("/mnt/c/nonexistent/App", "linux", insensitive), pathKey("/mnt/c/nonexistent/app", "linux", insensitive));
  });
  it("keeps them apart when the probe says it does not", () => {
    assert.notEqual(pathKey("/nonexistent/App", "linux", sensitive), pathKey("/nonexistent/app", "linux", sensitive));
  });
  it("lowercases on win32 without asking the probe", () => {
    const never = () => assert.fail("probe called");
    assert.equal(pathKey("C:\\nonexistent\\App", "win32", never), pathKey("C:\\nonexistent\\app", "win32", never));
  });
});

describe("isCaseInsensitive", () => {
  it("is true for a directory that answers to its own name in flipped case, false otherwise", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "Path-Key-"));
    try {
      const flipped = path.join(path.dirname(dir), path.basename(dir).replace(/[a-z]/gi, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase())));
      const expected = existsSync(flipped) && statSync(flipped).ino === statSync(dir).ino;
      assert.equal(isCaseInsensitive(dir), expected);
      assert.equal(isCaseInsensitive(path.join(dir, "missing", "deeper")), expected);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
