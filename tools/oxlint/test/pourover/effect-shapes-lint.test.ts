import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import * as RealLint from "../support/real-lint.ts";

type Rejection = RealLint.Fixture & { readonly codes: ReadonlyArray<string> };

// Every config in the tree, so a nested config that turns one of these rules off fails the fixture in its workspace below.
const WORKSPACE = {
  configs: [
    ".oxlintrc.json",
    "apps/backend/.oxlintrc.json",
    "apps/infra/.oxlintrc.json",
    "apps/www-app/.oxlintrc.json",
    "apps/www-backoffice/.oxlintrc.json",
    "packages/api/.oxlintrc.json",
    "packages/auth/.oxlintrc.json",
    "packages/db/.oxlintrc.json",
    "packages/onboarding/.oxlintrc.json",
    "packages/ui/www/.oxlintrc.json",
  ],
  // Only the plugins are linked. tools/oxlint is the checkout's own folder, so no fixture is written under it.
  linked: ["node_modules", "tools/oxlint", "apps/www-app/node_modules", "apps/www-backoffice/node_modules"],
  tsconfig: {
    compilerOptions: {
      strict: true,
      module: "nodenext",
      target: "es2022",
      noEmit: true,
      allowImportingTsExtensions: true,
    },
    include: ["**/*.ts"],
  },
};

const SCOPED = "pourover-effect-fn(no-scoped-gen-wrapper)";

const DEADLINE = "pourover-effect-deadlines(log-before-timeout-die)";

// runSequence as P3 first wrote it (packages/onboarding/test/ClientOnboarding.model.test.ts:333 at 58dac86492).
const scopedWrapper = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const runSequence = (steps: ReadonlyArray<number>) =>
|  Effect.scoped(
|    Effect.gen(function* () {
|      const total = yield* Effect.succeed(steps.length);
|
|      return total;
|    }),
|  );
`);

const scopedFn = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const runSequence = Effect.fnUntraced(function* (steps: ReadonlyArray<number>) {
|  const total = yield* Effect.succeed(steps.length);
|
|  return total;
|}, Effect.scoped);
`);

const innerScoped = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const run = Effect.fnUntraced(function* () {
|  const value = yield* Effect.scoped(Effect.gen(function* () {
|    const one = yield* Effect.succeed(1);
|
|    return one;
|  }));
|
|  return value;
|});
`);

// ReminderDelivery.policy.ts:43-44 at the base, in its Effect.fn argument list.
const silentDeadline = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const deliver = Effect.fnUntraced(
|  function* (work: Effect.Effect<number>) {
|    const value = yield* work;
|
|    return value;
|  },
|  Effect.timeout("9 seconds"),
|  Effect.orDie,
|);
`);

// The same with the tap AccountWrite.policy.ts:75-82 and ReminderDelivery now carry.
const loggedDeadline = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const deliver = Effect.fnUntraced(
|  function* ({ work }: { readonly work: Effect.Effect<number>; readonly userId: string }) {
|    const value = yield* work;
|
|    return value;
|  },
|  Effect.timeout("9 seconds"),
|  (effect, { userId }) =>
|    Effect.tapErrorTag(effect, "TimeoutError", () =>
|      Effect.logError("Delivery timed out").pipe(Effect.annotateLogs({ userId })),
|    ),
|  Effect.orDie,
|);
`);

// DrillLog.ts:135 at the base, a timeout then a die in one pipe.
const silentPipe = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const record = (work: Effect.Effect<void>) => work.pipe(Effect.timeout("4 seconds"), Effect.orDie);
`);

const RUN_SITE = "pourover-effect-runtime(sanctioned-run-sites)";

const TEST_RUNNER = "pourover-effect-tests(no-manual-effect-runtime-in-tests)";

const SHADOWED = "pourover-effect-globals(shadowed-native-type)";

// HookTimingReporter.ts:52 at the base, outside the foreign callback that sanctions it.
const runSite = String.stripMargin(`
|import * as Effect from "effect/Effect";
|
|export const write = () => Effect.runPromise(Effect.void);
`);

// account-resolution-faults.test.ts:38 at the base.
const shadowedType = String.stripMargin(`
|import * as Array from "effect/Array";
|
|export const seen: Array<number> = Array.make(1);
`);

const nativeType = String.stripMargin(`
|import * as Array from "effect/Array";
|
|export const seen: globalThis.Array<number> = Array.make(1);
`);

// One file of each shape in each workspace that has its own config, and in tools/ and packages/mail, which have none.
const PLACES = [
  "apps/backend/src",
  "apps/infra/src",
  "apps/infra/test",
  "apps/www-app/src",
  "apps/www-backoffice/src",
  "packages/api/src",
  "packages/auth/src",
  "packages/db/src",
  "packages/mail/src",
  "packages/onboarding/src",
  "packages/onboarding/test",
  "packages/ui/www/src",
  "tools/proof/src",
];

const rejecting: ReadonlyArray<Rejection> = Array.flatMap(PLACES, (place) => [
  { name: `a scoped gen wrapper in ${place}`, file: `${place}/Probe.ts`, source: scopedWrapper, codes: [SCOPED] },
  { name: `a silent deadline in ${place}`, file: `${place}/Probe.ts`, source: silentDeadline, codes: [DEADLINE] },
  { name: `a silent piped deadline in ${place}`, file: `${place}/Probe.ts`, source: silentPipe, codes: [DEADLINE] },
  {
    name: `an Effect run in ${place}`,
    file: `${place}/Probe.ts`,
    source: runSite,
    // A file under a test folder is the test rule's, and only that rule's.
    codes: [String.endsWith(place, "/test") ? TEST_RUNNER : RUN_SITE],
  },
  { name: `a shadowed Array type in ${place}`, file: `${place}/Probe.ts`, source: shadowedType, codes: [SHADOWED] },
]);

const passing: ReadonlyArray<RealLint.Fixture> = [
  { name: "Effect.fnUntraced with Effect.scoped", file: "packages/onboarding/test/Probe.ts", source: scopedFn },
  { name: "an inner scoped gen region", file: "tools/proof/src/Probe.ts", source: innerScoped },
  { name: "a deadline logged before its die", file: "packages/onboarding/src/Probe.ts", source: loggedDeadline },
  { name: "an Effect run in a sanctioned site", file: "tools/proof/src/HookTimingReporter.ts", source: runSite },
  { name: "globalThis.Array beside effect/Array", file: "packages/onboarding/src/Probe.ts", source: nativeType },
];

const lint = (fixture: RealLint.Fixture) => RealLint.lintFixture(WORKSPACE, fixture);

describe("the scoped-gen wrapper, silent deadline, run site and shadowed type rules through the real oxlint and the checked-in configs", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect.each(rejecting)(
      "rejects: $name",
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* lint(fixture);

          expect(result).toStrictEqual({ exitCode: 1, codes: fixture.codes });
        }),
      30_000,
    );

    withFiles.effect.each(passing)(
      "passes: $name",
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* lint(fixture);

          expect(result).toStrictEqual({ exitCode: 0, codes: [] });
        }),
      30_000,
    );
  });
});
