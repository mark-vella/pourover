import * as Alchemy from "alchemy";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import * as Cloudflare from "@alchemy.run/cloudflare";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as Core from "@alchemy.run/test/Core";

import ApiWorker from "@pourover/backend";
import { compatibility } from "@pourover/backend/compatibility";
import { WwwApp, wwwAppSite } from "@pourover/www-app/binding";

import StubAuthWorker from "../local/www-app/auth/worker.ts";
import { awaitAppReady } from "../local/www-app/awaitAppReady.ts";
import { builtWebsite } from "../local/www-app/builtWebsite.ts";
import * as AppUrl from "./appUrl.ts";
import StubOnboardingWorker from "./onboarding/worker.ts";
import * as StageLock from "./StageLock.ts";

/** Layer providing Cloudflare and Alchemy Domain providers for the local browser stack. */
export const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

/**
 * Declares the local browser test stack with the real gateway, Website, browser Onboarding Worker, and stub auth Worker.
 *
 * With `builtApp`, it also serves the production client build (`builtWebsite.ts`) and returns its URL as `built`, so
 * the `built` Playwright project runs under the deployed Content-Security-Policy. `www-app.test.ts` asks for it; the two
 * commands do not, because the build adds a `vite build` and a second Worker to every start.
 */
export const browserStack = (options: { readonly builtApp: boolean }) =>
  Alchemy.Stack(
    "PouroverBrowser",
    { providers, state: Alchemy.localState() },
    Effect.gen(function* () {
      const api = yield* ApiWorker.pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway against stub private Workers, as composeAuth builds it against the real ones.
        Effect.provide(StubOnboardingWorker.pipe(Layer.provideMerge(StubAuthWorker))),
      );

      const app = yield* WwwApp(api, compatibility);

      if (!options.builtApp) {
        return { app: app.url.as<string>(), built: undefined };
      }

      const built = yield* builtWebsite("BrowserWwwAppBuilt", wwwAppSite, api, compatibility);

      return { app: app.url.as<string>(), built: built.url.as<string>() };
    }),
  );

const Stack = browserStack({ builtApp: false });

type StackStep = typeof StackStep.Type;

const StackStep = Schema.Literals(["deploy", "destroy"]);

/**
 * Error raised when deploying or destroying the local browser stack fails.
 *
 * @public -- `serveBrowserStack`'s emitted declaration names it in its error channel.
 */
export class BrowserStackFailed extends Schema.TaggedError<BrowserStackFailed, { readonly brand: unique symbol }>()(
  "BrowserStackFailed",
  { step: StackStep, cause: Schema.Defect() },
) {
  override get message() {
    return `The browser stack failed to ${this.step} on local workerd; inspect the Alchemy error printed above and retry.`;
  }
}

class PlaywrightMissing extends Schema.TaggedError<PlaywrightMissing, { readonly brand: unique symbol }>()(
  "PlaywrightMissing",
  { path: Schema.String },
) {
  override get message() {
    return `Playwright's runner is not at ${this.path}. Run pnpm install, then run the command again.`;
  }
}

// `Core.toEffect` types its error as `any` (`@alchemy.run/test/src/Core.ts:558-563`); name which step it came from.
const failedAt =
  (step: StackStep) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, (cause) => BrowserStackFailed.make({ step, cause }));

/** Effect resolving this workspace's installed Playwright binary, failing with `PlaywrightMissing` when absent. */
export const playwrightRunner = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* path.fromFileUrl(new URL("../../node_modules/.bin/playwright", import.meta.url));

  yield* fs.exists(runner).pipe(
    Effect.filterOrFail(
      (installed) => installed,
      () => PlaywrightMissing.make({ path: runner }),
    ),
  );

  return runner;
});

/**
 * Builds a Playwright child process targeting `app`, with optional production build URL, screenshot folder, and JSON report path.
 */
