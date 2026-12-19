// The directories every walk of a repo leaves out, and a directory read that survives a
// permission error: one unreadable folder must not fail a whole section of the audit.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

// Vendored dependencies, build output, caches and deploy bundles, then test data: a fixture's Dockerfile or package.json is
// planted on purpose and is not something the repo runs. An evals folder is walked: it may hold a real runner.
export const SKIP_DIRS = new Set([
  "node_modules", "bower_components", "jspm_packages", "vendor", "Pods", "target", ".gradle", ".terraform", ".git", "bin", "obj", "dist", "build", "out", ".next", ".nuxt", ".output", ".svelte-kit",
  ".turbo", ".cache", ".yarn", ".vercel", ".netlify", ".aws-sam", ".serverless", "coverage",
  ".terragrunt-cache", ".venv", "venv", "__pycache__",
  "fixtures", "__fixtures__", "testdata",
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
