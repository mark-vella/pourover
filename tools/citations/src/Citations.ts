import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

// The citation grammar of AGENTS.md, "Writing architecture examples": `path:N` or `path:N-M`, and a bare `:N`
// that cites the file named closest before it in the same paragraph.

const EXTENSIONS = "ts|tsx|mts|cts|mjs|cjs|js|json|jsonc|md|mdx|yaml|yml|sql|toml";

// A package with its version, such as `@cloudflare/workers-types@5.20261108.1`, which a later short path reads into.
const PACKAGE = "(?<![\\w@./-])(?<package>(?:@[\\w.-]+/)?[\\w.-]+)@\\d[\\w.-]*\\w";

// A path is not one when a `name:` prefix such as `rat-stack:` names another repository.
const NAMED = `(?<![\\w-]:)(?<path>[\\w@.\\-/\\[\\]]*[\\w\\]]\\.(?:${EXTENSIONS}))(?![\\w/])(?::(?<first>\\d+)(?:-(?<last>\\d+))?)?`;

// A bare citation is written in backticks, as `:N` or `:N-M`, so a time or a JSON value is not one.
const BARE = "`:(?<bareFirst>\\d+)(?:-(?<bareLast>\\d+))?`";

const TOKEN = new RegExp(`${PACKAGE}|${NAMED}|${BARE}`, "g");

// Followed directly, or after the citations listed with it, by ` at beta.85`, ` at 1.7.10` or ` at <commit>`: a
// citation of that version.
const PINNED =
  /^`?(?:(?:,|\s+and)\s+`[^`\s]*:\d+(?:-\d+)?`)*\s+at\s+(?:(?<version>beta\.\d+|v?\d+\.\d+(?:[.-]\w+)*)|`?(?<commit>[0-9a-f]{7,40})`?)(?!\w|\.\w)/;

// Followed by "in `repos/alchemy`": a path inside that vendored repository.
const IN_REPOSITORY = /^[^);]*?\bin\s+`(?<repository>repos\/[\w.-]+)`/;

export type Range = { readonly first: number; readonly last: number };

// The version a citation is pinned to: a release, judged when it is the one installed, or a commit, never judged.
type Pin = Data.TaggedEnum<{
  Release: { readonly version: string };
  Commit: {};
}>;

const Pin = Data.taggedEnum<Pin>();

export type Token = Data.TaggedEnum<{
  Package: { readonly name: string };
  Named: {
    readonly line: number;
    readonly text: string;
    readonly path: string;
    readonly range: Option.Option<Range>;
    readonly pin: Option.Option<Pin>;
    readonly repository: Option.Option<string>;
  };
  Bare: { readonly line: number; readonly text: string; readonly range: Range; readonly pin: Option.Option<Pin> };
}>;

export const Token = Data.taggedEnum<Token>();

type Finding = Data.TaggedEnum<{
  Missing: { readonly document: string; readonly line: number; readonly citation: string };
  PastEnd: { readonly document: string; readonly line: number; readonly citation: string; readonly lines: number };
  NoLines: { readonly document: string; readonly line: number; readonly citation: string };
  Orphan: { readonly document: string; readonly line: number; readonly citation: string };
  Ambiguous: {
    readonly document: string;
    readonly line: number;
    readonly citation: string;
    readonly files: ReadonlyArray<string>;
  };
}>;

const Finding = Data.taggedEnum<Finding>();

export const describe = Finding.$match({
  Missing: ({ document, line, citation }) => `${document}:${line}: ${citation} names no file`,
  PastEnd: ({ document, line, citation, lines }) =>
    `${document}:${line}: ${citation} is past the end of a ${lines}-line file`,
  NoLines: ({ document, line, citation }) =>
    `${document}:${line}: ${citation} names no lines: lines count from 1, and a range ends at or after its start`,
  Orphan: ({ document, line, citation }) => `${document}:${line}: ${citation} names no file before it in its paragraph`,
  Ambiguous: ({ document, line, citation, files }) =>
    `${document}:${line}: ${citation} ends ${Array.length(files)} tracked paths (${Array.join(files, ", ")}); name one in full`,
});

