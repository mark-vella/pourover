// Ported from rat-stack scripts/vcs-command-policy.js at 8f05acbf78 (MIT, Copyright (c) 2026 Joel Hooks), and extended.
import * as Array from "effect/Array";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as String from "effect/String";

export const hookBypassReason =
  "Blocked hook bypass: this command skips or disables the Git hooks. Pre-commit lints and formats, and pre-push checks the local-run receipt and runs `pnpm check`, the only test gate now that CI runs no tests. Fix: drop the bypass (`--no-verify`, `git commit -n`, `LEFTHOOK=0`, a `LEFTHOOK_*` setting, `core.hooksPath`, `git send-pack`, an alias that skips the hooks, or an edit under `.git/hooks`, of `.lefthookrc` or of the git config files), read the hook output and fix the failure. A missing receipt needs `pnpm proof run local`. Ask the owner before changing `lefthook.yml`.";

export const receiptForgeryReason =
  "Blocked receipt edit: only `pnpm proof run local` writes a receipt under the git directory's `pourover-proof` folder, after every suite passed. Run it instead of writing, moving or deleting a receipt by hand.";

type Token = {
  readonly text: string;
  readonly operator: boolean;
  readonly assignable: boolean;
};

// One simple command: its words and redirections, the text it reads on stdin (heredocs and here-strings), and the
// command substitutions inside its double-quoted words.
type Segment = {
  readonly tokens: ReadonlyArray<Token>;
  readonly input: ReadonlyArray<string>;
  readonly substitutions: ReadonlyArray<string>;
};

const redirects = new Set([">", ">>", ">|", "&>", "&>>", ">&"]);

const shells = new Set(["bash", "dash", "fish", "ksh", "script", "sh", "su", "zsh"]);

// Programs that run their stdin as code, so a heredoc they read counts as one of their arguments.
const codeReaders = new Set([...shells, "bun", "deno", "node", "perl", "php", "python", "python3", "ruby", "xargs"]);

// Words before the program: rat-stack's wrappers, plus the shell's reserved words.
const prefixes = new Set([
  "!",
  "builtin",
  "command",
  "do",
  "elif",
  "else",
  "env",
  "exec",
  "if",
  "nohup",
  "sudo",
  "then",
  "time",
  "until",
  "while",
  "{",
]);

// Programs that read their NAME=value arguments as settings, with their options that take a value.
const settingReaders = new Map<string, ReadonlySet<string>>([
  ["declare", new Set()],
  ["env", new Set(["-C", "-S", "-u", "--chdir", "--split-string", "--unset"])],
  ["export", new Set()],
  ["local", new Set()],
  ["readonly", new Set()],
  ["sudo", new Set(["-C", "-D", "-U", "-g", "-h", "-p", "-r", "-t", "-u"])],
  ["typeset", new Set()],
]);

// rat-stack's HOOK_READERS, and jq, which writes no file: a protected path named by any other program counts as an edit,
// but for the file operands of a sed that only prints (sedPrintsOnly).
const readers = new Set([
  "[",
  "bat",
  "cat",
  "diff",
  "file",
  "grep",
  "head",
  "jq",
  "less",
  "ls",
  "more",
  "rg",
  "stat",
  "tail",
  "test",
  "tree",
  "wc",
]);

const readersAndGit = new Set([...readers, "git"]);

type Protected = {
  readonly pattern: RegExp;
  readonly readers: ReadonlySet<string>;
  readonly reason: string;
};

// The places an edit switches the hooks off or forges a receipt. git may name the lefthook and git config files, because
// its own commands that set something there are judged as git commands.
const protectedPaths: ReadonlyArray<Protected> = [
  { pattern: /\.git\/hooks/u, readers, reason: hookBypassReason },
  {
    pattern: /\.lefthookrc(?![\w.-])|lefthook-local\.(?:ya?ml|jsonc?|toml)(?![\w.-])/u,
    readers: readersAndGit,
    reason: hookBypassReason,
  },
  {
    pattern: /\.git\/config(?![\w-])|\.gitconfig(?![\w-])|\.config\/git\/config(?![\w-])|config\.worktree(?![\w-])/u,
    readers: readersAndGit,
    reason: hookBypassReason,
  },
  { pattern: /\.git\/pourover-proof(?:\/|$)|^pourover-proof(?:\/|$)/u, readers, reason: receiptForgeryReason },
];

