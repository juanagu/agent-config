import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { sha256 } from "./json.mjs";
import { sameSpelling, toPosix } from "./paths.mjs";

function lstat(path) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

// A symlink, or a directory junction on Windows, which unlink refuses.
export function removeLink(path) {
  try {
    unlinkSync(path);
  } catch {
    rmdirSync(path);
  }
}

// An `@` import of a CLAUDE.md in a clone named after this repo or its predecessor; a clone
// elsewhere is recognised by the line the installer wrote last time (`imports`).
const NAMED_IMPORT = /^@.*(?:agent-config|claude-code-config).*\/CLAUDE\.md$/;

// Links entries of a tool's user directory into the clone. A real file or directory in the
// way is moved to <toolDir>/backup-<timestamp>/ first; a link in the way holds no data and
// is removed. `copies` remembers the hash of each file written as a copy, so a later run can
// tell our copy (refresh it) from the user's edit (leave it); `imports` remembers the import
// line written into each CLAUDE.md, so a re-run replaces it wherever the clone lives; `links`
// remembers the target of each link made or found in place, so a sweep removes only its own.
export function createLinker(toolDir, copies = {}, imports = {}, links = {}, origins = {}) {
  const backupDir = join(toolDir, `backup-${timestamp()}`);
  let backedUp = false;
  const repointed = [];

  function backup(path) {
    mkdirSync(backupDir, { recursive: true });
    renameSync(path, join(backupDir, basename(path)));
    backedUp = true;
  }

  // A relative target is read from the link's own folder, as the file system reads it.
  function linksTo(path, target) {
    const stat = lstat(path);
    return Boolean(stat?.isSymbolicLink() && sameSpelling(resolve(dirname(path), readlinkSync(path)), target));
  }

  // Our own unchanged copy, written where a file link could not be made at the time.
  function isOurCopy(path, stat) {
    const key = toPosix(path);
    return Boolean(stat?.isFile() && key in copies && sha256(readFileSync(path)) === copies[key]);
  }

  function link(path, target, type = "junction") {
    const key = toPosix(path);
    if (linksTo(path, target)) {
      links[key] = toPosix(target);
      return false;
    }
    const stat = lstat(path);
    // A link the record shows pointing elsewhere now is the user's own (a fork of the skill): it stays.
    if (stat?.isSymbolicLink() && key in links && !linksTo(path, links[key])) {
      repointed.push(path);
      return false;
    }
    if (stat?.isSymbolicLink() || isOurCopy(path, stat)) removeLink(path);
    else if (stat) backup(path);
    mkdirSync(dirname(path), { recursive: true });
    // "junction" makes a directory junction on Windows, which needs no admin rights,
    // and is ignored on every other platform.
    symlinkSync(target, path, type);
    links[key] = toPosix(target);
    delete copies[key];
    delete origins[key];
    return true;
  }

  // Whether this platform lets us make a file symlink (Windows needs a privilege for it),
  // found out once with a probe link next to the real ones.
  let fileLinks = null;
  function canLinkFiles() {
    if (fileLinks !== null) return fileLinks;
    const probe = join(toolDir, `.agent-config-probe-${process.pid}`);
    try {
      symlinkSync(toolDir, probe, "file");
      unlinkSync(probe);
      fileLinks = true;
    } catch {
      fileLinks = false;
    }
    return fileLinks;
  }

  // A file symlink where the platform allows one, else a copy kept current by `copy`.
  // Returns "linked", "copied" or false when nothing changed.
  function linkFile(path, target) {
    if (!canLinkFiles()) return copy(path, target, { onForeign: "backup" }) ? "copied" : false;
    return link(path, target, "file") ? "linked" : false;
  }

  // The user's CLAUDE.md keeps everything but the import line, which is replaced in place or
  // added at the top.
  function writeImport(path, repoDir) {
    const line = `@${toPosix(repoDir)}/CLAUDE.md`;
    const key = toPosix(path);
    const previous = imports[key];
    const isOurs = (entry) => entry.trim() === line || entry.trim() === previous || NAMED_IMPORT.test(entry.trim());
    const current = existsSync(path) ? readFileSync(path, "utf8") : "";
    const kept = current.split(/\r?\n/).filter((entry) => !isOurs(entry));
    const next = [line, ...kept].join("\n").replace(/\n*$/, "\n");
    imports[key] = line;
    if (current === next) return false;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, next);
    return true;
  }

  // A file the tool reads but cannot import. Written when missing; refreshed while its content
  // is still what we last wrote; left alone once the user edited it ("keep") or, for a file that
  // is ours by name, moved to the backup first ("backup"). Returns "wrote", "updated", "kept" or false.
  function copy(path, source, { onForeign = "keep" } = {}) {
    const content = readFileSync(source);
    const hash = sha256(content);
    const key = toPosix(path);
    const stat = lstat(path);
    delete links[key];
    if (stat?.isSymbolicLink()) removeLink(path);
    else if (stat) {
      const currentHash = sha256(readFileSync(path));
      if (currentHash === hash) {
        copies[key] = hash;
        origins[key] = toPosix(source);
        return false;
      }
      if (copies[key] !== currentHash) {
        if (onForeign === "keep") return "kept";
        backup(path);
      }
    }
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(source, path);
    const outcome = stat && !stat.isSymbolicLink() ? "updated" : "wrote";
    copies[key] = hash;
    origins[key] = toPosix(source);
    return outcome;
  }

  // A copy we made of a file the clone no longer has. Only a file still holding what we wrote is
  // removed: an edit, a folder or a link the user put there is theirs. Returns "removed", "edited"
  // (a changed file, left and to be listed) or false. Only a copy made from `sourceDir` is this
  // clone's: the record is shared by every clone, and another's copies are not ours to remove.
  // A copy recorded before origins existed has no origin: it is ours when it sits in `folder`, this
  // tool's agents folder, and still holds what we wrote.
  function forgetCopy(path, sourceDir, folder) {
    const key = toPosix(path);
    if (!(key in copies)) return false;
    const madeHere = key in origins ? isUnder(origins[key], sourceDir) : Boolean(folder) && isUnder(key, folder);
    if (!madeHere) return false;
    const stat = lstat(path);
    const ours = isOurCopy(path, stat);
    delete copies[key];
    delete origins[key];
    if (ours) unlinkSync(path);
    if (ours) return "removed";
    return stat?.isFile() ? "edited" : false;
  }

  // A recorded link whose name the clone dropped, while the clone it points into still exists (a
  // moved clone left behind): it would keep serving the old copy. Only a link into `sourceDir`, this
  // clone's own folder (the record is shared by every clone), still pointing where the record
  // says, is removed; the rest is the user's. A dangling one is the broken-link sweep's.
  function sweepDroppedLinks(dir, names, sourceDir) {
    const removed = [];
    for (const key of Object.keys(links)) {
      const name = basename(key);
      if (!sameSpelling(dirname(key), dir) || names.includes(name)) continue;
      if (!isUnder(links[key], sourceDir) || !linksTo(key, links[key]) || !existsSync(key)) continue;
      removeLink(key);
      delete links[key];
      removed.push(name);
    }
    return removed;
  }

  // A dangling link is removed only when the record holds it with the target it still has, wherever
  // the clone that made it lived. Any other may be the user's (a drive not mounted right now): it
  // stays, and is listed so the user can remove it.
  function sweepBrokenLinks(dir) {
    const removed = [];
    const left = [];
    if (!existsSync(dir)) return { removed, left };
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (!lstat(full)?.isSymbolicLink() || existsSync(full)) continue;
      const key = recordKey(full);
      if (key !== undefined && linksTo(full, links[key])) {
        removeLink(full);
        delete links[key];
        removed.push(name);
      } else left.push(name);
    }
    pruneRecords(dir);
    return { removed, left };
  }

  // The record's key for `path`, under sameSpelling's idea of one spelling (case on Windows).
  function recordKey(path) {
    return Object.keys(links).find((key) => sameSpelling(key, path));
  }

  // A record whose path no longer holds a link is dropped. One the user pointed elsewhere is kept,
  // since its old target is what tells that link apart from ours.
  function pruneRecords(dir) {
    for (const key of Object.keys(links)) {
      if (sameSpelling(dirname(key), dir) && !lstat(key)?.isSymbolicLink()) delete links[key];
    }
  }

  return { link, linkFile, writeImport, copy, forgetCopy, sweepDroppedLinks, sweepBrokenLinks, backupDir: () => (backedUp ? backupDir : null), repointedLinks: () => repointed };
}

function isUnder(target, folder) {
  if (typeof target !== "string") return false;
  return [folder, realOrSelf(folder)].some((spelling) => target.startsWith(`${toPosix(spelling)}/`));
}

function realOrSelf(path) {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function timestamp() {
  return new Date().toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
}
