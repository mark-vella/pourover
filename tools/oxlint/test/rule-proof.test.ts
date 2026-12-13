import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import type * as EncodingError from "effect/encoding/EncodingError";
import * as Jsonc from "effect/encoding/Jsonc";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import * as RealLint from "./support/real-lint.ts";

// One fixture for each `anti-slop`, `anti-slop-effect` and `effecttsgo` rule the root `.oxlintrc.json` names at
// `error`, linted in one run of the patched oxlint with that config. A rule turned off, a rule that stops reporting its
// fixture and a rule the config turns on without a row each fail here, and so does a rule at `"warn"`, which AGENTS.md
// forbids although `--deny-warnings` would still enforce it. Every other config oxlint loads is compared as oxlint
// merges it, and fails when it stops enforcing one of those rules anywhere, unless `SCOPED_OFF` lists that with its
// reason.

type Row = {
  readonly rule: string;
  readonly source: string;
  // Other rules the fixture also trips, named so the assertion stays exact.
  readonly also?: ReadonlyArray<string> | undefined;
  // Why the rule cannot report on this repository, for a rule that is on but never fires.
  readonly inert?: string | undefined;
};

type Exception = { readonly entry: string; readonly reason: string };

// `SupportedEffect: []string{"v3"}` and an early return unless the detected Effect major is 3, in
// internal/rules/missing_effect_service_dependency.go:24,31 and internal/rules/schema_union_of_literals.go:22,49 of
// Effect-TS/tsgo at @effect/tsgo@0.69.0. This repository runs Effect 4.
const EFFECT_V3_ONLY = "the rule runs only on Effect 3";

const PLUGINS = ["anti-slop", "anti-slop-effect", "effecttsgo"];

const WORKSPACE = {
  configs: [".oxlintrc.json", "tsconfig.base.json"],
  linked: ["node_modules", "tools"],
  tsconfig: {
    extends: "./tsconfig.base.json",
    compilerOptions: { lib: ["ES2022"], types: ["node"] },
    include: ["src/**/*.ts"],
  },
};

// Each place a config oxlint loads stops enforcing a rule of the three plugins, or gives one options of its own, keyed
// as `readUnenforced` keys it.
const SCOPED_OFF: ReadonlyArray<Exception> = [
  {
    entry: ".oxlintrc.json * options anti-slop/max-ternary-depth",
    reason: "AGENTS.md's two-deep limit; the table's three-deep fixture fails when the depth is raised",
  },
  {
    entry: "apps/infra/.oxlintrc.json test/browser/** effecttsgo/async-function",
    reason: "Playwright's test, fixture and page callbacks are async functions by its API",
  },
];

// Each tsconfig in a linted folder that does not take `compilerOptions.plugins` from `tsconfig.base.json`, keyed as
// `readPluginTsconfigs` keys it. TypeScript replaces that array from `extends` rather than merging it, so a tsconfig
// that sets it drops the base's Effect plugin options for every file it reaches.
const PLUGIN_TSCONFIGS: ReadonlyArray<Exception> = [
  {
    entry: "apps/www-app/tsconfig.json plugins none",
    reason: "a solution file with `files: []`, so it owns no file; its two references extend the base",
  },
  {
    entry: "apps/www-backoffice/tsconfig.json plugins none",
    reason: "a solution file with `files: []`, so it owns no file; its two references extend the base",
  },
];

