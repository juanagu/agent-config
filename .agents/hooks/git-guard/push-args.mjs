// The arguments of `git push` that name refs: its flags, and the values of the ones that take a value
// (`-o <option>`, `--push-option <option>`, `--repo`, `--receive-pack`, `--exec`), are not refs.
const VALUE_FLAGS = new Set(["--push-option", "--repo", "--receive-pack", "--exec"]);
// A short cluster whose first `o` is its last character (`-o`, `-uo`) takes the next word as its option; `-ofoo` carries its own.
const ENDS_WITH_OPTION = /^-[a-np-zA-Z]*o$/;

export function pushPositionals(rest) {
  const refs = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (VALUE_FLAGS.has(arg) || ENDS_WITH_OPTION.test(arg)) i++;
    else if (!arg.startsWith("-") || arg === "-") refs.push(arg);
  }
  return refs;
}
