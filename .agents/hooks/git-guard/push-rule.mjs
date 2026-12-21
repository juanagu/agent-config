// What a `git push` may do to trunk: no plain push outside a poc, and no deletion or rewrite in any mode.
import { pushPositionals } from "./push-args.mjs";
import { hasShortFlag, holdsEscape } from "./shell-parse.mjs";

function isForce(rest) {
  return rest.some((a) => a === "--force" || a.startsWith("--force-with-lease")) || hasShortFlag(rest, "f");
}

// `+main`, `refs/heads/main`, `HEAD:main` and `feat:refs/heads/main` all land on main.
function destinationOf(refspec) {
  const dst = refspec.includes(":") ? refspec.slice(refspec.indexOf(":") + 1) : refspec;
  return dst.replace(/^\+/, "").replace(/^refs\/heads\//, "");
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
  const refs = pushPositionals(rest);
  // `HEAD~1:feat/x` lands on feat/x; only a refspec without a destination lands where HEAD is.
  // After the remote, a ref that still holds a quote or escape could name anything: read as trunk.
  const unreadable = refs.slice(1).some((a) => holdsEscape(destinationOf(a)));
  const named = unreadable || refs.some((a) => landsOn(a, trunk) || (!a.includes(":") && isHead(a.replace(/^\+/, "")) && onTrunk));
  const deleting = `Deleting the remote ${trunk} isn't allowed.`;
  if (rest.includes("--delete") || rest.includes("-d")) return named ? deleting : null;
  if (refs.some((a) => deletesBy(a, trunk))) return deleting;
  // `:` and `+:` push every branch that exists on both sides, trunk included.
  const matching = refs.some((a) => a.replace(/^\+/, "") === ":");
  const everything = rest.includes("--all") || rest.includes("--mirror") || matching;
  const bare = refs.length <= 1 && !rest.includes("--tags");
  const rewrites = isForce(rest) || refs.some((a) => a.startsWith("+")) || rest.includes("--mirror") || rest.includes("--prune");
  const force = `Force-pushing ${trunk} rewrites shared history. Not allowed.`;
  if (bare && !onTrunk && upstream === trunk && !matching) {
    if (rewrites) return force;
    return isTrunkOpen() ? null : `This branch tracks ${trunk}, so a bare git push lands on it under push.default=upstream (and refuses under simple). Push with git push -u origin <branch>.`;
  }
  if (!named && !(bare && onTrunk) && !everything) return null;
  if (rewrites) return force;
  return isTrunkOpen() ? null : `Pushing straight to ${trunk} bypasses the PR gate. Push a branch and open a PR.`;
}