const rows: ReadonlyArray<Row> = [
  {
    rule: "anti-slop-effect/no-manual-effect-error-tag",
    also: ["effecttsgo(catch-all-tag-dispatch-to-catch-tag)"],
    source: `import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

class OneError extends Schema.TaggedError<OneError, { readonly brand: unique symbol }>()("OneError", {}) {}

class TwoError extends Schema.TaggedError<TwoError, { readonly brand: unique symbol }>()("TwoError", {}) {}

export const probe = (effect: Effect.Effect<number, OneError | TwoError>) =>
  effect.pipe(Effect.catch((error) => (error._tag === "OneError" ? Effect.succeed(0) : Effect.fail(error))));
`,
  },
  {
    rule: "anti-slop-effect/no-manual-tag-comparison",
    source: `import type * as Data from "effect/Data";

type Probe = Data.TaggedEnum<{ Ready: {}; Waiting: {} }>;

export const isReady = (value: Probe): boolean => value._tag === "Ready";
`,
  },
  {
    rule: "anti-slop-effect/no-manual-tagged-construction",
    source: `export const probe = { _tag: "Ready" };
`,
  },
  {
    rule: "anti-slop-effect/no-manual-tagged-type",
    source: `export type Probe = { readonly _tag: "Probe"; readonly value: number };
`,
  },
  {
    rule: "anti-slop-effect/no-service-constructor-imports",
    // The fixture's import names no file, so its value is typed `any`.
    also: ["typescript(no-unsafe-assignment)"],
    source: `import { makeIssueService } from "./issueService.ts";

export const probe = makeIssueService;
`,
  },
  {
    rule: "anti-slop-effect/prefer-effect-match",
    source: `export const probe = (kind: "a" | "b" | "c") => (kind === "a" ? 1 : kind === "b" ? 2 : 3);
`,
  },
  {
    rule: "anti-slop-effect/prefer-tagged-error-handling",
    source: `import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";

export const probe = <E>(effect: Effect.Effect<number, E>) =>
  effect.pipe(Effect.catchIf((error) => Predicate.isTagged(error, "OneError"), () => Effect.succeed(0)));
`,
  },
  {
    rule: "anti-slop/max-ternary-depth",
    source: `export const probe = (a: boolean, b: boolean, c: boolean) => (a ? 1 : b ? 2 : c ? 3 : 4);
`,
  },
  {
    rule: "anti-slop/no-array-filter-map",
    also: ["effecttsgo(prefer-effect-array)"],
    source: `export const probe = (values: ReadonlyArray<number>) => values.filter((value) => value > 0).map((value) => value + 1);
`,
  },
  {
    rule: "anti-slop/no-chained-type-assertions",
    also: ["typescript(consistent-type-assertions)", "typescript(no-unsafe-type-assertion)"],
    source: `// SAFETY: the fixture chains two assertions on purpose.
export const probe = (input: string) => input as unknown as number;
`,
  },
  {
    rule: "anti-slop/no-conditional-spread",
    source: `export const probe = (flag: boolean, extra: { readonly one: number }) => ({ ...(flag ? extra : {}) });
`,
  },
  {
    rule: "anti-slop/no-known-value-widening",
    source: `export const probe: object = {};
`,
  },
  {
    rule: "anti-slop/no-module-mocking",
    // The fixture workspace installs no vitest, so `vi` is typed `any`.
    also: ["typescript(no-unsafe-call)", "typescript(no-unsafe-member-access)"],
    source: `import { vi } from "vitest";

vi.mock("./store.ts");
`,
  },
  {
    rule: "anti-slop/no-object-parameters",
    also: ["eslint(no-self-compare)"],
    source: `export const probe = (value: object): boolean => value === value;
`,
  },
  {
    rule: "anti-slop/no-reduce-accumulator-copy",
    also: ["effecttsgo(prefer-effect-array)"],
    source: `export const probe = (values: ReadonlyArray<{ readonly id: string }>) =>
  values.reduce((acc, value) => Object.assign({}, acc, { [value.id]: value }), {});
`,
  },
  {
    rule: "anti-slop/no-reflect-apply",
    source: `export const probe = (operation: (value: number) => number) => Reflect.apply(operation, undefined, [1]);
`,
  },
  {
    rule: "anti-slop/no-reflect-get",
    source: `export const probe = (owner: { readonly one: number }) => Reflect.get(owner, "one");
`,
  },
  {
    rule: "anti-slop/no-reprovide-ambient-service",
    source: `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

class One extends Context.Service<One, number>()("noReprovideAmbientService/One") {}

export const probe = Effect.fnUntraced(function* (inner: Effect.Effect<number, never, One>) {
  const one = yield* One;

  return yield* Effect.provideService(inner, One, one);
});
`,
  },
  {
    rule: "anti-slop/no-runtime-typeof",
    source: `export const probe = (input: string | number): boolean => typeof input === "string";
`,
  },
  {
    rule: "anti-slop/no-shape-in-symbol-names",
    source: `export const shape = 1;
`,
  },
  {
    rule: "anti-slop/no-unknown-parameters",
    source: `export const probe = (value: unknown): boolean => value === undefined;
`,
  },
  {
    rule: "anti-slop/no-unknown-returns",
    source: `export declare const probe: () => unknown;
`,
  },
  {
    rule: "anti-slop/no-unknown-type-aliases",
    source: `export type Probe = unknown;
`,
  },
  {
    rule: "anti-slop/no-unsafe-dictionary-type",
    source: `export type Probe = Record<string, unknown>;
`,
  },
  {
    rule: "anti-slop/no-widen-then-assert",
    also: [
      "anti-slop(no-known-value-widening)",
      "typescript(consistent-type-assertions)",
      "typescript(no-unsafe-type-assertion)",
    ],
    source: `const source = { id: "first" };

const widened: unknown = source;

// SAFETY: the fixture widens a known value and asserts it back on purpose.
export const probe = widened as { readonly id: string };
`,
  },
  {
    rule: "anti-slop/require-readable-spacing",
    source: `export const one = 1;
export const two = 2;
`,
  },
  {
    rule: "anti-slop/require-safety-comment-for-type-assertion",
    also: ["typescript(consistent-type-assertions)", "typescript(no-unsafe-type-assertion)"],
    source: `export const probe = (input: string | number) => input as string;
`,
  },
  {
    rule: "effecttsgo/any-unknown-in-error-context",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.fail<unknown>("boom");
`,
  },
  {
    rule: "effecttsgo/async-function",
    source: `export async function probe(): Promise<number> {
  return 1;
}
`,
  },
  {
    rule: "effecttsgo/crypto-random-uuid",
    source: `export const probe = crypto.randomUUID();
`,
  },
  {
    rule: "effecttsgo/crypto-random-uuid-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed(1);
  const id = crypto.randomUUID();

  return [one, id];
});
`,
  },
  {
    rule: "effecttsgo/deterministic-keys",
    source: `import * as Context from "effect/Context";

export class Probe extends Context.Service<Probe, { readonly value: number }>()("deterministicKeys/Other") {}
`,
  },
  {
    rule: "effecttsgo/effect-do-notation",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.Do.pipe(Effect.bind("one", () => Effect.succeed(1)));
`,
  },
  {
    rule: "effecttsgo/effect-try-without-catch",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.try(() => 1);
`,
  },
  {
    rule: "effecttsgo/extends-native-error",
    source: `export class ProbeError extends Error {}
`,
  },
  {
    rule: "effecttsgo/for-loop-push-to-for-each",
    // The rule matches only a push of the yielded value itself, which the two yield rules also refuse.
    also: ["pourover-effect-fn(no-nested-yield)", "effecttsgo(yield-in-call-argument)"],
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const doubled: Array<number> = [];

  for (const value of [1, 2]) {
    doubled.push(yield* Effect.succeed(value * 2));
  }

  return doubled;
});
`,
  },
  {
    rule: "effecttsgo/global-console",
    also: ["eslint(no-console)"],
    source: `export const probe = () => console.info("probe");
