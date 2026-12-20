import { test } from "node:test";
import assert from "node:assert/strict";
import { isEmptyOwnFile, nudgeFile, registerNudge, removeNudge } from "../scripts/install/nudge.mjs";

const REPO = "/clone";
// Two nudges that name one Copilot file, as a future tool's nudges would share one own file.
const first = { id: "a", decision: "a", script: "a.mjs", needle: "a.mjs", file: "shared.json", group: "a" };
const second = { id: "b", decision: "b", script: "b.mjs", needle: "b.mjs", file: "shared.json", group: "b" };

test("two nudges that share an own file: declining one keeps the file, declining both removes it", () => {
  assert.equal(nudgeFile(first, "copilot", "/h"), nudgeFile(second, "copilot", "/h"));
  const file = {};
  registerNudge(file, first, "copilot", REPO);
  registerNudge(file, second, "copilot", REPO);
  assert.ok(!isEmptyOwnFile(file, [first, second], "copilot"));

  removeNudge(file, second, "copilot");
  assert.ok(!isEmptyOwnFile(file, [first, second], "copilot"), "the other nudge's hook is still in it");

  removeNudge(file, first, "copilot");
  assert.ok(isEmptyOwnFile(file, [first, second], "copilot"));
});

test("a file only some of its nudges call their own is never removed", () => {
  const file = {};
  registerNudge(file, first, "cursor", REPO);
  removeNudge(file, first, "cursor");
  assert.ok(!isEmptyOwnFile(file, [first], "cursor"), "Cursor's hooks.json is the user's");
  assert.ok(isEmptyOwnFile({ version: 1 }, [first, second], "copilot"));
  assert.ok(!isEmptyOwnFile({ version: 1, hooks: { preToolUse: [{}] } }, [first, second], "copilot"), "a hook of the user's keeps it");
});
