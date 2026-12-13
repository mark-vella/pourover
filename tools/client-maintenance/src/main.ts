import * as Command from "effect/cli/Command";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import type * as Exit from "effect/Exit";
import * as MutableRef from "effect/MutableRef";
import * as Option from "effect/Option";
import * as Runtime from "effect/Runtime";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { MaintenanceHttpClient, clientMaintenanceCommand } from "./ClientMaintenance.ts";

// effect/cli's default presenter prints help with Console.log, also after a parse failure (repos/effect/packages/effect/src/cli/CliOutput.ts:377-391, Command.ts:1925-1940, :2231-2237).
const logToStderr = (current: Console.Console): Console.Console =>
  // oxlint-disable-next-line typescript/no-unsafe-return -- Object.create is typed `any`; the object inherits every Console method from `current`, and only `log` is replaced.
  Object.assign(Object.create(current), { log: (...args: ReadonlyArray<unknown>) => current.error(...args) });

const settled = MutableRef.make(Option.none<Exit.Exit<unknown, unknown>>());

// A SIGINT or SIGTERM interrupts this fiber, and the runtime replaces the program's own outcome, success or failure,
// with that interrupt when an uninterruptible region exits (repos/effect/packages/effect/src/internal/effect.ts:4619-4625). So the program runs
// uninterruptibly, its waits opt in, and the exit code comes from the program's own outcome.
Command.run(clientMaintenanceCommand, { version: "0.0.0" }).pipe(
  Effect.updateService(Console.Console, logToStderr),
  Effect.provide([NodeServices.layer, NodeCrypto.layerSecureRandom, MaintenanceHttpClient]),
  Effect.onExit((exit) => Effect.sync(() => MutableRef.set(settled, Option.some(exit)))),
  Effect.uninterruptible,
  NodeRuntime.runMain({
    teardown: (exit, onExit) =>
      Option.match(MutableRef.get(settled), {
        onNone: () => Runtime.defaultTeardown(exit, onExit),
        onSome: (own) => Runtime.defaultTeardown(own, onExit),
      }),
  }),
);