`,
  },
  {
    rule: "effecttsgo/global-console-in-effect",
    also: ["eslint(no-console)"],
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed(1);
  console.info(one);
});
`,
  },
  {
    rule: "effecttsgo/global-date",
    source: `export const probe = Date.now();
`,
  },
  {
    rule: "effecttsgo/global-date-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed(1);

  return Date.now() + one;
});
`,
  },
  {
    rule: "effecttsgo/global-fetch",
    source: `export const probe = () => fetch("https://example.com");
`,
  },
  {
    rule: "effecttsgo/global-fetch-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const url = yield* Effect.succeed("https://example.com");

  return yield* Effect.promise(() => fetch(url));
});
`,
  },
  {
    rule: "effecttsgo/global-json",
    source: `export const probe = (text: string): string => JSON.stringify(text);
`,
  },
  {
    rule: "effecttsgo/global-json-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed("text");

  return JSON.stringify(one);
});
`,
  },
  {
    rule: "effecttsgo/global-random",
    source: `export const probe = Math.random();
`,
  },
  {
    rule: "effecttsgo/global-random-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed(1);

  return Math.random() + one;
});
`,
  },
  {
    rule: "effecttsgo/global-timers",
    source: `export const probe = () => setTimeout(() => undefined, 1);
`,
  },
  {
    rule: "effecttsgo/global-timers-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed(1);

  return setTimeout(() => undefined, one);
});
`,
  },
  {
    rule: "effecttsgo/instance-of-schema",
    source: `import * as Schema from "effect/Schema";

export class Probe extends Schema.Class<Probe, { readonly brand: unique symbol }>("Probe")({ value: Schema.Finite }) {}

