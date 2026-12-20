// templates/docs-check.mjs in throwaway repos: what fails the push (a path that is gone, a picture older
// than its JSON), what only warns (code that changed after its doc), and what it leaves alone.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32 } from "node:zlib";
import { cleanGitEnv } from "./support/git-env.mjs";
import { addStamp, citedPaths, drawnHash, readStamp } from "../templates/docs-check.mjs";

const TEMPLATES = join(dirname(dirname(fileURLToPath(import.meta.url))), "templates");
const git = (dir, ...args) => execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", ...args], { cwd: dir, encoding: "utf8", env: cleanGitEnv() });
const run = (dir, ...args) => spawnSync(process.execPath, ["scripts/docs-check.mjs", ...args], { cwd: dir, encoding: "utf8", env: cleanGitEnv() });

function write(dir, path, text = "x\n") {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}
function commit(dir, files) {
  for (const [path, text] of Object.entries(files)) text === null ? rmSync(join(dir, path)) : write(dir, path, text);
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "change");
}
const doc = (...paths) => `---\ncode:\n${paths.map((path) => `  - ${path}\n`).join("")}---\n# Doc\n`;
// What an export writes: the smallest PNG the script has to walk, a header and an end, with no stamp.
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const number = (value) => Buffer.from([value >>> 24, value >>> 16, value >>> 8, value]);
  return Buffer.concat([number(data.length), body, number(crc32(body))]);
};
const EXPORTED = Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), chunk("IHDR", Buffer.alloc(13)), chunk("IEND", Buffer.alloc(0))]);
const stamped = (json) => addStamp(EXPORTED, drawnHash(JSON.parse(json)));
const diagram = (label, sources, meta = {}) =>
  JSON.stringify({ schema_version: 1, diagram_type: "architecture", meta: { title: "t", ...meta }, components: [{ id: "api", label, sources }] });

