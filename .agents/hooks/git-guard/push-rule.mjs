// What a `git push` may do to trunk: no plain push outside a poc, and no deletion or rewrite in any mode.
import { readPush } from "./push-args.mjs";
import { DEFAULT_TRUNKS } from "./repo.mjs";
import { holdsEscape } from "./shell-parse.mjs";

// Git takes any unambiguous start of a long option, so each flag is matched from the shortest one that can only
// be it (`--de` for `--delete`, since `--d` could be `--dry-run`).
const hasLong = (long, flag, shortest) => long.some((given) => given.startsWith(shortest) && flag.startsWith(given));

// What the flags ask for. `--for` starts `--force`, `--force-with-lease` and `--force-if-includes` alike.
function readFlags({ short, long }) {
  return {
    force: short.has("f") || long.some((given) => given.startsWith("--for")),
    deletes: short.has("d") || hasLong(long, "--delete", "--de"),
    mirror: hasLong(long, "--mirror", "--m"),
    prune: hasLong(long, "--prune", "--pru"),
    all: hasLong(long, "--all", "--al") || hasLong(long, "--branches", "--b"),
    tags: long.includes("--tags"),
  };
}

// `+main`, `refs/heads/main`, `heads/main`, `HEAD:main` and `feat:refs/heads/main` all land on main.
function destinationOf(refspec) {
  const dst = refspec.includes(":") ? refspec.slice(refspec.indexOf(":") + 1) : refspec;
  return dst.replace(/^\+/, "").replace(/^(?:refs\/)?heads\//, "");
}

function isHead(ref) {
  return ref === "HEAD" || ref === "@" || /^(HEAD|@)[~^]/.test(ref);
}

// True when a refspec's destination is trunk, a glob included (`refs/heads/*:refs/heads/*`).
function landsOn(ref, trunk) {
  const dst = destinationOf(ref);
  if (!dst.includes("*")) return dst === trunk;
  const glob = new RegExp(`^${dst.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`);
  return glob.test(trunk) || glob.test(`refs/heads/${trunk}`);
}

// `:main` pushes nothing to main, which deletes it.
const deletesBy = (ref, trunk) => ref.replace(/^\+/, "").startsWith(":") && landsOn(ref, trunk);

// `isTrunkOpen()`: the repo is a poc, so a plain push may land on trunk. Deleting it, or rewriting
// it (a force, a `+` refspec, --mirror, --prune), may not, in any mode. Asked only when the push
// reaches trunk, since it reads git.
export function pushReason(rest, onTrunk, trunk, upstream, isTrunkOpen) {
  const push = readPush(rest);
  const { refs } = push;
  const flags = readFlags(push);
  // `HEAD~1:feat/x` lands on feat/x; only a refspec without a destination lands where HEAD is.
  // After the remote, a ref that still holds a quote or escape could name anything: read as trunk.
  const unreadable = refs.slice(1).some((a) => holdsEscape(destinationOf(a)));
  const named = unreadable || refs.some((a) => landsOn(a, trunk) || (!a.includes(":") && isHead(a.replace(/^\+/, "")) && onTrunk));
  const deleting = `Deleting the remote ${trunk} isn't allowed.`;
  if (flags.deletes) return named ? deleting : null;
  if (refs.some((a) => deletesBy(a, trunk))) return deleting;
  // `:` and `+:` push every branch that exists on both sides, trunk included.
  const matching = refs.some((a) => a.replace(/^\+/, "") === ":");
  const everything = flags.all || flags.mirror || matching;
  const bare = refs.length <= 1 && !flags.tags;
  const rewrites = flags.force || refs.some((a) => a.startsWith("+")) || flags.mirror || flags.prune;
  const force = `Force-pushing ${trunk} rewrites shared history. Not allowed.`;
  if (bare && !onTrunk && upstream === trunk && !matching) {
    if (rewrites) return force;
    return isTrunkOpen() ? null : `This branch tracks ${trunk}, so a bare git push lands on it under push.default=upstream (and refuses under simple). Push with git push -u origin <branch>.`;
  }
  if (!named && !(bare && onTrunk) && !everything) return null;
  if (rewrites) return force;
  return isTrunkOpen() ? null : `Pushing straight to ${trunk} bypasses the PR gate. Push a branch and open a PR.`;
}

// A push from a folder the shell works out at run time (`cd "$REPO"`, `git -C "$(…)"`): its repo cannot be asked,
// so only what the push names can be judged, against the usual trunk names.
export function pushFromUnknownFolder(rest) {
  const reason = DEFAULT_TRUNKS.map((trunk) => pushReason(rest, false, trunk, null, () => false)).find(Boolean);
  return reason ? `${reason} (The folder is worked out at run time, so the guard cannot read this repo's mode or trunk: if the push is allowed there, write the folder's path literally.)` : null;
}