export const isProbe = (value: Probe | ReadonlyArray<number>): boolean => value instanceof Probe;
`,
  },
  {
    rule: "effecttsgo/map-map-error-to-map-both",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.succeed(1).pipe(
  Effect.map((one) => one + 1),
  Effect.mapError(() => "failed"),
);
`,
  },
  {
    rule: "effecttsgo/missed-pipeable-opportunity",
    source: `import * as Effect from "effect/Effect";
import * as Function from "effect/Function";

export const probe = Function.identity(Function.identity(Effect.succeed(1)));
`,
  },
  {
    rule: "effecttsgo/missing-concurrency-option",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.all([Effect.succeed(1), Effect.succeed(2)]);
`,
  },
  {
    rule: "effecttsgo/missing-effect-service-dependency",
    inert: EFFECT_V3_ONLY,
    source: `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

class Db extends Context.Service<Db, { readonly ok: boolean }>()("missingEffectServiceDependency/Db") {}

export class Repo extends Context.Service<Repo, { readonly ok: boolean }>()("missingEffectServiceDependency/Repo", {
  make: Effect.gen(function* () {
    const db = yield* Db;

    return { ok: db.ok };
  }),
}) {
  static readonly layer = Layer.effect(this, this.make);
}
`,
  },
  {
    rule: "effecttsgo/nested-effect-gen-yield",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.gen(function* () {
    const first = yield* Effect.succeed(1);
    const second = yield* Effect.succeed(2);

    return first + second;
  });

  return one;
});
`,
  },
  {
    rule: "effecttsgo/new-promise",
    also: ["eslint(no-promise-executor-return)"],
    source: `export const probe = new Promise<number>((resolve) => resolve(1));
`,
  },
  {
    rule: "effecttsgo/new-schema-class",
    source: `import * as Schema from "effect/Schema";

export class ProbeError extends Schema.TaggedError<ProbeError, { readonly brand: unique symbol }>()("ProbeError", {}) {}

export const probe = new ProbeError({});
`,
  },
  {
    rule: "effecttsgo/node-builtin-import",
    source: `import * as Path from "node:path";

export const probe = Path.join("a", "b");
`,
  },
  {
    rule: "effecttsgo/prefer-effect-array",
    source: `export const probe = (values: ReadonlyArray<number>) => values.map((value) => value + 1);
`,
  },
  {
    rule: "effecttsgo/prefer-effect-record",
    also: ["pourover-effect-globals(prefer-effect)"],
    source: `export const probe = (value: { readonly one: number }) => Object.entries(value);
`,
  },
  {
    rule: "effecttsgo/prefer-effect-string",
    source: `export const probe = (value: string) => value.toUpperCase();
`,
  },
  {
    rule: "effecttsgo/prefer-namespace-import",
    also: ["pourover-effect-imports(namespace-imports)"],
    source: `import { succeed } from "effect/Effect";

export const probe = succeed(1);
`,
  },
  {
    rule: "effecttsgo/prefer-schema-tagged-error",
    source: `import * as Data from "effect/Data";

export class ProbeError extends Data.TaggedError("ProbeError")<{}> {}
`,
  },
  {
    rule: "effecttsgo/prefer-schema-type-property",
    source: `import * as Schema from "effect/Schema";

export const Probe = Schema.Struct({ value: Schema.Finite });

export type Probe = Schema.Schema.Type<typeof Probe>;
`,
  },
  {
    rule: "effecttsgo/process-env",
    source: `export const probe = (): string | undefined => process.env.PROBE;
`,
  },
  {
    rule: "effecttsgo/process-env-in-effect",
    source: `import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const one = yield* Effect.succeed("one");
  const value = process.env.PROBE;

  return [one, value];
});
`,
  },
  {
    rule: "effecttsgo/promise-all-in-effect",
    source: `import * as Array from "effect/Array";
import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const values = yield* Effect.succeed([1, 2]);

  return yield* Effect.promise(() => Promise.all(Array.map(values, (value) => Promise.resolve(value))));
});
`,
  },
  {
    rule: "effecttsgo/promise-race-in-effect",
    source: `import * as Array from "effect/Array";
import * as Effect from "effect/Effect";

export const probe = Effect.gen(function* () {
  const values = yield* Effect.succeed([1, 2]);

  return yield* Effect.promise(() => Promise.race(Array.map(values, (value) => Promise.resolve(value))));
});
`,
  },
  {
    rule: "effecttsgo/provide-merge-all-to-array",
    also: ["effecttsgo(strict-effect-provide)"],
    source: `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

class One extends Context.Service<One, number>()("provideMergeAllToArray/One") {}

class Two extends Context.Service<Two, number>()("provideMergeAllToArray/Two") {}

export const main = Effect.gen(function* () {
  const one = yield* One;
  const two = yield* Two;

  return one + two;
}).pipe(Effect.provide(Layer.mergeAll(Layer.succeed(One, 1), Layer.succeed(Two, 2))));
`,
  },
  {
    rule: "effecttsgo/schema-sync",
    source: `import * as Schema from "effect/Schema";

export const probe = Schema.decodeSync(Schema.Finite)(1);
`,
  },
  {
    rule: "effecttsgo/schema-union-of-literals",
    inert: EFFECT_V3_ONLY,
    source: `import * as Schema from "effect/Schema";

export const Probe = Schema.Union([Schema.Literal("a"), Schema.Literal("b")]);
`,
  },
  {
    rule: "effecttsgo/service-not-as-class",
    source: `import * as Context from "effect/Context";

export const Probe = Context.Service<number>("Probe");
`,
  },
  {
    rule: "effecttsgo/sql-tagged-row-type-to-sql-schema",
    source: `import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

type CommandRow = { readonly command_id: string };

export const probe = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  return yield* sql<CommandRow>\`SELECT command_id FROM commands\`;
});
`,
  },
  {
    rule: "effecttsgo/strict-boolean-expressions",
    source: `export const probe = (value: number | undefined) => (value ? 1 : 2);
`,
  },
  {
    rule: "effecttsgo/strict-effect-provide",
    source: `import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

class One extends Context.Service<One, number>()("strictEffectProvide/One") {
  static readonly layer = Layer.effect(this, Effect.succeed(1));
}

export const probe = Effect.gen(function* () {
  const one = yield* One;
  const two = yield* Effect.succeed(2);

  return one + two;
}).pipe(Effect.provide(One.layer));
`,
  },
  {
    rule: "effecttsgo/type-union-to-schema-union",
    source: `import * as Schema from "effect/Schema";

export const One = Schema.Struct({ one: Schema.Finite });

export const Two = Schema.Struct({ two: Schema.Finite });

export type Probe = typeof One.Type | typeof Two.Type;
`,
  },
  {
    rule: "effecttsgo/unnecessary-arrow-block",
    source: `export const probe = (value: number) => {
  return value + 1;
};
`,
  },
  {
    rule: "effecttsgo/unsafe-effect-type-assertion",
    also: ["typescript(consistent-type-assertions)", "typescript(no-unsafe-type-assertion)"],
    source: `import * as Effect from "effect/Effect";

const failing: Effect.Effect<number, string> = Effect.fail("boom");

// SAFETY: the fixture narrows the error channel on purpose.
export const probe = failing as Effect.Effect<number>;
`,
  },
  {
    rule: "effecttsgo/yield-in-call-argument",
    also: ["pourover-effect-fn(no-nested-yield)"],
    source: `import * as Effect from "effect/Effect";

const twice = (value: number) => value * 2;

export const probe = Effect.gen(function* () {
  return twice(yield* Effect.succeed(1));
});
`,
  },
];

