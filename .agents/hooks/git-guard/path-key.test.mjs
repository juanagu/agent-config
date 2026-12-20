// Run with: node --test .agents/hooks/git-guard/path-key.test.mjs
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pathKey } from "./path-key.mjs";

// Paths that do not exist keep their spelling, so the case handling is what is under test.
describe("pathKey", () => {
  it("keeps two spellings apart on a case-sensitive platform", () => {
    assert.notEqual(pathKey("/nonexistent/src/App", "linux"), pathKey("/nonexistent/src/app", "linux"));
    assert.notEqual(pathKey("/nonexistent/src/App", "darwin"), pathKey("/nonexistent/src/app", "darwin"));
  });
  it("joins them on win32, where the filesystem ignores case", () => {
    assert.equal(pathKey("C:\\nonexistent\\src\\App", "win32"), pathKey("C:\\nonexistent\\src\\app\\", "win32"));
  });
  it("ignores a trailing slash everywhere", () => {
    assert.equal(pathKey("/nonexistent/src/app/", "linux"), pathKey("/nonexistent/src/app", "linux"));
  });
});
