import * as Effect from "effect/Effect";
import * as Base64 from "effect/encoding/Base64";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Stream from "effect/Stream";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

const ONE_PIXEL_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

const runCli = Effect.fnUntraced(function* (args: ReadonlyArray<string>, env: Record<string, string | undefined> = {}) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const path = yield* Path.Path;
  const main = yield* path.fromFileUrl(new URL("../src/main.ts", import.meta.url));

  const command = ChildProcess.make("node", [main, ...args], {
    env: {
      CLOUDFLARE_ACCOUNT_EMAIL: undefined,
      CLOUDFLARE_ACCOUNT_ID: undefined,
      CLOUDFLARE_API_KEY: undefined,
      CLOUDFLARE_API_TOKEN: undefined,
      CLOUDFLARE_EMAIL: undefined,
      DEMO_BUCKET: undefined,
      DEMO_BASE_URL: "https://pub-example.r2.dev",
      ...env,
    },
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

  return { stdout, stderr, exitCode };
});

const writeMedia = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped();
  const png = yield* Effect.fromResult(Base64.decode(ONE_PIXEL_PNG));
  const shot = path.join(root, "shot.png");
  const diagram = path.join(root, "diagram.svg");

  yield* fs.writeFile(shot, png);
  yield* fs.writeFileString(diagram, '<svg xmlns="http://www.w3.org/2000/svg"/>');

  return { shot, diagram };
});

const withEmptyAlchemyHome = Effect.fnUntraced(function* () {
  const fs = yield* FileSystem.FileSystem;
  const home = yield* fs.makeTempDirectoryScoped();

  return { ALCHEMY_HOME: home, ALCHEMY_PROFILE: undefined, CI: undefined, DEMO_BUCKET: "pourover-demos" };
});

const credentialsHint =
  "Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID, or sign in to Cloudflare in an Alchemy profile outside CI.";

describe("the pr-media CLI", () => {
  it.layer(NodeServices.layer)((cli) => {
    cli.effect("refuses --pr 0 with a diagnostic on stderr and nothing on stdout", () =>
      Effect.gen(function* () {
        const { shot } = yield* writeMedia();
        const run = yield* runCli(["--pr", "0", "--sha", "abc1234", shot]);

        expect(run.exitCode).toBe(1);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain('Invalid value for flag --pr: "0"');
      }).pipe(Effect.scoped),
    );

    cli.effect("refuses --sha ../abc1234 with a diagnostic on stderr and nothing on stdout", () =>
      Effect.gen(function* () {
        const { shot } = yield* writeMedia();
        const run = yield* runCli(["--pr", "37", "--sha", "../abc1234", shot]);

        expect(run.exitCode).toBe(1);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain('Invalid value for flag --sha: "../abc1234"');
      }).pipe(Effect.scoped),
    );

    cli.effect("refuses an .svg with nothing on stdout", () =>
      Effect.gen(function* () {
        const { shot, diagram } = yield* writeMedia();
        const run = yield* runCli(["--pr", "37", "--sha", "abc1234", shot, diagram]);

        expect(run.exitCode).toBe(1);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(`Media refused (unsupported-type): ${diagram}`);
      }).pipe(Effect.scoped),
    );

    cli.effect("prints only the Markdown on stdout for a dry run", () =>
      Effect.gen(function* () {
        const { shot } = yield* writeMedia();
        const run = yield* runCli(["--pr", "37", "--sha", "abc1234", "--dry-run", shot]);

        expect(run.exitCode).toBe(0);
        expect(run.stdout).toBe("![shot.png](https://pub-example.r2.dev/pr-37/abc1234/shot.png)\n");
        expect(run.stderr).toContain("would upload pr-37/abc1234/shot.png (image/png)");
      }).pipe(Effect.scoped),
    );

    cli.effect("without a token or a signed-in profile, names both options and prints nothing on stdout", () =>
      Effect.gen(function* () {
        const { shot } = yield* writeMedia();
        const env = yield* withEmptyAlchemyHome();
        const run = yield* runCli(["--pr", "37", "--sha", "abc1234", shot], env);

        expect(run.exitCode).toBe(1);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(
          "Cloudflare credentials unavailable (Provider 'Cloudflare' is not configured in profile 'default'.",
        );
        expect(run.stderr).toContain(credentialsHint);
      }).pipe(Effect.scoped),
    );

    cli.effect("reads the profile that --profile names", () =>
      Effect.gen(function* () {
        const { shot } = yield* writeMedia();
        const env = yield* withEmptyAlchemyHome();
        const run = yield* runCli(["--pr", "37", "--sha", "abc1234", "--profile", "staging", shot], env);

        expect(run.exitCode).toBe(1);
        expect(run.stderr).toContain("Cloudflare credentials unavailable (Profile 'staging' does not exist.");
      }).pipe(Effect.scoped),
    );

    cli.effect("with CI set, reads only the environment, not the profile", () =>
      Effect.gen(function* () {
        const { shot } = yield* writeMedia();
        const env = yield* withEmptyAlchemyHome();
        const run = yield* runCli(["--pr", "37", "--sha", "abc1234", shot], { ...env, CI: "true" });

        expect(run.exitCode).toBe(1);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain(
          "Cloudflare credentials unavailable (Failed to resolve Cloudflare credentials from the environment: Missing required env: CLOUDFLARE_ACCOUNT_ID).",
        );
        expect(run.stderr).toContain(credentialsHint);
      }).pipe(Effect.scoped),
    );

    cli.effect(
      "with CLOUDFLARE_API_TOKEN but no account, asks for CLOUDFLARE_ACCOUNT_ID and never prints the token",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { shot } = yield* writeMedia();
          const env = yield* withEmptyAlchemyHome();

          const run = yield* runCli(["--pr", "37", "--sha", "abc1234", shot], {
            ...env,
            CLOUDFLARE_API_TOKEN: "cli-secret-token",
          });

          expect(run.exitCode).toBe(1);
          expect(run.stdout).toBe("");
          expect(run.stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
          expect(run.stderr).not.toContain("Cloudflare credentials unavailable");
          const alchemyHome = yield* fs.readDirectory(env.ALCHEMY_HOME);

          expect(run.stderr).not.toContain("cli-secret-token");
          expect(alchemyHome).toEqual([]);
        }).pipe(Effect.scoped),
    );

    cli.effect("prints --help on stderr", () =>
      Effect.gen(function* () {
        const run = yield* runCli(["--help"]);

        expect(run.exitCode).toBe(0);
        expect(run.stdout).toBe("");
        expect(run.stderr).toContain("USAGE\n  pr-media [flags] <file...>");
      }).pipe(Effect.scoped),
    );
  });
});
