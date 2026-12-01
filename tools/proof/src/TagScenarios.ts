import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import { gitLine, repositoryLocalEnvironment } from "./Git.ts";
import { type LockTimings, holdHeavyRunLock } from "./HeavyRunLock.ts";
import { changesFromHead, isUnchanged, stageOf, stopWithin } from "./LocalRun.ts";
import { type PushedRef, pushedRefs } from "./LocalVerify.ts";
import { interruptedStage } from "./messages.ts";
import { stopTree } from "./processes.ts";

export class FullScenariosFailed extends Schema.TaggedError<FullScenariosFailed, { readonly brand: unique symbol }>()(
  "FullScenariosFailed",
  { tags: Schema.Array(Schema.String), exitCode: Schema.Int },
) {}

/** A pushed tag names a commit other than the checkout's, which is the one the full scenarios would run on. */
export class TagNotAtHead extends Schema.TaggedError<TagNotAtHead, { readonly brand: unique symbol }>()(
  "TagNotAtHead",
  { tag: Schema.String, commit: Schema.String, head: Schema.String },
) {}

/** The checkout differs from HEAD, so the full scenarios would not run the tagged commit's files. */
export class TagTreeDirty extends Schema.TaggedError<TagTreeDirty, { readonly brand: unique symbol }>()(
  "TagTreeDirty",
  {
    tags: Schema.Array(Schema.String),
    root: Schema.String,
    entries: Schema.String,
    hidden: Schema.Array(Schema.String),
  },
) {}

/** The tags git's pre-push lines push, by the destination's ref name. A deleted tag pushes no commit, so it is not one. */
export const pushedTags = (input: string): ReadonlyArray<PushedRef> =>
  Array.filter(pushedRefs(input).refs, ({ ref }) => String.startsWith("refs/tags/")(ref));

/**
 * The pre-push gate for a production release: when the push carries a tag, runs the shared scenarios' full mode on
 * local workerd (`pnpm test:scenarios:full`) in `root` and fails when it fails, so git refuses the push. It runs only
 * on the commit every pushed tag names, in a clean checkout of it, under the heavy-run lock `pnpm proof run local`
 * takes and in a stage of its own. A push of branches alone runs nothing.
 */
export const runFullScenariosOnTag = Effect.fnUntraced(function* ({
  root,
  input,
  lockFile,
  timings,
}: {
  readonly root: string;
  readonly input: string;
  readonly lockFile: string;
  readonly timings: LockTimings;
}) {
  const pushed = pushedTags(input);
  const tags = Array.map(pushed, ({ ref }) => ref);

  if (!Array.isReadonlyArrayNonEmpty(tags)) {
    return yield* Console.error("proof: no tag in this push, so the full scenarios do not run");
  }

  const head = yield* gitLine({ root, args: ["rev-parse", "HEAD"] });

  // git sends an annotated tag's own object, so each is peeled to the commit it names.
  for (const { ref, commit } of pushed) {
    const named = yield* gitLine({ root, args: ["rev-parse", "--verify", "--quiet", `${commit}^{commit}`] });

    if (named !== head) {
      return yield* TagNotAtHead.make({ tag: ref, commit: named, head });
    }
  }

  const changes = yield* changesFromHead(root);

  if (!isUnchanged(changes)) {
    return yield* TagTreeDirty.make({ tags, root, ...changes });
  }

  yield* Console.error(
    `proof: ${Array.join(tags, ", ")} pushed, so the full scenarios run first: pnpm test:scenarios:full`,
  );

  const lock = yield* holdHeavyRunLock({ file: lockFile, root, commit: head, timings });
  const stage = yield* stageOf();
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  // As pnpm proof run local starts a suite: in its own process group, under its own stage, with NO_DESTROY cleared so
  // the stack is torn down.
  const command = ChildProcess.make("pnpm", ["test:scenarios:full"], {
    cwd: root,
    env: { ...repositoryLocalEnvironment, CI: "1", ALCHEMY_TEST_STAGE: stage, NO_DESTROY: undefined },
    extendEnv: true,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    forceKillAfter: stopWithin,
  });

  const exitCode = yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(command);

      yield* lock.running({ group: Option.some(handle.pid) });

      return yield* handle.exitCode.pipe(Effect.onInterrupt(() => stopTree({ leader: handle.pid, stopWithin })));
    }),
  ).pipe(Effect.onInterrupt(() => Console.error(interruptedStage(stage))));

  if (exitCode !== 0) {
    return yield* FullScenariosFailed.make({ tags, exitCode });
  }

  return yield* Console.error("proof: the full scenarios passed");
});