// git's global options that take their value as the next word, as well as after "=" (git.c handle_options at 2.56).
// --super-prefix, which git 2.56 no longer has, took one in older releases.
const gitGlobalsWithValue = new Set([
  "--attr-source",
  "--config-env",
  "--git-dir",
  "--namespace",
  "--shallow-file",
  "--super-prefix",
  "--work-tree",
  "-C",
]);

const commitShortWithValue = new Set(["C", "F", "c", "m", "t"]);

// Letters whose optional value can only be attached, as in -uno or -Skey: the rest of the cluster is that value.
const commitShortWithAttachedValue = new Set(["S", "u"]);

// In a search, the word after one of these is a pattern, which git does not read as an option.
const searches = new Set(["grep", "log"]);

const patternOptions = new Set(["--grep", "-G", "-S", "-e"]);

const commitLongWithValue = new Set([
  "--author",
  "--cleanup",
  "--date",
  "--file",
  "--fixup",
  "--message",
  "--pathspec-from-file",
  "--reedit-message",
  "--reuse-message",
  "--squash",
  "--template",
  "--trailer",
]);

const configReadOptions = new Set([
  "--get",
  "--get-all",
  "--get-regexp",
  "--list",
  "--show-origin",
  "--unset",
  "--unset-all",
  "-l",
]);

const configReadSubcommands = new Set(["get", "list", "unset"]);

// git config's options that take the next word as their value, whatever it starts with (git config -h at 2.56): a long
// one or its unique prefix, as --comm for --comment, and -f or -t at the end of a cluster of short ones.
const configLongWithValue = ["--blob", "--comment", "--default", "--file", "--type"];

const configTakesValue = (arg: string) =>
  String.startsWith("--")(arg)
    ? String.length(arg) > 2 && !String.includes("=")(arg) && Array.some(configLongWithValue, String.startsWith(arg))
    : /^-[^ft]*[ft]$/u.test(arg);

// A git config that sets nothing, read as git reads it: a read subcommand only as the first word, or else a read option
// among the options before the first word that is not an option or an option's value. git reads every later word as a
// key, a value or a value pattern, so git config --comment get core.hooksPath x and git config core.hooksPath x --get
// both set it.
const configReads = (args: ReadonlyArray<string>) => {
  if (configReadSubcommands.has(at(args, 0))) {
    return true;
  }

  for (let index = 0; index < args.length && String.startsWith("-")(at(args, index)); index += 1) {
    const arg = at(args, index);

    if (arg === "--") {
      return false;
    }

    if (configReadOptions.has(arg)) {
      return true;
    }

    index += configTakesValue(arg) ? 1 : 0;
  }

  return false;
};

// git subcommands whose -m or --message value is a message, and gh's flags whose value is text.
const gitWithMessage = new Set(["commit", "merge", "notes", "stash", "tag"]);

const ghTextFlags = new Set(["--body", "--title", "-b", "-t"]);

const keptLefthookSettings = new Set(["LEFTHOOK_COLORS", "LEFTHOOK_OUTPUT", "LEFTHOOK_QUIET", "LEFTHOOK_VERBOSE"]);

const noVerify = "--no-verify";

const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/u;

const whitespace = /[ \t\r]/u;

const charAt = (text: string, index: number) => Option.getOrElse(String.charAt(text, index), () => "");

const at = (words: ReadonlyArray<string>, index: number) => Option.getOrElse(Array.get(words, index), () => "");

const ansiEscapes = new Map([
  ["a", "\u0007"],
  ["b", "\b"],
  ["e", "\u001b"],
  ["f", "\f"],
  ["n", "\n"],
  ["r", "\r"],
  ["t", "\t"],
  ["v", "\v"],
]);

const ansiCode = /^(?:x([0-9a-fA-F]{1,2})|u([0-9a-fA-F]{1,4})|U([0-9a-fA-F]{1,8})|([0-7]{1,3}))/u;

