# www-app agent notes

This is a Foldkit app. Read [`FOLDKIT.md`](../../FOLDKIT.md) at the repository
root before writing any code here. It is Foldkit's own guide for the pinned
snapshot: architecture, APIs and conventions.

`FOLDKIT.md` is a symlink to
`repos/foldkit/packages/create-foldkit-app/templates/base/FOLDKIT.md`, so every
pull of the `repos/foldkit` subtree updates it. Its `repos/foldkit/...` paths
resolve from the repository root. Skip the copy step in its "After a Foldkit
upgrade" section. Never replace the link with a copy, edit it, or format it: a
write through the link rewrites the vendored template, so the root
`.oxfmtrc.json` ignores it.

`FOLDKIT.md` reads the line below to decide whether it has already offered to
vendor the Foldkit source. Leave it in place.

subtree_prompted: true

This file and the root `AGENTS.md` are Pourover's. Where they disagree with
`FOLDKIT.md`, they win. The overrides and clarifications below bind every
`apps/www-*` app; another app's `AGENTS.md` points here rather than copying
them.

## Effect UI migration in progress

The Foldkit Blocks under `src/blocks/` still run the app: `src/entry.ts` starts
them, and everything else in this file binds them. The Effect UI port is built
beside them and reached only from tests until the root moves: `src/routes.ts`,
the route union and its helpers; `src/pages/**`, one folder per route with each
page's role files and tests; and `src/components/**`, view functions that more
than one page uses. Those follow [`EFFECT_UI.md`](../../EFFECT_UI.md) with the
departures `apps/www-backoffice/AGENTS.md` lists, not `FOLDKIT.md` or the
overrides below. A page's golden test compares it with the Foldkit app's
recorded markup through `src/testing/goldenPage.ts`.

## Overrides of `FOLDKIT.md`

- **Step helpers stay with their Block.** `FOLDKIT.md` "File organization" has a
  split feature's `block.ts` export its authoring helpers, which the
  implementation modules then named-import. Here a module calls them qualified,
  as `OnboardingBlock.makeCommand(...)`, or destructures them from its Block, as
  `src/blocks/loggedIn/blocks/onboarding/update.ts:22` does.
  `anti-slop-effect/no-service-constructor-imports` (root `.oxlintrc.json:156`)
  rejects a named import of a `make*` helper (measured when the helpers were
  moved). The earlier reason, TS4023 when an exported helper is emitted, no
  longer reproduces at `54f8bcd443b4` (measured on the login Block).
- **A blank line between a Block's key and the Block.** `FOLDKIT.md` puts the
  unique `key` immediately before `Block.make`.
  `anti-slop/require-readable-spacing` asks for a blank line between them, so
  each `block.ts` separates the two.
- **Effect by module namespace, Foldkit by name.** Import Effect modules as
  `import * as Option from "effect/Option"`, never by name from `effect`;
  `pourover-effect-imports/namespace-imports` enforces it. Import Foldkit's
  exported namespaces and helpers by name from its entry points:
  `import { Block } from "foldkit"`,
  `import { modifyFields } from "foldkit/struct"`,
  `import { given, story } from "foldkit/story"`. `FOLDKIT.md` "Testing"
  qualifies every step through `Story` or `Scene` from `foldkit`; the named
  steps from `foldkit/story` and `foldkit/scene` are the same functions. The
  root rule that reserves namespace imports for third-party packages does not
  apply to `foldkit`, whose entry points already export namespaces.
- **Client rendering only.** `index.html` loads `src/entry.ts`, which starts
  `Runtime.run`. Ignore `FOLDKIT.md`'s SSR and SSG path (`Runtime.hydrate`,
  `entry.server.ts`, `ssr.clientEntry`). The app's own Worker, `src/worker.ts`,
  hands `/api` and `/api/*` to its `GATEWAY` binding (`binding.ts`). Foldkit's
  SSR build generates the Worker's fetch handler, which receives only the
  request (`repos/foldkit/packages/vite-plugin-foldkit/src/build.ts:450`), and
  Alchemy refuses it beside a custom `main`
  (`repos/alchemy/packages/cloudflare/src/Website/FoldkitBuild.ts:38`). SSR
  needs its own design for that forwarding first.
- **The business model lives in packages.** `FOLDKIT.md` keeps reusable domain
  Schemas in the app's `domain/`. Here contracts and domain models come from
  packages: `@pourover/api`, and a domain package's modules such as
  `@pourover/onboarding/ClientOnboardingApi.api`. Never import from
  `apps/backend` or `apps/infra`. An app `domain/` folder may hold only UI-only
  Schemas and pure helpers. The backend and the native app share those packages
  (root "Implementation and domain boundaries").
