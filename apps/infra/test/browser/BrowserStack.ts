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
import { APP_URL, BUILT_APP_URL, SHOTS_DIR } from "./appUrl.ts";
import StubOnboardingWorker from "./onboarding/worker.ts";
import { cleanCommand, holdStage, recordingGroups } from "./StageLock.ts";

export const providers = Layer.mergeAll(Cloudflare.providers(), DomainCloudflare.providers());

/**
 * The stack the browser suite runs on local workerd: the real gateway and Website, the browser Onboarding Worker and the
 * stub auth Worker. `www-app.test.ts`, `pnpm --filter @pourover/infra dev:local` and `pnpm shots` all deploy this.
 *
 * With `builtApp`, it also serves the production client build (`builtWebsite.ts`) and returns its URL as `built`, so
 * the `built` Playwright project runs under the deployed Content-Security-Policy. `www-app.test.ts` asks for it; the two
 * commands do not, because the build adds a `vite build` and a second Worker to every start.
 */
export const browserStack = ({ builtApp }: { readonly builtApp: boolean }) =>
  Alchemy.Stack(
    "PouroverBrowser",
    { providers, state: Alchemy.localState() },
    Effect.gen(function* () {
      const api = yield* ApiWorker.pipe(
        // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test stack is a deployment entry point; it builds the real gateway against stub private Workers, as composeAuth builds it against the real ones.
        Effect.provide(StubOnboardingWorker.pipe(Layer.provideMerge(StubAuthWorker))),
      );

      const app = yield* WwwApp(api, compatibility);

      if (!builtApp) {
        return { app: app.url.as<string>(), built: undefined };
      }

      const built = yield* builtWebsite("BrowserWwwAppBuilt", wwwAppSite, api, compatibility);

      return { app: app.url.as<string>(), built: built.url.as<string>() };
    }),
  );

const Stack = browserStack({ builtApp: false });

export class BrowserStackFailed extends Schema.TaggedError<BrowserStackFailed, { readonly brand: unique symbol }>()(
  "BrowserStackFailed",
  { step: Schema.Literals(["deploy", "destroy"]), cause: Schema.Defect() },
) {
  override get message() {
    return `The browser stack failed to ${this.step} on local workerd; Alchemy printed the cause above.`;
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
  (step: BrowserStackFailed["step"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.mapError(effect, (cause) => BrowserStackFailed.make({ step, cause }));

/** The Playwright runner this workspace installs. It fails, before anything starts, when it is not installed. */
export const playwrightRunner = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* path.fromFileUrl(new URL("../../node_modules/.bin/playwright", import.meta.url));
  const installed = yield* fs.exists(runner);

  if (!installed) {
    return yield* PlaywrightMissing.make({ path: runner });
  }

  return runner;
});

/**
 * The suite's Playwright run against `app`; with `built`, the production client build's URL for the `built` project;
 * with `shotsDir`, only the `@shot` cases, writing there (`playwright.config.ts`); with `report`, Playwright's JSON
 * report is also written to that file.
 */
export const playwrightAgainst = ({
  runner,
  app,
  built,
  shotsDir,
  report,
}: {
  readonly runner: string;
  readonly app: string;
  readonly built?: string;
  readonly shotsDir?: string;
  readonly report?: string;
}) =>
  ChildProcess.make(
    runner,
    report === undefined
      ? ["test", "--config", "playwright.config.ts"]
      : ["test", "--config", "playwright.config.ts", "--reporter=list,json"],
    {
      cwd: import.meta.dirname,
      env: { [APP_URL]: app, [BUILT_APP_URL]: built, [SHOTS_DIR]: shotsDir, PLAYWRIGHT_JSON_OUTPUT_FILE: report },
      extendEnv: true,
      stdout: "inherit",
      stderr: "inherit",
    },
  );

/**
 * Makes `folder` the working directory until the scope closes, then moves back. Alchemy keeps the stack's state, bundles
 * and workerd's Durable Object storage in `.alchemy` under the working directory (AlchemyContextLive,
 * repos/alchemy/packages/alchemy/src/AlchemyContext.ts:39-52; repos/alchemy/packages/cloudflare/src/LocalRuntime.ts:73-77),
 * and the deploy builds that layer itself (repos/alchemy/packages/alchemy/src/EvalStack.ts:38-50), so the `dotAlchemy` option is not seen there (measured:
 * state, bundles and workerd storage still landed in apps/infra/.alchemy). Working inside `folder` is what puts every
 * file Alchemy writes for the stack there.
 */
export const workIn = (folder: string) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const previous = process.cwd();

      process.chdir(folder);

      return previous;
    }),
    (previous) => Effect.sync(() => process.chdir(previous)),
  );

/**
 * Deploys {@link Stack} on local workerd under `stage`, with its own Alchemy folder, and waits until the app answers
 * through the gateway. It first takes the stage (`StageLock.ts`), so a second run of the same stage is refused and a run
 * killed with SIGKILL is cleared. Closing the scope destroys the stack and stops the dev sidecar that runs workerd, as
 * `Test.make` does after a file (`@alchemy.run/test/src/Vitest.ts:205-224`), then removes the stage's folder and lock.
 * It runs outside Vitest, so it builds the same runtime with `Core.toEffect` that `Test.make` builds for each hook.
 *
 * The deploy and the readiness wait are interruptible: Ctrl+C there stops them at once, and the destroy then removes
 * what was already deployed.
 */
export const serveBrowserStack = Effect.fn("BrowserStack.serve")(function* (stage: string) {
  const lock = yield* holdStage({ stage });

  yield* Console.error(
    `browser stage ${stage}: Ctrl+C, SIGTERM or closing the terminal stops it and destroys the stack. If it is killed with SIGKILL, run ${cleanCommand}.`,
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
      deploy(Stack).pipe(Effect.tap((deployed) => awaitAppReady(deployed.app))),
      options,
      scope,
      sidecar,
    ).pipe(
      failedAt("deploy"),
      recordingGroups(lock),
      Effect.onError(() => Effect.ignore(stopped)),
    ),
    () => Effect.ignore(stopped),
    { interruptible: true },
  );

  yield* lock.recordApp({ app });

  return { app, lock };
});
