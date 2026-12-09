#!/usr/bin/env node
// Writes docs/feature-map.md from every feature_readme.md, so finding a feature starts from an index
// instead of a search (ADR 0008 in the agent-config repo). Copy to scripts/feature-map.mjs.
// Usage: node scripts/feature-map.mjs [--check] [--out <path from the repo's top level>]
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, sep } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_OUT = "docs/feature-map.md";
const README = "feature_readme.md";
// A file that marks a project's root: a feature's other folders are looked for only inside its project.
const PROJECT_MARKERS = new Set(["package.json", "pubspec.yaml", "pyproject.toml", "settings.gradle.kts", "settings.gradle", "Package.swift", "go.mod"]);
const SOLUTION = /\.slnx?$/;
// No \b: without the u flag an accented last letter (Para qué) has no word boundary after it.
const PURPOSE_HEADING = /^#{1,6}\s*(purpose|propósito|proposito|para qué|qué hace|overview|resumen)(?=[\s:.]|$)/i;
const FENCE = /^\s*(`{3,}|~{3,})/;
const MAX_PURPOSE = 160;

// Feature names match across naming conventions: account-deletion, account_deletion, AccountDeletion.
const nameKey = (path) => posix.basename(path).toLowerCase().replace(/[-_.\s]/g, "");

function ancestors(path) {
  const out = [];
  for (let dir = posix.dirname(path); dir !== "."; dir = posix.dirname(dir)) out.push(dir);
  return out;
}

const isInside = (path, dir) => dir === "" || path.startsWith(dir + "/");

function projectRoot(featureDir, markerDirs) {
  return ancestors(featureDir + "/x").find((dir) => markerDirs.has(dir)) ?? "";
}

function cleanLine(line) {
  // A link keeps only its text: its target is relative to the readme, not to the map.
  const text = line.replace(/^\s*(>\s*|[-*+]\s+)/, "").replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  const space = text.lastIndexOf(" ", MAX_PURPOSE - 1);
  const short = text.length <= MAX_PURPOSE ? text : text.slice(0, space > 0 ? space : MAX_PURPOSE - 1) + "…";
  return short.replace(/\|/g, "\\|");
}

// Headings, rules, setext underlines, tables and HTML comments are not prose.
const NOT_PROSE = /^\s*(#|<!--|\||(-{3,}|\*{3,}|_{3,}|=+)\s*$)/;
const isProse = (line) => line.trim() !== "" && !NOT_PROSE.test(line) && cleanLine(line) !== "";

// A readme split into its frontmatter and the rest. Frontmatter opens with --- and a `key:` line and closes
// with --- or ...; a --- followed by prose is a rule. An editor may save a BOM first or spaces after a fence.
function splitFrontmatter(markdown) {
  const lines = markdown.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  const opens = lines[0].trimEnd() === "---" && /^[\w-]+:/.test(lines.find((line, i) => i > 0 && line.trim() !== "") ?? "");
  const end = opens ? lines.findIndex((line, i) => i > 0 && /^(---|\.\.\.)\s*$/.test(line)) : -1;
  return end > 0 ? { frontmatter: lines.slice(1, end), body: lines.slice(end + 1) } : { frontmatter: [], body: lines };
}

// The lines outside frontmatter and code fences: a code line or a shell comment is never a heading or a purpose.
function textLines(markdown) {
  const lines = splitFrontmatter(markdown).body;
  let fence = null;
  let inComment = false;
  return lines.filter((line) => {
    const marker = line.match(FENCE)?.[1];
    // A fence closes only with a run of its own character at least as long as the one that opened it.
    if (marker && (!fence || (marker[0] === fence[0] && marker.length >= fence.length))) {
      fence = fence ? null : marker;
      return false;
    }
    if (fence) return false;
    if (inComment || /^\s*<!--/.test(line)) {
      inComment = !line.includes("-->");
      return false;
    }
    return true;
  });
}

// The first line of the readme's purpose section, or else its first line of prose.
export function purposeOf(markdown) {
  const lines = textLines(markdown);
  const heading = lines.findIndex((line) => PURPOSE_HEADING.test(line));
  if (heading >= 0) {
    const rest = lines.slice(heading + 1);
    const next = rest.findIndex((line) => /^#/.test(line));
    const line = (next < 0 ? rest : rest.slice(0, next)).find(isProse);
    if (line) return cleanLine(line);
  }
  const line = lines.find(isProse);
  return line ? cleanLine(line) : "";
}

// One listed path as the repo's files name it: no quotes or trailing comment, forward slashes, no leading
// ./ or /, no trailing /. A path that climbs out of the repo stays as written, so it is reported missing.
function cleanPath(item) {
  const quoted = item.trim().match(/^(["'])(.*?)\1\s*(#.*)?$/);
  const raw = quoted ? quoted[2] : item.replace(/\s+#.*$/, "");
  const path = posix.normalize(raw.trim().replace(/\\/g, "/").replace(/^\/+/, "")).replace(/\/+$/, "");
  return path === "." ? "" : path;
}

// The code a readme lists in its frontmatter, as paths from the repo's top level. A feature spread
// across type folders (controllers/, services/) has no folder of its own, so its readme says where it is:
//   ---
//   code:
//     - src/controllers/SitesController.cs
//   ---
// Only that block form, items indented or flush with the key, each quoted or not, with a comment or not.
// Any other value after `code:` (a [flow, list], a scalar, a | block) is reported as `unsupported`,
// so a list the script can't read fails instead of mapping a feature to no code.
export function declaredCode(markdown) {
  const paths = [];
  let inList = false;
  let unsupported = false;
  for (const line of splitFrontmatter(markdown).frontmatter) {
    const key = line.match(/^code:\s*(.*?)\s*$/);
    if (key) {
      inList = /^(#.*)?$/.test(key[1]);
      unsupported ||= !inList;
    } else if (inList && /^\s*-\s+\S/.test(line)) paths.push(line.replace(/^\s*-\s+/, ""));
    else if (!/^\s*(#.*)?$/.test(line)) inList = false;
  }
  return { paths: [...new Set(paths.map(cleanPath).filter(Boolean))], unsupported };
}

// files: repo-relative POSIX paths; read(path) returns a file's text. Returns the rows, sorted by path;
// each row's `missing` holds the paths its readme lists that aren't among the files, and `unsupported`
// says its code: isn't a list the script reads.
export function collectFeatures(files, read) {
  const featureDirs = files.filter((file) => posix.basename(file) === README && file.includes("/")).map(posix.dirname).sort();
  const featureSet = new Set(featureDirs);
  const markerDirs = new Set(files.filter((file) => PROJECT_MARKERS.has(posix.basename(file)) || SOLUTION.test(file)).map((file) => posix.dirname(file)));
  const allDirs = new Set(files.flatMap(ancestors));
  const tracked = new Set(files);
  const dirsByName = new Map();
  for (const dir of [...allDirs].sort()) {
    const key = nameKey(dir);
    dirsByName.set(key, [...(dirsByName.get(key) ?? []), dir]);
  }
  return featureDirs.map((featureDir) => {
    const text = read(`${featureDir}/${README}`) ?? "";
    const { paths: declared, unsupported } = declaredCode(text);
    const exists = (path) => tracked.has(path) || allDirs.has(path);
    const related = declared.filter(exists);
    const root = projectRoot(featureDir, markerDirs);
    for (const dir of dirsByName.get(nameKey(featureDir)) ?? []) {
      if (dir === featureDir || !isInside(dir, root)) continue;
      // Another feature, a folder inside one, or one under a path already listed, is not this feature's.
      if (featureSet.has(dir) || ancestors(dir + "/x").some((up) => featureSet.has(up))) continue;
      if (related.some((listed) => dir === listed || isInside(dir, listed))) continue;
      // A folder of the feature's name stands for the listed paths inside it.
      const first = related.findIndex((listed) => isInside(listed, dir));
      if (first < 0) related.push(dir);
      else related.splice(first, related.length, dir, ...related.slice(first).filter((listed) => !isInside(listed, dir)));
    }
    return { dir: featureDir, purpose: purposeOf(text), related, missing: declared.filter((path) => !exists(path)), unsupported };
  });
}

const cell = (text) => text.replace(/\|/g, "\\|");
// A target with spaces or parentheses (a Next.js route group) goes in <>, which Markdown allows.
const target = (path) => (/[\s()<>]/.test(path) ? `<${path}>` : path);

export function renderMap(features, outPath) {
  const fromMap = (path) => posix.relative(posix.dirname(outPath), path) || ".";
  const rows = features.map(({ dir, purpose, related }) => {
    const also = related.map((path) => `\`${cell(path)}\``).join(", ");
    const label = cell(dir).replace(/[[\]]/g, "\\$&");
    return `| [${label}](${target(fromMap(`${dir}/${README}`))}) | ${purpose || "—"} | ${also || "—"} |`;
  });
  return [
    "# Feature map",
    "",
    "<!-- Generated by `node scripts/feature-map.mjs` from every feature_readme.md. Don't edit it: change the readme and run the script again. -->",
    "",
    "Where each feature's code lives. Its `feature_readme.md` says what it exposes and how its data flows; **Also in** lists the code its readme names under `code:` and the folders elsewhere in the same project that carry its name (other layers, tests).",
    "",
    "| Feature | Purpose | Also in |",
    "| --- | --- | --- |",
    ...rows,
    "",
  ].join("\n");
}

