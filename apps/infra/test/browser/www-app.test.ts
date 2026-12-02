import * as Alchemy from "alchemy";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";

import * as Test from "@alchemy.run/test/Vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect } from "@effect/vitest";

import { awaitAppReady } from "../local/www-app/awaitAppReady.ts";
import { destroyUnlessKept } from "../Scenario.ts";
import { browserStack, playwrightAgainst, playwrightRunner, providers } from "./BrowserStack.ts";
import { PlaywrightReport, ranIn } from "./projectRuns.ts";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers,
  state: Alchemy.localState(),
  dev: true,
});

const Stack = browserStack({ builtApp: true });

// Alchemy keeps the stack's state, bundles and workerd's Durable Object storage in `.alchemy` under the working
// directory, read when each hook builds its runtime (`AlchemyContext.ts:39-52` in repos/alchemy/packages/alchemy/src,
// `LocalRuntime.ts:73-77` in repos/alchemy/packages/cloudflare/src). workerd syncs each Durable Object commit to disk
// on the one thread that serves the Onboarding Worker, so a disk busy with other writes stalls the stack for seconds
// (docs/guides/browser-tests.md section 2). So this hook makes a fresh folder under the OS temp folder the working
// directory before the next hook deploys. Closing the stack's scope, after the destroy, moves back and removes it.
const workFolder = beforeAll(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-browser-" });

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const previous = process.cwd();

        process.chdir(folder);

        return previous;
      }),
      (previous) => Effect.sync(() => process.chdir(previous)),
    );
  }),
);

const stack = beforeAll(
  Effect.andThen(workFolder, deploy(Stack)).pipe(
    Effect.flatMap(({ app, built }) =>
      built === undefined
        ? Effect.die("the browser stack was asked for its built app and returned no URL for it")
        : Effect.as(Effect.all([awaitAppReady(app), awaitAppReady(built)], { concurrency: 1 }), { app, built }),
    ),
  ),
  { timeout: 300_000 },
);

afterAll(destroyUnlessKept(destroy(Stack)), { timeout: 120_000 });

test(
  "the www-app passes its Playwright suite in Chromium against the local stack",
  Effect.gen(function* () {
    const { app, built } = yield* stack;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const runner = yield* playwrightRunner;
    const folder = yield* fs.makeTempDirectoryScoped({ prefix: "pourover-browser-report-" });
    const report = path.join(folder, "report.json");

    const exitCode = yield* spawner.exitCode(playwrightAgainst({ runner, app, built, report }));

    expect(exitCode).toBe(0);

    // playwright.config.ts defines the `built` project only when it is given the built app's URL, so a run without it
    // would pass with that project left out.
    const text = yield* fs.readFileString(report);
    const ran = yield* Schema.decodeEffect(PlaywrightReport)(text);

    expect(ranIn(ran, "built"), "the `built` project ran no test against the production client build").toBeGreaterThan(
      0,
    );
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this test is the entry point that starts the Playwright runner; it provides Node's process spawner there.
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  { timeout: 600_000 },
);
