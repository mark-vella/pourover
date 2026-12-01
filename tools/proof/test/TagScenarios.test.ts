import * as Array from "effect/Array";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { gitLine, runGit } from "../src/Git.ts";
import { pushedTags } from "../src/TagScenarios.ts";
import { commitFiles, makeRepo, writeFiles } from "./support/gitRepo.ts";
import { killGroup } from "./support/processes.ts";

const commit = "1111111111111111111111111111111111111111";

const remoteCommit = "2222222222222222222222222222222222222222";

const tagObject = "3333333333333333333333333333333333333333";

const deleted = "0000000000000000000000000000000000000000";

const branchPush = `refs/heads/t3/x ${commit} refs/heads/t3/x ${remoteCommit}\n`;

const tagPush = `refs/tags/v1.2.0 ${commit} refs/tags/v1.2.0 ${deleted}\n`;

const tagDeletion = `(delete) ${deleted} refs/tags/v1.1.0 ${remoteCommit}\n`;

// A local branch pushed to a tag of the remote's, and a local tag pushed to a branch of it: the destination decides.
const branchToTag = `refs/heads/x ${commit} refs/tags/v2 ${deleted}\n`;

const tagToBranch = `refs/tags/v3 ${commit} refs/heads/y ${deleted}\n`;

// git sends an annotated tag's own object, not the commit it names.
const annotatedTag = `refs/tags/v4 ${tagObject} refs/tags/v4 ${deleted}\n`;

// git push --tags sends one line per tag.
const twoTags = `refs/tags/v5 ${commit} refs/tags/v5 ${deleted}\nrefs/tags/v6 ${remoteCommit} refs/tags/v6 ${deleted}\n`;

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const PrePushJob = Schema.Struct({
  name: Schema.String,
  run: Schema.String,
  use_stdin: Schema.optional(Schema.Boolean),
});

const Hooks = Schema.Struct({
  "pre-commit": Schema.Struct({ jobs: Schema.Array(Schema.Struct({ run: Schema.String })) }),
  "pre-push": Schema.Struct({ piped: Schema.Boolean, jobs: Schema.Array(PrePushJob) }),
});

const decodeHooks = Schema.decodeEffect(Schema.fromJsonString(Hooks));

// What the fixture's full run saw: its stage, whether the heavy-run lock was held, NO_DESTROY and its process id.
const FullRun = Schema.Struct({
  stage: Schema.String,
  locked: Schema.Boolean,
  noDestroy: Schema.NullOr(Schema.String),
  pid: Schema.Int,
});

const decodeFullRun = Schema.decodeEffect(Schema.fromJsonString(FullRun));

const repositoryRoot = Path.Path.pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("../../../", import.meta.url))),
);

const spawnText = Effect.fnUntraced(function* (command: ChildProcess.Command) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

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

  return { stdout, stderr, exitCode };
});

// The fixture's `test:scenarios:full`: records what it saw in full-ran.json, then exits with its argument, or runs until
// it is stopped when the argument is negative.
const fullScript = `const fs = require("node:fs");
const lock = require("node:path").join(process.env.XDG_STATE_HOME, "pourover-proof", "heavy-run.lock");
const seen = { stage: process.env.ALCHEMY_TEST_STAGE, locked: fs.existsSync(lock), noDestroy: process.env.NO_DESTROY ?? null, pid: process.pid };
fs.writeFileSync("full-ran.json", JSON.stringify(seen));
const exit = Number(process.argv[2]);
if (exit < 0) setInterval(() => {}, 1000); else process.exit(exit);
`;

// A throwaway repository whose \`test:scenarios:full\` runs fullScript, and a state folder for its heavy-run lock.
const fixture = Effect.fnUntraced(function* (fullExit: number) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const manifest = yield* encodeJson({
    name: "tag-scenarios-fixture",
    private: true,
    scripts: { "test:scenarios:full": `node full.js ${fullExit}` },
  });

  const repo = yield* makeRepo({ "package.json": `${manifest}\n`, "full.js": fullScript });
  const state = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-proof-tag-state-" });

  return { ...repo, state, lockFile: path.join(state, "pourover-proof", "heavy-run.lock") };
});

type Fixture = Effect.Success<ReturnType<typeof fixture>>;

const gate = Effect.fnUntraced(function* (repo: Fixture) {
  const path = yield* Path.Path;
  const main = yield* path.fromFileUrl(new URL("../src/main.ts", import.meta.url));

  return ChildProcess.make("node", [main, "scenarios-on-tag"], {
    cwd: repo.root,
    // NO_DESTROY is set here so the test sees the gate clear it.
    env: { XDG_STATE_HOME: repo.state, NO_DESTROY: "1" },
    extendEnv: true,
  });
});