// oxlint's `AllowWarnDeny`, alone or first in a `[severity, ...options]` tuple.
const Level = Schema.Union([Schema.Literals(["allow", "off", "warn", "error", "deny"]), Schema.Literals([0, 1, 2])]);

type Severity = typeof Severity.Type;

const Severity = Schema.Union([Level, Schema.TupleWithRest(Schema.Tuple([Level]), [Schema.Json])]);

const Rules = Schema.Record(Schema.String, Severity);

const decodeConfig = Schema.decodeUnknownEffect(
  Schema.Struct({ rules: Rules.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))) }),
);

// What `oxlint --print-config` prints: the config after its `extends` chain is merged and each rule name is mapped to
// its plugin, with the builtin rules, `effecttsgo` among them, at the top level and the overrides as merged.
const PrintedOverride = Schema.Struct({
  files: Schema.Array(Schema.String),
  rules: Rules.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
});

const Printed = Schema.Struct({
  rules: Rules,
  overrides: PrintedOverride.pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([]))),
  ignorePatterns: Schema.String.pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([]))),
  extends: Schema.String.pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([]))),
});

const isSameOverride = Schema.toEquivalence(PrintedOverride);

const containsOverride = Array.containsWith(isSameOverride);

// A config file as written, before oxlint merges it.
const decodeOwnConfig = Schema.decodeUnknownEffect(
  Schema.Struct({
    extends: Schema.String.pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([]))),
    rules: Rules.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    overrides: Schema.Struct({
      files: Schema.Array(Schema.String),
      rules: Rules.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    }).pipe(Schema.Array, Schema.withDecodingDefaultKey(Effect.succeed([]))),
  }),
);

const decodeTsconfig = Schema.decodeUnknownEffect(
  Schema.Struct({
    extends: Schema.Union([Schema.String, Schema.Array(Schema.String)]).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>([])),
    ),
    compilerOptions: Schema.Struct({ plugins: Schema.Json.pipe(Schema.Array, Schema.optional) }).pipe(
      Schema.withDecodingDefaultKey(Effect.succeed({})),
    ),
  }),
);

// The file names oxlint loads a config from, crates/oxc_config/src/discovery.rs:47-52 at oxlint_v1.93.0.
const CONFIG_NAMES = [".oxlintrc.json", ".oxlintrc.jsonc", "oxlint.config.ts", "oxlint.config.mts"];

const severityOf = (setting: Severity) => (Array.isArray(setting) ? setting[0] : setting);

const isSilenced = (setting: Severity) => Array.contains(["allow", "off", "warn", 0, 1], severityOf(setting));

const hasOptions = (setting: Severity) => Array.isArray(setting) && Array.length(setting) > 1;

const isRelative = (specifier: string) => String.startsWith(specifier, "./") || String.startsWith(specifier, "../");

// `anti-slop/max-ternary-depth` is `anti-slop(max-ternary-depth)` in oxlint's report.
const codeOf = (rule: string) => String.replace(rule, /^([^/]+)\/(.+)$/, "$1($2)");

const nameOf = Function.flow(String.split("/"), Array.lastNonEmpty);

const pluginOf = Function.flow(String.split("/"), Array.headNonEmpty);

const isOwnPlugin = (rule: string) => Array.contains(PLUGINS, pluginOf(rule));

const fileOf = Function.flow(nameOf, String.kebabToSnake, String.snakeToCamel, (name) => `src/${name}.ts`);

const sorted = Array.sort(Order.String);

const repositoryPath = Effect.fn("repositoryPath")(function* (relative: string) {
  const path = yield* Path.Path;
  const repository = yield* RealLint.repositoryRoot;

  return path.join(repository, relative);
});

const readConfig = Effect.fn("readConfig")(function* (relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const configPath = yield* repositoryPath(relative);
  const text = yield* fs.readFileString(configPath);
  const parsed = yield* Effect.fromResult(Jsonc.parse(text));

  return yield* decodeConfig(parsed);
});

