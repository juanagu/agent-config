// Run with: node --test .agents/hooks/git-guard/databases.test.mjs
// Drives the hook with made-up D1 database names under protectedDatabases: the payload on stdin, exit 0 to
// allow and exit 2 to block in Claude Code's dialect, Cursor's and the MCP payloads in their own.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { databaseReason, loadDatabaseRules } from "./databases.mjs";

const HOOK = path.join(import.meta.dirname, "git-guard.mjs");
const ID = "11111111-2222-3333-4444-555555555555";
const ENTRY = {
  provider: "cloudflare-d1",
  names: ["acme-prod", ID],
  binding: "DB",
  environments: ["production", "default"],
  scripts: ["db:prod", { name: "migrate", args: ["--env", "production"] }],
};

let home;
let cwd;

function writeConfig(config) {
  writeFileSync(path.join(home, ".config", "agent-config", "git-guard.json"), JSON.stringify(config));
}

function hook(payload, tool = "claude") {
  return spawnSync(process.execPath, [HOOK, "--tool", tool], {
    input: JSON.stringify(payload),
    encoding: "utf8",
    env: { ...process.env, GIT_GUARD_HOME: home, GIT_GUARD_CONFIG: "" },
  });
}

const shell = (command) => hook({ tool_name: "Bash", cwd, tool_input: { command } });

function blocked(command) {
  const r = shell(command);
  assert.equal(r.status, 2, `expected block for "${command}", got ${r.status}\n${r.stderr}`);
  assert.match(r.stderr, /^git-guard: /);
  return r.stderr;
}

function allowed(command) {
  const r = shell(command);
  assert.equal(r.status, 0, `expected allow for "${command}", got ${r.status}\n${r.stderr}`);
}

before(() => {
  home = mkdtempSync(path.join(tmpdir(), "db-guard-"));
  cwd = path.join(home, "project");
  mkdirSync(cwd);
  mkdirSync(path.join(home, ".config", "agent-config"), { recursive: true });
  writeConfig({ protectedDatabases: [ENTRY] });
});

after(() => rmSync(home, { recursive: true, force: true }));