const gitOut = (top, args, input) => execFileSync("git", args, { cwd: top, input, maxBuffer: 256 * 1024 * 1024 });

const nulList = (buffer) => buffer.toString("utf8").split("\0").filter(Boolean);

// Blob contents by spec (HEAD:<path>, or :<path> for the index), in one git call.
function readBlobs(top, specs) {
  const out = gitOut(top, ["cat-file", "--batch"], specs.map((spec) => `${spec}\n`).join(""));
  const contents = new Map();
  let at = 0;
  for (const spec of specs) {
    const eol = out.indexOf(10, at);
    const header = out.toString("utf8", at, eol);
    at = eol + 1;
    if (header.endsWith(" missing")) continue;
    const size = Number(header.split(" ")[2]);
    contents.set(spec, out.toString("utf8", at, at + size));
    at += size + 1;
  }
  return contents;
}

// What generating reads: the tracked files as the working tree has them. A file outside a sparse
// checkout is still tracked, so it is read from the index; only a deleted one drops out.
function workingTree(top) {
  const deleted = new Set(nulList(gitOut(top, ["ls-files", "-z", "--deleted"])));
  const onDisk = (file) => existsSync(join(top, file));
  const files = nulList(gitOut(top, ["ls-files", "-z", "--cached"])).filter((file) => !deleted.has(file));
  const outsideCheckout = files.filter((file) => posix.basename(file) === README && !onDisk(file));
  const indexed = outsideCheckout.length ? readBlobs(top, outsideCheckout.map((file) => `:${file}`)) : new Map();
  const read = (file) => (onDisk(file) ? readFileSync(join(top, file), "utf8") : (indexed.get(`:${file}`) ?? null));
  return { files, read };
}

