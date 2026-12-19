// The directories every walk of a repo leaves out, and a directory read that survives a
// permission error: one unreadable folder must not fail a whole section of the audit.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const SKIP_DIRS = new Set([
  "node_modules", ".git", "bin", "obj", "dist", "build", ".next", "coverage",
  ".terragrunt-cache", ".venv", "venv", "__pycache__",
]);

// A subdirectory with its own `.git` (a nested worktree, a submodule, another clone) is another
// repo's to audit.
export const isWalkable = (parent, entry) =>
  entry.isDirectory() && !SKIP_DIRS.has(entry.name) && !existsSync(join(parent, entry.name, ".git"));

export function readEntries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    console.error(`  ${dir} not read (${error.code ?? error.message}): anything in it is unchecked.`);
    return [];
  }
}
