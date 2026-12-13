import * as Array from "effect/Array";
import * as Function from "effect/Function";

import * as ImportBoundaries from "../../pourover/import-boundaries.ts";
import { ruleTester } from "../support/rule-tester.ts";

const cwd = "/repo";

const options = [
  {
    workspaces: {
      "@pourover/api": "packages/api",
      "@pourover/auth": "packages/auth",
      "@pourover/onboarding": "packages/onboarding",
      "@pourover/ui-www": "packages/ui/www",
      "@pourover/backend": "apps/backend",
      "@pourover/infra": "apps/infra",
      "@pourover/www-app": "apps/www-app",
      "@pourover/oxlint-plugins": "tools/oxlint",
    },
  },
];

const at = (filename: string, code: string) => ({ cwd, filename, options, code });

// oxlint-disable-next-line effecttsgo/global-json -- quotes a fixture specifier as a JavaScript string literal, escaping its tabs, newlines and backslashes, for a fixture table built synchronously at module load; stringifying a string cannot throw.
const reexport = (specifier: string) => `export * from ${JSON.stringify(specifier)};`;

ruleTester.run("dependency-direction", ImportBoundaries.dependencyDirection, {
  valid: [
    {
      name: "a package imports another package by name",
      ...at("packages/api/src/Me.ts", `import { Actor } from "@pourover/auth/Identity";`),
    },
    {
      name: "a package imports its own modules by relative path",
      ...at("packages/onboarding/test/Story.test.ts", `import { UserId } from "../src/UserId.ts";`),
    },
    {
      name: "the web app imports contracts from packages",
      ...at(
        "apps/www-app/src/service/Onboarding.ts",
        `
          import { Api } from "@pourover/api";
          import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
        `,
      ),
    },
    {
      name: "the backend imports server-side package entry points",
      ...at("apps/backend/src/auth/worker.ts", `import { authOptions } from "@pourover/auth/AuthOptions";`),
    },
    {
      name: "infra composes the web app's Website",
      ...at("apps/infra/src/composeAuth.ts", `import { WwwApp } from "@pourover/www-app/binding";`),
    },
    {
      name: "infra tests compose backend Workers",
      ...at(
        "apps/infra/test/local/www-app.test.ts",
        `import { OnboardingWorker } from "@pourover/backend/onboarding/binding";`,
      ),
    },
    {
      name: "an app imports its own package exports",
      ...at("apps/www-app/src/services.ts", `import { Onboarding } from "@pourover/www-app/service/Onboarding";`),
    },
    {
      name: "a nested package is its own workspace",
      ...at("packages/ui/www/src/Button.ts", `import { tone } from "../theme/tone.ts";`),
    },
    {
      name: "third-party and builtin imports are out of scope",
      ...at(
        "packages/onboarding/src/UserId.ts",
        `
          import * as Schema from "effect/Schema";
          import * as Domain from "@alchemy.run/domain";
          import * as NodePath from "node:path";
          import "./side-effect.ts";
        `,
      ),
    },
    {
      name: "a package's relative and package imports whose names start with file are not file URLs",
      ...at(
        "packages/auth/src/index.ts",
        `
          import { Actor } from "./Identity.ts";
          import { probe } from "./file:probe.ts";
          import { fileTypeFromBuffer } from "file-type";
          import * as Schema from "effect/Schema";
        `,
      ),
    },
    {
      name: "a package's relative import with a query stays in its own workspace",
      ...at("packages/auth/src/index.ts", reexport("./Identity.ts?raw")),
    },
    {
      name: "a package imports the runtime's node: and cloudflare: modules",
      ...at(
        "packages/auth/src/index.ts",
        `
          import * as NodePath from "node:path";
          import { env } from "cloudflare:workers";
        `,
      ),
    },
    {
      name: "files outside every workspace are not checked",
      ...at("vitest.config.ts", `import { worker } from "./apps/backend/src/api/worker.ts";`),
    },
    {
      name: "dynamic imports without a static source are not checked",
      ...at("packages/api/src/Health.ts", "export const load = (path: string) => import(`../../../apps/${path}`);"),
    },
    {
      name: "a locally bound function named require is not a module load",
      ...at(
        "packages/api/src/Health.ts",
        `
          const require = (name: string) => name;
          export const probe = require("@pourover/backend/compatibility");
        `,
      ),
    },
    {
      name: "infra loads a backend binding through CommonJS",
      ...at("apps/infra/src/composeAuth.ts", `export const probe = require("@pourover/backend/auth/binding");`),
    },
    {
      name: "a value binding named require shadows the loader in every scope that can hold one",
      ...at(
        "packages/api/src/Health.ts",
        `
          import { require as load } from "./loader.ts";
          export const parameter = (require: typeof load) => require("@pourover/backend/compatibility");
          export const nested = () => {
            function require(name: string) {
              return name;
            }

            return require("@pourover/backend/compatibility");
          };
          export const caught = () => {
            try {
              return undefined;
            } catch (require) {
              return require("@pourover/backend/compatibility");
            }
          };
        `,
      ),
    },
    {
      name: "a type alias does not hide an outer value binding",
      ...at(
        "packages/api/src/Health.ts",
        `
          const require = (name: string) => name;
          export const typed = () => {
            type require = string;

            return require("@pourover/backend/compatibility");
          };
        `,
      ),
    },
    {
      name: "a class named require is not a module load",
      ...at(
        "packages/api/src/Health.ts",
        `
          export const named = class require {
            static load() {
              return require("@pourover/backend/compatibility");
            }
          };
          export const declared = () => {
            class require {}

            return require("@pourover/backend/compatibility");
          };
        `,
      ),
    },
    {
      name: "a value import named require is not a module load",
      ...at(
        "packages/api/src/Health.ts",
        `
          import { require } from "./loader.ts";
          export const probe = require("@pourover/backend/compatibility");
        `,
      ),
    },
    {
      name: "a function merged with a namespace named require is not a module load",
      ...at(
        "packages/api/src/Health.ts",
        `
          export function require(name: string): string {
            return name;
          }
          export namespace require {
            export const local = "local";
          }
          export const probe = require("@pourover/backend/compatibility");
        `,
      ),
    },
    {
      name: "a wrapped call to a locally bound require is not a module load",
      ...at(
        "packages/api/src/Health.ts",
        `
          const require = (name: string) => name;
          export const probe = require!("@pourover/backend/compatibility");
        `,
      ),
    },
    {
      name: "a wrapped source passed to a locally bound require is not a module load",
      ...at(
        "packages/api/src/Health.ts",
        `
          const require = (name: string) => name;
          export const probe = require("@pourover/backend/compatibility" satisfies string);
        `,
      ),
    },
    {
      name: "a default parameter sees an earlier parameter named require",
      ...at(
        "packages/api/src/Health.ts",
        `
          export const probe = (
            require: (name: string) => string,
            loaded = require("@pourover/backend/compatibility"),
          ) => loaded;
        `,
      ),
    },
    {
      name: "a function body's calls see its own require, hoisted or not",
      ...at(
        "packages/api/src/Health.ts",
        `
          export const declared = (loaded = 1) => {
            const require = (name: string) => name;

            return [loaded, require("@pourover/backend/compatibility")];
          };
          export function hoisted() {
            const loaded = require("@pourover/backend/compatibility");

            function require(name: string) {
              return name;
            }

            return loaded;
          }
        `,
      ),
    },
  ],
  invalid: [
    {
      name: "a package reaches the backend by relative path",
      ...at("packages/api/src/Health.ts", `import { Health } from "../../../apps/backend/src/Health.ts";`),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "../../../apps/backend/src/Health.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package imports the web app by workspace alias",
      ...at(
        "packages/onboarding/src/Client/Progress.ts",
        `import { Onboarding } from "@pourover/www-app/service/Onboarding";`,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "@pourover/www-app/service/Onboarding", target: "apps/www-app" },
        },
      ],
    },
    {
      name: "a package test imports a backend composition",
      ...at(
        "packages/onboarding/test/ClientOnboardingApi.test.ts",
        `import { composeOnboarding } from "@pourover/backend/onboarding/composeOnboarding";`,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "@pourover/backend/onboarding/composeOnboarding", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package reaches infra",
      ...at("packages/ui/www/src/Button.ts", `import { Database } from "../../../../apps/infra/src/Database.ts";`),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "../../../../apps/infra/src/Database.ts", target: "apps/infra" },
        },
      ],
    },
    {
      name: "the web app imports the backend by workspace alias",
      ...at("apps/www-app/src/entry.ts", `import { AuthWorker } from "@pourover/backend/auth/binding";`),
      errors: [
        { messageId: "appImportsApp", data: { source: "@pourover/backend/auth/binding", target: "apps/backend" } },
      ],
    },
    {
      name: "the web app reaches the backend by relative path",
      ...at("apps/www-app/src/service/AuthSession.ts", `import { worker } from "../../../backend/src/api/worker.ts";`),
      errors: [
        { messageId: "appImportsApp", data: { source: "../../../backend/src/api/worker.ts", target: "apps/backend" } },
      ],
    },
    {
      name: "the web app's binding imports a backend module",
      ...at("apps/www-app/binding.ts", `import { compatibility } from "@pourover/backend/compatibility";`),
      errors: [
        { messageId: "appImportsApp", data: { source: "@pourover/backend/compatibility", target: "apps/backend" } },
      ],
    },
    {
      name: "a backend test imports the web app",
      ...at(
        "apps/backend/test/onboarding/ClientOnboardingApi.test.ts",
        `import { Onboarding } from "@pourover/www-app/service/Onboarding";`,
      ),
      errors: [
        {
          messageId: "appImportsApp",
          data: { source: "@pourover/www-app/service/Onboarding", target: "apps/www-app" },
        },
      ],
    },
    {
      name: "apps import infra by alias or relative path",
      ...at(
        "apps/backend/src/auth/AuthHyperdrive.ts",
        `
          import { Database } from "@pourover/infra/src/Database";
          import { composeAuth } from "../../../infra/src/composeAuth.ts";
        `,
      ),
      errors: [
        { messageId: "appImportsInfra", line: 2 },
        { messageId: "appImportsInfra", line: 3 },
      ],
    },
    {
      name: "infra reaches a backend module by relative path",
      ...at(
        "apps/infra/test/local/www-app.test.ts",
        `import { compatibility } from "../../../backend/src/compatibility.ts";`,
      ),
      errors: [
        {
          messageId: "relativeIntoWorkspace",
          data: {
            source: "../../../backend/src/compatibility.ts",
            target: "apps/backend",
            name: "@pourover/backend",
          },
        },
      ],
    },
    {
      name: "the web app's browser code reaches AuthOptions by relative path",
      ...at(
        "apps/www-app/src/service/AuthSession.ts",
        `import { authOptions } from "../../../../packages/auth/src/AuthOptions.ts";`,
      ),
      errors: [
        {
          messageId: "relativeIntoWorkspace",
          data: {
            source: "../../../../packages/auth/src/AuthOptions.ts",
            target: "packages/auth",
            name: "@pourover/auth",
          },
        },
      ],
    },
    {
      name: "a package reaches a sibling package by relative path",
      ...at("packages/api/src/Me.ts", `import { Actor } from "../../auth/src/Identity.ts";`),
      errors: [
        {
          messageId: "relativeIntoWorkspace",
          data: { source: "../../auth/src/Identity.ts", target: "packages/auth", name: "@pourover/auth" },
        },
      ],
    },
    {
      name: "every import and re-export form is checked",
      ...at(
        "packages/api/src/index.ts",
        `
          import type { Env } from "@pourover/backend";
          export * from "@pourover/backend/auth/binding";
          export { WwwApp } from "@pourover/www-app/binding";
          export type { Session } from "@pourover/backend/auth/Session";
          export const load = () => import("@pourover/backend/onboarding/worker");
          export const lazy = () => import(\`@pourover/www-app/binding\`);
          export type Worker = typeof import("@pourover/backend/onboarding/binding");
        `,
      ),
      errors: Array.map([2, 3, 4, 5, 6, 7, 8], (line) => ({ messageId: "packageImportsApp", line })),
    },
    {
      name: "CommonJS loads and TypeScript import-equals are checked",
      ...at(
        "packages/auth/src/index.ts",
        `
          export const probe = require("@pourover/backend/compatibility");
          export const relative = require(\`../../../apps/backend/src/compatibility.ts\`);
          import equals = require("@pourover/www-app/binding");
          export import reexported = require("@pourover/infra");
        `,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          line: 2,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
        {
          messageId: "packageImportsApp",
          line: 3,
          data: { source: "../../../apps/backend/src/compatibility.ts", target: "apps/backend" },
        },
        {
          messageId: "packageImportsApp",
          line: 4,
          data: { source: "@pourover/www-app/binding", target: "apps/www-app" },
        },
        { messageId: "packageImportsApp", line: 5, data: { source: "@pourover/infra", target: "apps/infra" } },
      ],
    },
    {
      name: "a require outside the scope that shadows it is still checked",
      ...at(
        "packages/api/src/Health.ts",
        `
          export const local = (require: (name: string) => string) => require("@pourover/backend/auth/binding");
          export const probe = require("@pourover/backend/compatibility");
        `,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          line: 3,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
      ],
    },
    ...Array.map(
      [
        "type require = string;",
        "interface require { name: string }",
        'import type { require } from "./loader.ts";',
        'import { type require } from "./loader.ts";',
        'import type require from "./loader.ts";',
        'import type * as require from "./loader.ts";',
        'import type require = require("./loader.ts");',
        "declare const require: (name: string) => unknown;",
        "declare function require(name: string): unknown;",
        "declare class require {}",
      ],
      (declaration) => ({
        name: `a require beside \`${declaration}\` is still checked`,
        ...at(
          "packages/auth/src/index.ts",
          `${declaration}\nexport const probe = require("@pourover/backend/compatibility");`,
        ),
        errors: [
          {
            messageId: "packageImportsApp",
            line: 2,
            data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
          },
        ],
      }),
    ),
    {
      // A conservative false positive: TypeScript rejects a block-local `declare` (TS1184).
      name: "a require that resolves to an inner declare is checked, even over an outer value",
      ...at(
        "packages/auth/src/index.ts",
        `
          const require = (name: string) => name;
          export const outer = require("@pourover/backend/compatibility");
          export const ambient = () => {
            declare const require: (name: string) => string;

            return require("@pourover/backend/compatibility");
          };
        `,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          line: 7,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a default parameter's nested require that resolves to a declare is checked, whatever the body declares",
      ...at(
        "packages/auth/src/index.ts",
        `
          export const probe = (loaded = (() => {
            declare const require: (name: string) => string;

            return require("@pourover/backend/compatibility");
          })()) => {
            const require = (name: string): string => name;

            return [loaded, require("local")];
          };
        `,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          line: 5,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
      ],
    },
    ...Array.map(
      ["export enum require { Local }", 'export namespace require { export const local = "local"; }'],
      (declaration) => ({
        name: `a require that resolves to \`${declaration}\` is checked`,
        ...at(
          "packages/auth/src/index.ts",
          `${declaration}\nexport const probe = require("@pourover/backend/compatibility");`,
        ),
        errors: [
          {
            messageId: "packageImportsApp",
            line: 2,
            data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
          },
        ],
      }),
    ),
    {
      name: "a require behind a transparent TypeScript wrapper is still checked",
      ...at(
        "packages/auth/src/index.ts",
        `
          type Loader = (name: string) => unknown;
          export const nonNull = require!("@pourover/backend/compatibility");
          export const asserted = (require as Loader)("@pourover/backend/compatibility");
          export const satisfied = (require satisfies Loader)("@pourover/backend/compatibility");
          export const angled = (<Loader>require)("@pourover/backend/compatibility");
          export const instantiated = (require<string>)("@pourover/backend/compatibility");
        `,
      ),
      errors: Array.map([3, 4, 5, 6, 7], (line) => ({ messageId: "packageImportsApp", line })),
    },
    {
      name: "a source behind a transparent TypeScript wrapper is checked in every form that accepts one",
      ...at(
        "packages/auth/src/index.ts",
        `
          export const load = () => import("@pourover/backend/compatibility" satisfies string);
          export const template = () => import(\`@pourover/backend/compatibility\` satisfies string);
          export const asserted = () => import(("@pourover/www-app/binding") as string);
          export const probe = require("@pourover/backend/compatibility" satisfies string);
          export const angled = require(<string>\`../../../apps/infra/src/Database.ts\`);
        `,
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          line: 2,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
        {
          messageId: "packageImportsApp",
          line: 3,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
        {
          messageId: "packageImportsApp",
          line: 4,
          data: { source: "@pourover/www-app/binding", target: "apps/www-app" },
        },
        {
          messageId: "packageImportsApp",
          line: 5,
          data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
        },
        {
          messageId: "packageImportsApp",
          line: 6,
          data: { source: "../../../apps/infra/src/Database.ts", target: "apps/infra" },
        },
      ],
    },
    {
      name: "a default parameter's require is the loader, whatever its function body declares",
      ...at(
        "packages/auth/src/index.ts",
        `
          export const declared = (loaded = require("@pourover/backend/compatibility")) => {
            function require(name: string): string {
              return name;
            }

            return [loaded, require("local")];
          };
          export const bound = (loaded = require("@pourover/backend/compatibility")) => {
            const require = (name: string): string => name;

            return [loaded, require("local")];
          };
          export function hoisted(loaded = require("@pourover/backend/compatibility")) {
            var require = (name: string): string => name;

            return [loaded, require("local")];
          }
        `,
      ),
      errors: Array.map([2, 9, 14], (line) => ({
        messageId: "packageImportsApp",
        line,
        data: { source: "@pourover/backend/compatibility", target: "apps/backend" },
      })),
    },
    {
      name: "an absolute path is resolved like a relative one",
      ...at("packages/api/src/Health.ts", `export * from "/repo/apps/backend/src/compatibility.ts";`),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "/repo/apps/backend/src/compatibility.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package reaches the backend by file URL",
      ...at(
        "packages/auth/src/index.ts",
        `export const probe = () => import("file:///repo/apps/backend/src/compatibility.ts");`,
      ),
      errors: [{ messageId: "urlImport", data: { source: "file:///repo/apps/backend/src/compatibility.ts" } }],
    },
    {
      name: "a file URL into the importer's own workspace fails too",
      ...at("packages/auth/src/index.ts", `export * from "file:///repo/packages/auth/src/Identity.ts";`),
      errors: [{ messageId: "urlImport", data: { source: "file:///repo/packages/auth/src/Identity.ts" } }],
    },
    {
      name: "a file URL scheme fails in any letter case",
      ...at("packages/auth/src/index.ts", `export * from "FILE:///repo/apps/backend/src/compatibility.ts";`),
      errors: [{ messageId: "urlImport", data: { source: "FILE:///repo/apps/backend/src/compatibility.ts" } }],
    },
    {
      name: "a wrapped file URL fails",
      ...at(
        "packages/auth/src/index.ts",
        `export const probe = () => import("file:///repo/apps/backend/src/compatibility.ts" satisfies string);`,
      ),
      errors: [{ messageId: "urlImport", data: { source: "file:///repo/apps/backend/src/compatibility.ts" } }],
    },
    {
      name: "a file URL fails however the URL parser's whitespace removal spells it",
      ...at(
        "packages/auth/src/index.ts",
        Function.pipe(
          [
            "fi\tle:///repo/apps/backend/src/compatibility.ts",
            " file:///repo/apps/backend/src/compatibility.ts",
            "\nfile:///repo/apps/backend/src/compatibility.ts",
            "fi\nle:///repo/apps/backend/src/compatibility.ts",
          ],
          Array.map(reexport),
          Array.join("\n"),
        ),
      ),
      errors: [
        { messageId: "urlImport", line: 1, data: { source: "fi\tle:///repo/apps/backend/src/compatibility.ts" } },
        { messageId: "urlImport", line: 2, data: { source: " file:///repo/apps/backend/src/compatibility.ts" } },
        { messageId: "urlImport", line: 3, data: { source: "\nfile:///repo/apps/backend/src/compatibility.ts" } },
        { messageId: "urlImport", line: 4, data: { source: "fi\nle:///repo/apps/backend/src/compatibility.ts" } },
      ],
    },
    {
      name: "a data: URL fails",
      ...at("packages/auth/src/index.ts", reexport("data:text/javascript,export default 1")),
      errors: [{ messageId: "urlImport", data: { source: "data:text/javascript,export default 1" } }],
    },
    {
      name: "an https: URL fails",
      ...at("packages/auth/src/index.ts", reexport("https://example.com/module.js")),
      errors: [{ messageId: "urlImport", data: { source: "https://example.com/module.js" } }],
    },
    {
      name: "a package reaches the backend through a percent-encoded letter",
      ...at("packages/auth/src/index.ts", reexport("../../../apps/%62ackend/src/compatibility.ts")),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "../../../apps/%62ackend/src/compatibility.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package reaches the backend through a percent-encoded apps directory",
      ...at("packages/auth/src/index.ts", reexport("../../../%61pps/backend/src/compatibility.ts")),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "../../../%61pps/backend/src/compatibility.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package reaches the backend through a backslash separator",
      ...at("packages/auth/src/index.ts", reexport("../../../apps\\backend/src/compatibility.ts")),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "../../../apps\\backend/src/compatibility.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package reaches the backend through an embedded tab",
      ...at("packages/auth/src/index.ts", reexport("../../../apps/back\tend/src/compatibility.ts")),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "../../../apps/back\tend/src/compatibility.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a package reaches the backend through a query that hides dot segments",
      ...at(
        "packages/auth/src/index.ts",
        reexport("../../../apps/backend/src/compatibility.ts?/../../../../packages/auth/src/Identity.ts"),
      ),
      errors: [
        {
          messageId: "packageImportsApp",
          data: {
            source: "../../../apps/backend/src/compatibility.ts?/../../../../packages/auth/src/Identity.ts",
            target: "apps/backend",
          },
        },
      ],
    },
    {
      name: "a package reaches the backend as the filesystem reads a query",
      ...at("packages/auth/src/index.ts", reexport("./Identity.ts?/../../../../apps/backend/src/compatibility.ts")),
      errors: [
        {
          messageId: "packageImportsApp",
          data: { source: "./Identity.ts?/../../../../apps/backend/src/compatibility.ts", target: "apps/backend" },
        },
      ],
    },
    {
      name: "a path the ESM loader cannot resolve to a file fails",
      ...at(
        "packages/auth/src/index.ts",
        `
          export * from "./roles/..%2fAuthOptions.ts";
          export * from "./roles/..%5CAuthOptions.ts";
          export * from "./roles/%zz.ts";
          export * from "//host/repo/apps/backend/src/compatibility.ts";
          export * from "//[/x.ts";
        `,
      ),
      errors: [
        { messageId: "unresolvable", data: { source: "./roles/..%2fAuthOptions.ts" } },
        { messageId: "unresolvable", data: { source: "./roles/..%5CAuthOptions.ts" } },
        { messageId: "unresolvable", data: { source: "./roles/%zz.ts" } },
        { messageId: "unresolvable", data: { source: "//host/repo/apps/backend/src/compatibility.ts" } },
        { messageId: "unresolvable", data: { source: "//[/x.ts" } },
      ],
    },
    {
      name: "an unmapped workspace package fails closed",
      ...at("apps/www-app/src/view.ts", `import { Button } from "@pourover/ui-native/Button";`),
      errors: [
        {
          messageId: "unknownWorkspace",
          data: { source: "@pourover/ui-native/Button", name: "@pourover/ui-native" },
        },
      ],
    },
  ],
});