describe("wrangler d1 on a protected database's remote", () => {
  it("blocks --remote by name and by id, saying how to run it", () => {
    const reason = blocked('wrangler d1 execute acme-prod --remote --command "select 1"');
    assert.match(reason, /targets acme-prod, a protected database/);
    assert.match(reason, /ask the user to run it themselves/);
    blocked(`wrangler d1 execute ${ID} --remote --file q.sql`);
  });
  it("blocks the --remote=true form and any case", () => {
    blocked("wrangler d1 execute acme-prod --remote=true --command x");
    blocked("wrangler d1 execute ACME-PROD --remote --command x");
  });
  it("blocks a quoted name", () => blocked('wrangler d1 execute "acme-prod" --remote --command x'));
  it("blocks the subcommands that are always remote", () => {
    blocked("wrangler d1 info acme-prod");
    blocked("wrangler d1 delete acme-prod -y");
    blocked("wrangler d1 time-travel restore acme-prod --timestamp 1");
    blocked("wrangler d1 time-travel info acme-prod");
    blocked("wrangler d1 insights acme-prod");
  });
  it("blocks remote migrations and exports", () => {
    blocked("wrangler d1 migrations apply acme-prod --remote");
    blocked("wrangler d1 export acme-prod --remote --output out.sql");
  });
  it("blocks the binding under a protected env, and with no env when default is listed", () => {
    blocked("wrangler d1 execute DB --remote --env production --command x");
    blocked("wrangler d1 execute DB --remote -e=production --command x");
    blocked("wrangler d1 execute DB --remote --command x");
  });
  it("reads a database or env the shell expands at run time as protected", () => {
    assert.match(blocked("wrangler d1 execute $DBNAME --remote --command x"), /expands at run time/);
    blocked('wrangler d1 execute "$(cat db)" --remote --command x');
    blocked("wrangler d1 execute DB --remote --env $E --command x");
    blocked("wrangler d1 execute acme-prod $FLAGS --command x");
  });
  it("reads flags given before d1 too", () => {
    blocked("wrangler --remote d1 execute acme-prod --command x");
    blocked("wrangler $FLAGS d1 execute acme-prod --command x");
  });
  it("reads the environment after a runner's own --, and CLOUDFLARE_ENV", () => {
    blocked("npm exec wrangler -- d1 execute DB --remote --env production --command x");
    blocked("npx wrangler -- d1 execute DB --remote --env production --command x");
    blocked("pnpm exec wrangler -- d1 execute DB --remote -e production --command x");
    allowed("npm exec wrangler -- d1 execute DB --remote --env staging --command x");
    blocked("CLOUDFLARE_ENV=production wrangler d1 execute DB --remote --command x");
    blocked("env CLOUDFLARE_ENV=production npx wrangler d1 execute DB --remote --command x");
    blocked('CLOUDFLARE_ENV="$E" wrangler d1 execute DB --remote --command x');
    allowed("CLOUDFLARE_ENV=staging wrangler d1 execute DB --remote --command x");
    allowed("CLOUDFLARE_ENV=production wrangler d1 execute DB --remote --env staging --command x");
  });
  it("reads an expanded word in the database slot as a possible --remote", () => {
    blocked("F=--remote; wrangler d1 execute $F acme-prod --command x");
    blocked("wrangler d1 execute $F DB --env production --command x");
    blocked("wrangler d1 migrations $F acme-prod");
    blocked("wrangler d1 migrations list $F acme-prod");
    blocked("wrangler d1 time-travel info $F acme-prod");
    blocked("wrangler d1 migrations $F $DB");
    allowed("wrangler d1 migrations apply $DB --local");
    allowed("wrangler d1 execute $F other-db --command x");
    allowed("wrangler d1 execute $F DB --env staging --command x");
    allowed("wrangler d1 execute $DB --local --command x");
  });
  it("falls back to the hook's own CLOUDFLARE_ENV before default", () => {
    const withEnv = (value, command) => spawnSync(process.execPath, [HOOK, "--tool", "claude"], {
      input: JSON.stringify({ tool_name: "Bash", cwd, tool_input: { command } }),
      encoding: "utf8",
      env: { ...process.env, GIT_GUARD_HOME: home, GIT_GUARD_CONFIG: "", CLOUDFLARE_ENV: value },
    }).status;
    writeConfig({ protectedDatabases: [{ ...ENTRY, environments: ["production"] }] });
    try {
      assert.equal(withEnv("production", "wrangler d1 execute DB --remote --command x"), 2);
      assert.equal(withEnv("staging", "wrangler d1 execute DB --remote --command x"), 0);
      assert.equal(withEnv("production", "wrangler d1 execute DB --remote --env staging --command x"), 0);
      assert.equal(withEnv("production", "CLOUDFLARE_ENV=staging wrangler d1 execute DB --remote --command x"), 0);
      assert.equal(withEnv("", "wrangler d1 execute DB --remote --command x"), 0);
    } finally {
      writeConfig({ protectedDatabases: [ENTRY] });
    }
  });
  it("reads the environment as unknown or default-or-inherited when the line may change CLOUDFLARE_ENV", () => {
    const rulesFor = (environments) => loadDatabaseRules({ protectedDatabases: [{ ...ENTRY, environments }] });
    const run = (command, rules, env, shellName = "bash") => databaseReason(command, rules, shellName, env);
    const staging = { CLOUDFLARE_ENV: "staging" };
    const onlyProduction = rulesFor(["production"]);
    const onlyDefault = rulesFor(["default"]);
    const d1 = "wrangler d1 execute DB --remote --command x";
    assert.ok(run(`export CLOUDFLARE_ENV=production; ${d1}`, onlyProduction, staging));
    assert.ok(run(`unset CLOUDFLARE_ENV; ${d1}`, onlyDefault, staging));
    assert.ok(run(`env -u CLOUDFLARE_ENV ${d1}`, onlyDefault, staging));
    assert.ok(run(`env -i ${d1}`, onlyDefault, staging));
    assert.ok(run(`$env:CLOUDFLARE_ENV = "production"; ${d1}`, onlyProduction, staging, "powershell"));
    assert.ok(run(d1, onlyDefault, staging));
    assert.equal(run(d1, onlyProduction, staging), null);
    assert.equal(run(`CLOUDFLARE_ENV=staging ${d1}`, onlyProduction, { CLOUDFLARE_ENV: "production" }), null);
    assert.equal(run(`env -i ${d1}`, onlyProduction, staging), null);
  });
  it("takes an injected environment in place of process.env", () => {
    const rules = loadDatabaseRules({ protectedDatabases: [{ ...ENTRY, environments: ["production"] }] });
    assert.ok(databaseReason("wrangler d1 execute DB --remote", rules, "bash", { CLOUDFLARE_ENV: "production" }));
    assert.equal(databaseReason("wrangler d1 execute DB --remote", rules, "bash", {}), null);
  });
  it("keeps --local=false local, as wrangler 4.176.0 runs a remote only for --remote or --preview", () => {
    allowed("wrangler d1 execute acme-prod --local=false --command x");
    allowed("wrangler d1 export acme-prod --local=false --output o.sql");
    allowed("wrangler d1 migrations apply acme-prod --local=false");
    blocked("wrangler d1 execute acme-prod --local=false --remote --command x");
  });
  it("reads a leading -- as the runner's only when a runner reached wrangler", () => {
    blocked("wrangler -- d1 execute DB --remote --env staging --command x");
    allowed("npx wrangler -- d1 execute DB --remote --env staging --command x");
    allowed("pnpm dlx wrangler -- d1 execute DB --remote --env staging --command x");
  });
  it("is not fooled by --preview with a false value, or on a subcommand without a preview", () => {
    blocked("wrangler d1 execute acme-prod --remote --preview false --command x");
    blocked("wrangler d1 execute acme-prod --remote --preview=false --command x");
    blocked("wrangler d1 execute acme-prod --remote --preview=$P --command x");
    blocked("wrangler d1 delete acme-prod -y --preview");
    blocked("wrangler d1 info acme-prod --preview");
    blocked("wrangler d1 export acme-prod --remote --preview");
  });
  it("finds wrangler.cmd, wrangler.ps1 and wrangler.exe", () => {
    blocked("wrangler.cmd d1 info acme-prod");
    blocked("node_modules\\.bin\\wrangler.ps1 d1 info acme-prod");
    blocked("wrangler.exe d1 info acme-prod");
  });
  it("is found behind runners, wrappers, substitutions and shell strings", () => {
    blocked("npx wrangler d1 execute acme-prod --remote --command x");
    blocked("npx wrangler@latest d1 execute acme-prod --remote --command x");
    blocked("pnpm dlx wrangler d1 info acme-prod");
    blocked("bunx wrangler d1 info acme-prod");
    blocked("npm exec wrangler -- d1 info acme-prod");
    blocked("sudo timeout 5 /usr/local/bin/wrangler d1 info acme-prod");
    blocked("echo $(wrangler d1 info acme-prod)");
    blocked("cd app && wrangler --env production d1 execute DB --remote --command x");
    blocked("bash -c 'wrangler d1 info acme-prod'");
    blocked("wrangler d1 execute acme-prod \\\n  --remote --command x");
  });
});