const fullRunOf = Effect.fnUntraced(function* (repo: Fixture) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const text = yield* fs.readFileString(path.join(repo.root, "full-ran.json")).pipe(Effect.option);

  return yield* Option.match(text, {
    onNone: () => Effect.succeed(Option.none<typeof FullRun.Type>()),
    onSome: (found) => Effect.asSome(decodeFullRun(found)),
  });
});

// \`pnpm proof scenarios-on-tag\` in the fixture, given git's pre-push lines on stdin. It reports what the full run saw,
// whether the lock was left behind, and what the gate printed.
const prePushIn = Effect.fnUntraced(function* (repo: Fixture, lines: string) {
  const fs = yield* FileSystem.FileSystem;
  const command = yield* gate(repo);

  const result = yield* spawnText(
    ChildProcess.make(command.command, command.args, {
      ...command.options,
      stdin: Stream.make(new TextEncoder().encode(lines)),
    }),
  );

  const fullRun = yield* fullRunOf(repo);
  const lockLeft = yield* fs.exists(repo.lockFile);

  return { fullRun, lockLeft, exitCode: result.exitCode, stderr: result.stderr };
});

const tagLine = (tag: string, object: string) => `refs/tags/${tag} ${object} refs/tags/${tag} ${deleted}\n`;

const runStage = /^test_[a-z0-9_-]+_[0-9a-f]{8}$/u;