const readEnabledRules = Effect.gen(function* () {
  const { rules } = yield* readConfig(".oxlintrc.json");

  return Function.pipe(
    Record.toEntries(rules),
    Array.filter(([rule, setting]) => severityOf(setting) === "error" && isOwnPlugin(rule)),
    Array.map(([rule]) => rule),
    sorted,
  );
}).pipe(Effect.withSpan("readEnabledRules"));

// Each folder that holds a file `pnpm lint` lints, or sits above one, up to the repository root. The file list is
// oxlint's own, so `repos/`, `node_modules` and every ignored path are left out as `pnpm lint` leaves them.
const lintedFolders = Effect.gen(function* () {
  const path = yield* Path.Path;
  const repository = yield* RealLint.repositoryRoot;

  const listing = yield* RealLint.runOxlint({
    cwd: repository,
    args: ["--ignore-pattern", "repos/**", "--disable-nested-config", "--debug", "files"],
  });

  expect({ exitCode: listing.exitCode, stderr: listing.stderr }).toStrictEqual({ exitCode: 0, stderr: "" });

  const ancestorsOf = (file: string): ReadonlyArray<string> => {
    const folder = path.dirname(file);

    return folder === "." ? [folder] : [folder, ...ancestorsOf(folder)];
  };

  return Function.pipe(
    listing.stdout,
    String.split("\n"),
    Array.filter((line) => !String.isEmpty(line)),
    Array.flatMap(ancestorsOf),
    Array.dedupe,
  );
}).pipe(Effect.withSpan("lintedFolders"));

// The files in `folders` whose name passes `isWanted`, as paths from the repository root.
const filesIn = Effect.fn("filesIn")(function* (folders: ReadonlyArray<string>, isWanted: (name: string) => boolean) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repository = yield* RealLint.repositoryRoot;

  return yield* Effect.forEach(
    folders,
    (folder) =>
      fs.readDirectory(path.join(repository, folder)).pipe(
        Effect.map((names) =>
          Function.pipe(
            names,
            Array.filter(isWanted),
            Array.map((name) => path.join(folder, name)),
          ),
        ),
      ),
    { concurrency: 1 },
  ).pipe(Effect.map(Function.flow(Array.flatten, sorted)));
});

// Every config oxlint loads for a file `pnpm lint` lints, found as oxlint finds one: in each folder from the file up to
// the root config (`discover_configs_in_ancestors`, apps/oxlint/src/config_loader.rs:60-100 at oxlint_v1.93.0).
const discoverConfigs = (folders: ReadonlyArray<string>) =>
  filesIn(folders, (name) => Array.contains(CONFIG_NAMES, name));

const readJsonc = Effect.fn("readJsonc")(function* (relative: string) {
  const fs = yield* FileSystem.FileSystem;
  const configPath = yield* repositoryPath(relative);
  const text = yield* fs.readFileString(configPath);

  return yield* Effect.fromResult(Jsonc.parse(text));
});

// What a recursive reader of the repository's JSON files returns, named because a recursive generator needs its type.
type Keys = Effect.fn.Return<
  ReadonlyArray<string>,
  PlatformError.PlatformError | PlatformError.BadArgument | EncodingError.EncodingError | Schema.SchemaError,
  FileSystem.FileSystem | Path.Path
>;

// Where `tsconfig` takes `compilerOptions.plugins` from, as TypeScript resolves it: its own, or else the last `extends`
// entry that has them, followed through relative paths. A package specifier in `extends` is not followed, so it is
// keyed as a source.
const pluginSourceOf = Effect.fnUntraced(function* (tsconfig: string): Keys {
  const path = yield* Path.Path;
  const raw = yield* readJsonc(tsconfig);
  const { extends: extended, compilerOptions } = yield* decodeTsconfig(raw);

  if (compilerOptions.plugins !== undefined) {
    return [tsconfig];
  }

  const parents = Array.reverse(Array.ensure(extended));

  const unfollowed = Function.pipe(
    parents,
    Array.filter((parent) => !isRelative(parent)),
    Array.map((parent) => `${tsconfig} extends ${parent}`),
  );

  const followed = yield* Effect.forEach(
    Array.filter(parents, isRelative),
    (parent) => pluginSourceOf(path.normalize(path.join(path.dirname(tsconfig), parent))),
    { concurrency: 1 },
  );

  const maybeFound = Array.findFirst(followed, Array.isReadonlyArrayNonEmpty);

  return [...unfollowed, ...Option.getOrElse(maybeFound, () => [])];
});

// Each tsconfig in a linted folder whose `compilerOptions.plugins` come from somewhere but `tsconfig.base.json`, as
// `<tsconfig> plugins <where they come from>`, or `none` when it has none, so the plugin's rules read their defaults.
const readPluginTsconfigs = Effect.fn("readPluginTsconfigs")(function* (folders: ReadonlyArray<string>) {
  const tsconfigs = yield* filesIn(
    folders,
    (name) => String.startsWith(name, "tsconfig") && String.endsWith(name, ".json"),
  );

  return yield* Effect.forEach(
    Array.filter(tsconfigs, (tsconfig) => tsconfig !== "tsconfig.base.json"),
    (tsconfig) =>
      pluginSourceOf(tsconfig).pipe(
        Effect.map((found) =>
          Function.pipe(
            Array.isReadonlyArrayNonEmpty(found) ? found : ["none"],
            Array.filter((source) => source !== "tsconfig.base.json"),
            Array.map((source) => `${tsconfig} plugins ${source}`),
          ),
        ),
      ),
    { concurrency: 1 },
  ).pipe(Effect.map(Function.flow(Array.flatten, sorted)));
});