describe("wrangler d1 that stays allowed", () => {
  it("runs against the local database, the default for execute, export and migrations", () => {
    allowed("wrangler d1 execute acme-prod --local --command x");
    allowed("wrangler d1 execute acme-prod --command x");
    allowed("wrangler d1 migrations apply acme-prod");
    allowed("wrangler d1 export acme-prod --output out.sql");
    allowed("wrangler d1 execute acme-prod --remote=false --command x");
  });
  it("runs against the preview database", () => {
    allowed("wrangler d1 execute acme-prod --preview --remote --command x");
    allowed("wrangler d1 execute acme-prod --remote --preview=true --command x");
    allowed("wrangler d1 execute acme-prod --remote --preview true --command x");
    allowed("wrangler d1 migrations apply acme-prod --preview");
  });
  it("runs against other databases and the binding under another env", () => {
    allowed("wrangler d1 execute acme-dev --remote --command x");
    allowed("wrangler d1 info acme-prod-copy");
    allowed("wrangler d1 execute DB --remote --env staging --command x");
    allowed("wrangler d1 info acme-dev");
  });
  it("lists, creates and shows help", () => {
    allowed("wrangler d1 list");
    allowed("wrangler d1 create acme-new");
    allowed("wrangler d1 --help");
    allowed("wrangler d1 insights");
  });
  it("does not read a flag's value as the database or a flag", () => {
    allowed('wrangler d1 execute acme-dev --remote --command "select $x"');
    allowed("wrangler d1 execute acme-dev --remote --file acme-prod.sql");
  });
  it("is not affected by commands that never mention wrangler", () => allowed("ls -la && git status"));
});

