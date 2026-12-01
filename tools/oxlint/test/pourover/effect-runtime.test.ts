import { sanctionedRunSites as rule } from "../../pourover/effect-runtime.ts";
import { ruleTester } from "../support/rule-tester.ts";

const SITE = "apps/backend/src/auth/sendingAuthMail.ts";

const allowed = [{ allowed: [SITE] }];

const unsanctioned = (name: string) => ({ messageId: "unsanctioned", data: { name: `Effect.${name}` } });

const imported = 'import * as Effect from "effect/Effect";\n';

ruleTester.run("sanctioned-run-sites", rule, {
  valid: [
    {
      name: "an allowed file",
      filename: SITE,
      code: `${imported}export const send = (mail) => Effect.runPromiseWith(services)(deliver(mail));`,
      options: allowed,
    },
    {
      name: "an allowed file named by an absolute path, as when oxlint runs in a subfolder",
      filename: `/home/someone/pourover/${SITE}`,
      code: `${imported}export const send = (mail) => Effect.runPromiseWith(services)(deliver(mail));`,
      options: allowed,
    },
    {
      name: "a test file, which no-manual-effect-runtime-in-tests covers",
      filename: "apps/backend/src/auth/sendingAuthMail.test.ts",
      code: `${imported}Effect.runPromise(Effect.void);`,
      options: allowed,
    },
    {
      name: "a helper under a test folder",
      filename: "apps/backend/test/support/world.ts",
      code: `${imported}Effect.runSync(Effect.void);`,
    },
    {
      name: "an Effect that is not effect/Effect's namespace",
      filename: "src/main.ts",
      code: 'import * as Effect from "./Effect.ts";\nimport * as Stream from "effect/Stream";\nEffect.runPromise(x); Stream.runCollect(s);',
    },
    {
      name: "members that only start with run, and a computed member built at run time",
      filename: "src/main.ts",
      code: `${imported}Effect.runtime; Effect.run; Effect[name](x); const { runner } = Effect;`,
    },
    {
      name: "a type-only import",
      filename: "src/main.ts",
      code: 'import type * as Effect from "effect/Effect";\nEffect.runPromise(x);',
    },
    {
      name: "a local binding named Effect that is not the namespace import",
      filename: "src/main.ts",
      code: `${imported}export const run = (Effect) => Effect.runPromise(x);\nexport const sync = () => { const Effect = other; const { runSync } = Effect; return Effect.runSync(x); };`,
    },
  ],
  invalid: [
    {
      name: "every runner of effect/Effect at the pin",
      filename: "src/main.ts",
      code: `${imported}Effect.runFork(e); Effect.runForkWith(s)(e); Effect.runCallback(e); Effect.runCallbackWith(s)(e); Effect.runPromise(e); Effect.runPromiseWith(s)(e); Effect.runPromiseExit(e); Effect.runPromiseExitWith(s)(e); Effect.runSync(e); Effect.runSyncWith(s)(e); Effect.runSyncExit(e); Effect.runSyncExitWith(s)(e);`,
      errors: [
        unsanctioned("runFork"),
        unsanctioned("runForkWith"),
        unsanctioned("runCallback"),
        unsanctioned("runCallbackWith"),
        unsanctioned("runPromise"),
        unsanctioned("runPromiseWith"),
        unsanctioned("runPromiseExit"),
        unsanctioned("runPromiseExitWith"),
        unsanctioned("runSync"),
        unsanctioned("runSyncWith"),
        unsanctioned("runSyncExit"),
        unsanctioned("runSyncExitWith"),
      ],
    },
    {
      name: "a file outside the allowed list",
      filename: "apps/backend/src/auth/MailRecorder.ts",
      code: `${imported}Effect.runPromise(Effect.void);`,
      options: allowed,
      errors: [unsanctioned("runPromise")],
    },
    {
      name: "an allowed path matches whole segments only",
      filename: "xapps/backend/src/auth/sendingAuthMail.ts",
      code: `${imported}Effect.runPromise(Effect.void);`,
      options: allowed,
      errors: [unsanctioned("runPromise")],
    },
    {
      name: "an aliased namespace, a string-literal member and a reference passed on",
      filename: "src/main.ts",
      code: 'import * as Fx from "effect/Effect";\nFx.runSync(e); Fx["runFork"](e); const run = Fx.runPromise;',
      errors: [unsanctioned("runSync"), unsanctioned("runFork"), unsanctioned("runPromise")],
    },
    {
      name: "a runner destructured from the namespace",
      filename: "src/main.ts",
      code: `${imported}const { runPromise, ["runSync"]: sync, succeed } = Effect;`,
      errors: [unsanctioned("runPromise"), unsanctioned("runSync")],
    },
    {
      name: "a template-literal member without expressions",
      filename: "src/main.ts",
      code: `${imported}Effect[\`runSync\`](e);`,
      errors: [unsanctioned("runSync")],
    },
    {
      name: "a runner taken by a destructuring assignment",
      filename: "src/main.ts",
      code: `${imported}let runFork; let sync; ({ runFork, [\`runSync\`]: sync } = Effect);`,
      errors: [unsanctioned("runFork"), unsanctioned("runSync")],
    },
    {
      name: "a test-named folder that is not test, such as testing",
      filename: "apps/www-app/src/testing/hosted.ts",
      code: `${imported}Effect.runPromise(Effect.void);`,
      errors: [unsanctioned("runPromise")],
    },
  ],
});
