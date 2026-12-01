import { namespaceImports as rule } from "../../pourover/effect-imports.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "src/fixture.ts";

ruleTester.run("namespace-imports", rule, {
  valid: [
    {
      name: "namespace imports of module paths",
      filename: FILE,
      code: `
        import * as Effect from "effect/Effect";
        import * as HttpClientRequest from "effect/unstable/http/HttpClientRequest";
        import * as SqliteClient from "@effect/sql-sqlite-do/SqliteClient";
      `,
    },
    {
      name: "type-only imports",
      filename: FILE,
      code: `
        import type { Layer } from "effect";
        import type { Option } from "effect/Option";
        import { type Exit } from "effect/Exit";
      `,
    },
    {
      name: "named helpers from effect/Function",
      filename: FILE,
      code: `import { dual, identity, pipe } from "effect/Function";`,
    },
    {
      name: "side-effect imports, non-Effect packages and exempt packages",
      filename: FILE,
      code: `
        import "effect/Effect";
        import { readFile } from "node:fs/promises";
        import { describe, it } from "@effect/vitest";
      `,
    },
    {
      name: "type-only re-export from a barrel",
      filename: FILE,
      code: `export type { Layer } from "effect";`,
    },
  ],
  invalid: [
    {
      name: "named module import from the barrel is fixed",
      filename: FILE,
      code: `import { Effect } from "effect";`,
      output: `import * as Effect from "effect/Effect";`,
      errors: [{ messageId: "barrelModule", data: { local: "Effect", source: "effect", name: "Effect" } }],
    },
    {
      name: "several modules and aliases from the barrel are fixed together",
      filename: FILE,
      code: `import { Effect, Schema as S } from "effect";`,
      output: `import * as Effect from "effect/Effect";\nimport * as S from "effect/Schema";`,
      errors: [{ messageId: "barrelModule" }, { messageId: "barrelModule" }],
    },
    {
      name: "lowercase sub-barrels and @effect package roots are fixed",
      filename: FILE,
      code: `import { HttpClient } from "effect/unstable/http";\nimport { PgClient } from "@effect/sql-pg";`,
      output: `import * as HttpClient from "effect/unstable/http/HttpClient";\nimport * as PgClient from "@effect/sql-pg/PgClient";`,
      errors: [{ messageId: "barrelModule" }, { messageId: "barrelModule" }],
    },
    {
      name: "namespace import of the barrel",
      filename: FILE,
      code: `import * as Fx from "effect";`,
      errors: [{ messageId: "barrel", data: { source: "effect" } }],
    },
    {
      name: "mixed barrel import is reported without a fix",
      filename: FILE,
      code: `import { Duration, pipe } from "effect";`,
      errors: [{ messageId: "barrelModule" }, { messageId: "barrel" }],
    },
    {
      name: "named value imports from module paths",
      filename: FILE,
      code: `import { gen } from "effect/Effect";\nimport { layer } from "@effect/sql-pg/PgClient";`,
      errors: [
        { messageId: "module", data: { module: "Effect", source: "effect/Effect", name: "gen" } },
        { messageId: "module", data: { module: "PgClient", source: "@effect/sql-pg/PgClient", name: "layer" } },
      ],
    },
    {
      name: "re-exports from barrels",
      filename: FILE,
      code: `export { Duration } from "effect";\nexport * from "@effect/sql-pg";`,
      errors: [{ messageId: "reexport" }, { messageId: "reexport" }],
    },
    {
      name: "allowNamed replaces the effect/Function default",
      filename: FILE,
      options: [{ allowNamed: {} }],
      code: `import { pipe } from "effect/Function";`,
      errors: [{ messageId: "module", data: { module: "Function", source: "effect/Function", name: "pipe" } }],
    },
    {
      name: "allowTypeImports: false reports type-only imports",
      filename: FILE,
      options: [{ allowTypeImports: false }],
      code: `import { type Exit } from "effect/Exit";`,
      errors: [{ messageId: "module" }],
    },
  ],
});
