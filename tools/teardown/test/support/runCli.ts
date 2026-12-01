import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as String from "effect/String";

import { Fixture } from "./fixture.ts";

const fixtureJson = Schema.fromJsonString(Fixture);

/**
 * Runs `teardown <args>` over the account in `fixture`, as a separate Node process, so its exit code is the real one.
 * It runs with the mail zone and domain of `mail.example.com` on `zone-1`, as prod deploys with, and with `HOME` and
 * `ALCHEMY_HOME` in a fresh temporary folder, so no login of this machine is read. `env` overrides the process's
 * variables; `undefined` removes one. It answers what the run printed, whether the stand-in store's deploy ran, the
 * account as the run left it, and the databases whose protection the run lifted, one per line. Each of `signals` is
 * sent to the run once its standard error first holds that entry's text: `SIGINT` as Ctrl-C does, `SIGHUP` as a closed
 * terminal or a dropped SSH session does.
 */
export const spawnTeardown = Effect.fnUntraced(function* (
  fixture: Fixture,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>> = {},
  {
    signals = [],
  }: { readonly signals?: ReadonlyArray<{ readonly when: string; readonly signal: "SIGINT" | "SIGHUP" }> } = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const main = yield* path.fromFileUrl(new URL("teardownMain.ts", import.meta.url));
  const root = yield* fs.makeTempDirectoryScoped();
  const file = path.join(root, "account.json");
  const created = path.join(root, "created");
  const lifts = path.join(root, "lifts");
  const home = path.join(root, "home");
  const text = yield* Schema.encodeEffect(fixtureJson)(fixture);

  yield* fs.makeDirectory(home);
  yield* fs.writeFileString(file, text);

  const command = ChildProcess.make("node", [main, ...args], {
    env: {
      CENSUS_FIXTURE: file,
      CENSUS_CREATED: created,
      TEARDOWN_LIFTS: lifts,
      HOME: home,
      ALCHEMY_HOME: path.join(home, ".alchemy"),
      CI: "false",
      MAIL_ZONE_ID: "zone-1",
      MAIL_FROM: "auth@mail.example.com",
      ...env,
    },
    extendEnv: true,
  });

  const seen = yield* Ref.make("");

  const [stdout, stderr, exitCode] = yield* Effect.scoped(
    Effect.flatMap(spawner.spawn(command), (handle) =>
      Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(
            Stream.decodeText(),
            Stream.tap((chunk) =>
              Effect.gen(function* () {
                const before = yield* Ref.getAndUpdate(seen, (earlier) => `${earlier}${chunk}`);
                const after = `${before}${chunk}`;

                const crossed = Array.filter(
                  signals,
                  ({ when }) => !String.includes(when)(before) && String.includes(when)(after),
                );

                // Sent without waiting for the run to end, as a terminal does, so a later entry can still be seen.
                yield* Effect.forEach(crossed, ({ signal }) => Effect.sync(() => process.kill(handle.pid, signal)), {
                  concurrency: 1,
                  discard: true,
                });
              }),
            ),
            Stream.mkString,
          ),
          handle.exitCode,
        ],
        { concurrency: "unbounded" },
      ),
    ),
  );

  const deployed = yield* fs.exists(created);
  const left = yield* fs.readFileString(file);
  const after = yield* Schema.decodeEffect(fixtureJson)(left);
  const anyLifted = yield* fs.exists(lifts);
  const lifted = anyLifted ? fs.readFileString(lifts) : Effect.succeed("");
  const liftedText = yield* lifted;

  return { stdout, stderr, exitCode, deployed, after, lifted: liftedText };
});
