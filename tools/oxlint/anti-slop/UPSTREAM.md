# Vendored anti-slop

Source: [k-mistele/anti-slop](https://github.com/k-mistele/anti-slop), commit
`5360c123dfe89a20edab7b277099dd423247a8dd` (HEAD of `main` on 2026-11-15). It is
a fork of [dmmulroy/anti-slop](https://github.com/dmmulroy/anti-slop), 18 commits
ahead of the parent's `main` and 3 behind it on that day.

Three things are copied from that commit, all byte for byte:

- `skills/install-anti-slop/assets/anti-slop/` to this directory: `index.ts`,
  `rules/` and `shared/` (the `anti-slop` plugin), `effect/` (the
  `anti-slop-effect` plugin) and `vendor/eslint-stylistic/`, a vendored ESLint
  Stylistic rule with its own `LICENSE` and `UPSTREAM.md`. Keep both. At that
  commit the assets equal the fork's `src/` without its tests.
- The fork's 28 RuleTester suites, `src/rules/*.test.ts` to `rules/` and
  `src/effect/rules/*.test.ts` to `effect/rules/`, beside the rules they test
  (2026-11-18, "Tests" below).
- `skills/effect-program-design/` to `.agents/skills/effect-program-design/`,
  with its `ATTRIBUTION.md`. `.claude/skills/effect-program-design` is a symlink
  to it. The root `AGENTS.md`, "Effect design skill and anti-slop rules", lists
  where this repository departs from the skill.

The fork's `skills/install-anti-slop/` is not vendored. Its `references/update.md`
is the update procedure this record follows.

## History

- 2026-10-11: installed from `dmmulroy/anti-slop` at
  `c44ef22ca116d0ba62a3ff663a0bd13a3f3fa40b`.
- 2026-11-15: moved to the fork at `5360c123df`. The local tree was identical to
  the `c44ef22ca1` assets (checked with `diff -rq` against `git archive`), so
  every incoming change was taken as it is: a three-way merge with no local side.
  - Added `max-ternary-depth`, `no-conditional-spread` (replaces
    `no-conditional-empty-object-spread`, and now rejects a ternary or logical
    expression in every spread), `no-reprovide-ambient-service`,
    `anti-slop-effect/no-manual-tagged-type` and
    `anti-slop-effect/prefer-tagged-error-handling`.
  - `anti-slop-effect/no-manual-tagged-construction` now rejects every object
    literal with a `_tag` property, whatever its value, `Match.when` patterns
    and Schema field maps included, and a `_tag` class field.
  - Two `typeArguments` length checks in `no-unsafe-dictionary-type.ts` and
    `shared/type-alias-resolution.ts` were rewritten without a truthiness test.
  - Enabling the five new rules raised 88 findings in 56 files. All are fixed;
    9 carry a suppression with its reason.
- 2026-11-15: turned on 25 more `@effect/tsgo` rules in the root
  `.oxlintrc.json`, every one outside the `strict` preset but the three in
  "Effect language service rules" below. That cleared 1,972 findings: 1,161
  native array and string calls by an AST codemod, the rest by hand. The change
  added 85 suppression directives, some for a whole file, each with its reason,
  almost all where a foreign interface requires a Promise-returning or
  synchronous callback (root `AGENTS.md`, "Effect design skill and anti-slop
  rules"). `apps/infra/.oxlintrc.json` turns `effecttsgo/async-function` off for
  `test/browser/**`.

## Not taken

- The parent's `d2a9aea3b8`, "keep consecutive single-line bindings grouped in
  require-readable-spacing", merged there on 2026-10-14. The fork does not have
  it. It relaxes the rule and removes no blank line, so taking it later changes
  no file.

## Local configuration

- Root `.oxlintrc.json` registers both plugins from this directory and enables
  every rule of both at `error`, 20 and 7, plus the native
  `oxc/no-accumulating-spread`. `max-ternary-depth` takes the fork's default,
  `{ "maxDepth": 2 }`.
- This directory and project-local agent tooling directories (`.agents/**`,
  `.claude/**` and the rest) are in `ignorePatterns` of both `.oxlintrc.json`
  and `.oxfmtrc.json`. The upstream source uses tabs and is not reformatted, and
  the skill's Markdown is not rewrapped.
- `@oxlint/plugins` resolves from the `@pourover/oxlint-plugins` workspace
  package, pinned through the pnpm `development` catalog to the same version as
  `oxlint`.
- This directory is outside the `tools/oxlint` tsconfig `include` (`*.ts`,
  `pourover/**/*.ts`, `test/**/*.ts`), so `pnpm typecheck` does not typecheck
  it.
- The root `.oxlintrc.json` extends `@effect/tsgo`'s `strict` preset and names
  51 more `effecttsgo` rules at `error` ("Effect language service rules").
  `apps/infra/.oxlintrc.json` turns `effecttsgo/async-function` off for
  `test/browser/**`, because Playwright's test, fixture and page callbacks are
  async functions by its API.

## Effect language service rules

The fork lints with every `@effect/tsgo` rule at `error` except
`missing-pipeable-signature`. At `@effect/tsgo@0.64.1` that is 145 rules: the 96
of the `strict` preset, which the root config extends, and 49 outside it. Of
those 49, 46 are named at `error` in the root `.oxlintrc.json`: 4 that were on
before 2026-11-15, 17 added that day with no finding, and 25 added the same day
with their 1,972 findings cleared (History). `unstable-api-usage`, one of the
preset's 96, is turned off there on purpose (root `AGENTS.md`, "Lint warnings
fail"). Three of the 49 stay off:

- `api-stability-leak` reports every exported type that names an
  `effect/unstable/*` API, which the HTTP API, RPC and platform layers here all
  do: 1,262 findings on 2026-11-15. It stays off by the owner's decision.
- `missing-pipeable-signature`, which the fork leaves off too.
- `prefer-barrel-import`, the opposite of this repository's namespace imports.

`@effect/tsgo@0.69.0`, adopted on 2026-11-17, adds three rules.
`match-to-result-or-option` and `on-exit-failure-to-on-error` join the `strict`
preset, now 98 rules, so they are on; the second raised 3 findings that day, all
fixed. `missing-concurrency-option`, outside the preset, asks for an explicit
`concurrency` option on every `Effect.all` and `Effect.forEach`. It raised 232
findings and was turned on, at `error` in the root `.oxlintrc.json`, on
2026-11-18. Each call got `{ concurrency: 1 }`, the order it already ran in,
and its syntax tree is otherwise unchanged.

`@effect/tsgo@0.73.2`, adopted on 2026-11-20 with Oxlint 1.94.0 and tsrs
`7.1.0-beta.tsrs2`, adds five rules. `flat-map-map-to-zip-with` and
`flat-map-provide-service-to-provide-service-effect` join the `strict` preset,
now 100 rules, with no finding. `for-loop-push-to-for-each`,
`promise-all-in-effect` and `promise-race-in-effect`, outside the preset, were
turned on at `error` in the root `.oxlintrc.json` the same day. Only
`promise-all-in-effect` found anything: 2 `Promise.all` calls in
the emulated restore, since moved to
`apps/backend/test/support/EmulatedRestore.ts`. They became `Effect.forEach`
with `concurrency: "unbounded"`, the fan-out they had.

`@effect/tsgo@0.74.1`, adopted on 2026-12-01 with Oxlint 1.94.0 and tsrs
`7.1.0-beta.tsrs2`, leaves the `strict` preset at 100 rules and adds one outside
it, `sql-tagged-row-type-to-sql-schema`, turned on at `error` in the root
`.oxlintrc.json` the same day with no finding. `missed-pipeable-opportunity` no
longer reports a call whose assertion signature narrows its argument, such as
`assert(Exit.isFailure(exit))`, so the 24 directives that suppressed it there
went. At this version the schema names 155 rules and five are off: the three
above, `unstable-api-usage`, and `prefer-schema-over-json`, which upstream
deprecates for `global-json` and `global-json-in-effect`, both on here.

`@effect/tsgo@0.74.2`, adopted on 2026-12-08 with Effect 4.2.1, Oxlint 1.94.0 and
tsrs `7.1.0-beta.tsrs2`, adds and removes no rule: the schema still names 155.

Each of the 25 rules turned on on 2026-11-15 raised these findings in one
`pnpm lint` run with it set to `error` that day: `prefer-effect-array` 798,
`prefer-effect-string` 435, `missed-pipeable-opportunity` 217,
`global-json-in-effect` 165, `async-function` 108, `global-json` 101,
`schema-sync` 26, `global-date` 22, `new-promise` 19, `deterministic-keys` 19,
`instance-of-schema` 14, `global-date-in-effect` 6, `provide-merge-all-to-array`
5, `prefer-namespace-import` 5, `global-timers` 5, `crypto-random-uuid` 5,
`unnecessary-arrow-block` 4, `node-builtin-import` 4,
`prefer-schema-type-property` 3, `map-map-error-to-map-both` 3,
`strict-boolean-expressions` 2, `extends-native-error` 2,
`crypto-random-uuid-in-effect` 2, `nested-effect-gen-yield` 1 and
`global-fetch` 1.

## Cloudflare config

`@cloudflare/oxlint-config` 0.1.0 (Apache-2.0, published 2026-11-20) is not
installed and nothing is copied from it. It is one config file, with no rules of
its own, over `@nkzw/oxlint-config` 3.0.0, whose `quality` plugin is 12 rules
adapted from `dmmulroy/anti-slop` at `13909c9e07`. This directory already runs
all 12. Installing the preset would bring `import/no-namespace` (3,481 findings
against the namespace imports here), `array-type: generic`, React and jsx-a11y
rules, and a peer of `oxlint@^1.94`, past the 1.93 that `@effect/tsgo` 0.69.0
patched on the day it was assessed.

On 2026-11-20 the root `.oxlintrc.json` turned on, at `error`, these built-in
rules from it, which were off here: `switch-exhaustiveness-check` with its
options, the five `no-unsafe-*` rules, `use-unknown-in-catch-callback-variable`,
`only-throw-error`, `no-misused-promises`, `no-non-null-assertion`,
`no-self-compare` and `no-promise-executor-return`. Every finding was fixed or
suppressed with its reason: 2 `no-self-compare`, 3 `no-promise-executor-return`
(a never-settling executor written `() => undefined`), and 6 `no-unsafe-*`
outside tests, from Alchemy's `WorkerEnvironment` (`Record<string, any>`),
`Object.create` in the three CLIs' `logToStderr`, and Better Auth's `any[]`
logger arguments. As in the preset, an override turns the `no-unsafe-*` rules
off in tests (`**/test/**`, `*.test.ts`, `*.spec.ts`, `apps/*/src/testing/**`),
where they raised 82 findings. Several are values typed `error`: library
declarations, such as Better Auth's, name DOM or Workers globals (`Headers`,
`KVNamespaceGetOptions`) that the tsconfigs' `lib` and `types` do not load, and
`skipLibCheck` hides that from `tsrs --build`.

Two were tried and left off. `array-callback-return` reads `Effect.map` as an
array `map` and fails its void callbacks. `no-empty-object-type` fails the
empty members of `Data.TaggedEnum`, whose alternative,
`Record<never, never>`, trips `no-generated-empty-object-type`.

## Deviations

No copied file is changed. One file is added to each copy: the fork's root
`LICENSE` at `5360c123df`, the MIT notice for Dillon Mulroy's code, as
`tools/oxlint/anti-slop/LICENSE` and
`.agents/skills/effect-program-design/LICENSE` (2026-11-17). The fork keeps it
at its root, outside both copied folders, and the MIT licence asks that the
notice travel with every copy. Keep both on every update. The copied suites
are the fork's own code under the same notice, so the `LICENSE` in this
directory covers them.
`findUnlicensedCopies` (`tools/vendored-repos/src/VendoredRepos.ts`) fails
`pnpm check` when a folder that holds an `UPSTREAM.md`, or that one names by its
path from the repository root, has no `LICENSE`.

## Tests

The fork's RuleTester suites are not part of its skill assets. All 28 passed
in a clone of the fork at `5360c123df` on 2026-11-15 (`pnpm test`, exit 0), on
the fork's own pins, `oxlint` and `@oxlint/plugins` 1.86.0.

On 2026-11-18 the 28 were copied from that commit's `src/`, byte for byte,
each beside its rule (`cmp` against a clone at `5360c123df`, every file equal).
They import only their rule, `oxlint/plugins-dev` and Node built-ins;
`require-readable-spacing-cli.test.ts` also runs `pnpm exec oxlint` over a
temporary folder it removes. `tools/oxlint`'s `test` script runs them with
`node --test` after its vitest run (`test:vendored` in
`tools/oxlint/package.json`), so that script needs `pnpm` on `PATH`, which
Turbo and `pnpm check` give it. With no global `describe` and `it`, `RuleTester`
runs each case inline and throws on the first failure, so one failing case
fails its file and the script. All 28 passed on `oxlint` and
`@oxlint/plugins` 1.88.0 when they were copied, and pass on the pinned 1.94.0,
none kept out (2026-11-21). A copy of `max-ternary-depth.test.ts` with one
expected depth changed failed with an `AssertionError` and exit 1.

`tools/oxlint/test/rule-proof.test.ts` holds one fixture for each rule of both
plugins, and each `effecttsgo` rule, that the root `.oxlintrc.json` names at
`error`, 77 rows. One run of `node_modules/.bin/oxlint`, the binary `pnpm lint`
runs, lints them all with the root config and `tsconfig.base.json`. Its patched
binding runs the vendored plugins, and it hands the type-aware rules, the
`effecttsgo` ones included, to the patched tsrs as `tsrs-lint headless`, the
one type-aware process it starts (measured on 2026-11-19). Each fixture must
raise its rule and the other rules its row names, and nothing else. The test
fails when a rule is turned off or set to `"warn"` in the root config's
`rules`, when its fixture stops raising it, when the config names a rule
without a row, and when a vendored rule turned on has no suite here.

It also compares every config oxlint loads, as oxlint merges it. It finds them
as oxlint does: `oxlint --disable-nested-config --debug files` lists what
`pnpm lint` lints, and each folder from such a file up to the root is read for
oxlint's four config names (`discover_configs_in_ancestors` in
`apps/oxlint/src/config_loader.rs` and `OXLINT_CONFIG_FILE_NAMES` in
`crates/oxc_config/src/discovery.rs`, at `oxlint_v1.93.0`). For each one,
`oxlint --print-config -c <config>` gives the merged config, with `extends`
followed and a bare rule name mapped to its plugin. Its top-level rules must
hold each `effecttsgo` rule at `error`, and its `overrides` must turn none of
the three plugins' rules off or to `"warn"`. A workspace config's
`ignorePatterns` count too, since they stop linting what they name.
`--print-config` lists only builtin rules, so the vendored rules' fixtures are
linted once with each workspace config, and each must raise its rule at
`error`. Each config oxlint loads, and each file it extends, is also read as
written: a rule of the three plugins given options there, at any severity, in
its `rules` or an override, fails. That covers what the fixture lint misses, a
rule kept at `error` whose options admit a shape its fixture does not have,
such as `no-runtime-typeof` with `allowInTypeGuards`. A bare name counts when
an `effecttsgo` rule has it. An `oxlint.config.ts` or `.mts` is not read; it is
keyed `* options unread`. Anything else fails unless `SCOPED_OFF` names it with
a reason. The root's `max-ternary-depth` options and `apps/infra`'s
`effecttsgo/async-function` for `test/browser/**` are the two entries. It also
fails when a config extends a file that is not itself a config and is outside
`node_modules`, because the Turbo key would not hash it.

The Effect plugin's options live in `tsconfig.base.json`'s
`compilerOptions.plugins`. TypeScript replaces that array from `extends` rather
than merging it, so a workspace tsconfig that sets it, `[]` or another plugin
included, drops those options for its files: `prefer-namespace-import` went
quiet that way (round 3 review, measured). So every `tsconfig*.json` in a folder
oxlint lints, or above one, must take its plugins from `tsconfig.base.json`,
read through relative `extends` with the last entry winning, as TypeScript
reads them. One that `extends` a package is keyed, not followed. Anything else
fails unless `PLUGIN_TSCONFIGS` names it. The two web apps' solution files,
which set `files: []` and own no file, are its entries. tsrs has no
`--showConfig`, so the test reads the files itself. Turbo hashes every
`tsconfig*.json` outside the vendored repositories for this task.

The claim is the table below, not that no rule can go quiet. It lists every
way the K1b reviews of 2026-11-18 and 2026-11-19 and their fixers found, and
whether this test catches it.

| Way to weaken a rule                                                                             | Caught                                                        |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------- |
| Root `rules`: a rule off, at `"warn"` or with other options                                      | yes, the table                                                |
| A row deleted, or a fixture that raises only another rule                                        | yes, the table                                                |
| Root `overrides`, or a root `extends`, that turns a rule off                                     | yes                                                           |
| Root `overrides` that give a vendored rule options                                               | yes, options check                                            |
| Workspace config: a rule off, `0`, `"allow"` or `"warn"`, full or bare name                      | yes                                                           |
| Workspace config: `extends` of a file that turns a rule off                                      | yes, and unhashed                                             |
| New workspace config without `extends`, any of oxlint's four names                               | yes                                                           |
| Workspace `ignorePatterns`                                                                       | yes                                                           |
| Workspace config: `plugins: []` or every category off                                            | no effect (measured)                                          |
| A misspelled plugin prefix, such as `effect-tsgo/`                                               | `pnpm lint` fails to load the config                          |
| A config in a folder that holds no linted file                                                   | no effect, oxlint never loads it                              |
| A wider glob, or a second rule, in an allowlisted entry                                          | yes                                                           |
| Workspace config: a vendored rule given options, any severity                                    | yes, options check                                            |
| `tsconfig.base.json`: `namespaceImportPackages` or `effectFn` changed                            | yes, table or `effect-fn-lint`                                |
| A linted folder's `tsconfig*.json` sets `compilerOptions.plugins`, or `extends` a file that does | yes, plugins check                                            |
| A `tsconfig*.json` reached only through a solution file's `references` sets `plugins`            | no (measured: the rule goes quiet, the test stays green)      |
| An `effecttsgo` rule given options, at the root or in an override                                | `pnpm lint` fails: oxlint refuses them (measured)             |
| Workspace `tsconfig*.json` `extends` a package                                                   | yes, keyed, not followed                                      |
| Unpatched oxlint or tsrs                                                                         | yes, and Turbo's key changes                                  |
| A `strict` preset rule off in the root config                                                    | no, no fixture                                                |
| A file-level `oxlint-disable`                                                                    | no, the suppressions budget counts it                         |
| Root `ignorePatterns`, `--ignore-pattern`, a `.gitignore` or `.eslintignore`                     | no, what to lint                                              |
| `extends` through a workspace symlink under `node_modules`                                       | partly: an uncached run fails, but Turbo's key omits the file |
| `oxlint.config.ts` or `.mts` with rule options                                                   | keyed `options unread` (inferred, not run)                    |
| tsconfig `diagnosticSeverity`, `diagnostics: false`, narrower `include`                          | no effect (measured)                                          |
| A platform but linux-x64-gnu                                                                     | not measured                                                  |

The comparison starts oxlint, and through it tsrs, 18 times, one at a
time: one file listing, 9 `--print-config` calls and 8 fixture lints. It took
11.6 s at load 6.7, 12.9 s for the file (measured on 2026-11-19), and the whole
`@pourover/oxlint-plugins#test` task about 25 s inside `pnpm check`. Turbo
caches it.

Two rows are inert, and the owner has not decided whether to turn them off:

| Rule                                           | Why it never fires here       |
| ---------------------------------------------- | ----------------------------- |
| `effecttsgo/missing-effect-service-dependency` | runs only on Effect 3 (below) |
| `effecttsgo/schema-union-of-literals`          | runs only on Effect 3 (below) |

They raise nothing on Effect 4, and their rows assert that. Each declares
`SupportedEffect: []string{"v3"}` and returns early unless the detected Effect
major is 3, in `missing_effect_service_dependency.go` and
`schema_union_of_literals.go` under `internal/rules` of Effect-TS/tsgo, at the
`@effect/tsgo@0.64.1` tag (commit `1421876c5e`) and again at the
`@effect/tsgo@0.69.0` tag (commit `416fdf2991`).

## Updating

Follow the fork's `skills/install-anti-slop/references/update.md`. In short:
stage the incoming assets beside this tree, recover the base with
`git archive <base commit> skills/install-anti-slop/assets/anti-slop`, take what
only upstream changed, keep what only this repository changed, and stop to ask
where both did. Update the skill the same way, from `skills/effect-program-design`.
List new rules before enabling them, and record the new commit here.
