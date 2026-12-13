import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { lintFixture } from "../support/real-lint.ts";
import type { Fixture } from "../support/real-lint.ts";

type Rejection = Fixture & { readonly codes: ReadonlyArray<string> };

// Every config that applies to an in-scope workspace's src, so a nested config that turns a rule off fails a fixture
// below. packages/mail has no config of its own.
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
  // Only the plugins are linked, so a fixture under tools/ is written into the temporary workspace, not the checkout.
  linked: ["node_modules", "tools/oxlint", "apps/www-app/node_modules"],
  tsconfig: {
    compilerOptions: {
      strict: true,
      module: "nodenext",
      target: "es2022",
      noEmit: true,
      allowImportingTsExtensions: true,
    },
    include: ["apps/**/*.ts", "packages/**/*.ts", "tools/**/*.ts"],
  },
};

const STATE = "pourover-module-state(no-module-level-mutable-state)";

// Foldkit's own rule also rejects a top-level `let` or `var` in the www-app (apps/www-app/.oxlintrc.json).
const FOLDKIT = "foldkit(no-module-level-mutable-state)";

const WAITER = "pourover-module-state(shared-waiters)";

// A fiber started outside tests also runs an Effect where no foreign callback sanctions it.
const RUN_SITE = "pourover-effect-runtime(sanctioned-run-sites)";

const counter = "export let count = 0;\n\nexport const next = () => {\n  count += 1;\n\n  return count;\n};\n";

const cache =
  "const seen = new Map<string, number>();\n\nexport const remember = (key: string) => {\n  seen.set(key, 1);\n};\n";

const gate = 'import * as Deferred from "effect/Deferred";\n\nexport const gate = Deferred.makeUnsafe<void>();\n';

const fiber = 'import * as Effect from "effect/Effect";\n\nexport const fiber = Effect.runFork(Effect.never);\n';

// One module let in each in-scope workspace's src, linted under that workspace's own config.
const perWorkspace: ReadonlyArray<Rejection> = [
  { name: "a module let in apps/backend", file: "apps/backend/src/counter.ts", source: counter, codes: [STATE] },
  {
    name: "a module let in apps/www-app",
    file: "apps/www-app/src/counter.ts",
    source: counter,
    codes: [FOLDKIT, STATE],
  },
  {
    name: "a module let in apps/www-backoffice",
    file: "apps/www-backoffice/src/counter.ts",
    source: counter,
    codes: [STATE],
  },
  { name: "a module let in packages/api", file: "packages/api/src/counter.ts", source: counter, codes: [STATE] },
  { name: "a module let in packages/auth", file: "packages/auth/src/counter.ts", source: counter, codes: [STATE] },
  { name: "a module let in packages/db", file: "packages/db/src/counter.ts", source: counter, codes: [STATE] },
  { name: "a module let in packages/mail", file: "packages/mail/src/counter.ts", source: counter, codes: [STATE] },
  {
    name: "a module let in packages/onboarding",
    file: "packages/onboarding/src/counter.ts",
    source: counter,
    codes: [STATE],
  },
  { name: "a module let in packages/ui/www", file: "packages/ui/www/src/counter.ts", source: counter, codes: [STATE] },
];

const lint = (fixture: Fixture) => lintFixture(WORKSPACE, fixture);

const rejecting: ReadonlyArray<Rejection> = [
  ...perWorkspace,
  {
    name: "a module Map a function writes, in a package",
    file: "packages/api/src/seen.ts",
    source: cache,
    codes: [STATE],
  },
  {
    name: "a module Map a function writes, in browser code",
    file: "apps/www-app/src/seen.ts",
    source: cache,
    codes: [STATE],
  },
  { name: "a module Deferred in a backend Worker", file: "apps/backend/src/gate.ts", source: gate, codes: [WAITER] },
  {
    name: "a module fiber in a package",
    file: "packages/onboarding/src/fiber.ts",
    source: fiber,
    codes: [RUN_SITE, WAITER],
  },
];

const passing: ReadonlyArray<Fixture> = [
  { name: "a module let in a backend test", file: "apps/backend/test/counter.test.ts", source: counter },
  { name: "a module let in a browser app's test", file: "apps/www-app/src/counter.test.ts", source: counter },
  { name: "a module let in a browser app's spec", file: "apps/www-app/src/counter.spec.ts", source: counter },
  { name: "a module let in the deploy-time infra source", file: "apps/infra/src/counter.ts", source: counter },
  { name: "a module let in a tool", file: "tools/proof/src/counter.ts", source: counter },
  { name: "a module Deferred in a tool", file: "tools/proof/src/gate.ts", source: gate },
];

describe("module state through the real oxlint and the checked-in configs", () => {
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