// The base is committed and stands for origin/main; each test commits its branch on top.
function withRepo(base, fn, remote = "origin/main") {
  const dir = mkdtempSync(join(tmpdir(), "docs-check-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    for (const name of ["docs-check.mjs", "feature-map.mjs"]) {
      mkdirSync(join(dir, "scripts"), { recursive: true });
      copyFileSync(join(TEMPLATES, name), join(dir, "scripts", name));
    }
    commit(dir, base);
    if (remote) git(dir, "update-ref", `refs/remotes/${remote}`, "HEAD");
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("code that changed without its doc warns and lets the push go", () =>
  withRepo({ "docs/architecture.md": doc("src/api"), "src/api/a.cs": "1", "src/other.cs": "1" }, (dir) => {
    commit(dir, { "src/other.cs": "2" });
    assert.equal(run(dir).stderr, "", "code no doc lists");
    commit(dir, { "src/api/a.cs": "2" });
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /warning: docs\/architecture\.md may be out of date; this branch changed src\/api\/a\.cs/);
    commit(dir, { "docs/architecture.md": `${doc("src/api")}Updated.\n` });
    assert.equal(run(dir).stderr, "", "a later commit on the branch updated it");
  }));

test("a folder name is not a prefix of its neighbour's", () =>
  withRepo({ "docs/a.md": doc("src/api"), "src/api/a.cs": "1", "src/api-v2/b.cs": "1" }, (dir) => {
    commit(dir, { "src/api-v2/b.cs": "2" });
    assert.equal(run(dir).stderr, "");
  }));

test("code that changed after its doc's last edit warns, even when the branch edited the doc before", () =>
  withRepo({ "docs/a.md": doc("src/a.cs"), "src/a.cs": "1" }, (dir) => {
    commit(dir, { "docs/a.md": `${doc("src/a.cs")}First round.\n`, "src/a.cs": "2" });
    assert.equal(run(dir).stderr, "");
    commit(dir, { "src/a.cs": "3" });
    assert.match(run(dir).stderr, /warning: docs\/a\.md may be out of date; this branch changed src\/a\.cs/);
  }));

test("a listed path that is gone fails, in a doc and in a diagram", () => {
  const flow = diagram("API", [{ path: "src/a.cs", line: 1 }]);
  withRepo({ "docs/a.md": doc("src/a.cs"), "docs/flow.json": flow, "docs/flow.png": stamped(flow), "src/a.cs": "1" }, (dir) => {
    assert.equal(run(dir).status, 0);
    commit(dir, { "src/a.cs": null });
    const result = run(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ERROR docs\/a\.md describes code the last commit doesn't have: src\/a\.cs/);
    assert.match(result.stderr, /ERROR docs\/flow\.json describes code/);
  });
});

test("an error already on the base warns, and one this branch makes still fails", () => {
  const flow = diagram("API", [{ path: "src/a.cs", line: 1 }]);
  // The base already has a doc listing a path it lacks and a picture that isn't its JSON's.
  withRepo({ "docs/old.md": doc("src/gone.cs"), "docs/flow.json": flow, "docs/flow.png": stamped(diagram("Other", [])), "src/a.cs": "1", "docs/a.md": doc("src/a.cs") }, (dir) => {
    commit(dir, { "src/other.cs": "1" });
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /warning: docs\/old\.md describes code the last commit doesn't have: src\/gone\.cs; already on the base/);
    assert.match(result.stderr, /warning: docs\/flow\.png was not made from this version of flow\.json; .*already on the base/);
    assert.doesNotMatch(result.stderr, /ERROR/);

    commit(dir, { "src/a.cs": null });
    const broken = run(dir);
    assert.equal(broken.status, 1);
    assert.match(broken.stderr, /ERROR docs\/a\.md describes code the last commit doesn't have: src\/a\.cs/);
    assert.match(broken.stderr, /warning: docs\/old\.md/);
  });
});

test("editing a doc that is already broken makes the error this branch's", () =>
  withRepo({ "docs/old.md": doc("src/gone.cs") }, (dir) => {
    commit(dir, { "docs/old.md": doc("src/gone.cs") + "more\n" });
    assert.match(run(dir).stderr, /ERROR docs\/old\.md/);
  }));

test("with no base known every error fails, as before", () =>
  withRepo({ "docs/old.md": doc("src/gone.cs") }, (dir) => {
    commit(dir, { "src/other.cs": "1" });
    const result = run(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ERROR docs\/old\.md/);
  }, ""));

test("a branch that changes the checker owns every fault, though it touched no doc", () => {
  const flow = diagram("API", [{ path: "src/a.cs", line: 1 }]);
  withRepo({ "docs/flow.json": flow, "docs/flow.png": stamped(flow), "src/a.cs": "1" }, (dir) => {
    const script = readFileSync(join(dir, "scripts", "docs-check.mjs"), "utf8");
    commit(dir, { "scripts/docs-check.mjs": script.replace('"explanation"]', '"explanation", "meta"]') });
    const result = run(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ERROR docs\/flow\.png was not made from this version of flow\.json/);
  });
});

test("a branch that changes .gitattributes owns every fault too", () => {
  const flow = diagram("API", [{ path: "src/a.cs", line: 1 }]);
  withRepo({ "docs/flow.json": flow, "docs/flow.png": stamped(diagram("Other", [])), "src/a.cs": "1" }, (dir) => {
    commit(dir, { ".gitattributes": "*.png -text\n" });
    assert.match(run(dir).stderr, /ERROR docs\/flow\.png/);
  });
});

test("a code: value that isn't a list warns, and one outside the docs is a site's own field", () =>
  withRepo({ "docs/a.md": "---\ncode: [src/a.cs]\n---\n# A\n", "src/content/promo.md": "---\ncode: SAVE10\n---\nPromo\n" }, (dir) => {
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /docs\/a\.md: its code: isn't a list/);
    assert.doesNotMatch(result.stderr, /promo/);
  }));

test("a picture not made from its JSON fails, in the commit that adds it as in a later one", () => {
  const first = diagram("API", [{ path: "src/a.cs" }]);
  withRepo({ "src/a.cs": "1" }, (dir) => {
    commit(dir, { "docs/flow.json": first, "docs/flow.png": EXPORTED });
    assert.match(run(dir).stderr, /ERROR docs\/flow\.png was not made from this version of flow\.json/, "never stamped");
    assert.equal(run(dir, "--stamp", "docs/flow.json").status, 0);
    commit(dir, {});
    assert.equal(run(dir).status, 0);

    commit(dir, { "docs/flow.json": diagram("Orders API", [{ path: "src/a.cs" }]) });
    assert.equal(run(dir).status, 1, "both files are new on this branch, and the picture is still the old one");
    const refused = run(dir, "--stamp", "docs/flow.json");
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /export it again, then stamp it/);

    // The export gives the same bytes when the edit draws nothing new; the stamp still clears the error.
    write(dir, "docs/flow.png", EXPORTED);
    assert.equal(run(dir, "--stamp", "docs/flow.json").status, 0);
    commit(dir, {});
    const fresh = run(dir);
    assert.equal(fresh.status, 0);
    assert.equal(fresh.stderr, "");
  });
});

test("a first stamp refuses a picture older than its JSON", () => {
  const flow = diagram("API", [{ path: "src/a.cs" }]);
  withRepo({ "src/a.cs": "1" }, (dir) => {
    write(dir, "docs/flow.png", EXPORTED);
    write(dir, "docs/flow.json", flow);
    utimesSync(join(dir, "docs", "flow.png"), new Date(2000, 0, 1), new Date(2000, 0, 1));
    const refused = run(dir, "--stamp", "docs/flow.json");
    assert.equal(refused.status, 2);
    assert.match(refused.stderr, /older than flow\.json; export it again/);
    write(dir, "docs/flow.png", EXPORTED);
    assert.equal(run(dir, "--stamp", "docs/flow.json").status, 0);
  });
});

test("a content collection's frontmatter is the site's, even under a docs folder", () =>
  withRepo({ "src/content/docs/errors.md": "---\ncode:\n  - E1001\n---\n# Errors\n" }, (dir) => {
    const result = run(dir);
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /E1001/);
  }));

test("without feature-map.mjs beside it, the check says what to copy instead of a stack trace", () =>
  withRepo({ "docs/a.md": doc("src/a.cs"), "src/a.cs": "1" }, (dir) => {
    rmSync(join(dir, "scripts", "feature-map.mjs"));
    const result = run(dir);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^docs-check: needs scripts\/feature-map\.mjs beside it/);
  }));

