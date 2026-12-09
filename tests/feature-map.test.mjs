// templates/feature-map.mjs: the purpose line, the folders a feature lists, and --check against the
// last commit, in throwaway repos.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanGitEnv } from "./support/git-env.mjs";
import { collectFeatures, declaredCode, purposeOf, renderMap } from "../templates/feature-map.mjs";

const SCRIPT = join(dirname(dirname(fileURLToPath(import.meta.url))), "templates", "feature-map.mjs");

// A file list as git ls-files gives it; every readme says "<its folder> purpose".
function features(paths) {
  return collectFeatures(paths, (file) => `# x\n\n${dirname(file)} purpose\n`);
}
const relatedOf = (rows, dir) => rows.find((row) => row.dir === dir)?.related;

test("the purpose is the first line of a purpose section", () => {
  assert.equal(purposeOf("# Sites\n\nIntro line.\n\n## Purpose\n\nCreate and manage sites.\n\n## Data flow\n"), "Create and manage sites.");
  assert.equal(purposeOf("# Sitios\n\n## Propósito\n\n- Alta y baja de sitios.\n"), "Alta y baja de sitios.");
  assert.equal(purposeOf("# Sitios\n> Ver ADR 0003\n## Para qué\nGestiona sitios.\n"), "Gestiona sitios.");
});

test("code fences never give a heading or a purpose", () => {
  assert.equal(purposeOf("## Purpose\n\n```ts\nconst x = 1\n```\nReal purpose.\n"), "Real purpose.");
  assert.equal(purposeOf("```sh\n# Purpose\nnpm ci\n```\nSites.\n"), "Sites.");
  assert.equal(purposeOf("````md\n```\n## Purpose\nWrong.\n```\n````\nRight.\n"), "Right.", "a fence closes only with its own marker");
});

test("comments, rules, setext underlines and empty quotes are skipped", () => {
  assert.equal(purposeOf("<!--\nTODO: owner\n-->\n# Sites\nManages sites.\n"), "Manages sites.");
  assert.equal(purposeOf("Sites\n=====\n\n***\n>\n> Manages sites.\n"), "Sites");
  assert.equal(purposeOf("___\n>\nManages sites.\n"), "Manages sites.");
});

test("without a purpose section, the purpose is the first line of prose", () => {
  const readme = "---\nowner: team\n---\n# Billing\n\n<!-- note -->\n```\ncode\n```\n| a | b |\n\n> Invoices per session.\n";
  assert.equal(purposeOf(readme), "Invoices per session.");
  assert.equal(purposeOf("# Empty\n"), "");
  assert.equal(purposeOf("---\ntitle: x\n# Sites\nHandles sites.\n"), "title: x", "no closing ---, so no frontmatter");
});

test("a purpose keeps the table intact and stays short", () => {
  assert.equal(purposeOf("Reads a | b.\n"), "Reads a \\| b.");
  assert.equal(purposeOf("See [api](../api/feature_readme.md) and ![x](y.png) for routes.\n"), "See api and x for routes.");
  const long = purposeOf("word ".repeat(60));
  assert.ok(long.length <= 160 && long.endsWith("…"), long);
  assert.ok(purposeOf("x".repeat(300)).length <= 160);
});

test("a .NET feature lists its folders in the other layers and the tests", () => {
  const rows = features([
    "backend/Acme.Sites.slnx",
    "backend/src/Acme.Domain/Sites/Site.cs",
    "backend/src/Acme.Application/Sites/feature_readme.md",
    "backend/src/Acme.Application/Sites/Commands/CreateSiteHandler.cs",
    "backend/src/Acme.Infrastructure/Sites/SiteRepository.cs",
    "backend/tests/Acme.Application.Tests/Sites/CreateSiteHandlerTests.cs",
    "backend/src/Acme.Domain/Billing/Invoice.cs",
  ]);
  assert.deepEqual(rows.map((row) => row.dir), ["backend/src/Acme.Application/Sites"]);
  assert.deepEqual(relatedOf(rows, "backend/src/Acme.Application/Sites"), [
    "backend/src/Acme.Domain/Sites",
    "backend/src/Acme.Infrastructure/Sites",
    "backend/tests/Acme.Application.Tests/Sites",
  ]);
  assert.equal(rows[0].purpose, "backend/src/Acme.Application/Sites purpose");
});

