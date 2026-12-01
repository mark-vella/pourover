import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { interruptOnHangup } from "@pourover/proof/interruptOnHangup";

import { BROWSER_PASSWORD } from "../local/www-app/BrowserUsers.ts";
import { serveBrowserStack } from "./BrowserStack.ts";

// `pnpm --filter @pourover/infra dev:local`: the browser suite's stack on local workerd, held up until interrupted.
const devLocal = Effect.gen(function* () {
  const { app } = yield* serveBrowserStack("browser-dev");
  const login = new URL("/login", app);

  yield* Console.log(
    Array.join(
      [
        "",
        `The app is up at ${app}`,
        "",
        `Sign in at ${login.href} with any address at example.test, such as dev@example.test,`,
        `and the password ${BROWSER_PASSWORD}. The stub auth Worker signs in any such address.`,
        "An address that starts with slow- holds the account write for 3 seconds, unwritable- fails it,",
        "and stale- starts its session an hour ago (docs/guides/browser-tests.md, sections 3 and 4).",
        "",
        "Press Ctrl+C to stop. The stack is destroyed and workerd stops.",
      ],
      "\n",
    ),
  );

  return yield* Effect.never;
}).pipe(Effect.scoped);

// oxlint-disable-next-line pourover-effect-tests/no-manual-effect-runtime-in-tests -- this module is a command's entry point under test/, where the stub Workers it deploys must live; nothing runs it inside Vitest.
NodeRuntime.runMain(
  devLocal.pipe(interruptOnHangup, Effect.provide([NodeServices.layer, SecureRandom.layerWebCrypto])),
);
