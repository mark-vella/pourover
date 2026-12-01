import { requireReason as rule } from "../../pourover/directives.ts";
import { ruleTester } from "../support/rule-tester.ts";

const FILE = "src/fixture.ts";

ruleTester.run("require-reason", rule, {
  valid: [
    {
      name: "oxlint next-line with reason",
      filename: FILE,
      code: `
        // oxlint-disable-next-line no-console -- the CLI prints to stdout by design
        console.log(1);
      `,
    },
    {
      name: "eslint spellings with reasons, including block and same-line forms",
      filename: FILE,
      code: `
        /* eslint-disable no-console -- legacy module scheduled for removal */
        console.log(1); // eslint-disable-line no-console -- same-line reason
        /* eslint-enable no-console */
        // oxlint-enable no-console
      `,
    },
    {
      name: "multi-line block directive with reason on the next line",
      filename: FILE,
      code: `
        /* oxlint-disable-next-line no-console
           -- multi-line reasons are accepted */
        console.log(1);
      `,
    },
    {
      name: "TypeScript directives with trailing text",
      filename: FILE,
      code: `
        // @ts-expect-error -- the fixture deliberately violates the type
        export const a: number = "x";
        // @ts-expect-error: upstream types omit this overload
        export const b: number = "x";
        // @ts-expect-error upstream types omit this overload
        export const c: number = "x";
        /// @ts-expect-error -- triple-slash form
        export const d: number = "x";
        /* @ts-ignore legacy shim kept until the migration lands */
        export const e: number = "x";
      `,
    },
    {
      name: "Effect diagnostics with reasons",
      filename: FILE,
      code: `
        // @effect-diagnostics-next-line floatingEffect:off -- fire-and-forget is deliberate here
        export const a = 1;
        /* @effect-diagnostics missingEffectContext:off -- context is provided by the caller */
        export const b = 2;
      `,
    },
    {
      name: "prose that merely mentions directives",
      filename: FILE,
      code: `
        // Never reach for oxlint-disable-next-line when a refactor will do.
        // We avoid @ts-expect-error in this module.
        // See the @effect-diagnostics docs for the directive syntax.
        /** Not a directive: eslint-disable appears mid-sentence. */
        export const a = 1;
      `,
    },
    {
      name: "shebang is ignored",
      filename: "src/cli.js",
      code: `#!/usr/bin/env node\nexport const a = 1;\n`,
    },
  ],
  invalid: [
    ...[
      "oxlint-disable",
      "oxlint-disable-line",
      "oxlint-disable-next-line",
      "eslint-disable",
      "eslint-disable-line",
      "eslint-disable-next-line",
    ].map((name) => ({
      name: `${name} without a reason`,
      filename: FILE,
      code: `// ${name} no-console\nconsole.log(1);\n`,
      errors: [{ messageId: "dashes", data: { name }, line: 1 }],
    })),
    {
      name: "block directive without reason",
      filename: FILE,
      code: `/* oxlint-disable no-console */\nconsole.log(1);\n`,
      errors: [{ messageId: "dashes", data: { name: "oxlint-disable" }, line: 1, column: 0 }],
    },
    {
      name: "same-line directive without reason is reported at the comment",
      filename: FILE,
      code: `console.log(1); // oxlint-disable-line no-console\n`,
      errors: [{ messageId: "dashes", line: 1, column: 16 }],
    },
    {
      name: "blanket directives still need a reason",
      filename: FILE,
      code: `// oxlint-disable-next-line\ndebugger;\n`,
      errors: [{ messageId: "dashes" }],
    },
    {
      name: "empty, too short, symbol-only, or unspaced reasons",
      filename: FILE,
      code: [
        "// oxlint-disable-next-line no-console --",
        "// oxlint-disable-next-line no-console -- ok",
        "// oxlint-disable-next-line no-console -- ---",
        "// oxlint-disable-next-line no-console --reason-without-space",
        "// oxlint-disable-next-line no-console - single dash",
        "export const a = 1;",
      ].join("\n"),
      errors: [
        { messageId: "dashes", line: 1 },
        { messageId: "dashes", line: 2 },
        { messageId: "dashes", line: 3 },
        { messageId: "dashes", line: 4 },
        { messageId: "dashes", line: 5 },
      ],
    },
    ...["@ts-expect-error", "@ts-ignore", "@ts-nocheck"].map((name) => ({
      name: `${name} without trailing text`,
      filename: FILE,
      code: `// ${name}\nexport const a: number = 1;\n`,
      errors: [{ messageId: "trailing", data: { name } }],
    })),
    {
      name: "TypeScript directive variants without a usable reason",
      filename: FILE,
      code: [
        "/// @ts-expect-error",
        "/* @ts-expect-error */",
        "// @ts-expect-error:",
        "// @ts-expect-error --",
        "// @ts-ignore ok",
        "export const a = 1;",
      ].join("\n"),
      errors: [
        { messageId: "trailing", line: 1 },
        { messageId: "trailing", line: 2 },
        { messageId: "trailing", line: 3 },
        { messageId: "trailing", line: 4 },
        { messageId: "trailing", line: 5 },
      ],
    },
    {
      name: "Effect diagnostics without reasons",
      filename: FILE,
      code: [
        "// @effect-diagnostics-next-line floatingEffect:off",
        "// @effect-diagnostics *:skip-file",
        "/* @effect-diagnostics missingEffectContext:off missingEffectError:off */",
        "// @effect-diagnostics-next-line floatingEffect:off --",
        "export const a = 1;",
      ].join("\n"),
      errors: [
        { messageId: "dashes", data: { name: "@effect-diagnostics-next-line" }, line: 1 },
        { messageId: "dashes", data: { name: "@effect-diagnostics" }, line: 2 },
        { messageId: "dashes", data: { name: "@effect-diagnostics" }, line: 3 },
        { messageId: "dashes", data: { name: "@effect-diagnostics-next-line" }, line: 4 },
      ],
    },
  ],
});