test("each app in a monorepo keeps its own folders, and two features of one name are two rows", () => {
  const rows = features([
    "package.json",
    "apps/web/package.json",
    "apps/web/src/features/auth/feature_readme.md",
    "apps/web/tests/auth/sign-in.spec.ts",
    "apps/admin/package.json",
    "apps/admin/src/features/auth/feature_readme.md",
  ]);
  assert.deepEqual(relatedOf(rows, "apps/web/src/features/auth"), ["apps/web/tests/auth"]);
  assert.deepEqual(relatedOf(rows, "apps/admin/src/features/auth"), []);
});

test("names match across conventions, and a folder inside another feature is not this one's", () => {
  const rows = features([
    "pubspec.yaml",
    "lib/features/account_deletion/feature_readme.md",
    "test/AccountDeletion/a_test.dart",
    "test/AccountDeletion/account-deletion/b_test.dart",
    "lib/features/settings/feature_readme.md",
    "lib/features/settings/account-deletion/row.dart",
  ]);
  assert.deepEqual(relatedOf(rows, "lib/features/account_deletion"), ["test/AccountDeletion"]);
});

test("a readme lists its code in its frontmatter", () => {
  const readme = "---\nowner: team\ncode:\n  - src/controllers/SitesController.cs\n\n  # the service\n  - \"./src/services/\"\ntags:\n  - not-code\n---\n# Sites\nManages sites.\n";
  assert.deepEqual(declaredCode(readme).paths, ["src/controllers/SitesController.cs", "src/services"]);
  assert.equal(purposeOf(readme), "Manages sites.");
  assert.deepEqual(declaredCode("# Sites\ncode:\n  - src/a.cs\n").paths, [], "outside frontmatter it is prose");
  assert.deepEqual(declaredCode("---\ncode:\n  - src/a.cs\n").paths, [], "no closing ---, so no frontmatter");
  assert.equal(purposeOf("---\nOrders intro.\n\n---\nDetails.\n"), "Orders intro.", "a --- before prose is a rule, not frontmatter");
});

test("a code: list is a block list, quoted or not, with comments or not; any other form is unsupported", () => {
  assert.deepEqual(declaredCode("\uFEFF--- \ncode: # the files\n- src/a.cs\n...\nX\n"), { paths: ["src/a.cs"], unsupported: false }, "a BOM, a trailing space, flush items, ... closing");
  assert.equal(purposeOf("\uFEFF---\ncode:\n  - src/a.cs\n---\nManages sites.\n"), "Manages sites.");
  const items = "---\ncode:\n  - src/a.cs # ctrl\n  - \"src/#x.cs\"\n  - 'src/q.cs' # quoted\n  - src\\Controllers\\S.cs\n  - /src/b/\n  - ./src/c/../d.cs\n  - ../out.cs\n---\n";
  assert.deepEqual(declaredCode(items).paths, ["src/a.cs", "src/#x.cs", "src/q.cs", "src/Controllers/S.cs", "src/b", "src/d.cs", "../out.cs"]);
  for (const value of ["[src/a.cs, src/b.cs] # x", "[", "|", "src/a.cs"]) {
    assert.equal(declaredCode(`---\ncode: ${value}\n---\n`).unsupported, true, value);
  }
});

test("a feature spread across type folders lists the code its readme names, then the folders of its name", () => {
  const files = [
    "package.json",
    "docs/feature-readmes/sites/feature_readme.md",
    "src/controllers/SitesController.js",
    "src/services/sites/pricing.js",
    "src/services/sites/index.js",
    "tests/sites/a.test.js",
  ];
  const readme = "---\ncode:\n  - src/controllers/SitesController.js\n  - src/services/sites\n  - src/models/Site.js\n---\nCharging sites.\n";
  const [row] = collectFeatures(files, () => readme);
  assert.deepEqual(row.related, ["src/controllers/SitesController.js", "src/services/sites", "tests/sites"]);
  assert.deepEqual(row.missing, ["src/models/Site.js"]);
  assert.equal(row.purpose, "Charging sites.");

  const listsAFile = "---\ncode:\n  - src/controllers/SitesController.js\n  - src/services/sites/index.js\n---\nSites.\n";
  assert.deepEqual(collectFeatures(files, () => listsAFile)[0].related, ["src/controllers/SitesController.js", "src/services/sites", "tests/sites"], "the folder of its name stands for the file inside it");
});