// Each rule of the three plugins that `config`, or a file it extends, gives options of its own, at any severity, as
// `<the file that gives them> <scope> options <rule>`. A bare name counts when an `effecttsgo` rule has it, since oxlint
// maps a bare name to a builtin rule of that name. A workspace config's `extends` of the root config is not followed,
// because the root is read on its own. Only a JSON config is read; any other is keyed `* options unread`.
const ownOptionsOf = Effect.fnUntraced(function* (config: string): Keys {
  const path = yield* Path.Path;

  if (!String.endsWith(config, ".json") && !String.endsWith(config, ".jsonc")) {
    return [`${config} * options unread`];
  }

  const raw = yield* readJsonc(config);
  const { extends: extended, rules, overrides } = yield* decodeOwnConfig(raw);

  const bare = Array.filter(rows, (row) => pluginOf(row.rule) === "effecttsgo");

  const scopes = [
    { scope: "*", entries: Record.toEntries(rules) },
    ...Array.map(overrides, (override) => ({
      scope: Array.join(override.files, ","),
      entries: Record.toEntries(override.rules),
    })),
  ];

  const own = Array.flatMap(scopes, (scoped) =>
    Function.pipe(
      scoped.entries,
      Array.filter(
        ([rule, setting]) =>
          hasOptions(setting) && (isOwnPlugin(rule) || Array.some(bare, (row) => nameOf(row.rule) === rule)),
      ),
      Array.map(([rule]) => `${config} ${scoped.scope} options ${rule}`),
    ),
  );

  const parents = Function.pipe(
    extended,
    Array.map((parent) => path.normalize(path.join(path.dirname(config), parent))),
    Array.filter((parent) => parent !== ".oxlintrc.json"),
  );

  const inherited = yield* Effect.forEach(parents, ownOptionsOf, { concurrency: 1 });

  return [...own, ...Array.flatten(inherited)];
});

const printConfig = Effect.fn("printConfig")(function* (config: string) {
  const repository = yield* RealLint.repositoryRoot;
  const run = yield* RealLint.runOxlint({ cwd: repository, args: ["--print-config", "-c", config] });

  return yield* RealLint.readOutput(Printed, run);
});

// Each way a config oxlint loads stops enforcing a rule of the three plugins, as `<config> <scope> <rule or pattern>`:
// a rule the table expects that is not at `error` for the config's whole folder (`*`), a rule an override turns off or
// to `"warn"` (its `files`), and a workspace config's `ignorePatterns`, which stop linting what they name. Builtin
// rules, `effecttsgo` among them, are read from `--print-config`. The JS plugins' rules are not printed there
// (`resolve_final_config_file` lists only builtin rules, crates/oxc_linter/src/config/config_builder.rs:596-609), so
// their fixtures are linted with that config instead, through `-c`, which builds it with the same
// `ConfigStoreBuilder::from_oxlintrc` oxlint builds a nested config with (apps/oxlint/src/lint.rs:326 and
// apps/oxlint/src/config_loader.rs:446).
const readUnenforced = Effect.fn("readUnenforced")(function* (
  configs: ReadonlyArray<string>,
  expected: ReadonlyArray<string>,
) {
  const path = yield* Path.Path;

  const printed = yield* Effect.forEach(
    configs,
    (config) => printConfig(config).pipe(Effect.map((merged) => ({ config, merged }))),
    { concurrency: 1 },
  );

  const builtin = Array.filter(expected, (rule) => pluginOf(rule) === "effecttsgo");

  // A workspace config that extends the root carries the root's overrides too, so an entry from one of those is keyed
  // by the root.
  const rootOverrides = Array.flatMap(printed, (entry) =>
    entry.config === ".oxlintrc.json" ? entry.merged.overrides : [],
  );

  const fromPrint = Array.flatMap(printed, (entry) => {
    const topLevel = Function.pipe(
      builtin,
      Array.filter((rule) => {
        const setting = entry.merged.rules[rule];

        return setting === undefined || !Array.contains(["error", "deny", 2], severityOf(setting));
      }),
      Array.map((rule) => `${entry.config} * ${rule}`),
    );

    const scoped = Array.flatMap(entry.merged.overrides, (override) => {
      const owner = containsOverride(rootOverrides, override) ? ".oxlintrc.json" : entry.config;

      return Function.pipe(
        Record.toEntries(override.rules),
        Array.filter(([rule, setting]) => isOwnPlugin(rule) && isSilenced(setting)),
        Array.map(([rule]) => `${owner} ${Array.join(override.files, ",")} ${rule}`),
      );
    });

    const ignored =
      entry.config === ".oxlintrc.json"
        ? []
        : Array.map(entry.merged.ignorePatterns, (pattern) => `${entry.config} ignorePatterns ${pattern}`);

    return [...topLevel, ...scoped, ...ignored];
  });

  const plugged = Array.filter(rows, (row) => row.inert === undefined && pluginOf(row.rule) !== "effecttsgo");
  const fixtures = Array.map(plugged, (row) => ({ name: row.rule, file: fileOf(row.rule), source: row.source }));

  // The root config's fixtures are linted exactly by the table's own test.
  const fromLint = yield* Effect.forEach(
    Array.filter(configs, (config) => config !== ".oxlintrc.json"),
    (config) =>
      RealLint.lintFixtures({ ...WORKSPACE, chosenConfig: config }, fixtures).pipe(
        Effect.map((linted) =>
          Function.pipe(
            plugged,
            Array.filter((row) => !Array.contains(linted.errors[fileOf(row.rule)] ?? [], codeOf(row.rule))),
            Array.map((row) => `${config} * ${row.rule}`),
          ),
        ),
      ),
    { concurrency: 1 },
  );

  // A config that extends a file turbo.json does not hash would leave a cached pass after that file changed.
  const unhashed = Array.flatMap(printed, (entry) =>
    Function.pipe(
      entry.merged.extends,
      Array.map((extended) => path.normalize(path.join(path.dirname(entry.config), extended))),
      Array.filter(
        (extended) =>
          !Array.contains(configs, extended) &&
          !String.startsWith(extended, "node_modules/") &&
          !String.includes(extended, "/node_modules/"),
      ),
      Array.map((extended) => `${entry.config} extends ${extended}`),
    ),
  );

  const optioned = yield* Effect.forEach(configs, ownOptionsOf, { concurrency: 1 });

  return {
    unenforced: sorted(Array.dedupe([...fromPrint, ...Array.flatten(fromLint), ...Array.flatten(optioned)])),
    unhashed,
  };
});