// Why a citation was not judged: it is pinned to a version not installed, its path is out of reach, or it is a bare
// `:N` after one.
export const skipKinds = ["pinned", "out of reach", "bare after out of reach"] as const;

export type SkipKind = (typeof skipKinds)[number];

type Report = {
  readonly findings: ReadonlyArray<Finding>;
  readonly read: number;
  readonly skipped: Readonly<Record<SkipKind, number>>;
};

type Outcome = Data.TaggedEnum<{
  Read: { readonly finding: Option.Option<Finding> };
  Skipped: { readonly kind: SkipKind };
}>;

const Outcome = Data.taggedEnum<Outcome>();

const rangeOf = (first: string | undefined, last: string | undefined): Option.Option<Range> =>
  Option.map(Option.fromNullishOr(first), (start) => {
    const from = Number(start);

    return { first: from, last: Option.getOrElse(Option.map(Option.fromNullishOr(last), Number), () => from) };
  });

const flatten = (rest: string) => String.replaceAll("\n", " ")(rest);

const tokenOf = (paragraph: string, startLine: number, match: RegExpMatchArray): Option.Option<Token> => {
  const groups = match.groups ?? {};
  const index = match.index ?? 0;
  const line = startLine + Array.length(String.split("\n")(String.slice(0, index)(paragraph))) - 1;
  const rest = flatten(String.slice(index + String.length(match[0]))(paragraph));

  const pin = Option.flatMap(String.match(PINNED)(rest), (found) =>
    Option.orElse(
      Option.map(Option.fromNullishOr(found.groups?.version), (version) =>
        Pin.Release({ version: String.replace(/^v/, "")(version) }),
      ),
      () => Option.map(Option.fromNullishOr(found.groups?.commit), () => Pin.Commit()),
    ),
  );

  if (groups.package !== undefined) {
    return Option.some(Token.Package({ name: groups.package }));
  }

  if (groups.path !== undefined) {
    const repository = Option.flatMap(String.match(IN_REPOSITORY)(rest), (found) =>
      Option.fromNullishOr(found.groups?.repository),
    );

    return Option.some(
      Token.Named({
        line,
        text: match[0],
        path: groups.path,
        range: rangeOf(groups.first, groups.last),
        pin,
        repository,
      }),
    );
  }

  return Option.map(rangeOf(groups.bareFirst, groups.bareLast), (range) =>
    Token.Bare({ line, text: match[0], range, pin }),
  );
};

// A list item, heading or table row starts a paragraph of its own, as Markdown reads it.
const BLOCK_START = /^\s*(?:[-*+]\s|\d+\.\s|#|\|)/;

// Splits a Markdown document into paragraphs and reads each paragraph's citations in order.
const paragraphsOf = (text: string): ReadonlyArray<ReadonlyArray<Token>> => {
  const lines = String.split("\n")(text);

  const blocks = Array.reduce(
    lines,
    {
      done: Array.empty<{ readonly start: number; readonly text: string }>(),
      start: 1,
      current: Array.empty<string>(),
    },
    (state, content, index) => {
      const done = Array.isReadonlyArrayNonEmpty(state.current)
        ? Array.append(state.done, { start: state.start, text: Array.join(state.current, "\n") })
        : state.done;

      if (String.isEmpty(String.trim(content))) {
        return { done, start: index + 2, current: Array.empty<string>() };
      }

      return BLOCK_START.test(content)
        ? { done, start: index + 1, current: Array.of(content) }
        : { ...state, current: Array.append(state.current, content) };
    },
  );

  const all = Array.isReadonlyArrayNonEmpty(blocks.current)
    ? Array.append(blocks.done, { start: blocks.start, text: Array.join(blocks.current, "\n") })
    : blocks.done;

  return Array.map(all, ({ start, text: paragraph }) =>
    Array.getSomes(
      Array.map(Array.fromIterable(String.matchAll(TOKEN)(paragraph)), (match) => tokenOf(paragraph, start, match)),
    ),
  );
};

const decodeVersion = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ version: Schema.String })));

const countLines = (content: string): number => {
  const breaks = Array.length(String.split("\n")(content)) - 1;

  return String.endsWith("\n")(content) || String.isEmpty(content) ? breaks : breaks + 1;
};