describe("the shared scenarios' full mode on a tag push", () => {
  it("reads only the tags a push sends to, not its branches or a deleted tag", () => {
    expect({
      branch: pushedTags(branchPush),
      tag: pushedTags(tagPush),
      deletion: pushedTags(tagDeletion),
      branchToTag: pushedTags(branchToTag),
      tagToBranch: pushedTags(tagToBranch),
      annotated: pushedTags(annotatedTag),
      twoTags: pushedTags(twoTags),
      mixed: pushedTags(`${branchPush}${tagPush}${tagDeletion}${tagToBranch}`),
    }).toStrictEqual({
      branch: [],
      tag: [{ commit, ref: "refs/tags/v1.2.0" }],
      deletion: [],
      branchToTag: [{ commit, ref: "refs/tags/v2" }],
      tagToBranch: [],
      annotated: [{ commit: tagObject, ref: "refs/tags/v4" }],
      twoTags: [
        { commit, ref: "refs/tags/v5" },
        { commit: remoteCommit, ref: "refs/tags/v6" },
      ],
      mixed: [{ commit, ref: "refs/tags/v1.2.0" }],
    });
  });

  it.layer(NodeServices.layer)((node) => {
    node.effect(
      "lefthook's pre-push runs the tag gate with git's lines on stdin, and no hook runs the full mode itself",
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const root = yield* repositoryRoot;
          const lefthook = path.join(root, "node_modules", ".bin", "lefthook");
          const dumped = yield* spawnText(ChildProcess.make(lefthook, ["dump", "--format", "json"], { cwd: root }));
          const hooks = yield* decodeHooks(dumped.stdout);
          const prePush = hooks["pre-push"];

          const runsFull = (run: string) => String.includes("test:scenarios:full")(run);

          expect({
            exitCode: dumped.exitCode,
            piped: prePush.piped,
            gate: Array.filter(prePush.jobs, ({ run }) => run === "pnpm proof scenarios-on-tag"),
            last: Option.map(Array.last(prePush.jobs), ({ run }) => run),
            fullDirectly: Array.filter([...prePush.jobs, ...hooks["pre-commit"].jobs], ({ run }) => runsFull(run)),
          }).toStrictEqual({
            exitCode: 0,
            piped: true,
            gate: [{ name: "full-scenarios-on-tag", run: "pnpm proof scenarios-on-tag", use_stdin: true }],
            last: Option.some("pnpm proof scenarios-on-tag"),
            fullDirectly: [],
          });
        }),
      30_000,
    );

    node.effect(
      "a push of branches alone starts no full run",
      () =>
        Effect.gen(function* () {
          const repo = yield* fixture(0);
          const result = yield* prePushIn(repo, branchPush);

          expect([result.fullRun, result.exitCode]).toStrictEqual([Option.none(), 0]);
          expect(result.stderr).toContain("proof: no tag in this push, so the full scenarios do not run");
        }).pipe(Effect.scoped),
      30_000,
    );

    node.effect(
      "a tag push of HEAD runs the full scenarios first, under the heavy-run lock and a stage of its own, and passes when they pass",
      () =>
        Effect.gen(function* () {
          const repo = yield* fixture(0);
          const result = yield* prePushIn(repo, `${branchPush}${tagLine("v1.2.0", repo.commit)}`);
          const ran = Option.getOrThrow(result.fullRun);

          expect({
            exitCode: result.exitCode,
            locked: ran.locked,
            noDestroy: ran.noDestroy,
            ownStage: runStage.test(ran.stage),
            lockLeft: result.lockLeft,
          }).toStrictEqual({ exitCode: 0, locked: true, noDestroy: null, ownStage: true, lockLeft: false });
          expect(result.stderr).toContain("proof: the full scenarios passed");
        }).pipe(Effect.scoped),
      30_000,
    );

    node.effect(
      "an annotated tag of HEAD is peeled to its commit and runs the full scenarios",
      () =>
        Effect.gen(function* () {
          const repo = yield* fixture(0);
          yield* runGit({ root: repo.root, args: ["tag", "--annotate", "v2", "--message", "release"] });
          const object = yield* gitLine({ root: repo.root, args: ["rev-parse", "refs/tags/v2"] });
          const result = yield* prePushIn(repo, tagLine("v2", object));

          expect({
            annotated: object !== repo.commit,
            ran: Option.isSome(result.fullRun),
            exit: result.exitCode,
          }).toStrictEqual({ annotated: true, ran: true, exit: 0 });
        }).pipe(Effect.scoped),
      30_000,
    );

    node.effect(
      "a push whose tag names a commit other than HEAD is refused before any full run, naming the tag and both commits",
      () =>
        Effect.gen(function* () {
          const repo = yield* fixture(0);
          const older = repo.commit;
          const head = yield* commitFiles(repo.root, { "later.txt": "later\n" });
          const result = yield* prePushIn(repo, `${tagLine("v3", head)}${tagLine("v2", older)}`);

          expect([result.fullRun, result.exitCode, result.lockLeft]).toStrictEqual([Option.none(), 1, false]);
          expect(result.stderr).toContain(
            `proof: refs/tags/v2 names ${older}, but the checkout is at ${head}, and the full scenarios run on the checkout, so the push is refused.`,
          );
        }).pipe(Effect.scoped),
      30_000,
    );

    node.effect(
      "a tag push from a checkout with uncommitted changes is refused before any full run",
      () =>
        Effect.gen(function* () {
          const repo = yield* fixture(0);
          yield* writeFiles(repo.root, { "draft.txt": "not committed\n" });
          const result = yield* prePushIn(repo, tagLine("v1.2.0", repo.commit));

          expect([result.fullRun, result.exitCode]).toStrictEqual([Option.none(), 1]);
          expect(result.stderr).toContain("has changes that are not committed, so the full scenarios would not run");
          expect(result.stderr).toContain("?? draft.txt");
        }).pipe(Effect.scoped),
      30_000,
    );

    node.effect(
      "a tag push whose full scenarios fail is refused",
      () =>
        Effect.gen(function* () {
          const repo = yield* fixture(3);
          const result = yield* prePushIn(repo, tagLine("v1.2.0", repo.commit));

          expect([Option.isSome(result.fullRun), result.exitCode, result.lockLeft]).toStrictEqual([true, 1, false]);
          expect(result.stderr).toContain(
            "proof: the full scenarios failed (exit 3), so the push of refs/tags/v1.2.0 is refused",
          );
        }).pipe(Effect.scoped),
      30_000,
    );
  });

  // Live services: the case waits on a real process with a Schedule, which a TestClock would never advance.
  it.layer(NodeServices.layer, { excludeTestServices: true })((live) => {
    live.effect(
      "on Ctrl-C stops the full run, releases the lock and prints how to remove its stage's local state",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          const repo = yield* fixture(-1);
          const command = yield* gate(repo);

          const handle = yield* spawner.spawn(
            ChildProcess.make(command.command, command.args, {
              ...command.options,
              stdin: Stream.make(new TextEncoder().encode(tagLine("v1.2.0", repo.commit))),
            }),
          );

          const stderr = yield* handle.stderr.pipe(Stream.decodeText(), Stream.mkString, Effect.forkScoped);

          // Readiness: the full run has started once it wrote what it saw, every 50 ms for at most 20 seconds.
          const ran = yield* fullRunOf(repo).pipe(
            Effect.flatMap((found) => Effect.fromOption(found)),
            Effect.retry({ schedule: Schedule.spaced(Duration.millis(50)), times: 400 }),
          );

          yield* Effect.addFinalizer(() => killGroup(ran.pid));
          yield* handle.kill({ killSignal: "SIGINT" });

          const exitCode = yield* handle.exitCode;
          const printed = yield* Fiber.join(stderr);
          const lockLeft = yield* fs.exists(repo.lockFile);

          expect({ exited: exitCode !== 0, lockLeft }).toStrictEqual({ exited: true, lockLeft: false });
          expect(printed).toContain(
            `proof: interrupted. Stage ${ran.stage} keeps its Alchemy local state; remove it: rm -rf apps/infra/.alchemy/state/*/${ran.stage}`,
          );
        }).pipe(Effect.scoped),
      30_000,
    );
  });
});