describe("production-only package scripts", () => {
  it("blocks every manager's run of a listed script", () => {
    assert.match(blocked("npm run db:prod"), /production-only script/);
    blocked("pnpm run db:prod");
    blocked("yarn run db:prod");
    blocked("bun run db:prod");
    blocked("npm run-script db:prod");
    blocked('npm run "db:prod"');
    blocked("npm --prefix app run db:prod");
    blocked("npm run db:prod -- --verbose");
    blocked("yarn db:prod");
    blocked("pnpm db:prod");
    blocked("bash -c 'npm run db:prod'");
  });
  it("does not let a flag's value that is a lifecycle word hide the script", () => {
    blocked("pnpm --filter test run db:prod");
    blocked("pnpm -F start run db:prod");
    blocked("npm -w test run db:prod");
    blocked("npm --workspace test run db:prod");
    blocked("npm --prefix start run db:prod");
    blocked("yarn --cwd test run db:prod");
    blocked("bun --cwd test run db:prod");
    blocked("pnpm -w test run db:prod");
    allowed("pnpm --filter db:prod run build");
  });
  it("keeps every positional word a candidate for yarn, pnpm and bun with no run verb", () => {
    blocked("pnpm db:prod test");
    blocked("pnpm db:prod start");
    blocked("yarn db:prod start");
    blocked("bun db:prod test");
    blocked("yarn workspace test db:prod");
    blocked("yarn test db:prod");
    blocked("pnpm test db:prod");
    allowed("yarn workspace app build");
  });
  it("reads --env and -e alike, spaced, with = or attached, in the call and in the entry", () => {
    blocked("npm run migrate -- -e production");
    blocked("npm run migrate -- -eproduction");
    blocked("npm run migrate -- -e=production");
    blocked("npm run migrate -- -e $E");
    allowed("npm run migrate -- -e staging");
    allowed("npm run migrate -- -estaging");
    writeConfig({ protectedDatabases: [{ ...ENTRY, scripts: [{ name: "migrate", args: ["-e", "production"] }] }] });
    blocked("npm run migrate -- --env=production");
    blocked("npm run migrate -- -eproduction");
    allowed("npm run migrate -- --env staging");
    writeConfig({ protectedDatabases: [ENTRY] });
  });
  it("blocks a script with args only when it carries them", () => {
    blocked("npm run migrate -- --env production");
    blocked("pnpm run migrate --env=production");
    blocked("npm run migrate -- --env $E");
    allowed("npm run migrate");
    allowed("npm run migrate -- --env staging");
  });
  it("allows other scripts, and a listed name that is only an argument", () => {
    allowed("npm run db:local");
    allowed("npm run build -- db:prod");
    allowed("npm install db:prod");
    allowed("yarn add left-pad");
  });
  it("reads npm's lifecycle words as the script itself, not as a run verb", () => {
    writeConfig({ protectedDatabases: [{ ...ENTRY, scripts: ["start", "test"] }] });
    blocked("npm start");
    blocked("npm run start");
    blocked("npm test");
    blocked("yarn test");
    writeConfig({ protectedDatabases: [{ ...ENTRY, scripts: ["db:prod", "start"] }] });
    allowed("npm test db:prod");
    allowed("bun test db:prod");
    blocked("bun run db:prod");
    writeConfig({ protectedDatabases: [{ ...ENTRY, scripts: ["test"] }] });
    allowed("bun test");
    blocked("bun run test");
    writeConfig({ protectedDatabases: [ENTRY] });
  });
});

