import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { lintFixture } from "../support/real-lint.ts";
import type { Fixture } from "../support/real-lint.ts";

type Rejection = Fixture & { readonly codes: ReadonlyArray<string> };

const TSCONFIG = {
  compilerOptions: {
    strict: true,
    module: "nodenext",
    target: "es2022",
    noEmit: true,
    allowImportingTsExtensions: true,
  },
  include: ["apps/**/*.ts", "packages/**/*.ts"],
};

const WORKSPACE = {
  configs: [".oxlintrc.json", "apps/www-app/.oxlintrc.json", "packages/auth/.oxlintrc.json"],
  linked: ["node_modules", "tools", "apps/www-app/node_modules"],
  tsconfig: TSCONFIG,
};

const DIRECTION = "pourover-import-boundaries(dependency-direction)";

const WITHIN = "pourover-import-boundaries(local-imports-within)";

const ALLOWED = "pourover-import-boundaries(allowed-packages)";

const REQUIRE = "typescript(no-require-imports)";

// A `require` call with no Node types is `any`, which the root config's `no-unsafe-*` rules report on a binding.
const UNTYPED_REQUIRE = ["typescript(no-unsafe-assignment)", "typescript(no-unsafe-call)"];

// oxlint-disable-next-line effecttsgo/global-json -- quotes a fixture specifier as a JavaScript string literal, escaping its tabs, newlines and backslashes, for a fixture table built synchronously at module load; stringifying a string cannot throw.
const reexport = (specifier: string) => `export * from ${JSON.stringify(specifier)};\n`;

const lint = (fixture: Fixture) => lintFixture(WORKSPACE, fixture);

const rejecting: ReadonlyArray<Rejection> = [
  {
    name: "a package reaches the backend by relative path",
    file: "packages/api/src/Health.ts",
    source: 'export * from "../../../apps/backend/src/compatibility.ts";\n',
    codes: [DIRECTION],
  },
  {
    name: "a package loads the backend through require",
    file: "packages/api/src/Health.ts",
    source: 'export const probe = require("@pourover/backend/compatibility");\n',
    codes: [DIRECTION, ...UNTYPED_REQUIRE],
  },
  {
    name: "a package loads the backend through import-equals",
    file: "packages/api/src/Health.ts",
    source: 'import probe = require("@pourover/backend/compatibility");\n\nexport { probe };\n',
    codes: [DIRECTION],
  },
  {
    name: "a package reaches the backend by file URL",
    file: "packages/auth/src/index.ts",
    source: 'export const probe = () => import("file://{{workspace}}/apps/backend/src/compatibility.ts");\n',
    codes: [DIRECTION],
  },
  {
    name: "a package's path with an encoded separator fails",
    file: "packages/auth/src/index.ts",
    source: reexport("./roles/..%2fAuthOptions.ts"),
    codes: [DIRECTION],
  },
  {
    name: "browser code imports AuthOptions",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "@pourover/auth/AuthOptions";\n',
    codes: [ALLOWED],
  },
  {
    name: "a browser test imports AuthOptions through a static template",
    file: "apps/www-app/src/flags.test.ts",
    source: "export const probe = () => import(`@pourover/auth/AuthOptions`);\n",
    codes: [ALLOWED],
  },
  {
    name: "browser code imports Effect UI's test harness, though effect/** is allowed",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "effect/ui/testing/Story";\n',
    codes: [ALLOWED],
  },
  {
    name: "browser code imports Effect UI's HTML test harness",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "effect/ui/html/testing/HtmlScene";\n',
    codes: [ALLOWED],
  },
  {
    name: "browser code imports Effect UI's Node-only Vite server plugin",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "effect/ui/html/HtmlServerVite";\n',
    codes: [ALLOWED],
  },
  {
    name: "browser code imports Effect UI's kit",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "effect/ui/kit/Combobox";\n',
    codes: [ALLOWED],
  },
  {
    name: "a browser test imports Effect UI's server renderer",
    file: "apps/www-app/src/flags.test.ts",
    source: 'export * from "effect/ui/html/HtmlServer";\n',
    codes: [ALLOWED],
  },
  {
    name: "browser code loads AuthOptions through require",
    file: "apps/www-app/src/flags.ts",
    source: 'export const probe = require("@pourover/auth/AuthOptions");\n',
    codes: [ALLOWED, REQUIRE, ...UNTYPED_REQUIRE],
  },
  {
    name: "browser code loads AuthOptions through import-equals",
    file: "apps/www-app/src/flags.ts",
    source: 'import probe = require("@pourover/auth/AuthOptions");\n\nexport { probe };\n',
    codes: [ALLOWED, REQUIRE],
  },
  {
    name: "Identity imports AuthOptions directly",
    file: "packages/auth/src/Identity.ts",
    source: 'export * from "./AuthOptions.ts";\n',
    codes: [WITHIN],
  },
  {
    name: "Identity imports AuthOptions through a static template",
    file: "packages/auth/src/Identity.ts",
    source: "export const probe = () => import(`@pourover/auth/AuthOptions`);\n",
    codes: [ALLOWED],
  },
  {
    name: "a role module imports AuthOptions through a static template",
    file: "packages/auth/src/roles/ClientRole.ts",
    source: "export const probe = () => import(`@pourover/auth/AuthOptions`);\n",
    codes: [ALLOWED],
  },
  {
    name: "Identity's path with an encoded separator fails both path rules",
    file: "packages/auth/src/Identity.ts",
    source: reexport("./roles/..%2fAuthOptions.ts"),
    codes: [DIRECTION, WITHIN],
  },
  {
    name: "a role module loads AuthOptions through require",
    file: "packages/auth/src/roles/ClientRole.ts",
    source: 'export const probe = require("@pourover/auth/AuthOptions");\n',
    codes: [ALLOWED, REQUIRE, ...UNTYPED_REQUIRE],
  },
  {
    name: "Identity loads AuthOptions through require with a wrapped source",
    file: "packages/auth/src/Identity.ts",
    source: 'export const probe = require("./AuthOptions.ts" satisfies string);\n',
    codes: [WITHIN, REQUIRE, ...UNTYPED_REQUIRE],
  },
];

