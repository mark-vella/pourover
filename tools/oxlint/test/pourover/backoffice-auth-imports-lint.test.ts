import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { lintFixture } from "../support/real-lint.ts";
import type { Fixture } from "../support/real-lint.ts";

type Rejection = Fixture & { readonly codes: ReadonlyArray<string> };

const WORKSPACE = {
  configs: [".oxlintrc.json", "apps/backend/.oxlintrc.json"],
  linked: ["node_modules", "tools"],
  tsconfig: {
    compilerOptions: {
      strict: true,
      module: "nodenext",
      target: "es2022",
      noEmit: true,
      allowImportingTsExtensions: true,
    },
    include: ["apps/**/*.ts"],
  },
};

const RESTRICTED = "eslint(no-restricted-imports)";

const rejecting: ReadonlyArray<Rejection> = [
  {
    name: "the gateway's entry imports the auth-side employee accounts",
    file: "apps/backend/src/backoffice/worker.ts",
    source: 'export * from "./auth/EmployeeAccounts.ts";\n',
    codes: [RESTRICTED],
  },
  {
    name: "a gateway module imports the auth-side admission through the backend's src",
    file: "apps/backend/src/backoffice/Backoffice.ts",
    source: 'export * from "../backoffice/auth/BackofficeAdmission.ts";\n',
    codes: [RESTRICTED],
  },
];

const passing: ReadonlyArray<Fixture> = [
  {
    name: "the gateway's entry imports the credentials type both sides share",
    file: "apps/backend/src/backoffice/worker.ts",
    source: 'export type { BackofficeCredentials } from "./BackofficeCredentials.ts";\n',
  },
  {
    name: "the auth Worker's entry imports the backoffice's handlers",
    file: "apps/backend/src/auth/worker.ts",
    source: 'export * from "../backoffice/auth/admittedBackofficeHandlers.ts";\n',
  },
];

describe("the BackofficeGateway never imports the code the auth Worker runs for it", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect.each(rejecting)(
      "rejects: $name",
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* lintFixture(WORKSPACE, fixture);

          expect(result).toStrictEqual({ exitCode: 1, codes: fixture.codes });
        }),
      30_000,
    );

    withFiles.effect.each(passing)(
      "passes: $name",
      (fixture) =>
        Effect.gen(function* () {
          const result = yield* lintFixture(WORKSPACE, fixture);

          expect(result).toStrictEqual({ exitCode: 0, codes: [] });
        }),
      30_000,
    );
  });
});
