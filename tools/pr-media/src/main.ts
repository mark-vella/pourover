import * as Auth from "alchemy/Auth";
import * as Array from "effect/Array";
import * as Argument from "effect/cli/Argument";
import * as CliError from "effect/cli/CliError";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { AlchemyProfileCredentials, CommitSha, PrNumber, UploadHttpClient, publish } from "./PrMedia.ts";

const prMedia = Command.make(
  "pr-media",
  {
    pr: Flag.Int("pr").pipe(Flag.withSchema(PrNumber), Flag.withDescription("Pull request number")),
    sha: Flag.String("sha").pipe(Flag.withSchema(CommitSha), Flag.withDescription("Commit the media shows")),
    dryRun: Flag.Boolean("dry-run").pipe(
      Flag.withDefault(false),
      Flag.withDescription("Print the keys and the Markdown without uploading"),
    ),
    profile: Flag.String("profile").pipe(
      Flag.optional,
      Flag.withDescription("Alchemy profile to read Cloudflare credentials from when CLOUDFLARE_API_TOKEN is unset"),
    ),
    files: Argument.String("file").pipe(Argument.atLeast(1)),
  },
  Effect.fnUntraced(function* (options) {
    const stdio = yield* Stdio.Stdio;
    const configProvider = yield* ConfigProvider.ConfigProvider;
    const profileSelection = Auth.withProfileOverride(configProvider, Option.getOrUndefined(options.profile));

    const lines = yield* publish(options).pipe(
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- this module is the CLI's entry point, and the profile layer must be built after --profile is parsed.
      Effect.provide(AlchemyProfileCredentials),
      Effect.provideService(ConfigProvider.ConfigProvider, profileSelection),
      Effect.mapError((error) => CliError.UserError.make({ cause: error, userMessage: error.message })),
    );

    yield* Stream.run(Stream.make(`${Array.join(lines, "\n")}\n`), stdio.stdout());
  }),
).pipe(Command.withDescription("Upload screenshots and videos to the Demos bucket and print Markdown for a PR."));

// effect/cli's default presenter prints help with Console.log, also after a parse failure (repos/effect/packages/effect/src/cli/CliOutput.ts:377-391, Command.ts:1925-1940, :2223-2229).
const logToStderr = (current: Console.Console): Console.Console =>
  // oxlint-disable-next-line typescript/no-unsafe-return -- Object.create is typed `any`; the object inherits every Console method from `current`, and only `log` is replaced.
  Object.assign(Object.create(current), { log: (...args: ReadonlyArray<unknown>) => current.error(...args) });

Command.run(prMedia, { version: "0.0.0" }).pipe(
  Effect.updateService(Console.Console, logToStderr),
  Effect.provide([NodeServices.layer, SecureRandom.layerWebCrypto, UploadHttpClient]),
  NodeRuntime.runMain,
);