export const playwrightAgainst = (options: {
  readonly runner: string;
  readonly app: string;
  readonly built?: string | undefined;
  readonly shotsDir?: string | undefined;
  readonly report?: string | undefined;
}) =>
  ChildProcess.make(
    options.runner,
    options.report === undefined
      ? ["test", "--config", "playwright.config.ts"]
      : ["test", "--config", "playwright.config.ts", "--reporter=list,json"],
    {
      cwd: import.meta.dirname,
      env: {
        [AppUrl.APP_URL]: options.app,
        [AppUrl.BUILT_APP_URL]: options.built,
        [AppUrl.SHOTS_DIR]: options.shotsDir,
        PLAYWRIGHT_JSON_OUTPUT_FILE: options.report,
      },
      extendEnv: true,
      stdout: "inherit",
      stderr: "inherit",
    },
  );

/**
 * Makes `folder` the working directory until the scope closes, then moves back.
 *
 * Alchemy keeps the stack's state, bundles and workerd's Durable Object storage in `.alchemy` under the working
 * directory (AlchemyContextLive, repos/alchemy/packages/alchemy/src/AlchemyContext.ts:39-52;
 * repos/alchemy/packages/cloudflare/src/LocalRuntime.ts:73-77), and the deploy builds that layer itself
 * (repos/alchemy/packages/alchemy/src/EvalStack.ts:38-50), so the `dotAlchemy` option is not seen there.
 */
export const workIn = Effect.fnUntraced(function* (folder: string) {
  const path = yield* Path.Path;

  return yield* Effect.acquireRelease(
    Effect.sync(() => {
      const previous = path.resolve();

      process.chdir(folder);

      return previous;
    }),
    (previous) => Effect.sync(() => process.chdir(previous)),
  );
});

/**
 * Deploys {@link Stack} on local workerd under `stage`, with its own Alchemy folder, and waits until the app answers
 * through the gateway.
 *
 * Takes the stage lock (`StageLock.ts`) first, so a second run of the same stage is refused and a run killed with
 * SIGKILL is cleared. Closing the scope destroys the stack, stops the dev sidecar, and removes the stage's folder
 * and lock. The deploy and readiness wait are interruptible so Ctrl+C triggers teardown immediately.
 */
export const serveBrowserStack = Effect.fn("BrowserStack.serve")(function* (stage: string) {
  const lock = yield* StageLock.holdStage({ stage });

  yield* Console.error(
    `browser stage ${stage}: Ctrl+C, SIGTERM or closing the terminal stops it and destroys the stack. If it is killed with SIGKILL, run ${StageLock.cleanCommand}.`,
  );

  yield* workIn(lock.folder);

  const options: Core.MakeOptions = { providers, state: Alchemy.localState(), dev: true, stage };

  const sidecar = Core.makeSidecarHandle(options);
  const scope = yield* Scope.make("sequential");
  const deploy = Core.makeDeploy(options, scope);

  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Core.toEffect types its error as any; failedAt narrows it on the next line.
  const stopped = Core.toEffect(Core.destroy(options, Stack, { scope }), options, scope, sidecar).pipe(
    failedAt("destroy"),
    Effect.tapError(Effect.logError),
    Effect.ensuring(Scope.close(scope, Exit.void)),
    Effect.ensuring(sidecar?.close ?? Effect.void),
  );

  const { app } = yield* Effect.acquireRelease(
    // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Core.toEffect types its error as any; failedAt narrows it below.
    Core.toEffect(
      Effect.gen(function* () {
        const deployed = yield* deploy(Stack);

        yield* awaitAppReady(deployed.app);

        return deployed;
      }),
      options,
      scope,
      sidecar,
    ).pipe(
      failedAt("deploy"),
      StageLock.recordingGroups(lock),
      Effect.onError(() => Effect.ignore(stopped)),
    ),
    () => Effect.ignore(stopped),
    { interruptible: true },
  );

  yield* lock.recordApp({ app });

  return { app, lock };
});
