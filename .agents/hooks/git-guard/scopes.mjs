// Where a command line may be as it is read: the folder it is in and the branches it switched. A `cd` or a switch in
// an `if`, a loop, a `case` branch or a function body may never run, so what follows is judged in each state the line
// could be in (a "world"), and refused if one of them refuses. Nothing here knows git.

// `start` is the folder the current list began in, which a list sent to the background goes back to, `element` the one
// the current command or block began in, which a part of a pipe goes back to, and `saved` these for the blocks still open.
export const newWorld = (dirs, branches = new Map()) => ({ dirs, branches, start: dirs, element: dirs, saved: [] });

const keyOf = ({ dirs, branches, start, element, saved }) => JSON.stringify([dirs, [...branches], start, element, saved]);

// Independent blocks multiply the worlds; past this many the line is refused as unreadable.
const MAX_WORLDS = 64;
export function distinct(worlds) {
  const found = [...new Map(worlds.map((world) => [keyOf(world), world])).values()];
  if (found.length > MAX_WORLDS) throw new Error("the line could be in too many states to read");
  return found;
}

const OPENS = new Map([["if", "if"], ["while", "loop"], ["until", "loop"], ["for", "loop"], ["select", "loop"], ["case", "case"]]);
const CLOSES = new Map([["fi", "if"], ["done", "loop"], ["esac", "case"], ["}", "brace"]]);
const PASSES = new Set(["!", "time", "-p", "coproc"]);
const ENDS_KEYWORDS = new Set(["for", "select", "case"]);

const enter = (world) => ({ ...world, start: world.dirs, element: world.dirs, saved: [...world.saved, { dirs: world.dirs, start: world.start, element: world.element }] });
// A block of the same shell keeps its folder; a subshell's goes with it.
const leave = (world, subshell) => {
  const outer = world.saved.at(-1);
  return { ...world, dirs: subshell ? outer.dirs : world.dirs, start: outer.start, element: outer.element, saved: world.saved.slice(0, -1) };
};

// Follows the blocks of one command line. `begin(words)` is called with each command's words before it is judged in
// `worlds`, and `end(endedBy, text)` after, with what followed it (commands.mjs).
export function followBlocks(world, shell) {
  const blocks = [];
  const scope = { worlds: [world] };
  let definesFunction = false;
  // Whether the command before this one ended in `&&`, `||` or a pipe.
  let chained = false;

  // `skipped` is where the line is when the whole block does not run: after `&&` or `||`, or as a function's body.
  // `before` is where each of its branches starts, and where it ends when none has to run (`optional`).
  const open = (kind, optional = false) => {
    scope.worlds = scope.worlds.map(enter);
    const skipped = chained || definesFunction ? scope.worlds : [];
    definesFunction = false;
    blocks.push({ kind, optional, skipped, before: scope.worlds, ended: [], started: kind !== "case" });
  };
  // Another branch of the same block starts where the block did, not where the last branch ended. The head of a
  // `case` is no branch of its own.
  const nextBranch = (block) => {
    if (block.started) block.ended.push(...scope.worlds);
    block.started = true;
    scope.worlds = block.before;
  };
  const close = (kind) => {
    if (blocks.at(-1)?.kind !== kind) return;
    const { optional, skipped, before, ended } = blocks.pop();
    const possible = [...skipped, ...(optional ? before : []), ...ended, ...scope.worlds];
    scope.worlds = distinct(possible.map((world) => leave(world, kind === "group")));
  };

  scope.begin = (words) => {
    if (words.length && words[0] !== "{") definesFunction = false;
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      const block = blocks.at(-1);
      if (CLOSES.has(word)) return close(CLOSES.get(word));
      if (word === "function") {
        definesFunction = true;
        i++;
      } else if (word === "{") open("brace");
      else if (OPENS.has(word)) {
        open(OPENS.get(word), true);
        if (ENDS_KEYWORDS.has(word)) return;
      } else if ((word === "else" || word === "elif") && block?.kind === "if") {
        nextBranch(block);
        if (word === "else") block.optional = false;
      } else if (word === "then" || word === "do") {
        // The condition runs whatever it answers, so the branches start from where it left the line.
        if (block) block.before = scope.worlds;
      } else if (!PASSES.has(word)) return;
    }
  };

  const moveTo = (folderOf) => (scope.worlds = distinct(scope.worlds.map((world) => ({ ...world, dirs: folderOf(world) }))));

  const follow = (endedBy, text) => {
    const block = blocks.at(-1);
    if (endedBy === "()") definesFunction = true;
    else if (endedBy === "(") open("group");
    else if (endedBy === ")") close("group");
    else if (endedBy === "{") open("block", true);
    else if (endedBy === "}") close("block");
    else if (endedBy === "pattern" && block?.kind === "case") {
      nextBranch(block);
      if (/(?:^|\s)\*$/.test(text)) block.optional = false;
    } else if (endedBy === "pipe" && shell !== "powershell") moveTo(({ element }) => element);
    else if (endedBy === "&" && shell !== "powershell") moveTo(({ start }) => start);
    if (endedBy === ";") scope.worlds = scope.worlds.map((world) => ({ ...world, start: world.dirs }));
    if (["pipe", "chain", "&", ";"].includes(endedBy)) scope.worlds = scope.worlds.map((world) => ({ ...world, element: world.dirs }));
  };
  scope.end = (endedBy, text) => {
    // A line break after `&&` or a pipe ends nothing.
    if (endedBy === ";" && text === "" && chained) return;
    follow(endedBy, text);
    chained = endedBy === "chain" || endedBy === "pipe";
  };
  return scope;
}