- **File naming follows Foldkit inside its roles.** `FOLDKIT.md`'s lowercase
  role files, camelCase feature folders and Story and Scene test names apply, as
  the `apps/www-*` exception in the root "File naming" states. Other modules
  follow the root rules, such as `src/service/AuthSession.ts` for an Effect
  Service and `command.test.ts` for a test that mirrors its module.
- **`index.ts` barrels belong to web apps.** Each feature's `index.ts` exports
  its passive Block and its construction `layer`, and each `blocks/index.ts`
  exports its child namespaces, as `FOLDKIT.md` "File organization" says. The
  no-barrel rule of `packages/onboarding`, which exports `"./*"`, covers Alchemy
  Domain packages only. Do not generalise either rule to the other side.
- **A Domain View is watched through Alchemy's Foldkit adapter.** `FOLDKIT.md`
  "Lifecycle effects" builds every Subscription with the Block's own `entry`
  builder. The onboarding page follows the `ClientProgress` View with the entry
  `OnboardingApi.ClientProgress.watch({ name, messages, ... })` returns
  (`src/service/onboardingApi.ts`, `DomainFoldkit.make` from
  `@alchemy.run/domain/Foldkit`), placed in
  `OnboardingBlock.makeSubscriptions(() => ({ progress: ... }))`
  (`src/blocks/loggedIn/blocks/onboarding/subscription.ts`), as Alchemy's
  Foldkit guide follows a View
  (`repos/alchemy/website/src/content/docs/domain/foldkit.mdx`). Upstream's
  adapter targets stable Foldkit and throws on this canary
  (`Command.define(...) no longer accepts execute`, measured), so Pourover's
  `@alchemy.run/domain` patch builds its Commands with `handler` constructors
  and its watch as a layered entry with `layer`; `isEnabled` becomes the entry's
  `when` gate, which Scene's `expectActive` reads
  (`tools/vendored-repos/test/domain-foldkit-patch.test.ts` flags upstream
  changes). The adapter builds the entry with the top-level `Subscription.make`,
  so its handler name, `WatchClientProgress`, is not prefixed with the Block's
  id, and its `key` and `isEnabled` callbacks annotate `Model` because the
  adapter cannot infer it. The six commands stay on the `Onboarding` Service:
  the adapter's command ids (`<session>:<n>`) are not `ClientCommandId`s, which
  `Session` refuses. `DomainFoldkit.make` still builds the adapter's six
  Commands when `onboardingApi.ts` loads; they are passive values the app never
  runs. `onDefect` is a pure function of the Cause, so the page cannot log a
  watch defect; the patched adapter logs `Domain watch defect` at ERROR before
  it calls `onDefect` (`subscription.test.ts`, "logs a frame the page cannot
  decode").
- **Vitest inlines `@alchemy.run/domain`.** `vitest.config.ts` inlines it beside
  `foldkit`, so the adapter imports the same Foldkit copy as the app. Loaded
  from `node_modules`, it got a second copy whose Subscription gate symbol the
  Scene could not read, and three gate cases in `scene.test.ts` failed
  (measured). A Vite build resolves one copy.

## Clarifications

- **Layout.** Each Block is split as `FOLDKIT.md` "File organization" and the
  auth example lay out (`repos/foldkit/examples/auth/src/blocks/loggedOut/`):
  `block.ts` declares the key and `FooBlock = Block.make(...)`, `composition.ts`
  owns the Bindings, `layer.ts` completes
  `FooBlock.makeLayer({ init, update, view, ... })` and provides the child
  Layers, `effectsLayer.ts` merges the local handler recipes, and `index.ts` is
  the barrel. `model.ts`, `message.ts`, optional `outMessage.ts`, `init.ts`,
  `update.ts`, `view.ts`, `command.ts`, `steps.ts` and `subscription.ts` keep
  their responsibilities. Child Blocks live under their parent's `blocks/`, such
  as `src/blocks/loggedIn/blocks/onboarding/`; a render-only page that is not a
  Block stays a compact module, such as `src/blocks/loggedOut/page/home.ts`.
  Omit a role file a feature does not need.
- **Keys are exported.** Every module of a Block names its key in its emitted
  declarations, so `block.ts` exports it; without the export the build fails
  with TS2527 (measured). Each export carries `// @public -- <reason>` for
  `pnpm knip`.
- **A parent declares its children's Services.** `effects.services` in
  `Block.make` bounds the whole graph below the Block, not only its own
  Commands. `makeLayer` rejects the implementation record (its parameter becomes
  `never`) until the parent lists every Service its children's handlers need, so
  `LoggedOutBlock` lists `AuthSession`, and `LoggedInBlock` and the root list
  `AuthSession`, `Onboarding` and `ClientOnboardingApi.Client`, which the
  progress watch's handler yields (measured).
- **Gating.** Three policies gate three different things. `delivery.when` admits
  generated child Messages into the child's update; it changes neither the
  child's presence nor its explicit operations
  (`repos/foldkit/packages/foldkit/src/block/bindChild.ts:1473`).
  `subscriptions.when` gates only the child's Streams. Presence (`activeWhen`,
  an absent `Option`, or a removed variant) ends the child and its pending work.
  Pick the narrowest one. The onboarding watch is gated with
  `subscriptions.when` on the route (`src/blocks/loggedIn/composition.ts:13`),
  so a step in flight still settles while the page is hidden; `delivery.when`
  there could drop that step's result (inferred). Signing out removes the
  logged-in variant, which ends the watch.