test("a stamp leaves a valid PNG and is written once", () => {
  const png = addStamp(EXPORTED, "abc");
  assert.equal(readStamp(EXPORTED), "");
  assert.equal(readStamp(png), "abc");
  assert.equal(readStamp(Buffer.from("not a png")), "");
  assert.equal(png.length, EXPORTED.length + 12 + "docs-check\0abc".length);
  assert.ok(png.subarray(-12).equals(EXPORTED.subarray(-12)), "the end chunk stays last");
  const json = diagram("API", []);
  withRepo({ "docs/flow.json": json, "docs/flow.png": EXPORTED }, (dir) => {
    run(dir, "--stamp", "docs/flow.json");
    const once = readFileSync(join(dir, "docs/flow.png"));
    assert.equal(run(dir, "--stamp", "docs/flow.json").status, 0);
    assert.ok(readFileSync(join(dir, "docs/flow.png")).equals(once));
    assert.equal(run(dir, "--stamp", "scripts/docs-check.mjs").status, 2);
  });
});

test("re-pinning a reviewed diagram needs no new picture and clears its warning", () => {
  const before = diagram("API", [{ path: "src/a.cs", line: 1 }]);
  withRepo({ "docs/flow.json": before, "docs/flow.png": stamped(before), "src/a.cs": "1" }, (dir) => {
    commit(dir, { "src/a.cs": "2" });
    assert.match(run(dir).stderr, /warning: docs\/flow\.json/);
    const revision = git(dir, "rev-parse", "HEAD").trim();
    commit(dir, { "docs/flow.json": diagram("API", [{ path: "src/a.cs", line: 3 }], { repository: { url: "git@host:r", revision } }) });
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
  });
});

test("ADRs and RFCs record a moment: code they cite may change or go", () => {
  const rfc = diagram("API", [{ path: "src/a.cs" }]);
  const base = { "docs/adr/0001-x.md": doc("src/a.cs"), "docs/rfc/RFC-001-x.md": doc("src/a.cs"), "docs/diagrams/rfc-001-flow.json": rfc, "docs/diagrams/rfc-001-flow.png": stamped(rfc), "src/a.cs": "1" };
  withRepo(base, (dir) => {
    commit(dir, { "src/a.cs": null });
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
  });
});

test("rfc and prd outside the docs' own records are ordinary names", () => {
  const paths = ["src/features/rfc-validation/docs/flow.md", "envs/prd/README.md", "docs/rfc-lookup.md"];
  withRepo({ ...Object.fromEntries(paths.map((path) => [path, doc("src/a.cs")])), "src/a.cs": "1" }, (dir) => {
    commit(dir, { "src/a.cs": null });
    const { stderr } = run(dir);
    for (const path of paths) assert.ok(stderr.includes(`ERROR ${path} describes code`), path);
  });
});

test("a picture kept behind a git filter, as Git LFS does, is read as the picture", () => {
  const flow = diagram("API", []);
  withRepo({ "docs/flow.json": flow }, (dir) => {
    // Stands for LFS: the blob holds other bytes than the checkout.
    git(dir, "config", "filter.b64.clean", `"${process.execPath}" -e "process.stdout.write(require('fs').readFileSync(0).toString('base64'))"`);
    git(dir, "config", "filter.b64.smudge", `"${process.execPath}" -e "process.stdout.write(Buffer.from(require('fs').readFileSync(0,'utf8'),'base64'))"`);
    commit(dir, { ".gitattributes": "*.png filter=b64\n", "docs/flow.png": stamped(flow) });
    assert.doesNotMatch(git(dir, "cat-file", "blob", "HEAD:docs/flow.png"), /PNG/);
    assert.equal(run(dir).stderr, "");
  });
});