const roles = [{ directory: "packages/auth/src/roles" }];

const inAuth = (filename: string, code: string) => ({ cwd, filename, options: roles, code });

const outside = (source: string, target: string) => ({
  messageId: "outside",
  data: { source, target, directory: "packages/auth/src/roles" },
});

ruleTester.run("local-imports-within", ImportBoundaries.localImportsWithin, {
  valid: [
    {
      name: "Identity imports the role modules",
      ...inAuth(
        "packages/auth/src/Identity.ts",
        `
          import { ClientRole } from "./roles/ClientRole.ts";
          export * from "./roles/PartnerRole.ts";
        `,
      ),
    },
    {
      name: "a role module imports another, whatever the spelling",
      ...inAuth(
        "packages/auth/src/roles/ClientRole.ts",
        `
          import { PartnerRole } from "./PartnerRole.ts";
          export * from "./nested/../SuperRole.ts";
        `,
      ),
    },
    {
      name: "package names are left to the import allowlist",
      ...inAuth("packages/auth/src/Identity.ts", `import * as Schema from "effect/Schema";`),
    },
    {
      name: "a locally bound function named require is not a module load",
      ...inAuth(
        "packages/auth/src/roles/ClientRole.ts",
        `
          const require = (name: string) => name;
          export const probe = require("../AuthOptions.ts");
        `,
      ),
    },
    {
      name: "Identity imports a role module with a query",
      ...inAuth("packages/auth/src/Identity.ts", reexport("./roles/ClientRole.ts?raw")),
    },
    {
      name: "a wrapped source that stays inside the directory passes",
      ...inAuth(
        "packages/auth/src/Identity.ts",
        `export const load = () => import("./roles/ClientRole.ts" satisfies string);`,
      ),
    },
  ],
  invalid: [
    {
      name: "Identity reaches AuthOptions directly",
      ...inAuth("packages/auth/src/Identity.ts", `export * from "./AuthOptions.ts";`),
      errors: [outside("./AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "Identity leaves the roles through a dot segment",
      ...inAuth("packages/auth/src/Identity.ts", `export * from "./roles/../AuthOptions.ts";`),
      errors: [outside("./roles/../AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "a role module leaves the roles through a dot segment",
      ...inAuth("packages/auth/src/roles/ClientRole.ts", `export * from "./../AuthOptions.ts";`),
      errors: [outside("./../AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "a sibling directory that shares the prefix is outside",
      ...inAuth("packages/auth/src/roles/ClientRole.ts", `export * from "../roles-admin/Admin.ts";`),
      errors: [outside("../roles-admin/Admin.ts", "packages/auth/src/roles-admin/Admin.ts")],
    },
    {
      name: "every load form is checked, absolute paths included",
      ...inAuth(
        "packages/auth/src/roles/PartnerRole.ts",
        `
          export const probe = require("../AuthLogger.ts");
          import equals = require("../AuthOptions.ts");
          export const load = () => import("../index.ts");
          export type Options = typeof import("../AuthOptions.ts");
          export * from "/repo/packages/auth/src/AuthOptions.ts";
        `,
      ),
      errors: [
        outside("../AuthLogger.ts", "packages/auth/src/AuthLogger.ts"),
        outside("../AuthOptions.ts", "packages/auth/src/AuthOptions.ts"),
        outside("../index.ts", "packages/auth/src/index.ts"),
        outside("../AuthOptions.ts", "packages/auth/src/AuthOptions.ts"),
        outside("/repo/packages/auth/src/AuthOptions.ts", "packages/auth/src/AuthOptions.ts"),
      ],
    },
    {
      name: "a wrapped source is checked, and a default parameter's require is the loader",
      ...inAuth(
        "packages/auth/src/Identity.ts",
        `
          export const load = () => import("./roles/../AuthOptions.ts" satisfies string);
          export const template = () => import(\`./AuthOptions.ts\` as string);
          export const probe = require("./AuthLogger.ts" satisfies string);
          export const shadowed = (loaded = require("./index.ts")) => {
            const require = (name: string): string => name;

            return [loaded, require("local")];
          };
        `,
      ),
      errors: [
        outside("./roles/../AuthOptions.ts", "packages/auth/src/AuthOptions.ts"),
        outside("./AuthOptions.ts", "packages/auth/src/AuthOptions.ts"),
        outside("./AuthLogger.ts", "packages/auth/src/AuthLogger.ts"),
        outside("./index.ts", "packages/auth/src/index.ts"),
      ],
    },
    {
      name: "a default parameter's nested require that resolves to a declare is the loader",
      ...inAuth(
        "packages/auth/src/Identity.ts",
        `
          export const probe = (loaded = (() => {
            declare const require: (name: string) => string;

            return require("./roles/../AuthOptions.ts");
          })()) => {
            const require = (name: string): string => name;

            return [loaded, require("local")];
          };
        `,
      ),
      errors: [{ ...outside("./roles/../AuthOptions.ts", "packages/auth/src/AuthOptions.ts"), line: 5 }],
    },
    {
      name: "Identity leaves the roles through percent-encoded dot segments",
      ...inAuth("packages/auth/src/Identity.ts", reexport("./roles/%2e%2e/AuthOptions.ts")),
      errors: [outside("./roles/%2e%2e/AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "Identity leaves the roles through backslash separators",
      ...inAuth("packages/auth/src/Identity.ts", reexport("./roles\\..\\AuthOptions.ts")),
      errors: [outside("./roles\\..\\AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "Identity leaves the roles through an embedded newline",
      ...inAuth("packages/auth/src/Identity.ts", reexport("./roles/..\n/AuthOptions.ts")),
      errors: [outside("./roles/..\n/AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "Identity reaches AuthOptions behind a query or fragment that names a role",
      ...inAuth(
        "packages/auth/src/Identity.ts",
        `
          export * from "./AuthOptions.ts?/../roles/ClientRole.ts";
          export * from "./AuthOptions.ts#/../roles/ClientRole.ts";
        `,
      ),
      errors: [
        outside("./AuthOptions.ts?/../roles/ClientRole.ts", "packages/auth/src/AuthOptions.ts"),
        outside("./AuthOptions.ts#/../roles/ClientRole.ts", "packages/auth/src/AuthOptions.ts"),
      ],
    },
    {
      name: "Identity leaves the roles as the filesystem reads a query",
      ...inAuth("packages/auth/src/Identity.ts", reexport("./roles/ClientRole.ts?/../../AuthOptions.ts")),
      errors: [outside("./roles/ClientRole.ts?/../../AuthOptions.ts", "packages/auth/src/AuthOptions.ts")],
    },
    {
      name: "Identity's path the ESM loader cannot resolve to a file fails",
      ...inAuth("packages/auth/src/Identity.ts", `export * from "./roles/..%2fAuthOptions.ts";`),
      errors: [{ messageId: "unresolvable", data: { source: "./roles/..%2fAuthOptions.ts" } }],
    },
  ],
});

const allowlist = [
  { allow: ["effect", "effect/**", "@pourover/auth/Identity", "@pourover/onboarding/**"], message: "Browser code." },
];

const inBrowser = (code: string) => ({ cwd, filename: "apps/www-app/src/flags.ts", options: allowlist, code });

const denylist = [
  {
    allow: ["effect", "effect/**"],
    deny: ["effect/ui/testing", "effect/ui/testing/**", "effect/ui/html/HtmlServer"],
    message: "Browser code.",
  },
];

const deniedInBrowser = (code: string) => ({ cwd, filename: "apps/www-app/src/flags.ts", options: denylist, code });

const notAllowed = (source: string, line: number) => ({
  messageId: "notAllowed",
  line,
  data: { source, message: "Browser code." },
});

ruleTester.run("allowed-packages", ImportBoundaries.allowedPackages, {
  valid: [
    {
      name: "listed packages and the modules beneath a /** entry are allowed, whatever the quoting",
      ...inBrowser(`
        import * as Schema from "effect/Schema";
        import { Actor } from "@pourover/auth/Identity";
        export * from "@pourover/onboarding/ClientOnboardingApi.api";
        export const load = () => import(\`@pourover/auth/Identity\`);
        export type Effect = typeof import("effect");
      `),
    },
    {
      name: "path imports are left to the path rules",
      ...inBrowser(`
        import { flags } from "./flags.ts";
        export * from "../binding.ts";
        export * from "/repo/apps/www-app/src/view.ts";
      `),
    },
    {
      name: "sources that are not static are not checked",
      ...inBrowser("export const load = (name: string) => import(`@pourover/auth/${name}`);"),
    },
    {
      name: "a locally bound function named require is not a module load",
      ...inBrowser(`
        const require = (name: string) => name;
        export const probe = require("@pourover/auth/AuthOptions");
      `),
    },
    {
      name: "a module beside a denied one, or above it, is still allowed",
      ...deniedInBrowser(`
        import * as Html from "effect/ui/html/Html";
        import * as HtmlServerHttp from "effect/ui/html/HtmlServerHttp";
        import * as Testable from "effect/ui/testingExtra";
        export type Ui = typeof import("effect/ui");
      `),
    },
    {
      name: "a wrapped source is allowed when its package is",
      ...inBrowser(`
        export const load = () => import("@pourover/auth/Identity" satisfies string);
        const require = (name: string) => name;
        export const probe = require("@pourover/auth/AuthOptions" satisfies string);
      `),
    },
  ],
  invalid: [
    {
      name: "every load form is checked, with a string or a static template source",
      ...inBrowser(`
        import { authOptions } from "@pourover/auth/AuthOptions";
        export * from "@pourover/auth";
        export { AuthLogger } from "@pourover/auth/AuthLogger";
        export const load = () => import(\`@pourover/auth/AuthOptions\`);
        export const fs = () => import("node:fs");
        export type Options = typeof import("@pourover/auth/AuthOptions");
        export const probe = require(\`@pourover/auth/AuthOptions\`);
        import equals = require("@pourover/auth/AuthOptions");
      `),
      errors: [
        notAllowed("@pourover/auth/AuthOptions", 2),
        notAllowed("@pourover/auth", 3),
        notAllowed("@pourover/auth/AuthLogger", 4),
        notAllowed("@pourover/auth/AuthOptions", 5),
        notAllowed("node:fs", 6),
        notAllowed("@pourover/auth/AuthOptions", 7),
        notAllowed("@pourover/auth/AuthOptions", 8),
        notAllowed("@pourover/auth/AuthOptions", 9),
      ],
    },
    {
      name: "a wrapped source is checked, and a default parameter's require is the loader",
      ...inBrowser(`
        export const load = () => import("@pourover/auth/AuthOptions" satisfies string);
        export const template = () => import(\`@pourover/auth/AuthOptions\` satisfies string);
        export const probe = require("node:fs" as string);
        export const shadowed = (loaded = require("@pourover/auth")) => {
          function require(name: string): string {
            return name;
          }

          return [loaded, require("local")];
        };
      `),
      errors: [
        notAllowed("@pourover/auth/AuthOptions", 2),
        notAllowed("@pourover/auth/AuthOptions", 3),
        notAllowed("node:fs", 4),
        notAllowed("@pourover/auth", 5),
      ],
    },
    {
      name: "a default parameter's nested require that resolves to a declare is the loader",
      ...inBrowser(`
        export const probe = (loaded = (() => {
          declare const require: (name: string) => string;

          return require("@pourover/auth/AuthOptions");
        })()) => {
          const require = (name: string): string => name;

          return [loaded, require("local")];
        };
      `),
      errors: [notAllowed("@pourover/auth/AuthOptions", 5)],
    },
    {
      name: "a denied entry refuses itself and what lies beneath its /**, though an allowed entry matches, in every load form",
      ...deniedInBrowser(`
        import * as Story from "effect/ui/testing/Story";
        export * from "effect/ui/testing";
        export const load = () => import("effect/ui/html/HtmlServer");
        export type Scene = typeof import("effect/ui/testing/Scene");
      `),
      errors: [
        notAllowed("effect/ui/testing/Story", 2),
        notAllowed("effect/ui/testing", 3),
        notAllowed("effect/ui/html/HtmlServer", 4),
        notAllowed("effect/ui/testing/Scene", 5),
      ],
    },
    {
      name: "an entry matches itself or what lies beneath its /**, not a shared prefix",
      ...inBrowser(`
        import * as Extra from "effect-extra";
        import { Actor } from "@pourover/auth/IdentityAdmin";
        import { Onboarding } from "@pourover/onboarding";
      `),
      errors: [
        notAllowed("effect-extra", 2),
        notAllowed("@pourover/auth/IdentityAdmin", 3),
        notAllowed("@pourover/onboarding", 4),
      ],
    },
  ],
});