describe("each enabled anti-slop and Effect rule refuses its fixture through the real oxlint and the root config", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    withFiles.effect("the table has one row for each rule the root config turns on, and no other", () =>
      Effect.gen(function* () {
        const enabled = yield* readEnabledRules;

        expect(sorted(Array.map(rows, (row) => row.rule))).toStrictEqual(enabled);
      }),
    );

    withFiles.effect(
      "each fixture raises exactly its rule, and an inert rule raises nothing",
      () =>
        Effect.gen(function* () {
          const fixtures = Array.map(rows, (row) => ({ name: row.rule, file: fileOf(row.rule), source: row.source }));
          const { exitCode, codes } = yield* RealLint.lintFixtures(WORKSPACE, fixtures);

          // A file missing from the report reads as `undefined`, never as an inert row's empty list.
          const raised = Record.fromEntries(Array.map(rows, (row) => [row.rule, codes[fileOf(row.rule)]] as const));

          const expected = Record.fromEntries(
            Array.map(rows, (row) => {
              const also = row.also ?? [];

              return [row.rule, sorted(row.inert === undefined ? [codeOf(row.rule), ...also] : also)] as const;
            }),
          );

          expect({ exitCode, raised }).toStrictEqual({ exitCode: 1, raised: expected });
        }),
      60_000,
    );

    withFiles.effect(
      "every config oxlint loads enforces each rule of the three plugins, but for what SCOPED_OFF lists",
      () =>
        Effect.gen(function* () {
          const expected = yield* readEnabledRules;
          const folders = yield* lintedFolders;
          const configs = yield* discoverConfigs(folders);
          const { unenforced, unhashed } = yield* readUnenforced(configs, expected);
          const pluginTsconfigs = yield* readPluginTsconfigs(folders);

          expect({ unenforced, unhashed, pluginTsconfigs }).toStrictEqual({
            unenforced: sorted(Array.map(SCOPED_OFF, (item) => item.entry)),
            unhashed: [],
            pluginTsconfigs: sorted(Array.map(PLUGIN_TSCONFIGS, (item) => item.entry)),
          });
        }),
      120_000,
    );

    withFiles.effect("each vendored rule the root config turns on keeps its upstream RuleTester suite", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const enabled = yield* readEnabledRules;
        const vendored = Array.filter(enabled, (rule) => !String.startsWith(rule, "effecttsgo/"));

        const suiteless = yield* Effect.filter(vendored, (rule) =>
          Effect.gen(function* () {
            const folder = String.startsWith(rule, "anti-slop-effect/") ? "effect/rules" : "rules";
            const suite = yield* repositoryPath(`tools/oxlint/anti-slop/${folder}/${nameOf(rule)}.test.ts`);
            const exists = yield* fs.exists(suite);

            return !exists;
          }),
        );

        expect(suiteless).toStrictEqual([]);
      }),
    );
  });
});
