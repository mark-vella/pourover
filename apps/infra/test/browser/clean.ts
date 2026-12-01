import * as Effect from "effect/Effect";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { cleanStage } from "./StageLock.ts";

// `pnpm --filter @pourover/infra browser:clean`: clears what a `dev:local` or `pnpm shots` killed with SIGKILL left.
const clean = Effect.forEach(["browser-dev", "browser-shots"], (stage) => cleanStage({ stage }), {
  concurrency: 1,
  discard: true,
});

// oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- this module is a command's entry point under test/, beside the commands it cleans up after; nothing runs it inside Vitest.
NodeRuntime.runMain(clean.pipe(Effect.provide(NodeServices.layer)));