describe("the config", () => {
  const rejects = (entry) => {
    writeConfig({ protectedDatabases: [entry] });
    allowed("wrangler d1 execute acme-prod --remote --command x");
  };
  it("skips entries with no provider, no names or a wrong shape", () => {
    rejects({ names: ["acme-prod"] });
    rejects({ provider: "cloudflare-d1", names: [] });
    rejects({ provider: "cloudflare-d1", names: "acme-prod" });
    rejects({ provider: "other", names: ["acme-prod"] });
    writeConfig({ protectedDatabases: "acme-prod" });
    allowed("wrangler d1 execute acme-prod --remote --command x");
  });
  it("changes nothing with no protectedDatabases key", () => {
    writeConfig({});
    allowed("wrangler d1 execute acme-prod --remote --command x");
  });
  it("guards a name-only entry and ignores bad optional parts", () => {
    writeConfig({ protectedDatabases: [{ provider: "cloudflare-d1", names: ["acme-prod"], binding: 3, scripts: [7, { args: [] }] }] });
    blocked("wrangler d1 info acme-prod");
    allowed("wrangler d1 execute DB --remote --command x");
  });
  after(() => writeConfig({ protectedDatabases: [ENTRY] }));
});

describe("Cloudflare MCP tools", () => {
  const mcp = (name, input) => hook({ tool_name: name, cwd, tool_input: input });
  const API = "mcp__cloudflare__execute";
  const D1 = "mcp__claude_ai_Cloudflare_Developer_Platform__d1_database_query";

  before(() => writeConfig({ protectedDatabases: [ENTRY] }));

  it("blocks the id in d1_database_query and the name or id nested in the API tool's code", () => {
    const direct = mcp(D1, { database_id: ID, sql: "select 1" });
    assert.equal(direct.status, 2);
    assert.match(direct.stderr, /^git-guard: .*protected database/);
    const code = `async () => { const r = await cloudflare.request({ path: "/accounts/a/d1/database/${ID}/query" }); return r; }`;
    assert.equal(mcp(API, { code }).status, 2);
    assert.equal(mcp(API, { code: "const db = 'acme-prod'; await run(db)", extra: { nested: ["x"] } }).status, 2);
  });
  it("allows other databases, a longer name that only contains one, and tools that are not Cloudflare's", () => {
    assert.equal(mcp(D1, { database_id: "other-id" }).status, 0);
    assert.equal(mcp(API, { code: "list acme-prod-copy" }).status, 0);
    assert.equal(mcp("mcp__context7__query-docs", { query: "acme-prod" }).status, 0);
  });
  it("refuses a database id in any MCP tool's input, whatever the server is named", () => {
    assert.equal(mcp("mcp__cf__d1_database_query", { database_id: ID }).status, 2);
    assert.equal(mcp("mcp__other__run", { nested: { sql: `select '${ID}'` } }).status, 2);
    assert.equal(mcp("mcp__cf__d1_database_query", { database_id: "other-id" }).status, 0);
    assert.equal(mcp("mcp__cf__list", { query: "acme-prod" }).status, 0, "a name is read only in the pattern's tools");
  });
  it("allows everything when no database is configured", () => {
    writeConfig({});
    assert.equal(mcp(D1, { database_id: ID }).status, 0);
    writeConfig({ protectedDatabases: [ENTRY] });
  });
  it("reads the tool pattern from the config, and falls back to the default on a bad one", () => {
    writeConfig({ protectedDatabases: [ENTRY], protectedDatabaseMcpTools: "^mcp__edge__" });
    assert.equal(mcp("mcp__edge__run", { sql: ID }).status, 2);
    assert.equal(mcp(API, { code: "list acme-prod" }).status, 0);
    writeConfig({ protectedDatabases: [ENTRY], protectedDatabaseMcpTools: "(" });
    assert.equal(mcp(API, { code: ID }).status, 2);
    writeConfig({ protectedDatabases: [ENTRY] });
  });
  it("treats a beforeShellExecution payload that also carries tool_name as a shell call", () => {
    const r = hook({ hook_event_name: "beforeShellExecution", command: "wrangler d1 execute acme-prod --remote", tool_name: "Shell", cwd }, "cursor");
    assert.equal(JSON.parse(r.stdout).permission, "deny");
  });
  it("reads Cursor's beforeMCPExecution payload, whose input is a JSON string", () => {
    const call = { hook_event_name: "beforeMCPExecution", tool_name: "d1_database_query", mcp_server_name: "cloudflare", tool_input: JSON.stringify({ database_id: ID }) };
    const r = hook(call, "cursor");
    assert.equal(r.status, 0);
    assert.equal(JSON.parse(r.stdout).permission, "deny");
    assert.equal(hook({ ...call, tool_input: "{}" }, "cursor").stdout, "");
  });
  it("tests Cursor's <server>__<tool> name and the server's url or command against the pattern", () => {
    const call = { hook_event_name: "beforeMCPExecution", tool_name: "d1_database_query", mcp_server_name: "cf", tool_input: JSON.stringify({ database_id: ID }) };
    const named = { ...call, tool_input: JSON.stringify({ sql: "acme-prod" }) };
    assert.equal(hook(named, "cursor").stdout, "", "a server named cf misses the default pattern");
    assert.equal(JSON.parse(hook({ ...named, url: "https://mcp.cloudflare.com/mcp" }, "cursor").stdout).permission, "deny");
    assert.equal(JSON.parse(hook(call, "cursor").stdout).permission, "deny", "its id is refused whatever the server");
    assert.equal(JSON.parse(hook({ ...call, url: "https://mcp.cloudflare.com/mcp" }, "cursor").stdout).permission, "deny");
    assert.equal(JSON.parse(hook({ ...call, command: "npx @cloudflare/mcp-server" }, "cursor").stdout).permission, "deny");
    writeConfig({ protectedDatabases: [ENTRY], protectedDatabaseMcpTools: "^cf__" });
    assert.equal(JSON.parse(hook(call, "cursor").stdout).permission, "deny");
    writeConfig({ protectedDatabases: [ENTRY] });
  });
  it("sees a protected name right after a JSON escape", () => {
    assert.equal(mcp(API, { code: "const x = 1;\nacme-prod" }).status, 2);
    assert.equal(mcp(API, { code: "a\tacme-prod" }).status, 2);
    assert.equal(hook({ hook_event_name: "beforeMCPExecution", tool_name: "d1_database_query", mcp_server_name: "cloudflare", tool_input: JSON.stringify({ code: "x;\nacme-prod" }) }, "cursor").stdout.includes("deny"), true);
    assert.equal(mcp(API, { code: "x;\nacme-prod-copy" }).status, 0);
  });
  it("lets a shell call through the MCP path untouched", () => allowed("ls"));
});