// The checkout a citation is read against: its root and its tracked files, `repos/` included.
export type Tree = { readonly root: string; readonly tracked: ReadonlyArray<string> };

export class TrackedFilesUnavailable extends Schema.TaggedError<
  TrackedFilesUnavailable,
  { readonly brand: unique symbol }
>()("TrackedFilesUnavailable", { root: Schema.String, exitCode: Schema.Int, stderr: Schema.String }) {
  override get message() {
    return `git ls-files in ${this.root} exited ${this.exitCode}: ${String.trim(this.stderr)}`;
  }
}

// `git ls-files -s` prints `<mode> <object> <stage>\t<path>`; mode 120000 is a symbolic link, such as CLAUDE.md.
const ENTRY = /^(?<mode>\d+) [0-9a-f]+ \d\t(?<file>.+)$/s;

// Every file tracked in the checkout at `root`, read by git there, whatever the process's working directory.
export const listTracked = Effect.fn("Citations.listTracked")(function* (root: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;

  const command = ChildProcess.make("git", ["ls-files", "-s", "-z"], {
    cwd: root,
    env: { GIT_CEILING_DIRECTORIES: path.dirname(root) },
    extendEnv: true,
  });

  const [stdout, stderr, exitCode] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) =>
      Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ),
    ),
  );

  if (exitCode !== 0) {
    return yield* TrackedFilesUnavailable.make({ root, exitCode, stderr });
  }

  const entries = Array.filter(String.split("\0")(stdout), (entry) => !String.isEmpty(entry));

  return yield* Effect.forEach(
    entries,
    (entry) => {
      const parsed = Option.flatMap(String.match(ENTRY)(entry), ({ groups }) =>
        Option.map(Option.fromNullishOr(groups?.file), (file) => ({ link: groups?.mode === "120000", file })),
      );

      return Option.match(parsed, {
        onNone: () => Effect.die(`git ls-files -s printed an entry without a path: ${entry}`),
        onSome: Effect.succeed,
      });
    },
    { concurrency: 1 },
  );
});

// What a path names: tracked or installed files, several tracked paths it is the end of, no file (`within` the
// installed packages its name starts with, if any), or a place the checkout does not hold, such as the source tree of
// a package that ships only `dist`.
type Resolution = Data.TaggedEnum<{
  Found: { readonly files: Array.NonEmptyReadonlyArray<string> };
  Ambiguous: { readonly files: ReadonlyArray<string> };
  Missing: { readonly within: ReadonlyArray<string> };
  OutOfReach: {};
}>;

const Resolution = Data.taggedEnum<Resolution>();

type State = {
  // The directories of the files named so far in the paragraph, nearest first; `None` for one out of reach.
  readonly context: ReadonlyArray<Option.Option<string>>;
  // The file named closest before, for a bare `:N`.
  readonly named: Option.Option<Resolution>;
  readonly outcomes: ReadonlyArray<Outcome>;
};

const initial: State = { context: [], named: Option.none(), outcomes: [] };