test("in a monorepo a layered feature's readme sits in its project, which keeps its folders apart", () => {
  const files = [
    "apps/api/package.json",
    "apps/api/docs/feature-readmes/orders/feature_readme.md",
    "apps/api/src/orders/handler.js",
    "apps/web/package.json",
    "apps/web/docs/feature-readmes/orders/feature_readme.md",
    "apps/web/src/orders/page.js",
  ];
  const rows = collectFeatures(files, () => "Orders.\n");
  assert.deepEqual(relatedOf(rows, "apps/api/docs/feature-readmes/orders"), ["apps/api/src/orders"]);
  assert.deepEqual(relatedOf(rows, "apps/web/docs/feature-readmes/orders"), ["apps/web/src/orders"]);
});

test("the map links each readme from where the map lives", () => {
  const map = renderMap([{ dir: "src/features/sites", purpose: "Sites.", related: ["tests/sites"] }], "docs/feature-map.md");
  assert.match(map, /\| \[src\/features\/sites\]\(\.\.\/src\/features\/sites\/feature_readme\.md\) \| Sites\. \| `tests\/sites` \|/);
  assert.match(renderMap([{ dir: "a", purpose: "", related: [] }], "FEATURES.md"), /\| \[a\]\(a\/feature_readme\.md\) \| — \| — \|/);
  const odd = renderMap([{ dir: "app/(shop) x|y", purpose: "P.", related: ["t/x|y"] }], "docs/feature-map.md");
  assert.ok(odd.includes("| [app/(shop) x\\|y](<../app/(shop) x|y/feature_readme.md>) | P. | `t/x\\|y` |"), odd);
});

const IDENTITY = ["-c", "user.email=t@t", "-c", "user.name=t"];
const git = (dir, ...args) => execFileSync("git", [...IDENTITY, ...args], { cwd: dir, encoding: "utf8", env: cleanGitEnv() });
const run = (dir, ...args) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd: dir, encoding: "utf8", env: cleanGitEnv() });

