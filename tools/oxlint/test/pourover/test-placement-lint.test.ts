import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { lintFixture } from "../support/real-lint.ts";
import type { Fixture } from "../support/real-lint.ts";

type Rejection = Fixture & { readonly codes: ReadonlyArray<string> };

// Every config in the tree, so a nested config that turns the rule off fails the fixture in its workspace below.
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

const PLACEMENT = "pourover-test-placement(in-test-folder)";

const source = "export const value = 1;\n";

const lint = (fixture: Fixture) => lintFixture(WORKSPACE, fixture);

const refused = (file: string): Rejection => ({ name: file, file, source, codes: [PLACEMENT] });

const rejecting: ReadonlyArray<Rejection> = [
  refused("packages/auth/src/Foo.test.ts"),
  refused("packages/api/src/Health.spec.ts"),
  refused("packages/db/src/Schema.test.ts"),
  refused("packages/onboarding/src/Client/Submit.test.ts"),
  refused("packages/mail/src/Mail.test.ts"),
  refused("apps/backend/Foo.test.ts"),
  refused("apps/backend/src/auth/Session.test.ts"),
  refused("apps/infra/src/composeAuth.test.ts"),
  refused("apps/www-app/test/Foo.test.ts"),
  refused("apps/www-backoffice/test/session.test.ts"),
  refused("tools/citations/src/citations.test.ts"),
  refused("tools/proof/src/ProofPlan.test.ts"),
  refused("Foo.test.ts"),
];

const passing: ReadonlyArray<Fixture> = [
  { name: "a backend test", file: "apps/backend/test/auth/Session.test.ts", source },
  { name: "a browser app's test", file: "apps/www-app/src/Foo.test.ts", source },
  { name: "the backoffice app's test", file: "apps/www-backoffice/src/session.test.ts", source },
  { name: "a Playwright spec", file: "apps/infra/test/browser/x.spec.ts", source },
  { name: "a package's test", file: "packages/auth/test/AuthLogger.test.ts", source },
  { name: "a tool's test", file: "tools/proof/test/ProofPlan.test.ts", source },
  { name: "a module beside a misplaced folder", file: "packages/auth/src/Foo.ts", source },
];

describe("test placement through the real oxlint and the checked-in configs", () => {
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