- **Tests.** Story and Scene tests pass `{ block: FooBlock, layer }` and return
  the runner's Effect from `it.effect`, as `FOLDKIT.md` "Testing" shows
  (`src/blocks/loggedIn/blocks/onboarding/story.test.ts:24`, `:69-72`). A test
  that runs an Effect directly, such as a Command handler, a Service or a
  Subscription's Stream, also uses `it.effect` or `it.layer`
  (`src/blocks/loggedIn/blocks/onboarding/command.test.ts:83-84`), never
  `Effect.run*`; `pourover-effect-tests/no-manual-effect-runtime-in-tests`
  enforces it. `withBlock` acquires a fixture only, such as a Model from the
  root's `init`.
- **Root Scenes and child Subscriptions.** A root or parent Scene cannot name a
  child Block's Subscription. Its step types take Subscription entries only from
  the Scene's own Block
  (`repos/foldkit/packages/foldkit/src/test/scene.ts:409-461`), and a child's
  entries are private to its implementation, as Foldkit intends
  (`repos/foldkit/packages/website/src/snippet/testingSubscription.ts:20`). The
  Scene guide's "pass the registered entry or its original child entry"
  (`repos/foldkit/packages/website/src/page/testingScene.md:327`) holds for a
  Scene built over `Scene.subscriptions(Composition)`
  (`repos/foldkit/packages/foldkit/src/test/scene.ts:359-373`, used at
  `src/runtime/subscriptionGate.test.ts:222-234` there), not for a
  `{ block, layer }` Scene: at `54f8bcd443b4` that root Scene accepts the entry
  at runtime and its types reject it (measured). Test a child's own gate in its
  Scene (`src/blocks/loggedIn/blocks/onboarding/scene.test.ts`), and a parent's
  policy on it, such as the route gate and the end on sign-out, through the real
  runtime: `src/progress-watch.test.ts` builds the app as `src/entry.ts` does,
  starts it with `Runtime.embed` and observes the watch's Stream start and end.
  No cast hides the gap.
- **Query.** No Block uses Foldkit's experimental Query yet. When one does,
  Services from `src/services.ts` still own the I/O its fetch handler performs,
  and the canonical remote read state may live in the Query's Model instead of a
  copy. Set `staleTime` explicitly: it defaults to `Infinity`, so data never
  goes stale
  (`repos/foldkit/packages/foldkit/src/experimental/query/keyedQueryContract.ts:98`).
  `maxSettledEntries` bounds settled entries only; pending ones may exceed it
  (`:101-102`).

## This app

- **Services.** `src/service/` has two: `AuthSession` (Better Auth's
  `/api/auth/*` and `GET /api/me`) and `Onboarding` (the `ClientOnboardingApi`
  commands, with a 20-second deadline). `Onboarding.layerAt` also provides the
  `ClientOnboardingApi.Client` it calls, so the progress watch shares its socket
  protocol. `src/testing/hostedOnboarding.ts` hosts the real onboarding model on
  Domain's in-memory platform for the Subscription and runtime tests. The
  account page reads the signed-in email through `AuthSession.signedInEmail`,
  Better Auth's `get-session` without a refresh, because `/api/me`'s `Actor`
  carries no email. `src/flags.ts` reads the session once at start through
  `AuthSession.current`; a failed check starts signed out.
- **Declarations.** `tsconfig.app.json` sets `stripInternal`, and the root's
  `ApplicationBlock`, `ApplicationComposition`, `init`, `update`, `view`,
  `BaseLoggedInBinding`, `BaseLoggedOutBinding`, `LoggedInBinding` and
  `LoggedOutBinding` are `/** @internal */`. At `54f8bcd443b4` the app's
  non-test declarations measure about 1.55 MB with all of them and about 3.1 MB
  with only `ApplicationBlock`, `ApplicationComposition` and `LoggedInBinding`
  (measured on 2026-11-11). The markers guard against regrowth.
- **DevTools MCP.** The root `.mcp.json` starts `foldkit-devtools-mcp` in this
  directory, which finds the relay this app's dev server publishes.
- **Pull requests.** A PR that changes a screen here shows it in its
  description: each changed screen at 390 and 1440 px wide, and a video for an
  interaction, uploaded with `pnpm pr-media` (root `AGENTS.md`, "Pull
  requests").