function withRepo(fn) {
  const dir = mkdtempSync(join(tmpdir(), "feature-map-"));
  try {
    git(dir, "init", "-q", "-b", "main");
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function write(dir, path, text = "x") {
  mkdirSync(join(dir, dirname(path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

test("the script maps tracked readmes, and --check reads the last commit", () =>
  withRepo((dir) => {
    write(dir, "package.json", "{}");
    write(dir, ".gitignore", "node_modules\n");
    write(dir, "src/features/sites/feature_readme.md", "# Sites\n\nCreate and manage sites.\n");
    write(dir, "tests/sites/a.spec.ts");
    write(dir, "node_modules/sites/index.js");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    assert.equal(run(dir, "--check").status, 1, "a readme with no map is a stale map");

    write(dir, "src/features/billing/feature_readme.md", "# Billing\n\nInvoices.\n");
    assert.equal(run(dir).status, 0);
    const mapFile = join(dir, "docs/feature-map.md");
    assert.doesNotMatch(readFileSync(mapFile, "utf8"), /billing/, "an untracked readme is work in progress");
    git(dir, "add", "src/features/billing");
    assert.equal(run(dir).status, 0);
    const map = readFileSync(mapFile, "utf8");
    assert.match(map, /\[src\/features\/billing\]\(\.\.\/src\/features\/billing\/feature_readme\.md\) \| Invoices\./);
    assert.match(map, /\[src\/features\/sites\].*\| Create and manage sites\. \| `tests\/sites` \|/);
    assert.doesNotMatch(map, /node_modules/);
    assert.equal(run(dir, "--check").status, 1, "a fresh map left uncommitted is not what a push sends");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "map");
    assert.equal(run(dir, "--check").status, 0);

    // The readme is committed and the map regenerated, but only on disk.
    write(dir, "src/features/sites/feature_readme.md", "# Sites\n\nSites and their chargers.\n");
    git(dir, "commit", "-qam", "readme");
    assert.equal(run(dir).status, 0);
    const stale = run(dir, "--check");
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /docs\/feature-map\.md in the last commit is out of date; run node scripts\/feature-map\.mjs/);
  }));

test("code a readme lists must exist, in the working tree and in the last commit", () =>
  withRepo((dir) => {
    write(dir, "src/controllers/SitesController.js");
    write(dir, "docs/feature-readmes/sites/feature_readme.md", "---\ncode:\n  - src/controllers/SitesController.js\n  - src/models/Site.js\n---\nSites.\n");
    git(dir, "add", "-A");
    const missing = run(dir);
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /docs\/feature-readmes\/sites\/feature_readme\.md lists code that isn't tracked, or was deleted: src\/models\/Site\.js; fix its code: list/);
    assert.equal(existsSync(join(dir, "docs/feature-map.md")), false, "a broken list writes no map");
    write(dir, "docs/feature-readmes/sites/feature_readme.md", "---\ncode: [src/controllers/SitesController.js]\n---\nSites.\n");
    git(dir, "add", "-A");
    const flow = run(dir);
    assert.equal(flow.status, 1);
    assert.match(flow.stderr, /feature_readme\.md: write code: as a list, one "- <path>" per line/);
    write(dir, "docs/feature-readmes/sites/feature_readme.md", "---\ncode:\n  - src/controllers/SitesController.js\n  - src/models/Site.js\n---\nSites.\n");

    write(dir, "src/models/Site.js");
    git(dir, "add", "-A");
    assert.equal(run(dir).status, 0);
    assert.match(readFileSync(join(dir, "docs/feature-map.md"), "utf8"), /\| Sites\. \| `src\/controllers\/SitesController\.js`, `src\/models\/Site\.js` \|/);
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "map");
    assert.equal(run(dir, "--check").status, 0);

    git(dir, "mv", "src/models/Site.js", "src/models/site.js");
    git(dir, "commit", "-qm", "rename");
    const renamed = run(dir, "--check");
    assert.equal(renamed.status, 1);
    assert.match(renamed.stderr, /lists code that the last commit doesn't have: src\/models\/Site\.js/);
  }));

test("from a subdirectory, --out is still relative to the top level", () =>
  withRepo((dir) => {
    write(dir, "src/features/sites/feature_readme.md", "Sites.\n");
    git(dir, "add", "-A");
    assert.equal(run(join(dir, "src"), "--out", "FEATURES.md").status, 0);
    assert.match(readFileSync(join(dir, "FEATURES.md"), "utf8"), /\(src\/features\/sites\/feature_readme\.md\)/);
  }));

test("with no feature readme there is no map: the script deletes one left behind, and --check fails on it", () =>
  withRepo((dir) => {
    write(dir, "README.md");
    assert.equal(run(dir, "--check").status, 0, "a repo with no commit yet");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    assert.equal(run(dir, "--check").status, 0);
    assert.equal(run(dir).status, 0);
    assert.equal(existsSync(join(dir, "docs/feature-map.md")), false);
    write(dir, "docs/feature-map.md", "# Feature map\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "left behind");
    const left = run(dir, "--check");
    assert.equal(left.status, 1);
    assert.match(left.stderr, /the last commit has docs\/feature-map\.md but no feature_readme\.md/);
    assert.equal(run(dir).status, 0);
    assert.equal(existsSync(join(dir, "docs/feature-map.md")), false);
  }));

test("a readme outside a sparse checkout stays in the map, and a deleted one drops out", () =>
  withRepo((dir) => {
    write(dir, "web/sites/feature_readme.md", "Sites.\n");
    write(dir, "api/billing/feature_readme.md", "Billing.\n");
    write(dir, "api/orders/feature_readme.md", "Orders.\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "base");
    // What a sparse checkout does to a file outside its cone: tracked, skip-worktree, not on disk.
    git(dir, "update-index", "--skip-worktree", "api/billing/feature_readme.md");
    rmSync(join(dir, "api/billing/feature_readme.md"));
    rmSync(join(dir, "api/orders/feature_readme.md"));
    assert.equal(run(dir).status, 0);
    const map = readFileSync(join(dir, "docs/feature-map.md"), "utf8");
    assert.match(map, /\[api\/billing\].*\| Billing\. \|/);
    assert.doesNotMatch(map, /orders/);
  }));

test("an unknown argument fails with usage", () =>
  withRepo((dir) => {
    const result = run(dir, "--nope");
    assert.equal(result.status, 2);
    assert.match(result.stderr, /unknown argument '--nope'/);
  }));