export const check = Effect.fn("Citations.check")(function* (
  { root, tracked }: Tree,
  documents: ReadonlyArray<string>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const isTracked = (relative: string) => Array.contains(tracked, relative);

  const keep = <E>(items: ReadonlyArray<string>, predicate: (item: string) => Effect.Effect<boolean, E>) =>
    Effect.map(
      Effect.forEach(
        items,
        (item) => Effect.map(predicate(item), (kept) => (kept ? Option.some(item) : Option.none())),
        { concurrency: 1 },
      ),
      Array.getSomes,
    );

  const typeOf = (relative: string) =>
    fs.stat(path.join(root, relative)).pipe(
      Effect.map((info) => info.type),
      Effect.option,
    );

  const isFile = (relative: string) =>
    Effect.map(
      typeOf(relative),
      Option.exists((type) => type === "File"),
    );

  const isDirectory = (relative: string) =>
    Effect.map(
      typeOf(relative),
      Option.exists((type) => type === "Directory"),
    );

  // A path tracked in the index names no file once the working tree has lost it, as after `rm` without `git rm`.
  const isTrackedFile = (relative: string) => (isTracked(relative) ? isFile(relative) : Effect.succeed(false));

  const lineCount = (relative: string) => Effect.map(fs.readFileString(path.join(root, relative)), countLines);

  const workspaces = Function.pipe(
    tracked,
    Array.filter((file) => String.endsWith("/package.json")(file) && !String.startsWith("repos/")(file)),
    Array.map((file) => path.dirname(file)),
  );

  // The checkout's own top-level folders, such as `apps` and `docs`: a path under one is never out of reach.
  const topFolders = Array.dedupe(
    Array.getSomes(
      Array.map(tracked, (file) => Option.map(String.indexOf("/")(file), (slash) => String.slice(0, slash)(file))),
    ),
  );

  const isUnderTopFolder = (relative: string) =>
    Array.some(topFolders, (folder) => String.startsWith(`${folder}/`)(relative));

  const packageRoots = Array.flatten([
    ["node_modules"],
    Array.map(workspaces, (workspace) => path.join(workspace, "node_modules")),
    ["node_modules/.pnpm/node_modules"],
  ]);

  const ancestors = (directory: string): ReadonlyArray<string> =>
    Array.unfold(directory, (current) =>
      current === "." || String.isEmpty(current) ? Option.none() : Option.some([current, path.dirname(current)]),
    );

  // A path that starts with an installed package's name, such as `effect/src/Schema.ts`: `Found` with its files, or,
  // when the package lacks the file, what the path names if no Pourover file matches it either. `None` when the path
  // does not start with an installed package's name.
  const inPackage = Effect.fnUntraced(function* (relative: string) {
    const segments = String.split("/")(relative);
    const width = String.startsWith("@")(relative) ? 2 : 1;

    if (Array.length(segments) <= width) {
      return Option.none<Resolution>();
    }

    const name = Array.join(Array.map(Array.take(segments, width), String.replace(/(?<=.)@.*$/, "")), "/");

    // `..` and the empty name of `/x.json` would read `node_modules/..`, the checkout itself, as a package.
    if (Array.some(String.split("/")(name), (segment) => segment === "" || segment === "." || segment === "..")) {
      return Option.none<Resolution>();
    }

    const rest = Array.join(Array.drop(segments, width), "/");
    const installed = yield* keep(packageRoots, (packageRoot) => isDirectory(path.join(packageRoot, name)));

    if (!Array.isReadonlyArrayNonEmpty(installed)) {
      return Option.none<Resolution>();
    }

    const files = yield* keep(
      Array.map(installed, (packageRoot) => path.join(packageRoot, name, rest)),
      isFile,
    );

    if (Array.isReadonlyArrayNonEmpty(files)) {
      return Option.some(Resolution.Found({ files }));
    }

    // A file at the package's root is checkable; a folder the package does not ship, such as `src`, is not.
    const top = Array.getUnsafe(segments, width);
    const atRoot = Array.length(segments) === width + 1;

    const shipped = yield* keep(installed, (packageRoot) =>
      Effect.map(typeOf(path.join(packageRoot, name, top)), Option.isSome),
    );

    return Option.some(
      atRoot || Array.isReadonlyArrayNonEmpty(shipped)
        ? Resolution.Missing({ within: Array.map(installed, (packageRoot) => path.join(packageRoot, name)) })
        : Resolution.OutOfReach(),
    );
  });

  const besideContext = Effect.fnUntraced(function* (relative: string, context: State["context"]) {
    const directories = Array.flatMap(Array.getSomes(context), ancestors);

    const found = yield* keep(
      Array.map(directories, (directory) => path.join(directory, relative)),
      isFile,
    );

    return Array.head(found);
  });

  const ending = (files: ReadonlyArray<string>): Option.Option<Resolution> => {
    if (!Array.isReadonlyArrayNonEmpty(files)) {
      return Option.none();
    }

    return Option.some(Array.length(files) === 1 ? Resolution.Found({ files }) : Resolution.Ambiguous({ files }));
  };

  const resolve = Effect.fnUntraced(function* (
    token: Data.TaggedEnum.Value<Token, "Named">,
    context: State["context"],
  ) {
    const raw = String.startsWith("./")(token.path) ? String.slice(2)(token.path) : token.path;
    const viaNodeModules = String.startsWith("node_modules/")(raw);
    const relative = viaNodeModules ? String.slice(String.length("node_modules/"))(raw) : raw;

    const qualified = yield* keep(
      Array.fromOption(Option.map(token.repository, (repository) => path.join(repository, relative))),
      isTrackedFile,
    );

    if (Array.isReadonlyArrayNonEmpty(qualified)) {
      return Resolution.Found({ files: qualified });
    }

    const direct = yield* isTrackedFile(relative);

    if (!viaNodeModules && direct) {
      return Resolution.Found({ files: [relative] });
    }

    const packaged = yield* inPackage(relative);

    if (Option.isSome(packaged) && Resolution.$is("Found")(packaged.value)) {
      return packaged.value;
    }

    const beside = yield* besideContext(relative, context);

    if (Option.isSome(beside)) {
      return Resolution.Found({ files: [beside.value] });
    }

    const suffixed = yield* keep(Array.filter(tracked, String.endsWith(`/${relative}`)), isFile);
    const own = Array.filter(suffixed, (file) => !String.startsWith("repos/")(file));
    const vendored = Array.filter(suffixed, String.startsWith("repos/"));

    const ended = Option.orElse(ending(own), () => ending(vendored));

    if (Option.isSome(ended)) {
      return ended.value;
    }

    if (Option.isSome(packaged)) {
      return packaged.value;
    }

    return Array.some(context, Option.isNone) && !isUnderTopFolder(relative)
      ? Resolution.OutOfReach()
      : Resolution.Missing({ within: [] });
  });

  // The version in the nearest `package.json` at or above `directory` that holds one.
  const versionAt = Effect.fnUntraced(function* (directory: string) {
    const manifests = yield* keep(
      Array.map(ancestors(directory), (folder) => path.join(folder, "package.json")),
      isFile,
    );

    const versions = yield* Effect.forEach(
      manifests,
      (manifest) =>
        Effect.flatMap(fs.readFileString(path.join(root, manifest)), (content) =>
          Effect.option(Effect.map(decodeVersion(content), ({ version }) => version)),
        ),
      { concurrency: 1 },
    );

    return Array.head(Array.getSomes(versions));
  });

  const isAt = (pin: Pin) => (directory: string) =>
    Pin.$match(pin, {
      Release: ({ version: pinned }) =>
        Effect.map(
          versionAt(directory),
          Option.exists((version) => version === pinned || String.endsWith(`-${pinned}`)(version)),
        ),
      Commit: () => Effect.succeed(false),
    });

  // What a citation pinned to `pin` names at that version: the resolution, narrowed to the files and packages at it,
  // or `None` when none is installed at it.
  const atVersion = (resolution: Resolution, pin: Pin) => {
    const filesAt = (files: ReadonlyArray<string>) => keep(files, (file) => isAt(pin)(path.dirname(file)));

    return Resolution.$match(resolution, {
      Found: ({ files }) =>
        Effect.map(filesAt(files), (kept) =>
          Array.isReadonlyArrayNonEmpty(kept) ? Option.some(Resolution.Found({ files: kept })) : Option.none(),
        ),
      Ambiguous: ({ files }) => Effect.map(filesAt(files), ending),
      Missing: ({ within }) =>
        Effect.map(keep(within, isAt(pin)), (kept) =>
          Array.isReadonlyArrayNonEmpty(kept) ? Option.some(resolution) : Option.none(),
        ),
      OutOfReach: () => Effect.succeedNone,
    });
  };

  const judge = Effect.fnUntraced(function* (
    document: string,
    citation: {
      readonly line: number;
      readonly text: string;
      readonly range: Range;
      readonly pin: Option.Option<Pin>;
    },
    named: Resolution,
    outOfReach: SkipKind,
  ) {
    const { line, text, range } = citation;

    if (range.first < 1 || range.last < range.first) {
      return Outcome.Read({ finding: Option.some(Finding.NoLines({ document, line, citation: text })) });
    }

    const pinned = yield* Option.match(citation.pin, {
      onNone: () => Effect.succeedSome(named),
      onSome: (pin) => atVersion(named, pin),
    });

    if (Option.isNone(pinned)) {
      return Outcome.Skipped({ kind: "pinned" });
    }

    return yield* Resolution.$match(pinned.value, {
      Found: ({ files }) =>
        Effect.map(Effect.forEach(files, lineCount, { concurrency: 1 }), (counts) => {
          const lines = Array.reduce(counts, 0, Order.max(Order.Number));

          return Outcome.Read({
            finding:
              lines >= range.last
                ? Option.none()
                : Option.some(Finding.PastEnd({ document, line, citation: text, lines })),
          });
        }),
      Ambiguous: ({ files }) =>
        Effect.succeed(
          Outcome.Read({ finding: Option.some(Finding.Ambiguous({ document, line, citation: text, files })) }),
        ),
      Missing: () =>
        Effect.succeed(Outcome.Read({ finding: Option.some(Finding.Missing({ document, line, citation: text })) })),
      OutOfReach: () => Effect.succeed(Outcome.Skipped({ kind: outOfReach })),
    });
  });

  const step = (document: string) =>
    Effect.fnUntraced(function* (state: State, token: Token) {
      if (Token.$is("Package")(token)) {
        const installed = yield* keep(packageRoots, (packageRoot) => isDirectory(path.join(packageRoot, token.name)));

        return {
          ...state,
          context: Array.appendAll(
            Array.map(installed, (packageRoot) => Option.some(path.join(packageRoot, token.name))),
            state.context,
          ),
        };
      }

      if (Token.$is("Bare")(token)) {
        const orphan = Outcome.Read({
          finding: Option.some(Finding.Orphan({ document, line: token.line, citation: token.text })),
        });

        const outcome = yield* Option.match(state.named, {
          onNone: () => Effect.succeed(orphan),
          onSome: (resolution) => judge(document, token, resolution, "bare after out of reach"),
        });

        return { ...state, outcomes: Array.append(state.outcomes, outcome) };
      }

      const resolution = yield* resolve(token, state.context);

      const directory = Resolution.$match(resolution, {
        Found: ({ files }) => Array.map(Array.take(files, 1), (file) => Option.some(path.dirname(file))),
        Ambiguous: ({ files }) => Array.map(Array.take(files, 1), (file) => Option.some(path.dirname(file))),
        Missing: () => Array.empty<Option.Option<string>>(),
        OutOfReach: () => Array.of(Option.none<string>()),
      });

      const outcome = yield* Option.match(token.range, {
        onNone: () => Effect.succeed(Option.none<Outcome>()),
        onSome: (range) => Effect.asSome(judge(document, { ...token, range }, resolution, "out of reach")),
      });

      return {
        context: Array.appendAll(directory, state.context),
        named: Option.some(resolution),
        outcomes: Array.appendAll(state.outcomes, Array.fromOption(outcome)),
      };
    });

  const perDocument = Effect.fnUntraced(function* (document: string) {
    const text = yield* fs.readFileString(path.join(root, document));

    const outcomes = yield* Effect.forEach(
      paragraphsOf(text),
      (tokens) =>
        Effect.map(
          Effect.reduce(tokens, () => initial, step(document)),
          (state) => state.outcomes,
        ),
      { concurrency: 1 },
    );

    return Array.flatten(outcomes);
  });

  // A document the working tree has lost holds no citation to read.
  const present = yield* keep(documents, isFile);
  const perDocumentOutcomes = yield* Effect.forEach(present, perDocument, { concurrency: 1 });
  const outcomes = Array.flatten(perDocumentOutcomes);
  const read = Array.filter(outcomes, Outcome.$is("Read"));
  const skipped = Array.filter(outcomes, Outcome.$is("Skipped"));
  const count = (kind: SkipKind) => Array.length(Array.filter(skipped, (outcome) => outcome.kind === kind));

  return {
    findings: Array.getSomes(Array.map(read, ({ finding }) => finding)),
    read: Array.length(read),
    skipped: {
      pinned: count("pinned"),
      "out of reach": count("out of reach"),
      "bare after out of reach": count("bare after out of reach"),
    },
  } satisfies Report;
});
