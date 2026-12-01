import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { chromium } from "@playwright/test";

import { interruptOnHangup } from "@pourover/proof/interruptOnHangup";

import { playwrightAgainst, playwrightRunner, serveBrowserStack } from "./BrowserStack.ts";
import { removeShots, shotsFolder, shotsIn } from "./shotFiles.ts";
import { recordingGroups } from "./StageLock.ts";

class ChromiumMissing extends Schema.TaggedError<ChromiumMissing, { readonly brand: unique symbol }>()(
  "ChromiumMissing",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "pnpm shots cannot start Chromium. Download its headless shell once with `pnpm --filter @pourover/infra exec playwright install --only-shell chromium`, then run it again.";
  }
}

class ChromiumNotClosed extends Schema.TaggedError<ChromiumNotClosed, { readonly brand: unique symbol }>()(
  "ChromiumNotClosed",
  { cause: Schema.Defect() },
) {
  override get message() {
    return "pnpm shots started Chromium to check it, but could not close it again.";
  }
}

class ShotCasesFailed extends Schema.TaggedError<ShotCasesFailed, { readonly brand: unique symbol }>()(
  "ShotCasesFailed",
  { exitCode: Schema.Finite },
) {
  override get message() {
    return `The screenshot cases exited with code ${this.exitCode}; Playwright printed the failing case above. A failed case keeps its trace under apps/infra/test/browser/test-results/.`;
  }
}

class NoShotsWritten extends Schema.TaggedError<NoShotsWritten, { readonly brand: unique symbol }>()("NoShotsWritten", {
  folder: Schema.String,
}) {
  override get message() {
    return `The screenshot cases passed but wrote no <width>-<screen>.png into ${this.folder}. A case tagged @shot takes its screenshots with the \`shoot\` fixture (apps/infra/test/browser/fixtures.ts).`;
  }
}

// Launch Chromium once before the minute-long deploy, so a missing browser fails first, with the command that fixes it.
// Only a failed launch is ChromiumMissing; the browser is closed however the check ends.
const checkChromium = Effect.acquireUseRelease(
  Effect.tryPromise({ try: () => chromium.launch(), catch: (cause) => ChromiumMissing.make({ cause }) }),
  () => Effect.void,
  (browser) => Effect.tryPromise({ try: () => browser.close(), catch: (cause) => ChromiumNotClosed.make({ cause }) }),
);

// `pnpm shots`: the browser suite's `@shot` cases against its local stack, writing `shots/<width>-<screen>.png`.
const shots = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const folder = yield* shotsFolder;

  // Both fail before the deploy: Playwright's runner and Chromium.
  const runner = yield* playwrightRunner;

  yield* checkChromium;
  yield* fs.makeDirectory(folder, { recursive: true });
  yield* removeShots(folder);

  // A run that ends early leaves no picture behind, so shots/ never holds a partial set that reads as this commit's.
  const removePartial = Effect.gen(function* () {
    const removed = yield* removeShots(folder);

    if (removed > 0) {
      yield* Console.error(`pnpm shots did not finish, so it removed the ${removed} screenshots it wrote from shots/.`);
    }
  }).pipe(Effect.ignore);

  const run = Effect.gen(function* () {
    const { app, lock } = yield* serveBrowserStack("browser-shots");

    const exitCode = yield* spawner
      .exitCode(playwrightAgainst({ runner, app, shotsDir: folder }))
      .pipe(recordingGroups(lock));

    if (exitCode !== 0) {
      return yield* ShotCasesFailed.make({ exitCode });
    }

    const written = yield* shotsIn(folder);

    if (!Array.isReadonlyArrayNonEmpty(written)) {
      return yield* NoShotsWritten.make({ folder });
    }

    return written;
  }).pipe(
    Effect.scoped,
    Effect.onError(() => removePartial),
  );

  const written = yield* run;

  yield* Console.log(`\nWrote ${written.length} screenshots:`);

  return yield* Effect.forEach(written, (name) => Console.log(`shots/${name}`), { concurrency: 1, discard: true });
});

// oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- this module is a command's entry point under test/, where the suite's stack and cases live; nothing runs it inside Vitest.
NodeRuntime.runMain(shots.pipe(interruptOnHangup, Effect.provide([NodeServices.layer, SecureRandom.layerWebCrypto])));