test("an explainer's JSON has no picture to ask for", () =>
  withRepo({ "docs/report.json": JSON.stringify({ diagram_type: "explainer", meta: { title: "t" } }) }, (dir) => {
    assert.equal(run(dir).status, 0);
  }));

test("a git config that prints signatures changes nothing", () =>
  withRepo({ "docs/a.md": doc("src/a.cs"), "src/a.cs": "1" }, (dir) => {
    git(dir, "config", "log.showSignature", "true");
    commit(dir, { "docs/a.md": `${doc("src/a.cs")}x\n`, "src/a.cs": "2" });
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
  }));

test("a diagram whose JSON doesn't parse fails", () =>
  withRepo({ "docs/flow.json": '{"diagram_type":"architecture","meta":{},}' }, (dir) => {
    const result = run(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ERROR docs\/flow\.json can't be read as JSON/);
  }, ""));

test("merging the base doesn't count as re-reading the doc", () => {
  const body = (first, last) => `${doc("src/a.cs")}${first}\n\n2\n\n3\n\n4\n\n${last}\n`;
  withRepo({ "docs/a.md": body("1", "5"), "src/a.cs": "1" }, (dir) => {
    const branch = git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim();
    const base = git(dir, "rev-parse", "origin/main").trim();
    commit(dir, { "docs/a.md": body("one", "5") });
    commit(dir, { "src/a.cs": "2" });
    git(dir, "checkout", "-q", "-b", "upstream", base);
    commit(dir, { "docs/a.md": body("1", "five") });
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(dir, "checkout", "-q", branch);
    git(dir, "merge", "-q", "-m", "merge", "upstream");
    assert.match(run(dir).stderr, /warning: docs\/a\.md may be out of date; this branch changed src\/a\.cs/);
  });
});

test("a git failure is an error, not a repo without docs", () =>
  withRepo({ "docs/a.md": doc("src/a.cs"), "src/a.cs": "1" }, (dir) => {
    const blob = git(dir, "rev-parse", "HEAD:docs/a.md").trim();
    rmSync(join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
    const result = run(dir);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /docs-check: git grep failed: ./);
  }));

test("a diagram with no picture fails, and other JSON is left alone", () =>
  withRepo({ "docs/new.json": diagram("API", [{ path: "docs" }]), "docs/openapi.json": '{"openapi":"3.1.0"}', "src/fixture.json": diagram("API", [{ path: "gone" }]) }, (dir) => {
    const result = run(dir);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /docs\/new\.json has no new\.png beside it/);
    assert.doesNotMatch(result.stderr, /openapi|fixture/);
  }, ""));

test("feature readmes and a code: line outside the frontmatter are left alone", () =>
  withRepo({ "src/sites/feature_readme.md": doc("src/sites"), "docs/guide.md": "# Guide\n\n```yaml\ncode:\n  - gone.cs\n```\n", "src/sites/a.cs": "1" }, (dir) => {
    commit(dir, { "src/sites/a.cs": "2" });
    assert.equal(run(dir).stderr, "");
    assert.equal(run(dir).status, 0);
  }));

test("the base is the one given, else origin's default; with none only the certain checks run", () => {
  const base = { "docs/a.md": doc("src/a.cs"), "src/a.cs": "1" };
  withRepo(base, (dir) => {
    commit(dir, { "src/a.cs": "2" });
    assert.match(run(dir).stderr, /warning: docs\/a\.md/);
    assert.equal(run(dir, "--base", "HEAD").stderr, "");
    assert.equal(run(dir, "--base", "nope").status, 2);
  }, "origin/trunk");
  withRepo(base, (dir) => {
    commit(dir, { "src/a.cs": "2" });
    const result = run(dir);
    assert.equal(result.status, 0);
    assert.match(result.stderr, /no base branch to compare with/);
  }, null);
});

test("sources are found in any diagram type, except on what it draws as removed", () => {
  const sequence = { meta: {}, participants: [{ id: "a", sources: [{ path: "./src/a/" }] }], lanes: [{ nodes: [{ sources: [{ path: "src/b.ts", line: 2 }] }, { change: "removed", sources: [{ path: "src/gone.ts" }] }] }] };
  assert.deepEqual(citedPaths(sequence), ["src/a", "src/b.ts"]);
});

test("only what is drawn counts, in any order of keys", () => {
  assert.equal(drawnHash({ a: { label: "x", sources: [1] }, b: 1 }), drawnHash({ b: 1, a: { explanation: "why", label: "x" } }));
  assert.notEqual(drawnHash({ a: { label: "x" } }), drawnHash({ a: { label: "y" } }));
  assert.notEqual(drawnHash({ a: [1, 2] }), drawnHash({ a: [2, 1] }));
});