const passing: ReadonlyArray<Fixture> = [
  {
    name: "infra composes the web app's Website",
    file: "apps/infra/src/composeAuth.ts",
    source: 'export * from "@pourover/www-app/binding";\n',
  },
  {
    name: "a package imports its own module by relative path and another package by name",
    file: "packages/auth/src/index.ts",
    source: 'export * from "./Identity.ts";\n\nexport * from "@pourover/api";\n',
  },
  {
    name: "browser code imports Identity",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "@pourover/auth/Identity";\n',
  },
  {
    name: "browser code imports an Effect UI browser module",
    file: "apps/www-app/src/flags.ts",
    source: 'export * from "effect/ui/html/Html";\n',
  },
  {
    name: "a browser test imports Effect UI's test harness",
    file: "apps/www-app/src/flags.test.ts",
    source: 'export * from "effect/ui/testing/Story";\n\nexport * from "effect/ui/html/testing/HtmlScene";\n',
  },
  {
    name: "browser code calls a locally bound require",
    file: "apps/www-app/src/flags.ts",
    source:
      'const require = (name: string): string => name;\n\nexport const probe = require("@pourover/auth/AuthOptions");\n',
  },
  {
    name: "the web app's Worker imports AuthOptions",
    file: "apps/www-app/src/worker.ts",
    source: 'export * from "@pourover/auth/AuthOptions";\n',
  },
  {
    name: "Identity imports a role module",
    file: "packages/auth/src/Identity.ts",
    source: 'export * from "./roles/ClientRole.ts";\n',
  },
  {
    name: "a role module imports another, whatever the spelling",
    file: "packages/auth/src/roles/ClientRole.ts",
    source: 'export * from "./PartnerRole.ts";\n\nexport * from "./nested/../SuperRole.ts";\n',
  },
];

describe("import boundaries through the real oxlint and the checked-in configs", () => {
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