// The text of a $'…' string as bash reads it: \xHH, \uHHHH, \UHHHHHHHH, octal and the letter escapes.
const decodeAnsi = (raw: string) => {
  let decoded = "";

  for (let index = 0; index < String.length(raw); index += 1) {
    const char = charAt(raw, index);

    if (char !== "\\" || index + 1 >= String.length(raw)) {
      decoded += char;
      continue;
    }

    const code = String.match(ansiCode)(String.slice(index + 1)(raw));

    if (Option.isSome(code)) {
      const [whole = "", hex = "", short = "", long = "", octal = ""] = code.value;
      const point = octal === "" ? Number.parseInt(`${hex}${short}${long}`, 16) : Number.parseInt(octal, 8);

      decoded += globalThis.String.fromCodePoint(point);
      index += String.length(whole);
    } else {
      const escaped = charAt(raw, index + 1);

      decoded += ansiEscapes.get(escaped) ?? escaped;
      index += 1;
    }
  }

  return decoded;
};

// Splits a shell command into simple commands, with quotes removed, $'…' decoded, line continuations joined, comments
// dropped and redirections kept. A heredoc's body is the input of the command that names it, not more commands.
const segmentsOf = (command: string): ReadonlyArray<Segment> => {
  type Building = {
    tokens: globalThis.Array<Token>;
    input: globalThis.Array<string>;
    substitutions: globalThis.Array<string>;
  };

  const fresh = (): Building => ({ tokens: [], input: [], substitutions: [] });
  let current = fresh();
  const segments: globalThis.Array<Building> = [current];

  const heredocs: globalThis.Array<{
    readonly delimiter: string;
    readonly stripTabs: boolean;
    readonly owner: Building;
  }> = [];

  const length = String.length(command);
  let text = "";
  let started = false;
  let assignable = true;
  let hereString = false;

  const finish = () => {
    if (started) {
      if (hereString) {
        current.input.push(text);
      } else {
        current.tokens.push({ assignable, operator: false, text });
      }

      hereString = false;
    }

    text = "";
    started = false;
    assignable = true;
  };

  const breakSegment = () => {
    finish();
    current = fresh();
    segments.push(current);
  };

  // The text up to the closing parenthesis of a $( that starts at open, counting nested parentheses.
  const substitutionAt = (open: number) => {
    let depth = 1;
    let index = open;

    while (index < length && depth > 0) {
      const char = charAt(command, index);

      if (char === "(") {
        depth += 1;
      } else if (char === ")") {
        depth -= 1;
      }

      index += 1;
    }

    return { inner: String.slice(open, depth === 0 ? index - 1 : index)(command), end: index };
  };

  // Reads the heredoc bodies that start after a newline at index, and returns the index of their last newline.
  const readHeredocs = (newline: number) => {
    let index = newline;

    for (const heredoc of heredocs) {
      const lines: globalThis.Array<string> = [];

      while (index < length) {
        const end = Option.getOrElse(String.indexOf("\n")(String.slice(index + 1)(command)), () => length - index - 1);
        const raw = String.slice(index + 1, index + 1 + end)(command);
        const line = heredoc.stripTabs ? String.replace(/^\t+/u, "")(raw) : raw;

        index += end + 1;

        if (line === heredoc.delimiter) {
          break;
        }

        lines.push(raw);
      }

      heredoc.owner.input.push(Array.join(lines, "\n"));
    }

    heredocs.length = 0;

    return index;
  };

  // The heredoc delimiter word after a << at index, with its quotes removed.
  const delimiterAt = (from: number) => {
    let index = from;
    let word = "";

    while (index < length && whitespace.test(charAt(command, index))) {
      index += 1;
    }

    while (index < length && !whitespace.test(charAt(command, index)) && !/[\n;&|()<>]/u.test(charAt(command, index))) {
      const char = charAt(command, index);

      if (char !== "'" && char !== '"' && char !== "\\") {
        word += char;
      }

      index += 1;
    }

    return { word, end: index - 1 };
  };

  let quote = "";
  let ansi = "";

  for (let index = 0; index < length; index += 1) {
    const char = charAt(command, index);
    const next = charAt(command, index + 1);

    if (quote === "'") {
      if (char === "'") {
        quote = "";
      } else {
        text += char;
      }
    } else if (quote === "$'") {
      if (char === "'") {
        text += decodeAnsi(ansi);
        ansi = "";
        quote = "";
      } else if (char === "\\" && index + 1 < length) {
        ansi += `\\${next}`;
        index += 1;
      } else {
        ansi += char;
      }
    } else if (quote === '"') {
      if (char === '"') {
        quote = "";
      } else if (char === "\\" && next === "\n") {
        index += 1;
      } else if (char === "\\" && index + 1 < length) {
        index += 1;
        text += next;
      } else if (char === "$" && next === "(") {
        const { inner, end } = substitutionAt(index + 2);

        current.substitutions.push(inner);
        text += `$(${inner})`;
        index = end - 1;
      } else if (char === "`") {
        const close = Option.getOrElse(String.indexOf("`")(String.slice(index + 1)(command)), () => length);
        const inner = String.slice(index + 1, index + 1 + close)(command);

        current.substitutions.push(inner);
        text += inner;
        index += close + 1;
      } else {
        text += char;
      }
    } else if (char === "$" && (next === "'" || next === '"')) {
      if (!started) {
        assignable = false;
      }

      quote = next === "'" ? "$'" : '"';
      started = true;
      index += 1;
    } else if (char === "'" || char === '"') {
      if (!started) {
        assignable = false;
      }

      quote = char;
      started = true;
    } else if (char === "\\" && next === "\n") {
      index += 1;
    } else if (char === "\\" && index + 1 < length) {
      index += 1;
      text += next;
      started = true;
    } else if (char === "#" && !started) {
      index += Option.getOrElse(String.indexOf("\n")(String.slice(index)(command)), () => length - index) - 1;
    } else if (whitespace.test(char)) {
      finish();
    } else if (char === "\n") {
      breakSegment();

      if (Array.isReadonlyArrayNonEmpty(heredocs)) {
        index = readHeredocs(index);
      }
    } else if (char === "<") {
      finish();

      if (next === "<" && charAt(command, index + 2) === "<") {
        current.tokens.push({ assignable: false, operator: true, text: "<<<" });
        hereString = true;
        index += 2;
      } else if (next === "<") {
        const stripTabs = charAt(command, index + 2) === "-";
        const { word, end } = delimiterAt(index + (stripTabs ? 3 : 2));

        current.tokens.push({ assignable: false, operator: true, text: "<<" });
        heredocs.push({ delimiter: word, stripTabs, owner: current });
        index = end;
      } else {
        current.tokens.push({ assignable: false, operator: true, text: "<" });
      }
    } else if (char === ">" || (char === "&" && next === ">")) {
      finish();

      const rest = String.slice(index, index + 3)(command);

      const operator = Option.getOrElse(
        Array.findFirst(["&>>", "&>", ">>", ">|", ">&", ">"], (candidate) => String.startsWith(candidate)(rest)),
        () => ">",
      );

      index += String.length(operator) - 1;
      current.tokens.push({ assignable: false, operator: true, text: operator });
    } else if (/[;&|()`]/u.test(char)) {
      breakSegment();
    } else {
      text += char;
      started = true;
    }
  }

  finish();

  return Array.filter(
    segments,
    (segment) =>
      Array.isReadonlyArrayNonEmpty(segment.tokens) ||
      Array.isReadonlyArrayNonEmpty(segment.input) ||
      Array.isReadonlyArrayNonEmpty(segment.substitutions),
  );
};

const basename = (word: string) =>
  Option.match(String.lastIndexOf("/")(word), {
    onNone: () => word,
    onSome: (slash) => String.slice(slash + 1)(word),
  });

const nameAndValue = (text: string) =>
  Option.match(String.indexOf("=")(text), {
    onNone: () => [text, ""] as const,
    onSome: (equals) => [String.slice(0, equals)(text), String.slice(equals + 1)(text)] as const,
  });

const lower = (text: string) => Function.pipe(text, String.trim, String.toLowerCase);

const setsHooksPath = (setting: string) => lower(nameAndValue(setting)[0]) === "core.hookspath";

const isNoVerify = (arg: string) =>
  String.length(arg) >= String.length("--no-veri") && String.startsWith(arg)(noVerify);

const isAssignment = (token: Token) => token.assignable && assignment.test(token.text);

// A setting that switches hooks off, or points git at a config file the guard cannot read.
const disablesHooks = (text: string) => {
  if (!assignment.test(text)) {
    return false;
  }

  const [name, raw] = nameAndValue(text);
  const value = lower(raw);

  return (
    (name === "LEFTHOOK" && (value === "0" || value === "false")) ||
    (String.startsWith("LEFTHOOK_")(name) && !keptLefthookSettings.has(name) && value !== "") ||
    (name === "HUSKY" && value === "0") ||
    (name === "GIT_CONFIG_PARAMETERS" && /hookspath|alias\./u.test(value)) ||
    (/^GIT_CONFIG_KEY_\d+$/u.test(name) && (value === "core.hookspath" || String.startsWith("alias.")(value))) ||
    ((name === "GIT_CONFIG_GLOBAL" || name === "GIT_CONFIG_SYSTEM" || name === "GIT_CONFIG") && value !== "/dev/null")
  );
};

const reserved = new Set(["!", "do", "elif", "else", "if", "then", "time", "until", "while", "{"]);

// The settings a segment makes: the assignments that start it, and the NAME=value arguments of env, export and kin.
const settingsOf = (tokens: ReadonlyArray<Token>): ReadonlyArray<string> => {
  const words = Array.filter(tokens, (token) => !token.operator);
  const texts = Array.map(words, (token) => token.text);

  const leading = Function.pipe(
    Array.dropWhile(words, (token) => reserved.has(token.text)),
    Array.takeWhile(isAssignment),
    Array.map((token) => token.text),
  );

  const settings: globalThis.Array<string> = [...leading];

  for (let index = 0; index < texts.length; index += 1) {
    const valued = settingReaders.get(basename(at(texts, index)));

    if (valued === undefined) {
      continue;
    }

    let arg = index + 1;

    while (arg < texts.length) {
      const word = at(texts, arg);

      if (assignment.test(word)) {
        settings.push(word);
        arg += 1;
      } else if (valued.has(word)) {
        arg += 2;
      } else if (String.startsWith("-")(word)) {
        arg += 1;
      } else {
        break;
      }
    }
  }

  return settings;
};

// timeout's options that take the next word as their value (GNU coreutils timeout --help).
const timeoutWithValue = new Set(["--kill-after", "--signal", "-k", "-s"]);

// The index of the program a segment runs: past assignments and prefixes, and past timeout, its options and its
// duration, as in timeout 60 git commit -m wip.
const programIndex = (words: ReadonlyArray<Token>): Option.Option<number> => {
  const texts = Array.map(words, (token) => token.text);
  let index = 0;

  while (index < words.length) {
    const name = basename(at(texts, index));

    if (Option.exists(Array.get(words, index), isAssignment) || prefixes.has(name)) {
      index += 1;
    } else if (name === "timeout") {
      index += 1;

      while (String.startsWith("-")(at(texts, index))) {
        index += timeoutWithValue.has(at(texts, index)) ? 2 : 1;
      }

      index += 1;
    } else {
      return Option.some(index);
    }
  }

  return Option.none();
};

// The index of a git command's subcommand, past its global options, given the index of the word git.
const subcommandIndex = (words: ReadonlyArray<string>, git: number) => {
  let index = git + 1;

  while (index < words.length && String.startsWith("-")(at(words, index))) {
    index += at(words, index) === "-c" || gitGlobalsWithValue.has(at(words, index)) ? 2 : 1;
  }

  return index;
};

// Indexes of words that are message text, which no rule reads: a git commit or tag message, a gh body or title. Only
// the segment's own program has them, so a word named git or gh that is an argument of another program marks nothing.
const messageIndexes = (words: ReadonlyArray<string>, program: Option.Option<number>): ReadonlySet<number> => {
  const indexes = new Set<number>();

  if (Option.isNone(program)) {
    return indexes;
  }

  const index = program.value;
  const name = basename(at(words, index));

  if (name === "git" && gitWithMessage.has(at(words, subcommandIndex(words, index)))) {
    for (let arg = subcommandIndex(words, index) + 1; arg < words.length && at(words, arg) !== "--"; arg += 1) {
      const word = at(words, arg);

      if (word === "-m" || word === "--message" || /^-[a-zA-Z]*m$/u.test(word)) {
        indexes.add(arg + 1);
      } else if (String.startsWith("--message=")(word) || /^-m./u.test(word)) {
        indexes.add(arg);
      }
    }
  }

  if (name === "gh") {
    for (let arg = index + 1; arg < words.length; arg += 1) {
      const word = at(words, arg);

      if (ghTextFlags.has(word)) {
        indexes.add(arg + 1);
      } else if (String.startsWith("--body=")(word) || String.startsWith("--title=")(word)) {
        indexes.add(arg);
      }
    }
  }

  return indexes;
};

const commitSkipsHooks = (args: ReadonlyArray<string>) => {
  for (let index = 0; index < args.length; index += 1) {
    const arg = at(args, index);

    if (arg === "--") {
      return false;
    }

    if (isNoVerify(arg)) {
      return true;
    }

    if (commitLongWithValue.has(arg)) {
      index += 1;
    } else if (/^-[^-]/u.test(arg)) {
      for (let flag = 1; flag < String.length(arg); flag += 1) {
        const char = charAt(arg, flag);

        if (char === "n") {
          return true;
        }

        if (commitShortWithValue.has(char)) {
          if (flag === String.length(arg) - 1) {
            index += 1;
          }

          break;
        }

        if (commitShortWithAttachedValue.has(char)) {
          break;
        }
      }
    }
  }

  return false;
};

const wordsOf = (text: string) =>
  Array.flatMap(segmentsOf(text), (segment) =>
    Array.map(
      Array.filter(segment.tokens, (token) => !token.operator),
      (token) => token.text,
    ),
  );

// An alias that runs a git command or, with a leading "!", a shell command, which skips the hooks.
const aliasSkipsHooks = (value: string): boolean =>
  String.startsWith("!")(String.trim(value))
    ? skipsHooks(String.slice(1)(String.trim(value)))
    : gitSkipsHooks(wordsOf(value), new Map());

const configSetsHooksPath = (args: ReadonlyArray<string>) =>
  Option.match(Array.findFirstIndex(args, setsHooksPath), {
    onNone: () => false,
    onSome: (key) => String.includes("=")(at(args, key)) || key < args.length - 1,
  });

const configSetsBypassAlias = (args: ReadonlyArray<string>) =>
  Option.match(
    Array.findFirstIndex(args, (arg) => String.startsWith("alias.")(lower(arg))),
    {
      onNone: () => false,
      onSome: (key) =>
        aliasSkipsHooks(String.includes("=")(at(args, key)) ? nameAndValue(at(args, key))[1] : at(args, key + 1)),
    },
  );

// args are the words after git. aliases are the ones its own -c options define.
const gitSkipsHooks = (args: ReadonlyArray<string>, aliases: ReadonlyMap<string, string>): boolean => {
  const defined = new Map(aliases);
  let index = 0;

  while (index < args.length && String.startsWith("-")(at(args, index))) {
    const option = at(args, index);
    const attached = String.startsWith("-c")(option) ? String.slice(2)(option) : "";
    const setting = option === "-c" ? at(args, index + 1) : attached;

    const fromEnvironment =
      option === "--config-env"
        ? at(args, index + 1)
        : String.startsWith("--config-env=")(option)
          ? String.slice(13)(option)
          : "";

    if (setsHooksPath(setting) || setsHooksPath(fromEnvironment)) {
      return true;
    }

    if (String.startsWith("alias.")(lower(fromEnvironment))) {
      return true;
    }

    if (String.startsWith("alias.")(lower(setting))) {
      const [name, value] = nameAndValue(setting);

      if (aliasSkipsHooks(value)) {
        return true;
      }

      defined.set(String.slice(6)(lower(name)), value);
    }

    index += option === "-c" || gitGlobalsWithValue.has(option) ? 2 : 1;
  }

  const subcommand = at(args, index);
  const rest = Array.drop(args, index + 1);
  const alias = defined.get(lower(subcommand));

  if (alias !== undefined && !String.startsWith("!")(String.trim(alias))) {
    return gitSkipsHooks([...wordsOf(alias), ...rest], new Map());
  }

  if (subcommand === "send-pack") {
    return true;
  }

  if (subcommand === "commit") {
    return commitSkipsHooks(rest);
  }

  const options = Array.takeWhile(rest, (arg) => arg !== "--");

  const read = searches.has(subcommand)
    ? Array.filter(options, (_arg, position) => !patternOptions.has(at(options, position - 1)))
    : options;

  if (Array.some(read, isNoVerify)) {
    return true;
  }

  return subcommand === "config" && !configReads(rest) && (configSetsHooksPath(rest) || configSetsBypassAlias(rest));
};

// The commands a segment runs that the shell does not see as words: a shell's -c script, eval's arguments, env's -S
// string, and command substitutions inside double quotes.
const nestedCommands = (segment: Segment, texts: ReadonlyArray<string>): ReadonlyArray<string> => {
  const nested: globalThis.Array<string> = [...segment.substitutions];

  for (let index = 0; index < texts.length; index += 1) {
    const name = basename(at(texts, index));
    const after = Array.drop(texts, index + 1);

    if (shells.has(name)) {
      Option.match(
        Array.findFirstIndex(after, (arg) => /^-[a-z]*c[a-z]*$/u.test(arg)),
        { onNone: Function.constVoid, onSome: (flag) => nested.push(...Array.drop(after, flag + 1)) },
      );
    } else if (name === "eval") {
      nested.push(Array.join(after, " "));
    } else if (name === "env") {
      Option.match(
        Array.findFirstIndex(after, (arg) => arg === "-S" || arg === "--split-string"),
        { onNone: Function.constVoid, onSome: (flag) => nested.push(at(after, flag + 1)) },
      );
    }
  }

  return nested;
};

// The long options of a sed that only prints, spelled in full. GNU sed takes any unique prefix of a long option, as
// --in-pl for --in-place, so any other long option ends the exemption.
const sedPrintLongOptions = new Set([
  "--debug",
  "--null-data",
  "--posix",
  "--quiet",
  "--regexp-extended",
  "--sandbox",
  "--separate",
  "--silent",
  "--unbuffered",
  "--zero-terminated",
]);

const sedLongWithValue = new Set(["--expression", "--file", "--line-length"]);

// The indexes of the file operands of a sed that only prints: -n, --quiet or --silent, no -i, and no long option but
// those above. Its script, the value of -e or -f, or else its first operand, is not one: a "w" command there writes the
// file it names.
const sedPrintsOnly = (texts: ReadonlyArray<string>, sed: number): ReadonlySet<number> => {
  const operands = new Set<number>();
  let quiet = false;
  let inPlace = false;
  let script = false;
  let ended = false;

  for (let index = sed + 1; index < texts.length; index += 1) {
    const arg = at(texts, index);

    if (ended || arg === "-" || !String.startsWith("-")(arg)) {
      if (script) {
        operands.add(index);
      }

      script = true;
    } else if (arg === "--") {
      ended = true;
    } else if (String.startsWith("--")(arg)) {
      const [name] = nameAndValue(arg);

      quiet ||= arg === "--quiet" || arg === "--silent";
      inPlace ||= !sedPrintLongOptions.has(arg) && !sedLongWithValue.has(name);
      script ||= name === "--expression" || name === "--file";
      index += sedLongWithValue.has(arg) ? 1 : 0;
    } else {
      for (let flag = 1; flag < String.length(arg); flag += 1) {
        const char = charAt(arg, flag);

        quiet ||= char === "n";
        inPlace ||= char === "i";

        if (char === "i") {
          break;
        }

        if (char === "e" || char === "f" || char === "l") {
          script ||= char !== "l";
          index += flag === String.length(arg) - 1 ? 1 : 0;

          break;
        }
      }
    }
  }

  return quiet && !inPlace ? operands : new Set();
};

// A path as the kernel reads it, for the patterns: "//" and "/./" are "/", and a leading "./" names the same file. A
// path through ".." that drops the literal text of a protected path is not seen.
const normalPath = (text: string) =>
  Function.pipe(text, String.replaceAll(/\/(?:\.?\/)+/gu, "/"), String.replace(/^(?:\.\/)+/u, ""));

const touches = (segment: Segment, texts: ReadonlyArray<string>, messages: ReadonlySet<number>) => {
  const plain = Array.filter(segment.tokens, (token) => !token.operator);
  const found = programIndex(plain);

  const program = Option.match(found, {
    onNone: () => "",
    onSome: (index) => basename(at(texts, index)),
  });

  const printed = Option.match(
    Option.filter(found, () => program === "sed"),
    {
      onNone: () => new Set<number>(),
      onSome: (index) => sedPrintsOnly(texts, index),
    },
  );

  const input = codeReaders.has(program) ? segment.input : [];

  const reasons = Array.map(protectedPaths, (place) => {
    let wordIndex = -1;

    const named = Array.some(segment.tokens, (token, index) => {
      if (!token.operator) {
        wordIndex += 1;
      }

      if (token.operator || messages.has(wordIndex) || !place.pattern.test(normalPath(token.text))) {
        return false;
      }

      const redirected = Option.exists(
        Array.get(segment.tokens, index - 1),
        (previous) => previous.operator && redirects.has(previous.text),
      );

      return redirected || !(place.readers.has(program) || printed.has(wordIndex));
    });

    const inInput = Array.some(input, (text) => place.pattern.test(normalPath(text)));

    return named || inInput ? Option.some(place.reason) : Option.none<string>();
  });

  return Array.getSomes(reasons);
};

const segmentRefusal = (segment: Segment, runsInput: boolean): Option.Option<string> => {
  const plain = Array.filter(segment.tokens, (token) => !token.operator);
  const texts = Array.map(plain, (token) => token.text);
  const program = programIndex(plain);
  const messages = messageIndexes(texts, program);
  const nested = Array.appendAll(nestedCommands(segment, texts), runsInput ? segment.input : []);

  const bypass =
    Array.some(settingsOf(segment.tokens), disablesHooks) ||
    Array.some(texts, (text, index) => {
      const name = basename(text);
      const after = Array.drop(texts, index + 1);

      return (
        !messages.has(index) &&
        ((name === "git" && gitSkipsHooks(after, new Map())) ||
          // git's dashed programs, such as git-commit under its exec path, run the subcommand they name. As an argument,
          // as in rg git-send-pack, such a word is text.
          (Option.contains(program, index) &&
            String.startsWith("git-")(name) &&
            gitSkipsHooks([String.slice(4)(name), ...after], new Map())) ||
          (name === "lefthook" && Array.contains(after, "uninstall")))
      );
    });

  return Function.pipe(
    bypass ? Option.some(hookBypassReason) : Option.none(),
    Option.orElse(() => Array.head(touches(segment, texts, messages))),
    Option.orElse(() => Array.findFirst(Array.map(nested, refusal), Option.isSome).pipe(Option.flatten)),
  );
};

// The reason to refuse a shell command an agent is about to run, or none.
export const refusal = (command: string): Option.Option<string> => {
  const segments = segmentsOf(command);

  // A heredoc or here-string is more commands when something in the line runs a shell, as in `cat <<EOF | sh`.
  const runsInput = Array.some(segments, (segment) =>
    Array.some(segment.tokens, (token) => !token.operator && shells.has(basename(token.text))),
  );

  const reasons = Array.map(segments, (segment) => segmentRefusal(segment, runsInput));

  return Function.pipe(
    Array.findFirst(reasons, (reason) => Option.contains(reason, hookBypassReason)),
    Option.flatten,
    Option.orElse(() => Option.flatten(Array.findFirst(reasons, Option.isSome))),
  );
};

const skipsHooks = (command: string) => Option.contains(refusal(command), hookBypassReason);

// The refusal as plain text, for the guard's entry, which reads no Option.
export const refusalText = (command: string) => Option.getOrUndefined(refusal(command));
