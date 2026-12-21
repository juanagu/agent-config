// The arguments of `git push`, told apart: the remote and refs, the letters of its short flags and its long
// flags. The values of the flags that take one (`-o <option>`, `--push-option <option>`, `--repo`,
// `--receive-pack`, `--exec`) are neither refs nor flags.
const VALUE_FLAGS = new Set(["--push-option", "--repo", "--receive-pack", "--exec"]);

// In a short cluster the first `o` takes the rest as its value (`-ofoo`), or the next word when it is last (`-uo`).
function readCluster(letters) {
  const at = letters.indexOf("o");
  return { flags: at < 0 ? letters : letters.slice(0, at), takesNext: at >= 0 && at === letters.length - 1 };
}

export function readPush(rest) {
  const refs = [];
  const short = new Set();
  const long = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (VALUE_FLAGS.has(arg)) i++;
    else if (arg.startsWith("--")) long.push(arg.split("=")[0]);
    else if (arg.startsWith("-") && arg !== "-") {
      const { flags, takesNext } = readCluster(arg.slice(1));
      for (const letter of flags) short.add(letter);
      if (takesNext) i++;
    } else refs.push(arg);
  }
  return { refs, short, long };
}

export const pushPositionals = (rest) => readPush(rest).refs;