// What --check reads: the last commit, the one a push sends (the pre-push hook refuses any other).
function lastCommit(top, outPath) {
  let listing;
  try {
    listing = gitOut(top, ["ls-tree", "-r", "-z", "--name-only", "HEAD"]);
  } catch {
    return { files: [], read: () => null };
  }
  const files = nulList(listing);
  const wanted = [...files.filter((file) => posix.basename(file) === README), outPath];
  const contents = readBlobs(top, wanted.map((file) => `HEAD:${file}`));
  return { files, read: (file) => contents.get(`HEAD:${file}`) ?? null };
}

function parseArgs(argv) {
  const args = { check: false, out: DEFAULT_OUT };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--check") args.check = true;
    else if (argv[i] === "--out" && argv[i + 1]) args.out = argv[++i];
    else throw new Error(`unknown argument '${argv[i]}' (use --check, --out <path>)`);
  }
  return args;
}

export function main(argv, cwd = process.cwd()) {
  const { check, out } = parseArgs(argv);
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], { cwd, encoding: "utf8" }).trim();
  // --out is relative to the repo's top level, wherever the script runs from.
  const outPath = (isAbsolute(out) ? relative(top, out) : out).split(sep).join("/");
  const outFile = join(top, outPath);
  const source = check ? lastCommit(top, outPath) : workingTree(top);
  const features = collectFeatures(source.files, source.read);
  const existing = source.read(outPath)?.replace(/\r\n/g, "\n") ?? null;
  const fix = "run node scripts/feature-map.mjs and commit the result";
  if (features.length === 0) {
    if (existing === null) return { status: 0, message: `feature-map: no ${README} found; nothing to map` };
    if (check) return { status: 1, message: `feature-map: the last commit has ${outPath} but no ${README}; ${fix}` };
    rmSync(outFile);
    return { status: 0, message: `feature-map: no ${README} is left; deleted ${outPath}` };
  }
  const where = check ? "that the last commit doesn't have" : "that isn't tracked, or was deleted";
  const problems = features.flatMap((f) => [
    ...(f.unsupported ? [`feature-map: ${f.dir}/${README}: write code: as a list, one "- <path>" per line`] : []),
    ...(f.missing.length ? [`feature-map: ${f.dir}/${README} lists code ${where}: ${f.missing.join(", ")}; fix its code: list`] : []),
  ]);
  if (problems.length) return { status: 1, message: problems.join("\n") };
  const map = renderMap(features, outPath);
  if (check) {
    if (existing === map) return { status: 0, message: "" };
    return { status: 1, message: `feature-map: ${outPath} in the last commit is out of date; ${fix}` };
  }
  if (existing !== map) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, map);
  }
  return { status: 0, message: `feature-map: ${features.length} features in ${outPath}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { status, message } = main(process.argv.slice(2));
    if (message) (status ? console.error : console.log)(message);
    process.exit(status);
  } catch (error) {
    console.error(`feature-map: ${error.message}`);
    process.exit(2);
  }
}
