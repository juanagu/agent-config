#!/usr/bin/env node
// Ties each doc and diagram to the code it describes, so a change to that code names the docs to re-read
// (ADR 0009 in the agent-config repo). Copy to scripts/docs-check.mjs, beside feature-map.mjs, which it imports.
//   - A Markdown doc lists its code in its frontmatter, in the `code:` form a feature readme uses.
//   - An archify diagram (its JSON, under a docs/ folder) cites it in each element's `sources`.
// Fails on what is certainly wrong: a listed path that is gone, a picture missing or not made from its JSON.
// With a base known, only for what the branch changed (the doc, its picture, a listed path it deleted or moved);
// the same fault already on the base warns, so a doc broken on trunk doesn't fail every other branch's push.
// A branch that changes how every doc is judged (this script, feature-map.mjs, a .gitattributes) owns every fault.
// Warns on what needs reading: code that changed on this branch after its doc's last edit.
// A path inside a git submodule can't be listed: the commit doesn't hold its files. List the submodule's folder.
// Usage: node scripts/docs-check.mjs [--base <ref>]      checks the last commit, as a push sends it
//        node scripts/docs-check.mjs --stamp <json>...   after exporting a PNG: records in it what it shows
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { posix, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
// The `code:` reader is feature-map.mjs's, so both read a doc's list the same way. Loaded so that a repo
// missing it gets a message instead of a stack trace on every push.
const featureMap = await import("./feature-map.mjs").catch(() => null);
const MISSING_FEATURE_MAP = "needs scripts/feature-map.mjs beside it (copy templates/feature-map.mjs from the agent-config repo), whose code: reader it uses";

// Where docs live. Elsewhere `code:` may be a site's own content field.
// A content collection (Astro's `src/content/docs/`, Starlight's pages) keeps the site's own frontmatter.
const NOT_DOCS = ":(exclude,glob)**/src/content/**";
const DOC_PATHS = [":(glob)*.md", ":(glob)**/README.md", ":(glob)**/docs/**/*.md", NOT_DOCS];
const DIAGRAM_PATHS = [":(glob)**/docs/**/*.json", NOT_DOCS];
// A feature readme changes when it would mislead, not with every commit, and feature-map.mjs checks its paths.
const FEATURE_README = "feature_readme.md";
// ADRs, PRDs and RFCs, and their diagrams, record a moment: later changes to the code don't make them wrong.
// Only their folders under docs/ and numbered names count: elsewhere rfc is a tax id and prd is production.
const RECORD = /(^|\/)docs\/([^/]+\/)?(adrs?|decisions|prds?|rfcs?)\/|(^|\/)(adr|prd|rfc)-\d+[^/]*$/i;
// What an edit to a diagram's JSON can change without changing its picture. Editing this list voids every stamp.
const NOT_DRAWN = new Set(["sources", "repository", "output", "quality_profile", "explanation"]);
const MAX_LISTED = 5;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const STAMP_KEY = "docs-check";

const isUnder = (file, path) => file === path || file.startsWith(`${path}/`);
const pngOf = (json) => json.replace(/\.json$/, ".png");

// Throws on JSON that doesn't parse; null for JSON that isn't a diagram with a picture.
function parseDiagram(text) {
  const json = JSON.parse(text);
  // An explainer is a page, not a diagram: archify exports no picture of it.
  return typeof json?.diagram_type === "string" && json.diagram_type !== "explainer" && json.meta ? json : null;
}

// Every path under a `sources` key, wherever the diagram's type puts its elements. An element drawn as
// removed cites code that is gone on purpose.
export function citedPaths(diagram) {
  const paths = new Set();
  const visit = (value, key) => {
    if (Array.isArray(value)) value.forEach((item) => visit(item, key));
    else if (value && typeof value === "object" && value.change !== "removed") {
      if (key === "sources" && typeof value.path === "string") paths.add(posix.normalize(value.path).replace(/\/+$/, ""));
      for (const [name, child] of Object.entries(value)) visit(child, name);
    }
  };
  visit(diagram, "");
  return [...paths];
}

// A hash of what the picture shows, whatever the order of the keys, so re-pinning a reviewed revision
// needs no new PNG.
export function drawnHash(diagram) {
  const sorted = (value) => {
    if (Array.isArray(value)) return value.map(sorted);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(Object.keys(value).filter((key) => !NOT_DRAWN.has(key)).sort().map((key) => [key, sorted(value[key])]));
  };
  return createHash("sha256").update(JSON.stringify(sorted(diagram))).digest("hex");
}

function* pngChunks(png) {
  for (let at = PNG_SIGNATURE.length; at + 12 <= png.length; ) {
    const end = at + 12 + png.readUInt32BE(at);
    yield { type: png.toString("latin1", at + 4, at + 8), data: png.subarray(at + 8, end - 4), end };
    at = end;
  }
}

// The hash a PNG carries in a text chunk, or "" for one just exported.
export function readStamp(png) {
  if (!png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) return "";
  for (const { type, data } of pngChunks(png)) {
    const [key, hash] = type === "tEXt" ? data.toString("latin1").split("\0") : [];
    if (key === STAMP_KEY) return hash;
  }
  return "";
}

// PNG's chunk checksum, here rather than node:zlib's crc32, which Node 22.0 and 22.1 lack.
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function addStamp(png, hash) {
  if (!png.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) throw new Error("not a PNG");
  const body = Buffer.from(`tEXt${STAMP_KEY}\0${hash}`, "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  const headerEnd = pngChunks(png).next().value.end;
  return Buffer.concat([png.subarray(0, headerEnd), length, body, crc, png.subarray(headerEnd)]);
}

// Refuses a picture already stamped from another version of the JSON (an export replaces the file and its
// stamp), and an unstamped one older than its JSON, which was exported before the JSON's last edit.
function stamp(jsonPath) {
  const diagram = parseDiagram(readFileSync(jsonPath, "utf8"));
  if (!diagram) throw new Error(`${jsonPath} is not an archify diagram`);
  const hash = drawnHash(diagram);
  const png = readFileSync(pngOf(jsonPath));
  const current = readStamp(png);
  if (current === hash) return;
  if (current) throw new Error(`${pngOf(jsonPath)} was made from another version of ${posix.basename(jsonPath)}; export it again, then stamp it`);
  if (statSync(pngOf(jsonPath)).mtimeMs < statSync(jsonPath).mtimeMs) throw new Error(`${pngOf(jsonPath)} is older than ${posix.basename(jsonPath)}; export it again, then stamp it`);
  writeFileSync(pngOf(jsonPath), addStamp(png, hash));
}

// files: the tracked paths. read(path): a file's bytes in the last commit. changedAfter(doc): the files this
// branch changed after its last edit to that doc. changed: every file the branch changed, or null with no base.
export function checkDocs({ files, docs, diagrams, read, changedAfter, changed = null }) {
  const tracked = new Set(files);
  const exists = (path) => path === "." || tracked.has(path) || files.some((file) => isUnder(file, path));
  const errors = [];
  const warnings = [];
  const touched = (...paths) => paths.some((path) => changed.some((file) => isUnder(file, path)));
  // owners: the paths whose change by this branch makes the fault its own.
  const fault = (text, ...owners) => {
    if (!changed || touched(...owners)) errors.push(text);
    else warnings.push(`${text}; already on the base, not this push's to fix`);
  };

  const compare = (doc, paths) => {
    const missing = paths.filter((path) => !exists(path));
    if (missing.length) fault(`${doc} describes code the last commit doesn't have: ${missing.join(", ")}`, doc, ...missing);
    const stale = changedAfter(doc).filter((file) => paths.some((path) => path === "." || isUnder(file, path)));
    if (!stale.length) return;
    const more = stale.length > MAX_LISTED ? ` and ${stale.length - MAX_LISTED} more` : "";
    warnings.push(`${doc} may be out of date; this branch changed ${stale.slice(0, MAX_LISTED).join(", ")}${more}`);
  };

  for (const doc of docs) {
    if (posix.basename(doc) === FEATURE_README || RECORD.test(doc)) continue;
    const { paths, unsupported } = featureMap.declaredCode(read(doc).toString("utf8"));
    if (unsupported) warnings.push(`${doc}: its code: isn't a list this reads; write one "- <path>" per line`);
    else if (paths.length) compare(doc, paths);
  }
  for (const file of diagrams) {
    let diagram;
    try {
      diagram = parseDiagram(read(file).toString("utf8"));
    } catch (error) {
      fault(`${file} can't be read as JSON: ${error.message}`, file);
      continue;
    }
    if (!diagram) continue;
    if (!RECORD.test(file)) compare(file, citedPaths(diagram));
    const png = pngOf(file);
    if (!tracked.has(png)) fault(`${file} has no ${posix.basename(png)} beside it; export it and stamp it`, file, png);
    else if (readStamp(read(png)) !== drawnHash(diagram)) fault(`${png} was not made from this version of ${posix.basename(file)}; export it again, then run docs-check.mjs --stamp ${file}`, file, png);
  }
  return { errors, warnings };
}

const gitOut = (top, args) => execFileSync("git", args, { cwd: top, maxBuffer: 256 * 1024 * 1024 });
const nulList = (buffer) => buffer.toString("utf8").split("\0").filter(Boolean);
const gitTry = (top, args) => {
  const result = spawnSync("git", args, { cwd: top, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
};

// The commit this branch left its base at, or "" when the base isn't known here (a shallow clone, no remote).
function baseCommit(top, base) {
  const refs = base ? [base] : ["origin/HEAD", "origin/main", "origin/trunk"];
  const ref = refs.find((name) => gitTry(top, ["rev-parse", "-q", "--verify", `${name}^{commit}`]));
  if (base && !ref) throw new Error(`unknown base '${base}'`);
  return ref ? gitTry(top, ["merge-base", ref, "HEAD"]) : "";
}

// Committed files that match, by content first so a large repo isn't read whole. git grep exits 1 on no match,
// and 0 or 1 past a file it couldn't read, which only its stderr tells.
function grepHead(top, pattern, pathspecs) {
  const { status, stdout, stderr, error } = spawnSync("git", ["grep", "-l", "-z", "-I", "-E", pattern, "HEAD", "--", ...pathspecs], { cwd: top, maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: "C" } });
  if (error || status > 1 || /^(error|fatal):/m.test(stderr.toString("utf8"))) throw new Error(`git grep failed: ${error?.message ?? stderr.toString("utf8").trim()}`);
  return nulList(stdout).map((name) => name.slice("HEAD:".length));
}

// A change to what judges every doc (this script, the module it imports, LFS rules in a .gitattributes) can
// break any doc, so the branch owns every fault, as with no base.
function changesChecker(top, changed) {
  const mine = (url) => relative(realpathSync(top), realpathSync(fileURLToPath(url))).split(sep).join("/");
  const inputs = [mine(import.meta.url), mine(new URL("./feature-map.mjs", import.meta.url))];
  return changed.some((file) => inputs.includes(file) || posix.basename(file) === ".gitattributes");
}

const diffFrom = (top, commit) => nulList(gitOut(top, ["diff", "--name-only", "--no-renames", "-z", commit, "HEAD"]));

function changesAfter(top, from, onBranch) {
  const diff = (commit) => diffFrom(top, commit);
  if (!from) return () => [];
  return (doc) => {
    // A merge that joins two edits to the doc isn't somebody re-reading it.
    const lastEdit = gitTry(top, ["rev-list", "-1", "--no-merges", `${from}..HEAD`, "--", doc]);
    if (!lastEdit) return onBranch;
    const since = new Set(diff(lastEdit));
    return onBranch.filter((file) => since.has(file));
  };
}

function check(top, base) {
  if (!gitTry(top, ["rev-parse", "-q", "--verify", "HEAD"])) return { status: 0, message: "" };
  const docs = grepHead(top, "^code:", DOC_PATHS);
  const diagrams = grepHead(top, '"diagram_type"', DIAGRAM_PATHS);
  const from = baseCommit(top, base);
  const diffed = from ? diffFrom(top, from) : null;
  const changed = diffed && !changesChecker(top, diffed) ? diffed : null;
  const { errors, warnings } = checkDocs({
    files: nulList(gitOut(top, ["ls-tree", "-r", "-z", "--name-only", "HEAD"])),
    docs,
    diagrams,
    // --filters gives the picture itself where PNGs are in Git LFS, not its pointer.
    read: (path) => gitOut(top, ["cat-file", "--filters", `HEAD:${path}`]),
    changedAfter: changesAfter(top, from, diffed ?? []),
    changed,
  });
  const lines = [
    ...errors.map((text) => `docs-check: ERROR ${text}`),
    ...warnings.map((text) => `docs-check: warning: ${text}`),
    ...(warnings.length ? ["docs-check: re-read each one: update it, or say in the PR why it is still right"] : []),
    ...(from || !(docs.length + diagrams.length) ? [] : ["docs-check: no base branch to compare with; only paths and pictures were checked"]),
  ];
  return { status: errors.length ? 1 : 0, message: lines.join("\n") };
}

export function main(argv, cwd = process.cwd()) {
  const [flag, ...values] = argv;
  if (flag === "--stamp" && values.length) {
    for (const path of values) stamp(resolve(cwd, path));
    return { status: 0, message: "" };
  }
  if (flag && !(flag === "--base" && values.length === 1)) throw new Error(`unknown arguments '${argv.join(" ")}' (use --base <ref> or --stamp <json>...)`);
  if (typeof featureMap?.declaredCode !== "function") throw new Error(MISSING_FEATURE_MAP);
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  return check(top, values[0] ?? "");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { status, message } = main(process.argv.slice(2));
    if (message) console.error(message);
    process.exitCode = status;
  } catch (error) {
    console.error(`docs-check: ${error.message}`);
    process.exitCode = 2;
  }
}
