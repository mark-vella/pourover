The definitive C.A.F.E. stack starter repository: Cloudflare, Alchemy, Foldkit
and Effect. Foldkit joined Effect, and the web apps use its successor, Effect
UI. Still WIP, based on:

- https://github.com/Effect-TS/cafe/
- https://github.com/joelhooks/rat-stack
- https://github.com/just-be-dev/cafe-stack, formerly
  `effect-cloudflare-foldkit-template`
- https://github.com/foldkit/foldkit-domains, Foldkit's author's C.A.F.E. app on
  the Blocks and Effect Layers canary
- https://github.com/joelhooks/potion-calendar, a C.A.F.E. calendar app

Larger Effect applications, for patterns beyond the stack itself:

- https://github.com/pingdotgg/t3code
- https://github.com/UsefulSoftwareCo/executor
- https://github.com/anomalyco/opencode, whose default branch is `dev`

These are references, not dependencies, so they are not vendored. Read them
through the `opensrc` CLI, `opensrc path <owner>/<repo>`, and look at the way
they bootstrap things. `opensrc` caches a repository by branch name under
`~/.opensrc/repos` without its git history, and `path` fetches only on a cache
miss. `opensrc fetch` on a cached repository updates its `Fetched` date but not
its files (measured with opensrc 0.7.3), so that date does not show freshness.
Refresh a copy before relying on it:

```sh
opensrc remove <owner>/<repo> && opensrc fetch <owner>/<repo>
```

## Pull requests

A pull request that changes anything a person can see shows it inline, in its
description. This is required for every such PR, whoever opens it.

- **What counts.** A `www-*` screen, its layout, copy, focus order, contrast or
  motion; a new state of a screen, such as an error or loading screen; and
  rendered email, such as reminder mail. A PR with no visible change needs no
  media.
- **What to capture.** A screenshot of each changed screen at 390 and 1440 px
  wide, named `<width>-<screen>.png` (`390-profile.png`), and a video for an
  interaction. The Markdown links a video rather than embedding it; upload a
  `.gif` of the same stem beside it to show it inline. Capture the commit the PR
  asks to merge, and capture again when a later commit changes the screen.
- **Making them.** `pnpm shots` writes the files `pnpm pr-media` uploads, as
  `shots/<width>-<screen>.png`, from the browser suite's cases tagged `@shot`,
  on local workerd with no account (`docs/guides/browser-tests.md` section 9).
- **Where it goes.** Upload the files with `pnpm pr-media` and paste the
  Markdown it prints into the PR description, or into a comment for a later
  revision. A path on local disk, a file in a work package or a description of
  the screen does not count.

  ```sh
  export DEMO_BUCKET="$(gh variable get DEMO_BUCKET --repo mark-vella/pourover)"
  export DEMO_BASE_URL="$(gh variable get DEMO_BASE_URL --repo mark-vella/pourover)"
  pnpm pr-media --pr <number> --sha "$(git rev-parse HEAD)" shots/390-profile.png shots/1440-profile.png
  ```

- **Credentials.** By default `pnpm pr-media` uses the owner's Cloudflare login
  in the selected Alchemy profile, through Alchemy's own resolution. Profiles
  live in `~/.alchemy`, so every worktree shares that login. Never ask the owner
  for a token in chat. Setting `CLOUDFLARE_API_TOKEN` with
  `CLOUDFLARE_ACCOUNT_ID` is optional, and wins when set. The R2-only
  `pourover-demos-r2` token is the Actions secret `CLOUDFLARE_API_TOKEN`, which
  cannot be read back. With `CI` set, Alchemy reads the environment only, so CI
  must set both variables. `--profile <name>` picks another profile. The
  credential stays redacted, goes only to `api.cloudflare.com` and is never
  printed. `--dry-run` needs only `DEMO_BASE_URL`, so draft the Markdown with it
  first. `docs/guides/pr-media.md` section 2 gives the order and its sources.
- **Lifetime.** The bucket deletes everything under `pr-` 30 days after upload,
  merged PRs included. Write the expiry date beside the media, and upload again
  if an older PR must keep its pictures.
- **Bucket.** The public `Demos` R2 bucket is declared in
  `apps/infra/src/github.ts`, the `PouroverGithub` stack, deployed on 2026-11-01
  as stage `live_mark`. It publishes the bucket's name and URL as the Actions
  variables `DEMO_BUCKET` and `DEMO_BASE_URL`. `docs/guides/pr-media.md` covers
  the command in full: allowed types, key layout and how videos render.

## End-goal folder structure

The intended monorepo layout is below. App names distinguish native mobile apps
from Effect UI web apps and identify their purpose. This is a target structure;
create folders as their implementations are added.

```text
pourover/
├── apps/                       # Runnable / deployable applications
│   ├── native-app/             # Main Expo / React Native mobile app
│   ├── www-app/                # Main Effect UI web app
│   ├── www-backoffice/         # Effect UI backoffice web app
│   ├── www-marketing/          # Effect UI marketing website
│   ├── backend/                # Worker and Durable Object implementations
│   └── infra/                  # Alchemy stacks and deployment composition
├── packages/                   # Domain models, workflows, and shared code
│   ├── api/                    # Shared Effect HTTP API contracts
│   ├── auth/                   # Authentication models, contracts, and workflows
│   ├── db/                     # Postgres and Durable Object schemas, migrations
│   ├── onboarding/             # Onboarding Domain model and its public Api
│   └── ui/
│       ├── www/                # Shared web UI: form fields, Button, Input
│       └── native/             # Shared Expo / React Native UI
├── tools/                      # Repository tooling
└── repos/                      # Read-only reference repositories
```

The `native-` app prefix identifies Expo / React Native, and `www-` identifies
Effect UI web. Shared UI lives in `packages/ui/native` and `packages/ui/www`,
respectively.

### Effect UI web apps

Build every `apps/www-*` app on Effect UI, the `effect/ui` modules of `effect`,
pinned with it, and its DevTools, `@effect/ui-devtools`, an npm package Effect
releases beside it at the same version. `repos/effect` holds both. Effect UI's
own guide is the section "Building user interfaces with `effect/ui`" of
`repos/effect/LLMS.md` (`repos/effect/LLMS.md:436-457`) and the topic guides it
links, `repos/effect/ai-docs/src/90_ui/<topic>/LLMS.md`. Read the basics guide
and the guide for the task before working in any `apps/www-*` app. Every
`effect/ui` module is `@stability experimental` and may change in a patch
release, so `effect` keeps an exact pin. `apps/www-backoffice/AGENTS.md` lists
where Pourover departs from the guide, each with its reason, and those
departures bind every `www-*` app; `apps/www-app/AGENTS.md` adds what the
www-app needs on top of them.

Each app follows the guide's layout where `apps/www-backoffice/AGENTS.md` does
not depart from it ("Organizing an Effect UI app",
`repos/effect/ai-docs/src/90_ui/02_composition/70_project-structure.ts`):

- `src/entry.ts` mounts the root component with `BrowserHost.mount`, provides
  the app's Router and Service Layers, and starts it with
  `BrowserRuntime.runMain` (`apps/www-app/src/entry.ts:11-17`). `vite.config.ts`
  adds `DevToolsVite.plugin({ dispatch: true, port })`, which lets the DevTools
  MCP dispatch Messages. The plugin applies only to `vite dev`, so a build
  carries no overlay and starts no server
  (`repos/effect/packages/ui/devtools/src/node/DevToolsVite.ts:335-337`). Keep
  `@effect/ui-devtools` a devDependency.
  `apps/infra/test/build/built-websites.test.ts` fails a production build that
  ships it, from either section, and names the package and the app.
- `src/App.ts` is the root component, and `src/routes.ts` holds the app's route
  union, outside `pages/`. A page is `src/pages/<route>/<Page>.ts`, with its
  lowercase role files and tests beside it, such as
  `src/pages/onboarding/update.ts` and `OnboardingPage.story.test.ts`, or one
  file, `src/pages/HomePage.ts`, for a page that is a view function.
  `src/components/` holds view functions the two shells share, and `src/domain/`
  the app's own Schemas. `apps/www-backoffice` has one screen, so it keeps one
  component, `src/App.ts`, with its role files beside it.
- Shared data and I/O are Effect Services that `ApplicationLayer` provides from
  `src/services.ts`. Components keep interaction state. Wrap a Domain client's
  commands, such as `ClientOnboardingApi`'s, in such a Service. Follow a Domain
  View with the page's own Subscription over the Api client that Service
  provides, as `watchClientProgress` does
  (`apps/www-app/src/pages/onboarding/watchClientProgress.ts`). A Service that
  calls the API takes the app origin, `layerAt(origin)`, and builds absolute
  URLs. An origin prefix on the shared `HttpClient` breaks the RPC protocol's
  own path prefix, because `HttpClient.mapRequest` runs after the client's
  existing preprocess (`effect/src/http/HttpClient.ts:841`,
  `effect/src/rpc/RpcClient.ts:1278`; measured as `RpcClientError` on every
  onboarding call).
- Each app has two TypeScript projects: `tsconfig.app.json` (DOM, `src/**` but
  `src/worker.ts`) and `tsconfig.node.json` (`binding.ts`, `src/worker.ts` and
  the configs). Both emit declarations.

All backend Worker and Durable Object implementations live in `apps/backend`.
This directory may contain multiple independently deployed Workers; do not
create separate app directories for each backend domain. Add a Worker only for
what it isolates, and name that in the change that adds it: a credential, such
as the auth Worker's database role and account write key; data, such as the
Onboarding Worker's Domain objects; or a public surface, such as the gateway. A
hop through a service binding costs no latency or money, but every Worker adds a
deploy order and a mixed-version window ("Contract evolution"), which DDIA calls
the main cost of splitting services (2nd edition, pp. 21-22).

Choose resource ownership by scope:

- Shared deployment resources live in `apps/infra/src/`. The shared application
  Postgres database and branch are declared in `apps/infra/src/Database.ts`,
  using PlanetScale `PS_5` in Frankfurt (`eu-central`). Being consumed by
  backend Workers does not make a shared resource backend-owned.
- On `prod`, the database and the Onboarding Worker, with its backfill Workflow
  and run, carry `RemovalPolicy.protect()` (`apps/infra/src/Database.ts`,
  `apps/infra/src/composeAuth.ts`), and the database keeps PlanetScale's
  `deletionProtection: true`. Alchemy refuses a whole plan that would delete or
  replace a protected row before anything is applied
  (`alchemy/src/Plan.ts:2705-2753`), so a plain `alchemy destroy --stage prod`
  deletes nothing, and a deploy that would replace or drop either is refused.
  Only `pnpm teardown prod` lifts both, for its one destroy. On every ending the
  process can act on while the database stands, a closed terminal's `SIGHUP`
  included (`tools/teardown/src/interruptOnHangup.ts`), it then tries for 60
  seconds to turn PlanetScale's flag back on, and when it cannot confirm it, it
  prints the `pnpm teardown protect` command that turns it on. A deploy does not
  turn it on. After a `SIGKILL`, a lost machine, or a closed terminal or dropped
  SSH session, where nobody reads what the run prints, `pnpm teardown census`
  without `--stage` reports the flag and fails while it is off, and
  `pnpm teardown protect` turns it on. `pnpm teardown stage` tears down any
  other stage. Both destroy only through `Destroyer`
  (`tools/teardown/src/Destroyer.ts`), which takes the confirmed `Deletion` and
  refuses a delete of anything the name parser does not give to that stack and
  stage, in another account or organization than the login's, or of an object
  the account lists without its id. Both end in a census of their stage
  (`docs/guides/database.md` section 4). None of them has run against an
  account.
- App-specific resource definitions live beside their implementations in
  `apps/backend`, such as a domain Worker, its Durable Objects, and its runtime
  roles and Hyperdrive connections. The stack supplies shared resource handles
  to these modules; backend code must not import from `apps/infra`.
- A `www-*` app declares its Website beside it, in `apps/www-*/binding.ts`.
  `WwwApp(gateway, compatibility)` in `apps/www-app/binding.ts` is a
  `Cloudflare.Website.Vite` with `rootDir: import.meta.dirname`, and binds the
  gateway Worker it is given as `GATEWAY`. Its Worker, `src/worker.ts`, hands
  `/api` and `/api/*` to that binding unchanged and serves everything else from
  its assets. Set `assets.notFoundHandling` explicitly: its default is `"none"`
  (`@alchemy.run/cloudflare/src/Workers/Assets.ts:45-54`), which answers a deep
  link 404, and since the web apps left Foldkit, Alchemy derives nothing from
  the build; it reads the declared assets as they are
  (`@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts:376-388`; inferred from
  source).
- Each `www-*` app sends `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin` and one static
  `Content-Security-Policy` from `public/_headers`, for every path (`/*`):
  `default-src 'self'`, scripts, styles and connections from the origin only, no
  objects, and `base-uri`, `form-action` and `frame-ancestors` closed to other
  origins. Vite copies `public/` into the build, and a deploy reads `_headers`
  from the build's client directory, leaves it out of the uploaded files and
  sends its rules in the Worker's asset config
  (`@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts:380`,
  `Workers/Assets.ts:294-307`, `:411`, `Workers/WorkerProvider.ts:3852`).
  Cloudflare's asset layer applies them to every answer it serves: a file, the
  single-page fallback for a deep link, a 304
  (`packages/cloudflare-runtime/src/internal/workers-shared/workers/asset-worker/src/handler.ts:211`,
  `:322` in `repos/alchemy`). The Worker runs only for `/api` and `/api/*`
  (`runWorkerFirst`), and its answers come from the gateway without these
  headers, Better Auth's HTML error page `/api/auth/error` included. The file
  takes at most 100 rules, and a line over 2,000 characters is dropped without
  failing the deploy (`shared/configuration/parseHeaders.ts:41-48`,
  `constants.ts:8-9` in that `workers-shared` folder), so the policy stays on
  one short line. `connect-src 'self'` covers the live read's WebSocket on the
  same host, `ws:` and `wss:` alike, which is CSP Level 3's rule (measured in
  Chromium below; a browser older than that rule refuses the socket, inferred).
  Vite's dev server sends none of the three: a Website in dev has no assets
  directory to read `_headers` from
  (`@alchemy.run/cloudflare/src/Workers/LocalWorkerProvider.ts:1668-1676`).
  `apps/infra/test/local/security-headers.test.ts` serves each app's production
  build through its own asset settings on local workerd (`builtWebsite`), finds
  the headers on `/`, a deep link and the entry script, and shows with a probe
  Worker that the asset layer, not the Worker, served them; the browser suite's
  `built` project runs `onboarding.spec.ts` there, failing on any
  `securitypolicyviolation` (`docs/guides/browser-tests.md` section 5). Only a
  deploy can show that Cloudflare applies `_headers` to the single-page fallback
  in production as local workerd's copy of the asset layer does. Loosen the
  policy only for a source the built app loads, named in the same change.
- `WwwBackoffice(gateway, compatibility, access)` in
  `apps/www-backoffice/binding.ts` is the same kind of Website with the same
  `rootDir`, `main` and declared `assets`, so it routes as `WwwApp` does, binds
  BackofficeGateway as `GATEWAY`, and requires an Access application; it has no
  unprotected form. `composeAuth` declares the Website, the gateway and that
  application, through `composeBackoffice` in `apps/infra/src/Backoffice.ts`,
  only when `BACKOFFICE_OWNER_EMAIL` and `BACKOFFICE_ACCESS_ISSUER` are both set
  and valid; otherwise it declares none of them.
- Every deployed Worker pins one Cloudflare compatibility date, `compatibility`
  in `apps/backend/src/compatibility.ts`. The gateway, auth and Onboarding
  Workers import it, because their entry modules build their props when the
  bundle loads, where infra cannot reach. `WwwApp` is built only at deploy, so
  `composeAuth` and the local tests pass it the same value; `apps/www-app`
  cannot import `apps/backend`. Without a date, Alchemy deploys its own default,
  which moves with each Alchemy release
  (`@alchemy.run/cloudflare/src/Workers/Compatibility.ts:79`). The pin is that
  default at beta.84, `2026-08-31`, which beta.85 to beta.87 kept. beta.88 moves
  the default to `2026-11-17`
  (`@alchemy.run/cloudflare-runtime/src/core/internal/constants.ts:9`), so the
  pin is what keeps each Worker on `2026-08-31` through that upgrade, and the
  date feeds the deploy metadata hash (`Workers/WorkerProvider.ts:1237-1248`;
  traced, not deployed). Local workerd's start retry depends on the new default
  too (`docs/guides/workerd-start-patch.md`). Move the pin on purpose, in its
  own change, with `test:local` run on the new date.
- `packages/db` owns reusable database schema, migrations, and access code.
  Concrete deployment choices such as the shared database's region, cluster
  size, and stage topology belong in infra.
- `apps/infra/alchemy.run.ts` composes shared and app-owned resources, wires
  dependencies, and exports stack outputs. Extract resource definitions into
  `apps/infra/src/` modules rather than growing the stack entrypoint.
- A stack output is plain data: a string, number, boolean, `null`, `undefined`,
  or a plain array or object of them, each of which may hold an Output.
  Alchemy's `Output.evaluate` recurses only into plain arrays and objects
  (`repos/alchemy/packages/alchemy/src/Output.ts:852-865`, `isPlainData` in
  `Util/data.ts:35-40`) and returns every other value as it is
  (`Output.ts:866-873`). An `Option` holding a resource's URL therefore never
  resolves, and the stored output is `{}` (measured 2026-11-08). Map an optional
  output with `Option.getOrUndefined`, or `Option.getOrNull` to keep the key.
  `backofficeUrl` and `maintenanceUrl` in `apps/infra/alchemy.run.ts` do so
  (`apps/infra/alchemy.run.ts:26-27`).

Domain-specific database modules own their runtime roles, grants, and Hyperdrive
connections to the shared database.

## Implementation and domain boundaries

- `packages/` models the work: domain types, validation, errors, service
  contracts, business workflows, and reusable integrations. Packages must not
  import from `apps/`.
- `apps/` contains runtime implementations: client applications, transport
  adapters, Durable Object classes, Cloudflare bindings, runtime layers, and
  dependency wiring. Keep reusable domain logic in packages. Domain packages may
  own reusable HTTP/RPC handler functions or layers that depend on contracts and
  Effect services; apps provide their runtime dependencies.
- `apps/www-*` are client web applications, built as "Effect UI web apps" above
  prescribes. They import contracts from packages, such as `@pourover/api` or a
  domain package's `Domain.Api`, never from `apps/backend`.
- `apps/infra` deploys the work through Alchemy stacks that declare shared
  infrastructure and compose app-owned resources. Dependencies point from infra
  to apps and packages; apps and packages must not import infra modules.
- `packages/api` defines the browser-safe contracts of the gateway's own
  `HttpApi` (`/api/health`, `/api/me`): HTTP endpoint paths, request and
  response schemas, and typed errors. A domain built on Alchemy Domain is its
  own public contract instead: clients import its `Domain.Api` from the domain
  package, as `ClientOnboardingApi` from `@pourover/onboarding`. Private RPC
  groups between Workers and Durable Objects live in their domain package, such
  as `AuthRpcs` in `packages/auth/src/AuthRpcs.ts`. Keep handler implementations
  and runtime bindings out of this package. Keep dependencies acyclic: a
  contract package must not import a domain implementation that imports those
  contracts. Keep `packages/api/src/index.ts` focused on composing imported
  groups with `.add(...)`. Contracts without their own domain package live in
  named modules such as `packages/api/src/Health.ts`.

For example, `packages/onboarding` is an Alchemy Domain package. Each block
lives in its own kind-suffixed file, such as `Client/Submit.command.ts`,
`Client/ClientOnboarding.aggregate.ts`, `Client/AccountWrite.policy.ts`,
`AccountStatus.external.ts`, `Session.middleware.ts` and
`ClientOnboardingApi.api.ts`. Folders are subdomains, and there is no barrel:
the package exports `"./*"`. It declares the `AccountStatus` External System,
the `Session` middleware and the `ClientCommandId` a client may send
(`ClientCommandId.ts`). `apps/backend/src/onboarding` implements them in
`AccountStatus.ts` (over the auth Worker's RPC) and `Session.ts`.
`composeOnboarding.ts` hosts the model with `Session` and requires
`AccountStatus`; `worker.ts` provides it and serves the model's Api.

Every block of `packages/onboarding` carries a `description`, one sentence for
its caller: what a command records and when it records nothing, when a rejection
or middleware error is returned. A command, view, policy, External System, model
and Api take it as their last argument, an event, rejection and error as a
Schema annotation (`@alchemy.run/domain/src/Annotations.ts:27-32`).
`packages/onboarding/test/descriptions.test.ts` fails on a block, an Api request
or an error without one, and finds the Apis and External Systems among the
package's exports by their `kind`. Domain's own `ConsistencyTimeout` is the
exception it names, because describing it needs the Domain patch. The Session
and maintenance middleware errors also carry `httpApiStatus` (401, 503 and 403),
which only Domain's HTTP projection reads
(`@alchemy.run/domain/src/Http.ts:122-124`);
`packages/onboarding/test/middleware-wire.test.ts`, committed before them, pins
their encoded RPC `Exit` byte for byte. `packages/onboarding/openapi/` holds
each onboarding Api's OpenAPI document, generated in memory by Domain's
`toHttpApi` and Effect's `OpenApi.fromApi` in `tools/openapi`; nothing serves
it, which each file's `info.description` and a `README.md` beside them say.
`pnpm openapi` writes them, and `tools/openapi/test/OnboardingOpenApi.test.ts`
fails when a committed file differs, when the package exports an Api without a
document or an Api serves a request the generator does not list, on an added,
removed or renamed path, and on an error response without a message.

## Effect endpoint composition

These rules cover hand-written `HttpApi` endpoints, such as the gateway's health
and `/api/me`. A `Domain.Api` has no handler group: it serves the commands and
reads its model already declares, so a domain's endpoints need no
`<Group>ApiLive` or endpoint service around them.

- Implement each HTTP API group with one `HttpApiBuilder.group` layer. Import
  small endpoint handler modules into that group rather than repeating group
  implementations across endpoints.
- Name HTTP API group implementation layers `<Group>ApiLive`, such as
  `HealthApiLive` and `MeApiLive`, to distinguish HTTP adapters from domain
  service layers. The `Live` suffix stays only where a layer is not a
  `Context.Service` class's own: an `HttpApiBuilder.group` layer; the
  implementation of an Alchemy Domain block or middleware, such as
  `SessionLive`, `CaseStoreLive`, `ReminderMailLive` or `RemindersLive`, built
  with the block's `toLayer` or `Layer.effect`, which is how Alchemy's Domain
  docs name them (`AccountSummaryLive = AccountSummary.toLayer(…)`,
  `website/src/content/docs/domain/view.mdx:306` in `repos/alchemy`);
  `AuthenticationLive`, which implements the `Authentication` middleware that
  `packages/api/src/Me.ts` declares; and composition constants such as
  `onboardingLive` in `apps/backend/src/onboarding/worker.ts`.
- Model endpoint behavior as Effect services, including simple examples such as
  health. Yield the service in the group builder and delegate to its effect or
  method. Provide the service implementation at the runtime composition
  boundary.
- Describe each service surface with a named type alias, such as
  `HealthService`. Give its `Context.Service` class its constructor as `make` in
  the options, `yield*` each dependency there, and build its layer with
  `static readonly layer = Layer.effect(this, this.make)`. The class checks the
  object `make` returns against the alias. A constructor that is generic in its
  dependencies' requirements, such as `ActorLookup.make(bindAuthWorker)`, is a
  `static readonly make` in the class body instead, whose returned object ends
  with `satisfies <Alias>`. The option's type,
  `(...args: Args) => Effect<Shape, E, R>`, fixes `Args` and `R` once
  (`repos/effect/packages/effect/src/Context.ts:218-233`), so a generic function
  loses its type parameters there and the class has no `make` (TS2339). A
  variant layer keeps a descriptive name, such as `layerAt`, `layerOf` or
  `layerWith`, and builds on `this.make`. A `Context.Service` has no separate
  `XLive` constant and no `makeX(dependency)` function.
- Each service operation takes no argument or one record of named fields, as
  `getActor({ cookie })` and `forward({ request })` do. A lone domain record, a
  Schema struct or tagged union such as `CaseErasureRequest`, counts as that
  record (`ledger.record(request)` in
  `apps/backend/src/onboarding/CaseStore.ts`). Positional arguments, and a lone
  primitive, id, `Request`, `Option`, `Redacted` or callback, become named
  fields: `reapply({ userId })`, `admit({ authorization })`,
  `withAdmin({ target, use })`.
- A composition takes parsed values only and keeps its adapters as requirements,
  as `composeOnboarding(accountResolution, timings)` does. The entry point or
  the test provides them once, with `Layer.provide`. No composition takes a
  Layer as an argument. The Worker entry constructors still do:
  `composeOnboardingWorker` with its private `onboardingLive`,
  `authWorkerImplementation`, `composeAuthWorker`,
  `backofficeGatewayImplementation` and `composeAuth`. They build a Worker entry
  around its init effect, and whether they move to requirements is not decided.
  A test helper that receives the layer it tests, or a stub to build a world
  around, is not a composition.
- Merge sibling handler layers with `Layer.mergeAll`. Provide dependencies at
  the narrowest shared composition boundary with `Layer.provide`; use
  `Layer.provideMerge` when consumers also need the dependency's outputs.
- Build reusable services at the Worker or Durable Object runtime boundary. Keep
  request identity and context request-scoped, and keep RPC calls and streaming
  resources scoped to their calls or connections. Do not capture
  request-specific services in long-lived initialization layers.
- No fiber, queue, timer, or RPC client or server created while serving one
  request may be resumed or driven by another. workerd ties fibers, timers and
  Alchemy's per-event tracer snapshot to the request that created them, and
  Alchemy builds a Worker's init layers inside its first request. Init may hold
  plain values such as bindings and handler services, but not fibers, queues or
  RPC clients and servers that later requests drive.
- A `Cloudflare.Workers.cron` handler runs outside the layers provided around
  the Worker's init effect. `cron` registers a plain listener
  (`repos/alchemy/packages/cloudflare/src/Workers/CronEventSource.ts:240-247`),
  and each fire runs with the services the isolate build captured, the isolate
  context and the per-event layer
  (`repos/alchemy/packages/alchemy/src/Workers/WorkerBridge.ts:77-95`), none of
  which holds a layer provided with `Effect.provide` around init. The type still
  accepts it, because `cron` asks for the handler's requirements at registration
  (`CronEventSource.ts:203-207`), and the fire's defect is discarded
  (`Effect.ignoreCause`, `CronEventSource.ts:246`), so a missing service fails
  silently every time (measured on local workerd, 2026-11-08). So read every
  service the handler needs at init and close over it, or provide it inside the
  handler, as Alchemy's registry sweep does
  (`repos/alchemy/packages/pkg/src/Registry/Handler.ts:525`). Every cron gets a
  local-workerd test that fires the real handler through Miniflare's
  `/cdn-cgi/handler/scheduled?cron=…` route, as Alchemy's own test does
  (`repos/alchemy/packages/integration-tests/test/Cloudflare/Workers/CronEventSource.local.test.ts:77-80`),
  and observes its effect. A test of the deploy attribute alone stays green
  while the handler does nothing.

### Writing architecture examples

Use short TypeScript excerpts or explicitly labeled pseudocode. Name the owning
file, input, success type, expected failures, and service requirements. Follow
one call from client through contract, handler, runtime adapter, and response.
Distinguish existing code from proposed modules; leave unresolved adapters
explicit rather than inventing a transport choice. Abbreviate imports and
unrelated setup, while keeping namespace imports for Effect modules in actual
code. Keep examples synchronized with their source files.

Cite code as `path:N` or `path:N-M`, in AGENTS.md, guides and the plan alike. A
bare `` `:N` `` cites the file named closest before it in the same paragraph,
and only when no other file is named between them; otherwise name the file. A
change that moves cited lines moves their citations in the same change. Check
them on the committed tree, after `git commit`: the pre-commit formatter can
fold or split lines and shift every citation below them. On 2026-11-08 all 31
`CaseStore.ts` citations landed four lines off after a check on the working tree
(measured); a folded import is the inferred cause.

`pnpm citations`, part of `pnpm check`, lists the tracked files with git in the
checkout that holds the tool, whatever the working directory, and fails when git
fails. It reads every tracked Markdown file outside `repos/` and `.agents/`
(`tools/citations/src/Citations.ts`). It fails a citation that names no file or
a line past its end, a line 0 or a range that ends before it starts, a short
path that ends more than one tracked path, and a bare citation with no file
named before it in its paragraph. A list item, heading or table row is a
paragraph of its own, and a bare citation is one in backticks. A path resolves
as a tracked file; then, when it starts with an installed package's name, as
that file in each installed copy that holds it; then beside, or above, a file
named earlier in the paragraph; then as the end of a tracked path, outside
`repos/` first. A path none of these find names no file, except two kinds, which
are out of reach and skipped: a path into a folder that the installed package it
starts with does not ship, such as `better-auth/src`, and, after one in the same
paragraph, a path outside the checkout's top-level folders, such as
`routes/session.ts`. A bare citation of an out-of-reach path is skipped too. A
citation followed directly by ` at beta.86`, ` at 1.7.10` or ` at <commit>`, or
by the citations listed with it and then the pin, names that version. It is
judged against the files it resolves to that are at that version, or, when an
installed package lacks it, against that package at that version. A file's
version is the `version` of the nearest `package.json` at or above its folder
that has one, and `beta.86` matches `2.0.0-beta.86`. It is skipped as pinned
when none is at that version or its path is out of reach, and always for a
commit pin. One followed by ``in `repos/<name>` `` is read inside that
repository. The check prints how many citations it read and how many it skipped
of each kind. It cannot tell that a line in range is the right line: a citation
that moved within its file still passes, so move citations with the code.

`docs/GLOSSARY.md` defines the repository's own words, such as backstop, View
and Story, and `docs/README.md` indexes every file under `docs/` by kind.
`tools/citations/test/docs.test.ts`, part of `pnpm check`, fails when a tracked
file under `docs/` is missing from the index, when the index links a file that
is not there, and when a term on its list has no glossary entry or no text under
its heading. It ignores links and headings inside fenced code blocks and HTML
comments. The list only keeps an entry from being deleted, renamed or emptied:
it cannot find a word that has no entry, and it accepts any text, a bare
cross-reference included. Add a new guide to the index, and a new term to the
glossary and that list, in the change that adds it.

### Current example: health from client to stack

The contract and backend files below exist. Imports are abbreviated; each file
imports its own dependencies. The client is a usage example. Health has no
payload and returns the literal `"ok"` as plain text. It declares no business
errors; HTTP transport and schema failures remain in the client's error channel.

```ts
// packages/api/src/Health.ts (browser-safe health contract)
export class Health extends HttpApiGroup.make("health").add(
  HttpApiEndpoint.get("check", "/api/health", {
    success: Schema.Literal("ok").pipe(HttpApiSchema.asText()),
  }),
) {}

// packages/api/src/index.ts (imports Health and Me from ./Health.ts and ./Me.ts)
export class Api extends HttpApi.make("PouroverApi").add(Health, Me) {}

// apps/backend/src/Health.ts (service, separate from the HTTP group contract)
export type HealthService = {
  readonly check: Effect.Effect<"ok">;
};

export class Health extends Context.Service<Health, HealthService>()(
  "@pourover/backend/Health",
  {
    make: Effect.gen(function* () {
      const check = Effect.succeed<"ok">("ok");

      return { check };
    }),
  },
) {
  static readonly layer = Layer.effect(this, this.make);
}

// apps/backend/src/api/HealthApi.ts (imports Api and the Health service)
export const HealthApiLive = HttpApiBuilder.group(Api, "health", (handlers) =>
  Effect.gen(function* () {
    const health = yield* Health;

    return handlers.handle("check", () => health.check);
  }),
);

// Usage example (web or native consumer, imports Api from @pourover/api)
const checkHealth = Effect.fn("checkHealth")(function* (apiUrl: string) {
  const client = yield* HttpApiClient.make(Api, { baseUrl: apiUrl });

  return yield* client.health.check({}); // Success: "ok"
}, Effect.provide(FetchHttpClient.layer));
```

Call path: `checkHealth(apiUrl)` → `GET /api/health` → API Worker router
(`GatewayRoutes`) → `HealthApiLive` handler → `Health.check` effect → plain-text
`ok` → client schema decode → `"ok"`. Health has no middleware; the `Me` group
requires `Authentication`. Onboarding is not an `HttpApi` group; the next
example covers its Domain Api. `apps/infra` supplies the URL by composing the
app-owned Worker resource. In the browser `apiUrl` is the app origin, as in
`AuthSession`, and the www-app Worker hands `/api/*` to the gateway first.
`docs/guides/authentication.md` section 9 shows the rest of this path. It covers
`GatewayRoutes.ts` with the platform layers `HttpApiBuilder` needs, the
gateway's `worker.ts`, the shared providers and `alchemy.run.ts`.

### Current example: client onboarding behind the gateway

The files below exist. Imports are abbreviated, and `// …` marks elided code.
The excerpts follow Submit, the command that crosses every layer, and the live
read that shows its outcome, the `ClientProgress` View, which the page follows
through its own Subscription over the Api client. `ClientOnboardingApi` is an
Alchemy Domain Api on one path, `/api/onboarding/client`. Commands and one-off
reads are Effect RPC over HTTP `POST` (NDJSON); a live read (`watch`, `events`)
is a WebSocket upgrade on `GET` of the same path. Submit's payload is
`{ commandId?: ClientCommandId, input: { userId: UserId }, consistency? }`:
since beta.88 a command names its instance in its own input, and the aggregate's
`keyOf` reads it (`@alchemy.run/domain/src/Command.ts:71-76`, `:333-338`;
`keyOf: (command) => command.userId` in `ClientOnboarding.aggregate.ts:280`).
The client names its own `userId`, read from `GET /api/me`, and mints the id
with `makeClientCommandId`. Domain's client sends `consistency: "eventual"`
unless told otherwise (`DefaultConsistency`, `Command.ts:66-69`), and Pourover
never does. It succeeds with
`{ reply: Progress, stream, version, commits, sig? }`, where `commits` is
`[{ stream, version }]` for this one-aggregate command and no `sig` is set,
because no Api has a `ReceiptKey` (`Command.ts:101-109`; no file under `apps` or
`packages` names one). A resend under the same `commandId` with the same input
returns that first receipt; with another input it fails
`CommandIdReused { commandId }` and records nothing (`Command.ts:89-96`,
`:247-249`). It fails with `StepNotAllowed` (carrying the current progress),
`OnboardingForbidden` (any actor but the `client` whose `userId` the input
names), `CommandIdReused`, Domain's `ConsistencyTimeout`, which only a
`"strong"` command can get (`:258-262`), and `Unauthorized`,
`AuthenticationUnavailable` or `ClientCommandIdRefused` from `Session`. The
handler requires `CurrentActor`, which `Session` provides, and the model's
`AccountWrite` policy requires the `AccountStatus` External System.
`docs/guides/onboarding.md` section 11 shows every file on this path, including
the aggregate, the adapters and `composeAuth`. Read it before changing the
onboarding domain or its composition.

```ts
// packages/onboarding/src/Client/Submit.command.ts (the command's contract)
export class Submit extends Domain.Command("Submit", {
  input: { userId: UserId }, // the instance it is for; keyOf reads it
  middleware: [Session],
  events: [OnboardingSubmitted, SubmissionRepeated, OnboardingResumed],
  rejects: [OnboardingForbidden, StepNotAllowed],
  reply: Progress.fields,
}) {}

// packages/onboarding/src/Client/ClientOnboarding.aggregate.ts (pure decide)
keyOf: (command) => command.userId, // every command's input names its workflow
decide: {
// …
Submit: Effect.fn(function* (state, _command, { id, now }) {
  yield* ownWorkflow(id); // id is the routed key; OnboardingForbidden unless CurrentActor is this client

  // From Churned, decides on the state it resumes and records OnboardingResumed first.
  return yield* resuming(state, now, (current) =>
    Match.valueTags(current, {
      NotStarted: () => refuse("submit", state),
      NeedsProfile: () => refuse("submit", state),
      NeedsTerms: () => refuse("submit", state),
      ReadyToSubmit: () => Effect.succeed([OnboardingSubmitted.make({ at: now })]),
      // Repeats only a pending account write, under its attempt.
      Finishing: ({ accountWrite }) =>
        Effect.succeed(
          Predicate.isTagged(accountWrite, "Pending")
            ? [SubmissionRepeated.make({ at: now, attempt: accountWrite.attempt })]
            : [],
        ),
      Completed: () => Effect.succeed([]),
      Expired: () => refuse("submit", state),
      Deleted: () => refuse("submit", state),
    }),
  );
}),
// CompleteOnboarding and RecheckAccountWrite also record only for the pending attempt.
// reply: StartOnboarding, SaveProfile, AcceptTerms and Submit each reply toProgress

// packages/onboarding/src/ClientOnboardingApi.api.ts (the public contract)
export class ClientOnboardingApi extends Domain.Api("ClientOnboardingApi", {
  model: Onboarding,
  commands: ["StartOnboarding", "SaveProfile", "AcceptTerms", "Submit", "StopReminders", "DeleteAccount"],
  views: ["ClientProgress"],
  streams: [],
  queries: [],
}) {} // a kind left out would serve every one the model holds, so each is listed

// packages/onboarding/src/Client/ClientProgress.view.ts (what the page watches)
export class ClientProgress extends Domain.View("ClientProgress", {
  from: [ClientOnboarding],
  key: ClientOnboarding, // one key per workflow, named by its userId
  middleware: [Session],
  rejects: [OnboardingForbidden], // ClientProgressLive's validate runs ownWorkflow on every read
  state: ClientOnboardingState, // the aggregate's own state, folded with its own evolve
  initial: ClientOnboarding.definition.initial,
  events: [],
  evolve: { ClientOnboarding: (state, event, { source, envelope }) => evolveOne(state, event, { ...envelope, id: source.id }) },
}) {} // never lazy and never versioned ("Durable onboarding workflows")

// packages/onboarding/src/Client/AccountWrite.policy.ts (runs after the commit)
return Effect.fn(function* ({ source, event, envelope }) {
  const attempt = Predicate.isTagged(event, "OnboardingSubmitted") ? firstAttempt : event.attempt;
  // A delivery carries no state, and the queue may run it after later commits, so read the current one.
  const current = yield* onboardings.get(source);
  const now = yield* DateTime.now;

  if (!isPendingAttempt(current, attempt) || isPastExpiry(current, now, timings)) {
    return; // resolved, abandoned, retried, completed, or at or past the case's expiry: no recheck, no write
  }

  // Each trigger names its own recheck. A redelivery repeats the same arming, which the host leaves as it is.
  yield* onboardings.schedule(RecheckAccountWrite.make({ userId: source.id }), {
    at: DateTime.add(envelope.at, recheckAfter), // { minutes: 2 }
    commandId: `recheck:${envelope.seq}`,
  });
  const outcome = yield* accountStatus.markOnboarded({ userId: source.id }).pipe(
    Effect.as(CompleteOnboarding.make({ userId: source.id, attempt })),
    Effect.catchTag("AccountNotWritable", ({ reason }) =>
      Effect.succeed(RequireAccountResolution.make({ userId: source.id, attempt, reason })),
    ),
  );
  // The Worker's parsed ACCOUNT_RESOLUTION; decide refuses a resolution unless it is "record".
  yield* onboardings.send(outcome).pipe(Effect.provideService(AccountResolutionAuthority, accountResolution));
}, Effect.timeout(deadline), /* … logs "Account write delivery timed out" with userId */ Effect.orDie);
// DeliveryDeadline, 50 s; a failure, refusal or timeout dies, so the platform redelivers the event

// apps/backend/src/api/OnboardingRoutes.ts (the gateway's raw forward)
export const OnboardingRoutes = HttpRouter.use(
  Effect.fnUntraced(function* (router) {
    const { forward } = yield* OnboardingForward;

    yield* router.add("POST", "/api/onboarding/client", (request) => forward({ request }));

    yield* router.add("GET", "/api/onboarding/client", (request) =>
      isWebSocketUpgrade(request) ? forward({ request }) : Effect.succeed(HttpServerResponse.empty({ status: 426 })),
    );
  }),
);

// apps/backend/src/api/Forward.ts (one Worker class names the binding and key)
// A static make, because the constructor is generic in the binding's requirements.
static readonly make = <R>(declareBinding: DeclareBinding<typeof OnboardingWorker, R>) =>
  makeForward(OnboardingWorker, declareBinding); // forward({ request }) hands the raw Request to the binding

static readonly layerWith = <R>(declareBinding: DeclareBinding<typeof OnboardingWorker, R>) =>
  Layer.effect(this, this.make(declareBinding));

static readonly layer = this.layerWith(Cloudflare.Workers.bindWorker);

// apps/backend/src/onboarding/Session.ts (who sends, and which ids they may name)
const actor = yield* lookup.getActor({ cookie }).pipe(Effect.mapError(() => AuthenticationUnavailable.make({})));

if (actor === null) {
  return yield* Unauthorized.make({});
}

const isOwnCommandId = Option.exists(
  decodeCommandId(payload), // { commandId?: ClientCommandId }, or None for any other id
  ({ commandId }) => commandId === undefined || isOwnedBy(actor, commandId),
);

if (!isOwnCommandId) {
  return yield* ClientCommandIdRefused.make({});
}

return yield* Effect.provideService(effect, CurrentActor, actor);

// apps/backend/src/onboarding/composeOnboarding.ts (hosts the model)
export const composeOnboarding = (accountResolution: AccountResolution, timings: AccountCaseTimings) =>
  SessionLive.pipe(Layer.provideMerge(Onboarding.layer(onboardingHandlers(accountResolution, timings))));
// Requires ActorLookup, the AccountStatus, ReminderMail, CaseStore and AccountCaseAlert
// External Systems, ReminderOffsets, the Domain Platform and SecureRandom.

// apps/backend/src/onboarding/worker.ts (the Onboarding Worker, no public URL)
const onboardingLive = <RMailer, ROffsets, RTimings>(
  mailer: Layer.Layer<Mailer, Config.ConfigError, RMailer>,
  offsets: Layer.Layer<ReminderOffsets, Config.ConfigError, ROffsets>,
  timings: Layer.Layer<CaseTimings, Config.ConfigError, RTimings>,
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      // One parse of ACCOUNT_RESOLUTION for the adapter, the AccountWrite policy and maintenance.
      const accountResolution = yield* readAccountResolution;
      const capability = yield* readClientMaintenanceCapability;
      const caseTimings = yield* CaseTimings;

      const accountStatus = accountStatusLive(accountResolution);

      const adapters = Layer.mergeAll(
        ActorLookup.layer,
        accountStatus,
        ReminderMailLive.pipe(Layer.provide(mailer)),
        offsets,
        HostedCaseStore, // erases through the platform below, so it selects eu too
        AccountCaseAlertLive,
      );

      return Layer.mergeAll(
        HostedCaseReapply.pipe(
          Layer.provideMerge(composeOnboarding(accountResolution, caseTimings)),
          Layer.provide(adapters), // once, to the hosted model and to HostedCaseReapply
        ),
        MaintenanceAdmission.layer(capability, accountResolution),
        AuthUserDirectory.layer,
      );
    }),
  ).pipe(Layer.provideMerge(timings), Layer.provide(onboardingPlatform));

// apps/backend/src/onboarding/onboardingPlatform.ts (the platform both entries host on)
export const onboardingPlatform = DomainCloudflare.layerDurableObjects({
  jurisdiction: "eu",
  retention: { receipts: "forever", deliveries: "forever" }, // reapply reads every seen: marker
});
// …composeOnboardingWorker(main, mailer, offsets, timings) makes the Worker;
// SendingOnboardingWorker passes MailerCloudflare, ReminderOffsets.layer and
// CaseTimings.layer, and the test stacks' entry passes RecordingMailer,
// ReminderOffsetsFromConfig and CaseTimingsFromConfig.

const make = Effect.gen(function* () {
  const api = yield* ClientOnboardingApi;
  const receiver = yield* clientMaintenanceReceiver;
  const client = withRequestBounds(api.fetch);
  // …fetch serves the owner's maintenance paths through receiver, and the rest through client.
});

// apps/www-app/src/service/Onboarding.ts (the app's Service over the commands)
submit: ({ userId, commandId }) =>
  client.Submit({ userId }, { commandId }).pipe(
    Effect.map(({ reply }) => reply),
    overTransport, // RpcClientError and the 20-second deadline become OnboardingUnavailable
  ),
// overTransport dies on ClientCommandIdRefused, CommandIdReused and ConsistencyTimeout: only a bug sends them.
// …start, saveProfile, acceptTerms, stopReminders and deleteAccount map the same way.

static readonly layerAt = (appOrigin: string) =>
  Layer.effect(this, this.make).pipe(
    // Merged, so the page's View watch yields the same client and socket protocol.
    Layer.provideMerge(ClientOnboardingApi.layerClient),
    Layer.provide(Domain.protocolWebSocket(`${appOrigin}${ONBOARDING_API_PATH}`)),
  ); // requires HttpClient and Socket.WebSocketConstructor

// apps/www-app/src/services.ts (the browser supplies both)
).pipe(Layer.provide(Layer.mergeAll(FetchHttpClient.layer, Socket.layerWebSocketConstructorGlobal)));

// apps/www-app/src/pages/onboarding/OnboardingPage.ts (the watch runs only on the route, and not on a stopped page)
subscriptions: ({ model, props }) => [
  Router.subscription(ApplicationRoute, props.initialRoute, (route) =>
    OnboardingPageMessage.ChangedRoute({ route: signedInRoute(route) }),
  ),
  ApplicationRoute.guards.Onboarding(model.route) &&
    !Workflow.guards.Failed(model.workflow) &&
    Subscription.make("WatchClientProgress", model.userId, watchClientProgress),
],

// apps/www-app/src/pages/onboarding/watchClientProgress.ts (the watch)
export const watchClientProgress = (userId: UserId) =>
  ClientOnboardingApi.Client.pipe(
    Effect.map((client) =>
      client.ClientProgress.watch(userId).pipe(
        // toMessage: no state is a client who never started; Deleted becomes ReceivedDeletion
        Stream.map(({ state }) => toMessage(Option.fromNullishOr(state))),
        Stream.catchCause((cause) => {
          if (Cause.hasDies(cause)) {
            return Stream.fromEffect(
              Effect.logError("Domain watch defect", cause).pipe(
                Effect.annotateLogs({ read: READ }),
                Effect.as(OnboardingPageMessage.FailedWatchProgress({ problem: Problem.Unavailable() })),
              ),
            );
          }

          return Option.match(Cause.findErrorOption(cause), {
            onNone: () => Stream.failCause(cause),
            onSome: (error) =>
              Stream.succeed(OnboardingPageMessage.FailedWatchProgress({ problem: toWatchProblem(error) })),
          });
        }),
        Stream.orDie,
      ),
    ),
    Stream.unwrap,
  );

// apps/www-app/src/pages/onboarding/command.ts (SendStep, one per step)
const commandId = yield* Option.match(resend, {
  onNone: () => makeClientCommandId(userId), // a new intent gets a new id
  onSome: Effect.succeed, // a resend after a lost reply keeps its id
});
// …Intent.match picks saveProfile, acceptTerms or submit for the intent.
return yield* sent.pipe(
  Effect.as(OnboardingPageMessage.SucceededStep()), // the watch, not the reply, moves the page
  Effect.mapError(toProblem),
  Effect.catch((problem) => Effect.succeed(OnboardingPageMessage.FailedStep({ intent, problem, commandId }))),
);
```

Call path: the click → `Predicting`, which shows the finishing screen at once →
`SendStep` → `onboarding.submit({ userId, commandId })` →
`client.Submit({ userId }, { commandId })`, which adds the client's
`consistency: "eventual"` (`@alchemy.run/domain/src/Api.ts:307-324`,
`:1381-1385`) → `POST /api/onboarding/client` on the app origin → the www-app
Worker hands `/api/*` to the gateway's binding unchanged → `OnboardingRoutes` →
`OnboardingForward` hands the `Request` unchanged to the `Onboarding` service
binding's raw `fetch` → `ClientOnboardingApi.fetch` on the Onboarding Worker →
`Session` resolves the actor through `ActorLookup.getActor({ cookie })`
(`GetActor` over the Onboarding Worker's own `Auth` binding), refuses a
`commandId` that is not the actor's own `ClientCommandId`, and provides
`CurrentActor` → `ClientOnboarding.send`, routed by `keyOf` to the input's
`userId` (`targetOf`, `@alchemy.run/domain/src/Aggregate.ts:1025-1028`) → the
object `Onboarding.ClientOnboardingAggregate/<userId>` of the model's one
Durable Object class, `Onboarding.Domain` ("Backend entrypoint naming") →
`decide` inside the object's exclusive section, `blockConcurrencyWhile` on
Cloudflare (`@alchemy.run/cloudflare/src/Workers/ObjectHost.ts:79-83`) →
`ownWorkflow` → `OnboardingSubmitted`, after `OnboardingResumed` when the
workflow was churned → one storage transaction holds the receipt with the
command's fingerprint, the event, the state, the outbox rows, the View's first,
and the outbox drain's alarm job, scheduled `after: 0` (`commitOnce`, `persist`
and the queue's `stage` in
`@alchemy.run/domain/src/DurableObjects.ts:1613-1656`, `:1741-1760`, `:727-736`,
as patched) → reply `Progress { state: "finishing", next: ["submit"] }` → HTTP
200 with the encoded `Exit` → client decode → `SucceededStep`, which settles the
button. After the commit the aggregate's alarm runs the drain, so the delivery
has no order against the reply; Domain drains a queue only from its alarm
callback, and nothing is handed to `waitUntil` (`queue`,
`DurableObjects.ts:650-740`): outbox drain → the object
`Onboarding.ClientProgressView/ClientOnboarding/<userId>` applies
`OnboardingSubmitted` with the aggregate's `evolve` in its own transaction and
pushes `Finishing` to the page's open socket (`DurableObjects.ts:2897-2908`) →
`ReceivedProgress`, which replaces the prediction with the watched finishing
screen. On beta.87, where a kick drained the outbox right after the commit, that
frame reached the page 2 to 5 ms before Submit's reply on local workerd
(`apps/infra/test/local/www-app.test.ts`, 3 runs, measured on 2026-11-12 in
`live-read.test.ts` before the two files merged); on beta.88 the order is not
measured. The next row in the same queue: → the object
`Onboarding.AccountWritePolicy/ClientOnboarding/<userId>` → `AccountWrite`
schedules `RecheckAccountWrite` on the aggregate, due 2 minutes after the
event's commit → `AccountStatus.markOnboarded` (`MarkOnboarded` with the account
write key over the `Auth` binding, 4-second deadline) → the auth Worker checks
the key and moves `user.status` from `created` to `onboarded` →
`CompleteOnboarding`, whose command id is derived from the triggering event →
`OnboardingCompleted` → `Completed`, which the View applies and pushes, and the
page shows with no command sent. The recheck fires later and records nothing in
`Completed`.

Failures:

- The RPC server answers 200 for every command and read outcome, and carries the
  result in the encoded `Exit` (`effect/src/rpc/RpcServer.ts:1463-1494` sets no
  status). Those status codes carry no meaning; clients match tags. The
  exceptions are the gateway's own 503 below, its empty 426 for a `GET` without
  `Upgrade: websocket`, and a live read's upgrade, which answers 400 or 501
  before any RPC runs (`@alchemy.run/domain/src/Api.ts:1132-1141`).
- Rejections and middleware errors are typed failures. A rejected command
  records nothing, and neither does one refused with `CommandIdReused`, which
  Domain answers from the stored receipt before it decides (`commitOnce`,
  `@alchemy.run/domain/src/DurableObjects.ts:1613-1618`). The www-app dies on
  `CommandIdReused` and `ConsistencyTimeout`, as on `ClientCommandIdRefused`:
  the page resends an id only with an intent equal to the first, so the same
  input, and sends every command eventual, so reaching either is a bug in the
  app, and a retry the server refuses again forever would hide it
  (`overTransport` in `apps/www-app/src/service/Onboarding.ts`;
  `Onboarding.test.ts` and `pages/onboarding/command.test.ts` beside it, and
  `apps/infra/test/local/www-app.test.ts` through the real stack, measured on
  2026-12-08).
- Storage and Durable Object transport failures die after Domain's transit
  retries (`TRANSIT_RETRY`, `alchemy/src/Workers/ObjectHost.ts:179-183`). The
  client sees a defect, not a typed error (inferred; no test fails the storage).
- A gateway that cannot reach the Onboarding Worker answers an empty 503, which
  the client sees as `RpcClientError`. The HTTP protocol ignores the status and
  fails an empty answer (`effect/src/rpc/RpcClient.ts:1192`, `:1233-1243`).
- A command or one-off read with no complete answer within 20 seconds fails with
  `OnboardingUnavailable`, as a lost reply does, so the page keeps the intent
  and its command id (`CALL_DEADLINE` in
  `apps/www-app/src/service/Onboarding.ts`, `Effect.timeoutOrElse` at
  `effect/src/Effect.ts:5063`, which interrupts the call). The www-app's
  `AuthSession` bounds each of its calls the same way, reading the response body
  included, and fails with `AuthenticationUnavailable`. The watch has no
  deadline: a silent open socket stays open
  (`apps/www-app/src/pages/onboarding/watchClientProgress.test.ts`), and a lost
  one is bounded by the reconnects below. The deadline only stops the browser
  waiting. A command the Onboarding Worker already accepted still commits, and a
  resend under the same id returns its receipt.
- A session lookup that the auth Worker has not answered within 4 seconds fails
  with `AuthenticationUnavailable`, as a failed lookup does, inside the
  browser's 20 seconds (`authWorkerDeadline` in
  `apps/backend/src/auth/ActorLookup.ts`; `Authentication.test.ts` in
  `apps/backend/test/api`). The lookup is logged as `Actor lookup failed` with
  `error=TimeoutError`.
- A failed account write does not reach the client. Submit has already replied
  `finishing`; the policy dies, Domain redelivers it, and the recheck redelivers
  a delivery the queue's retries have not completed ("Durable onboarding
  workflows" below).
- A watch refused by `Session` or `ownWorkflow` ends with that typed failure and
  does not reconnect. A socket that closes without an `Exit` reconnects with
  backoff (`min(5 s, 100 ms × 2^n)`) and resumes after its last frame; after 8
  failed attempts in a row, about 21 seconds, the watch fails with
  `RpcClientError` (`@alchemy.run/domain/src/Api.ts:1669`, `:1767-1776`). The
  page shows each as its problem with a retry, which opens a new watch
  (`toWatchProblem` in `apps/www-app/src/pages/onboarding/problem.ts`).
- A frame the page cannot decode, such as a state a newer deploy wrote, is a
  defect. The page's watch logs `Domain watch defect` at ERROR with its full
  Cause before it maps the defect to a problem (`watchClientProgress` in
  `apps/www-app/src/pages/onboarding/watchClientProgress.ts`). The page shows it
  as `Unavailable` with a retry, though only a reload helps
  (`watchClientProgress.test.ts`, "logs a frame the page cannot decode, then
  shows the watch as unavailable").

Live reads drive the onboarding screens. The page's watch of the
`ClientProgress` View is the only source of progress, so another device's change
shows up too. beta.86 removed the Api-served aggregate read
(alchemy-run/alchemy#3078,
`website/src/content/docs/blog/2026-11-12-beta-87.md:44` in `repos/alchemy`, the
post that covers beta.86 and beta.87). A command's reply only settles its button
or shows its rejection. Since beta.88 each `watch` frame of a View is
`{ state, cursor, position }`, `position` the stream and seq of the last event
the key applied, or `null` (`@alchemy.run/domain/src/ReadRpcs.ts:31-33`,
`Read.ts:27-28`); the page's watch turns a missing state into `Option.none()`
and ignores the cursor and the position (`watchClientProgress.ts`), so the page
orders no reply against a frame. One watch never goes backwards. The View object
pushes after each of its own commits, and the socket sends a snapshot only when
its version is above its cursor (`@alchemy.run/domain/src/Watch.ts:191-212`),
and a reconnect resumes from that cursor. So no older progress overwrites a
newer one. The View holds the aggregate's state because it folds every event
with the aggregate's own `evolve` (`ClientProgress.view.ts`), and
`packages/onboarding/test/ClientProgress.test.ts` holds the two equal over Story
histories that cover every event tag.

A step is optimistic, as Alchemy's `optimistic-updates.mdx` has it in
`repos/alchemy/website/src/content/docs/domain`. Its click shows the screen the
step leads to at once (`Action.Predicting`), and only `workflow`, which only
`ReceivedProgress` writes, holds progress. The prediction is not progress: the
view picks it over the watched step (`shownScreen` in
`apps/www-app/src/pages/onboarding/screen.ts`). The first frame that records the
step ends it (`isRecorded` in `update.ts`); an earlier frame updates `workflow`
and keeps the prediction. A profile step is recorded only by a frame that
carries the profile it sent, compared as the aggregate compares profiles, so a
frame still carrying an earlier profile keeps it. A reply that arrives before
that frame keeps the prediction too (`Confirming`) rather than flash back to the
old step. A frame can also supersede a prediction without recording it
(`isSuperseded`): the watched progress is past the screen the prediction shows,
with the terms accepted for a profile step, the submit recorded for the terms,
or the workflow completed for a submit. That happens when another device saves a
different profile and moves on, because a reconnecting watch resumes at the
current state (`@alchemy.run/domain/src/Watch.ts:191-212`), so the frame
carrying this tab's profile may never arrive. A superseded prediction stops
deciding the screen. `Confirming` settles, and `Predicting` becomes `Sending`
with `recorded: false`, which keeps the step in flight until its reply. A step
runs only while no step is in flight and the watched progress lists it in `next`
(`canTake` in `model.ts`), which both the update and the button check. So the
screen a prediction shows stays closed until the watch supplies what its step
needs. A rejection drops the prediction and shows why. A lost reply
(`OnboardingUnavailable`) drops it too, because the write is uncertain, and
keeps the intent and its id (`Unconfirmed`). A lost reply after a frame has
recorded the step leaves the step settled, with no notice. A superseded step is
not recorded, so its lost reply keeps the id while the watched `next` still
lists the step, and settles otherwise. Only a frame that records the step, a
frame whose `next` no longer lists it, or a different intent ends `Unconfirmed`;
other frames and a restarted watch keep it. Taking the same step again, with the
same intent, resends under that id, and the aggregate returns the stored receipt
if the first attempt landed. A changed intent, such as an edited profile, gets a
new id. A failed `StartOnboarding` stops the page only while no frame has
arrived. Once the watch has shown progress, a late start failure leaves the page
and its watch running, because the watch is the only source of progress and a
repeated start converges. A start records `OnboardingStarted` only from
`NotStarted`. From `Churned` it records `OnboardingResumed`, as `SaveProfile`,
`AcceptTerms` and `Submit` do (`resuming` in
`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:97-104`), and a
later start records nothing. A lost session is still reported. The gateway
routes `GET` only for an upgrade; what Domain's RPC server answers a plain
`GET`, which Domain hands to it (`@alchemy.run/domain/src/Api.ts:1403-1406`), is
unmeasured, so the gateway answers 426 itself. `Session` runs once, when the
socket opens (`@alchemy.run/domain/src/Api.ts:1145-1159`). A session revoked
after that keeps receiving pushes until the socket reconnects. That is accepted
for progress reads. beta.88 lets a middleware end a live read when its verdict
expires (`Domain.setExpiry`, `@alchemy.run/domain/src/Api.ts:1094-1105`), and
`Session` sets none (`rg setExpiry apps packages` finds nothing). The watch runs
only on the onboarding route. The signed-in shell keeps the onboarding page
alive on its other routes, and the page writes its watch Subscription only while
it holds the onboarding route, which leaves its updates and Commands running
(`apps/www-app/src/pages/onboarding/OnboardingPage.ts:51-53`). Signing out or
losing the session removes the signed-in shell and the page with it, which ends
the Subscription. `apps/www-app/src/App.browser.test.ts` mounts the whole app on
the browser host and observes the watch start and end on the route and on
sign-out ("the progress watch"). A frame that carries `Deleted` becomes
`ReceivedDeletion` (`toMessage` in `watchClientProgress.ts`), because
`toProgress` maps `Deleted` and an expired case to the same `not-started` with
no `next`. The page leaves through the `DeletedAccount` event to the signed-out
home page's "Your account has been deleted." notice, so an open tab never shows
the expired notice, whose "Your account stays" is true only for an expiry. It
reads the raw state the watch already carries, so no new `Progress` value ships
(`apps/infra/test/local/www-app.test.ts`,
`apps/infra/test/browser/account.spec.ts`). A second tab watching when the first
deletes the account shows the same notice: the View pushes `Deleted` to its open
socket before `CaseErasure` deletes the auth user (`account.spec.ts`, "an
onboarding tab watching when the deletion ends the session", measured on local
workerd with a stub auth delete). A tab whose socket was reconnecting at that
moment lands on the login page instead, which the owner accepted on 2026-11-12
(inferred, not measured). Returning to the onboarding route restarts the watch,
and the page's `ChangedRoute` drops the shown progress to `Loading` in the same
update (`apps/www-app/src/pages/onboarding/update.ts`), so a stale screen, such
as an expired notice kept from an earlier visit, never shows before the new
watch's first frame. A stopped page stays stopped, because its watch does not
restart (`apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`,
`apps/www-app/src/App.browser.test.ts`). Interrupting the watch completes its
stop signal and closes the socket (`@alchemy.run/domain/src/Api.ts:1789-1799`;
inferred, not measured).

`packages/api` no longer imports onboarding. `packages/onboarding` imports
`Actor` from `@pourover/auth/Identity`, so `packages/auth` cannot import
onboarding back. That is why `AccountUpdateFailed` exists twice.
`packages/auth/src/AuthRpcs.ts` declares the RPC's errors, and
`apps/backend/src/onboarding/AccountStatus.ts` maps them to onboarding's three.
The auth Worker's `AccountUpdateFailed`, every `RpcClientError` and the 4-second
timeout become `AccountUpdateFailed`. `AccountWriteRefused` and a missing key
become `AccountWriteConfigurationFailed`. `AccountNotOnboardable` becomes
`AccountNotWritable` only when `ACCOUNT_RESOLUTION` is `record`, and
`AccountUpdateFailed` otherwise ("Account write outcomes" below).

`composeOnboarding(accountResolution, timings)` returns the plain composition,
and its inferred type carries every adapter it does not provide: `ActorLookup`,
the `AccountStatus`, `ReminderMail`, `CaseStore` and `AccountCaseAlert` External
Systems, `ReminderOffsets`, the Domain `Platform` and `SecureRandom`. A caller
that leaves one out fails the typecheck with the missing service. beta.84 typed
`Projection.ProgressIdentifier<never>` as `unknown`, so a model without
projections hid its handlers' requirements, and `composeOnboarding` carried
`satisfies` guards and two type probes. beta.85 makes it distributive, so
`never` stays `never` (`@alchemy.run/domain/src/Projection.ts:147-151`), and
`Onboarding.layer` keeps every requirement it does not provide
(`Model.ts:285-292`, `:383-396`). The guards and the probes are gone. With them
removed, dropping `caseStore` from the handlers' provide failed 30 test sites
with a missing `CaseStore` (measured on 2026-11-11, when `composeOnboarding`
still took its adapters as arguments).

## File naming

Name a file after the main thing it defines, in that thing's case, as Alchemy
and Effect do. Anything with a fixed role keeps a fixed lowercase name.

- Domain blocks are `<Noun>.<kind>.ts`, such as `ClientOnboarding.aggregate.ts`
  and `Session.middleware.ts`
  (`website/src/content/docs/domain/project-layout.mdx:8-27` in
  `repos/alchemy`).
- A module defining a service, layer, class, schema or a namespace of related
  values is PascalCase: `ActorLookup.ts`, `Identity.ts`, `GatewayRoutes.ts`.
  Alchemy's server package does the same, with `Session.ts` implementing
  `Session.middleware.ts`. A backend file that implements a domain declaration
  takes the declaration's noun: `onboarding/AccountStatus.ts` implements
  `AccountStatus.external.ts`.
- A module exporting one function or value is camelCase: `ownWorkflow.ts`,
  `composeOnboarding.ts`, `authHyperdriveId.ts`.
- Entry points and configuration keep fixed lowercase names: `worker.ts`,
  `durable.ts`, `binding.ts`, `index.ts`, `alchemy.run.ts`, `github.ts` (a
  stack), a web app's `entry.ts`, and `*.config.ts`.
- Folders are lowercase: apps, packages and backend domain directories such as
  `apps/backend/src/onboarding`. Only subdomain folders inside a Domain package
  are PascalCase, such as `packages/onboarding/src/Client`.
- `apps/www-*` follow Effect UI's layout ("Effect UI web apps" above): a
  component file in PascalCase, such as
  `src/pages/onboarding/OnboardingPage.ts`, with lowercase role files beside it,
  such as `model.ts`, `update.ts` and `view.ts`, and lowercase route folders
  under `src/pages/`. Their other modules follow the rules here, such as
  `src/service/AuthSession.ts` for an Effect Service. `apps/www-backoffice`
  keeps the role files beside its one component, `src/App.ts`, as its own
  `AGENTS.md` says.
- A test lives in its workspace's `test/` directory, never under `src/`, at the
  path of the module it tests: `apps/backend/src/auth/Session.ts` is tested by
  `apps/backend/test/auth/Session.test.ts`. Helpers, fakes and fixtures that
  only tests use live there too, shared ones in `test/support/`, such as
  `apps/backend/test/support/withLogLines.ts`. A test named after a scenario
  rather than a module, such as a deployed suite or a drift check, is
  kebab-case: `auth-runtime-grants.test.ts`, `migration-drift.test.ts`.
  `apps/www-*` are the exception: Effect UI's testing guide keeps a component's
  `<Component>.story.test.ts`, `.scene.test.ts` and `.play.test.ts` beside it
  (`repos/effect/ai-docs/src/90_ui/10_testing/10_story.ts:13-14`), and the apps'
  other tests follow them.
- Lint rule files carry their rule id (`tools/oxlint`), and Drizzle schema files
  their table group (`packages/db/src/schema/auth.ts`). Markdown, SQL and
  migration directories are kebab-case.

`unicorn/filename-case` enforces the case: PascalCase or camelCase everywhere
except test files, `tools/oxlint` and `packages/db/src/schema`. It cannot check
that a name matches the export; keep that in review.
`pourover-test-placement/in-test-folder`
(`tools/oxlint/pourover/test-placement.ts`) enforces the folder: a JavaScript or
TypeScript file named `*.test.*` or `*.spec.*` must sit under its workspace's
`test/`, or under `src/` in an `apps/www-*` app, and one outside every workspace
fails too. The vendored suites under `tools/oxlint/anti-slop/` are the
exception: they stay beside their rules, as upstream lays them out, because that
copy is byte for byte ("Effect design skill and anti-slop rules"), and lint does
not read that folder, so the rule does not cover them. Its options are
`pnpm-workspace.yaml`'s patterns, which
`tools/oxlint/test/pourover/workspace-map.test.ts` holds equal, and
`apps/www-*`, so a new workspace or web app needs no edit. It checks only the
folder. Whether a test sits at the path of the module it tests, or is a
kebab-case scenario, stays a review rule (a default taken on 2026-11-19, which
waits for the owner's word): a name check would fail 25 to 40 tests today and
cannot tell a scenario from a misnamed module test. Its `meta.docs` lists what
else it cannot see.

## Backend entrypoint naming

Organize backend implementations into lowercase domain directories under
`apps/backend/src`. Use `worker.ts` and `durable.ts` for runtime entrypoints:

- `api/worker.ts`, `auth/worker.ts`, `backoffice/worker.ts` and
  `onboarding/worker.ts` for Workers.
- `durable.ts` for a hand-written Durable Object, such as a future
  `auth/durable.ts`. Use a nested purpose directory when a domain owns multiple
  Durable Object implementations, such as `auth/flow/durable.ts`. Alchemy Domain
  declares the Onboarding Worker's Domain class when `onboarding/worker.ts`
  provides `onboardingPlatform` (`onboarding/onboardingPlatform.ts`),
  `DomainCloudflare.layerDurableObjects` in the `eu` jurisdiction with no
  receipt or delivery mark pruned ("Durable onboarding workflows"). Its one
  hand-written object, the erasure ledger, lives in its purpose directory,
  `onboarding/ledger/durable.ts`, beside its class in `ledger/binding.ts`.
- A nested purpose directory also holds a second entry for the same Worker
  class. `auth/worker.ts` is the auth Worker entry for `prod` and `dev`
  (`SendingAuthWorker`, Cloudflare Email). `auth/recording/worker.ts` is the
  entry for the deployed test stack only (`RecordingAuthWorker`, which records
  links to KV). The Onboarding Worker follows the same split:
  `onboarding/worker.ts` exports `SendingOnboardingWorker`, and
  `onboarding/recording/worker.ts` exports `RecordingOnboardingWorker`, which
  records reminder mail to the `ReminderRecords` KV namespace
  (`onboarding/ReminderRecorder.ts`). `apps/infra/.oxlintrc.json` rejects any
  import of either recording entry, or of any `@pourover/backend/test/**`
  export, such as `EmulatedRestore` or `CookieActorLookup`, outside
  `apps/infra/test/**`.
- Keep a Worker's Alchemy class in a module without its runtime, such as
  `auth/binding.ts` for `AuthWorker` and `onboarding/binding.ts` for
  `OnboardingWorker`. Callers import the class to bind the Worker, so the
  gateway bundle never imports Better Auth or the onboarding model. A Website
  follows the same rule outside `apps/backend`: `apps/www-app/binding.ts`
  exports `WwwApp(gateway, compatibility)`, and `composeAuth` passes it the
  gateway and the shared compatibility date.
  `apps/infra/test/build/built-workers.test.ts` bundles every server Worker the
  stack declares, as the deploy bundles it, and fails when Better Auth reaches
  one that `betterAuthWorkers` in `apps/infra/test/build/BundleRules.ts` does
  not list. A new Worker is not listed, so it is refused Better Auth.
- Code one Worker runs for a feature another Worker owns lives in the owner's
  folder, in a subfolder named after the Worker that runs it. The backoffice's
  owner admission and employee accounts run inside the auth Worker, against its
  own Better Auth sessions, so they live in `backoffice/auth/`, and
  `auth/worker.ts` builds their handler set with one call to
  `admittedBackofficeHandlers`. A `no-restricted-imports` override in
  `apps/backend/.oxlintrc.json` keeps the gateway's own modules in `backoffice/`
  from importing that subfolder. The one type both sides share,
  `BackofficeCredentials`, sits beside them in `backoffice/`.

The main API Worker is a thin public gateway: it routes requests to domain
Workers through service bindings and performs minimal work itself. Browsers
reach it through the app origin: the www-app Worker hands `/api/*` unchanged to
the gateway through its own `GATEWAY` binding (`apps/www-app/src/worker.ts`).
The gateway keeps its own stable workers.dev URL on purpose (owner's decision,
2026-12-05): a client outside the browser, such as the planned native app, calls
the API there, so the address an installed app ships with does not depend on the
web app's Worker. No Pourover Worker or Website gets a custom domain. The
gateway and both Websites set
`workersDev: { enabled: true, previewsEnabled: false }`, so no version gets a
preview URL of its own. Domain Workers own database interactions and coordinate
their Durable Objects through namespace bindings. Keep domain Workers internal
through service bindings unless an explicit public endpoint is required. The
auth and onboarding Workers set `workersDev: false` and declare no routes or
domain, so they have no public URL. Keep each Durable Object with its owning
backend implementation. Use PascalCase for exported Durable Object classes, such
as `AuthFlow`. Since beta.88 Domain keeps every object of a model in one Durable
Object class named after the model, `Onboarding.Domain`, and names each object
`<Model>.<Block><Kind>/<key>` inside it, such as
`Onboarding.ClientOnboardingAggregate/<userId>`; a policy's key is its source
stream, so `Onboarding.AccountWritePolicy/ClientOnboarding/<userId>`
(`domainClassName`, `@alchemy.run/domain/src/Cloudflare/DomainClass.ts:25-40`;
`DOMAIN_VERSION`, `Cloudflare/Version.ts:3-12`; measured on local workerd in
`apps/infra/test/local/domain-placement-smoke.test.ts`, where every observed
object's name is its label and key). The class holds the aggregate, the
`ClientProgress` View, the six policies (`AccountWrite`, `Reminders`,
`ReminderDelivery`, `AccountCaseRetention`, `AccountCaseAlerts` and
`CaseErasure`) and `Onboarding.DomainDirectory`, the model's backfill directory,
each as a route of it (`Cloudflare/Router.ts`). The hand-written
`CaseErasureLedger` keeps its own class, so the Onboarding Worker binds two
Durable Object classes (`apps/infra/test/local/backoffice-gateway.test.ts:547`,
`:608`, measured on 2026-12-08). Each Worker that hosts a model in a
jurisdiction also declares that jurisdiction's migration Workflow,
`AlchemyDomainMigrationEu` here, which moves the objects of an older layout's
classes into the model's class during a deploy (`migrationWorkflowClass`,
`Cloudflare/Version.ts:25-40`; `Cloudflare/DomainClass.ts:171-188`). On `prod`
it is protected with the rest of the Onboarding Worker
(`apps/infra/test/node/prod-protection.test.ts:54-60`). A model with a View also
gets the Cloudflare Workflow `Onboarding.DomainBackfill` and a
`Cloudflare.Domain.Backfill` resource, `Onboarding.DomainBackfillRun`
(`@alchemy.run/domain/src/Cloudflare/index.ts:484`, `:561`), so every stack that
hosts the model merges `DomainCloudflare.providers()`
(`apps/infra/src/providers.ts`). Reserve `worker.ts` and `durable.ts` for
runtime entrypoints; ordinary modules follow "File naming" below, such as
`Session.ts`, `AccountStatus.ts`, `ReminderMail.ts` or `composeOnboarding.ts`.
The entrypoint provides layers; the composition beside it, such as
`composeOnboarding` in `onboarding/composeOnboarding.ts`, is what tests exercise
(`apps/backend/test/onboarding/ClientOnboardingApi.test.ts` on
`Domain.InMemory`, and `apps/infra/test/local/redelivery/worker.ts` on local
workerd). Those compositions use stub adapters, so they never run the entry's
own layers. `apps/infra/test/local/onboarding-entry.test.ts` boots the real
recording Onboarding entry, with the bindings the test stacks give it, behind
the real gateway; keep a test like it for every entry that only a deploy would
otherwise start.

## Private Worker and Durable Object calls

Private calls to a Worker or Durable Object that is not an Alchemy Domain model,
such as the auth Worker, use Effect RPC contracts over Cloudflare native RPC. A
Domain model is reached through its `Domain.Api` over HTTP, never by native RPC
into its aggregates: Alchemy has one model call another model's Api
(`website/src/content/docs/domain/model.mdx:385-387` in `repos/alchemy`).
Cloudflare recommends native RPC over `fetch` for internal calls, and Effect RPC
adds Schema validation on both sides, typed errors and span propagation. The
transport pair lives in `apps/backend/src/rpc/`:
`makeCloudflareNativeRpcHandler` in `CloudflareNativeRpcHandler.ts` and
`makeCloudflareNativeRpcClient` in `CloudflareNativeRpcClient.ts`. The actor
lookup is the reference use (`apps/backend/src/auth/worker.ts`,
`apps/backend/src/auth/ActorLookup.ts`). The erasure ledger is the reference
Durable Object callee (`apps/backend/src/onboarding/ledger/`). Two paths are not
this transport. Alchemy Domain makes its own calls to its Durable Objects, with
its own transit retries (`alchemy/src/Workers/ObjectHost.ts:179-183`). The
gateway reaches the Onboarding Worker over HTTP, because `ClientOnboardingApi`
is the public contract and the gateway forwards it unchanged.

- Define each private interface as an `RpcGroup` with Schema payloads, successes
  and `Schema.TaggedError` failures in its domain package, such as `AuthRpcs` in
  `packages/auth/src/AuthRpcs.ts`. One exception: a contract whose caller and
  callee are both in one Worker bundle lives beside them in `apps/backend`,
  because browsers import the domain package. `CaseErasureLedgerRpcs`
  (`apps/backend/src/onboarding/ledger/CaseErasureLedgerRpcs.ts`) is that case:
  the Onboarding Worker calls its own ledger object.
- The callee exposes one native `call` method on its Alchemy class shape
  (`CloudflareNativeRpcHandler`), beside `fetch` only when it also serves HTTP,
  served by `makeCloudflareNativeRpcHandler(group)`. The auth Worker serves
  `call` beside Better Auth's `fetch`. A Durable Object callee is a plain
  `Cloudflare.DurableObject` with that shape, not `RpcDurableObject`, which
  serves Effect RPC over HTTP `fetch`.
- The callee's `call` has no error channel. It returns the encoded RPC messages,
  and declared errors and defects travel inside them. The caller's Alchemy stub
  can still fail with `Cloudflare.Workers.RpcCallError` when the binding is
  missing or the call rejects.
- Calls are unary: one request and one batch of responses.
- Messages are Schema-encoded with `Schema.toCodecJson` and carried by
  structured clone. Never pass class instances. Span propagation stays on.
- Make the binding once per isolate, at layer construction, but build one
  `RpcClient` per request inside its scope, and resolve the stub on every call.
  `makeCloudflareNativeRpcHandler` likewise builds one server per `call` on the
  callee. Reach Workers with `Cloudflare.Workers.bindWorker`, whose stub is
  looked up from the Worker environment on each method call. Reach a
  hand-written Durable Object with `jurisdiction("eu").getByName` inside the
  call, so the per-request client's native call names the instance, as
  `euLedger` does (`ledger/CaseErasureLedger.ts:59-68`). Map `RpcCallError` to
  `RpcClientError` in the native call given to `makeCloudflareNativeRpcClient`,
  and map `RpcClientError` and the contract's errors to the caller's own errors.
  Never capture request context at initialization, and never share an
  `RpcClient` or server across requests (see "Effect endpoint composition").
- A service binding reaches the callee's whole `call`, so it cannot limit which
  operations a caller runs. Alchemy beta.88 cannot serve a named
  `WorkerEntrypoint` from an Effect Worker: its generated entry module exports
  only the default bridge and the Durable Object and Workflow classes
  (`@alchemy.run/cloudflare/src/Workers/Sources/Rolldown.ts:192-250`). Give each
  caller its own `RpcGroup`, so its client cannot name another caller's
  operations, and serve their merge on the callee's one `call`. When an
  operation must not run for every binding holder, have it carry a deploy-time
  key that only its callers hold, and check it in the callee. `MarkOnboarded` is
  the reference: the gateway's `AuthRpcs` has only `GetActor`, the Onboarding
  Worker's `AccountWriteRpcs` has `MarkOnboarded`, `GetContact` and
  `DeleteAuthUser`, and the auth Worker serves `AuthWorkerRpcs` and refuses each
  of the three without `ACCOUNT_WRITE_KEY`.
- Keep HTTP for public and browser surfaces, and between Workers only when
  Request/Response semantics are the point. The gateway forwards `/api/auth/*`
  to Better Auth on the auth Worker's `fetch`, and `/api/onboarding/client`
  (`POST`, and `GET` with `Upgrade: websocket`) to `ClientOnboardingApi` on the
  Onboarding Worker's `fetch`, both through `makeForward`
  (`apps/backend/src/api/Forward.ts`). A live read's `101` and its socket pass
  through the raw `fetch` unchanged.

## Authentication, database, and access control

- Use Better Auth through Alchemy for authentication, backed by PlanetScale
  Postgres through Cloudflare Hyperdrive. The auth service is a private domain
  Worker (`apps/backend/src/auth/worker.ts`) behind the gateway's `Auth` service
  binding. It serves Better Auth on `fetch` and `GetActor` on its native `call`.
- The gateway forwards `/api/auth/*` unchanged
  (`apps/backend/src/api/AuthRoutes.ts`, through `makeForward` in `Forward.ts`).
  It hands the incoming `Request` to the binding's raw `fetch` and returns the
  auth Worker's `Response` as is, so status, `Location` and every `Set-Cookie`
  survive. Do not forward through Alchemy's fetch client. At beta.88 its
  `HttpServerRequest` path forwards the native request, rebuilt only when its
  headers changed (`@alchemy.run/cloudflare/src/Fetcher.ts:143-162`), but it
  wraps the answer in `HttpServerResponse.fromWeb` (`:182`), which strips every
  `Set-Cookie` and re-serialises it through `Cookies.fromSetCookie`
  (`effect/src/http/HttpServerResponse.ts:1558-1572`). Its `HttpClientRequest`
  path also rebuilds the request (`Fetcher.ts:107-110`). Only the raw `fetch`
  returns Better Auth's `Response` byte for byte (inferred from source, not
  measured).
- The gateway rate limits auth writes before it forwards them: every
  `/api/auth/*` request but `GET`, `HEAD` and `OPTIONS`, through two Cloudflare
  Workers Rate Limiting bindings (`apps/backend/src/api/AuthRateLimit.ts`).
  Every counted request spends from its client's budget, `AUTH_RATE_LIMIT`, 10 a
  minute per IPv4 address or IPv6 /64. Every counted IPv6 request, but the three
  forms below keyed by an IPv4 address, also spends from its /48's,
  `AUTH_NETWORK_RATE_LIMIT`, 100 a minute. So a caller who holds a /48, which a
  tunnel broker gives away, gets 100 a minute across its 65,536 /64s, and each
  /64 of an office still has its own 10 while the /48's budget lasts. The /48's
  budget is shared, so a client that holds ten /64s of a /48 it shares with
  others can spend its 100 a minute, and while it keeps going every other client
  in that /48 is refused on sign-in, sign-up and magic-link requests. That is
  the price of not letting a /48 holder walk around the per-/64 budget. A
  refusal by either answers 429. The client's budget is spent first, and a
  request it refuses spends nothing of the /48's. Two bindings, not one call
  with a `delta`: `limit` takes a `delta` (`RateLimitOptions`,
  `@cloudflare/workers-types/index.d.ts:16201-16209` at 5.20261108.1), but local
  workerd's emulator refuses any option but `key`, `limit` and `period`
  (`packages/cloudflare-runtime/src/core/bindings/rate-limit/RateLimitBinding.worker.ts:6`,
  `:36-39` in `repos/alchemy`). `clientKeys` reads the keys from
  `CF-Connecting-IP` with Effect's `NetAddress`, after dropping anything from a
  `%` on. An IPv4-mapped IPv6 address counts as its IPv4 address. A 6to4 address
  (`2002:V4ADDR::/48`, RFC 3056 section 2) and a Teredo address, by its client
  field (RFC 4380 section 4), count by the IPv4 address they carry, under their
  own key prefixes, `6to4:` and `teredo:`, so a relay on the return route that
  writes another client's IPv4 address spends that form's budget, never the
  native client's. None of the three has a /48 key, so one IPv4 address holds at
  most three client budgets. By prefix, 6to4 would give one IPv4 address a /48
  of its own, and Teredo a /64 and a /48 for each server field the caller
  writes, because a relay checks the client field against the packet's source
  but sends to a cone client without asking its server (RFC 4380 sections 5.4.1
  and 5.4.2). A request whose value does not parse as one address, or that has
  none, shares the client key `unknown` and no /48 key, so varying it buys
  nothing, and logs `Auth rate limit key unusable` at WARN with `reason=absent`
  or `reason=unparseable` and no address. Over a limit it answers 429
  `{ "code": "TOO_MANY_REQUESTS" }` with `Retry-After: 60`, the longest period
  the binding allows. A limiter that rejects answers 503 and logs
  `Auth rate limit failed` at ERROR with its cause redacted (`logRedactedCause`)
  and `binding=` naming the binding that failed, never an address. An admitted
  request is forwarded raw as above, and the onboarding path is not limited.
  `authRateLimits` in `apps/infra/src/AuthRateLimit.ts` is the one decision: a
  stage always binds both, at 10 and 100 a minute, and only a test stack's
  `testStackAuthRateLimit` raises both or turns both off. Each binding has its
  own namespace id per stack and stage, so no two share counters. Infra declares
  them with Alchemy's `Cloudflare.RateLimit(...).toWorkerBinding()`. The gateway
  reads them from the Worker environment on each request rather than through
  `Cloudflare.Workers.RateLimitBinding`, because that layer registers the
  binding from the Worker's own init with props fixed there
  (`@alchemy.run/cloudflare/src/Workers/BindingLayer.ts:28-40`), in the backend
  bundle, which the per-stage decision in infra cannot reach.
  `apps/infra/test/node/composeAuth.test.ts` fails when any stage would deploy
  without either limit or at other values, and `auth-rate-limit.test.ts`
  measures both 429s through the www-app and the real gateway on local workerd.
  What it does not stop: counters are per Cloudflare location and eventually
  consistent, so a burst can pass the limit. Requests from a Worker on another
  zone all carry one Cloudflare address in `CF-Connecting-IP`, so they share one
  budget, and a Worker on the gateway's own zone sets that header through
  `x-real-ip`, so it chooses its key (Cloudflare's "Cloudflare HTTP headers"
  page). A limit by network slows one network: a caller with many, such as a /32
  of IPv6 or many IPv4 addresses, gets 100 a minute per /48 and up to 30 per
  IPv4 address, 10 on each of its three client keys. What would slow such a
  caller is a limit on the account being guessed, which is not built and is the
  owner's decision, because it also lets anyone lock a victim out. Pseudo IPv4
  set to "Overwrite Headers" overwrites `Cf-Connecting-IP` with a pseudo IPv4
  address and keeps the real IPv6 address in `CF-Connecting-IPv6` (Cloudflare's
  "Cloudflare HTTP headers" and "Pseudo IPv4" pages). For "Add Header" both
  pages say the pseudo address is a Class E address hashed from the original
  IPv6 address; for "Overwrite Headers" neither says how it is made. If each
  IPv6 address gets its own, each would get its own key again (inferred). Keep
  it off on any zone that routes to the gateway. Today the gateway has only its
  workers.dev host. The www-app shows a 429 as "Sign-in is unavailable right
  now."
- Protected `HttpApi` endpoints use the `Authentication` middleware from
  `packages/api/src/Me.ts`. `AuthenticationLive` resolves the actor per request
  from the `cookie` header through `ActorLookup`
  (`apps/backend/src/auth/ActorLookup.ts`), the one owner of the `GetActor`
  client. No session gives 401; a failed lookup, an unreachable auth Worker or
  one that has not answered within 4 seconds gives 503. That 4 seconds,
  `authWorkerDeadline`, is the one deadline the Onboarding Worker's and the
  gateway's calls to the auth Worker read: `GetActor`, `MarkOnboarded`,
  `DeleteAuthUser` and `DescribeAuthUser`. `ReminderMail` bounds its whole
  attempt, `GetContact` and the send, at 8 seconds, and BackofficeGateway its
  two calls at 10 seconds (`BackofficeCallDeadline` in
  `apps/backend/src/backoffice/BackofficeCallDeadline.ts`, which no deployable
  entry provides; only the local test fixture
  `apps/infra/test/local/backoffice/gateway/worker.ts` shortens it, to 2
  seconds. `apps/backend/test/backoffice/BackofficeAuth.test.ts` builds the
  gateway's calls as every stage does, over an auth Worker that never answers,
  and holds both pending at 9,999 ms and refused at 10 seconds.
  `apps/infra/test/node/backoffice/call-deadline.test.ts` fails when another
  source a stage builds from names it, and
  `apps/infra/test/build/built-workers.test.ts` fails a stage that imports the
  fixture; today it does so by crashing in its setup, not through its rule
  against test modules). The raw `/api/auth/*` forwards of the gateway and
  BackofficeGateway have no deadline of their own. The browser apps' 20-second
  `CALL_DEADLINE` bounds only the calls their services make
  (`apps/www-app/src/service/AuthSession.ts` and
  `apps/www-backoffice/src/service/BackofficeSession.ts`). Nothing in Pourover
  bounds a page load of a forward, such as a sign-in link's
  `/api/auth/magic-link/verify` or a verification link's
  `/api/auth/verify-email` opened from an email. `GET /api/me` returns the
  `Actor`, `{ userId, role, status, sessionStartedAt? }`. `loadActor` sets
  `sessionStartedAt` from the session row's `createdAt`. Better Auth sets it
  when `createSession` creates the row
  (`better-auth/dist/db/internal-adapter.mjs:273-289` at 1.7.10), and nothing
  rewrites it. A refresh writes only `expiresAt` and `updatedAt`
  (`api/routes/session.mjs:199-202`). `/update-session` writes only configured
  session fields, and none is configured
  (`api/routes/update-session.mjs:35-40`). `loadActor` reads the stored row with
  the cookie cache off. A caller's override replaces `createdAt` only with
  `overrideAll` (`internal-adapter.mjs:289`), which only impersonation
  (`plugins/admin/routes.mjs:596-599`) and Better Auth's `test-utils` plugin
  pass, neither with a `createdAt`. An impersonated session carries no
  `sessionStartedAt`, because `loadActor` leaves it out when `impersonatedBy` is
  set, so the deletion check rejects it. It is optional, so every deploy order
  converges: an older reader drops it, and a missing one fails the deletion
  check closed (`Session.postgres.test.ts` pins the refresh, a second sign-in
  and impersonation on Postgres).
- The onboarding Domain Api uses its own `Session` middleware
  (`packages/onboarding/src/Session.middleware.ts`). The Onboarding Worker's
  `SessionLive` (`apps/backend/src/onboarding/Session.ts`) yields the same
  `ActorLookup` over its own `Auth` binding. No session fails with
  `Unauthorized`; a failed lookup fails with `AuthenticationUnavailable`.
- `user.status` (`"created" | "onboarded"`) is server-owned. One literal list,
  `AccountStatus` in `packages/auth/src/Identity.ts`, feeds the Postgres column
  enum and `CHECK`, the Better Auth field (`input: false`) and `Actor.status`.
  Only the auth Worker's `MarkOnboarded` RPC writes it, as a conditional
  transition (`markOnboarded` in `apps/backend/src/auth/Session.ts`). One Better
  Auth adapter `update` sets `onboarded` where the id matches and the status is
  `created` or `onboarded`, so a repeat succeeds and keeps the value. When
  nothing matches, one read classifies the refusal as `AccountNotOnboardable`
  with `reason=missing-user` or `disallowed-status`, logged as
  `Account not onboardable`, and nothing is written. The Postgres `CHECK` allows
  only those two statuses today, so in practice the refusal is a missing user.
  With `ACCOUNT_RESOLUTION=record` the Onboarding Worker maps it to
  `AccountNotWritable`, and the workflow records that the account needs
  resolution and stops writing it. Without that binding, the default today, it
  maps it to `AccountUpdateFailed`, so the policy redelivers it on Domain's
  schedule and then hourly, with no end ("Account write outcomes" under "Durable
  onboarding workflows"). `AccountWriteRefused` maps to
  `AccountWriteConfigurationFailed`, which also redelivers. The gateway's `Auth`
  binding reaches the same native `call`, so the key, not the binding, limits
  the write to the Onboarding Worker. The Onboarding Worker verifies the session
  cookie itself, so the gateway cannot drive another user's workflow, or reach
  `MarkOnboarded` through Submit, without that user's cookie. The gateway still
  carries each user's cookie in transit, so gateway code can act as any user who
  sends it a request. `MarkOnboarded` carries the account write key as a
  `Schema.Redacted` field. The auth Worker reads its own copy from
  `ACCOUNT_WRITE_KEY` through `Config` at init, decoded by the contract's
  `AccountWriteKey` schema, compares the two in constant time
  (`apps/backend/src/auth/AccountWriteKey.ts`) and writes only when they match.
  An empty key fails that schema, so it counts as none on either Worker. A wrong
  key, or no usable key on the auth Worker, is `AccountWriteRefused`, logged as
  `Account write refused` with `reason=mismatch` or `unconfigured` and no key
  material. A request without the key fails to decode and writes nothing. The
  `hooks.before` in `packages/auth/src/AuthOptions.ts` rejects `data.status` on
  `/admin/update-user` and `/admin/create-user` with 400 `FIELD_NOT_ALLOWED`, so
  a superadmin cannot bypass onboarding. A session whose status is missing or
  unknown fails the lookup (503) rather than defaulting.
- The owner creates employee accounts with `CreateEmployeeAccount` on the auth
  Worker's native `call` (`BackofficeRpcs`,
  `apps/backend/src/backoffice/auth/EmployeeAccounts.ts`). Its payload is the
  owner's Access assertion and cookie plus `name` and `email`, and any extra key
  fails decode. It repeats `admitBackofficeOwner` before it looks up or writes
  the target, then calls Better Auth's `auth.api.createUser` with only
  `{ name, email }` and the owner's cookie. The account is an unverified,
  passwordless `client` with status `created`; it grants no backoffice access
  and starts no onboarding. A taken email, a racing creation or a retry after a
  lost reply is `EmployeeAlreadyExists` with the holder's id. Only
  `INVALID_EMAIL` is `EmployeeInputInvalid`; observed outages and SQLSTATE 42501
  are `EmployeeCreationUnavailable`; everything else is the message-free defect
  `EmployeeCreationDefect`. A store failure inside Better Auth's own second
  session read answers `BackofficeUnauthorized`, as a revoked session does.
  Authentication guide section 10 has the full table and tests.
- BackofficeGateway (`apps/backend/src/backoffice`) is a private Worker that
  binds only `Auth`, with `workersDev: false` and no routes or domain. It serves
  `BackofficeApi` (`packages/auth/src/BackofficeApi.ts`):
  `GET /api/backoffice/me` and `POST /api/backoffice/employees`, whose body
  rejects any key but `name` and `email`. It also forwards `/api/auth/*` to
  auth's raw `fetch` for the backoffice login. For every request it checks its
  configuration, the website's `Origin` on mutations and an Access assertion
  signed for the owner, then reads a fresh identity through
  `GetBackofficeIdentity`; creation then calls `CreateEmployeeAccount`, where
  auth admits the owner again. The website's generated URL arrives as
  `PUBLIC_BACKOFFICE_URL`; there is no custom domain. Missing or invalid
  configuration makes every gateway path 503 and leaves client auth unchanged.
  With valid backoffice setup, `composeAuth` declares it beside the protected
  Website and Access application; missing or invalid setup declares none of
  them. Authentication guide sections 11 and 12 cover the routes, conditional
  composition and unmeasured deployment gates.
- The Onboarding Worker reads a user's email address only through `GetContact`
  (`getContact` in `apps/backend/src/auth/Session.ts`), once per reminder it
  sends, and never stores it. The auth Worker checks the account write key
  first, exactly as for `MarkOnboarded`, and logs a refusal with
  `operation=GetContact`. It reads the user with `internalAdapter.findUserById`
  and decodes the address with `EmailAddress` from `@pourover/mail`. It answers
  `{ email }` as a `Schema.Redacted` value, `ContactNotFound` for an unknown
  user, logged as `Contact not found` without the id, and `ContactLookupFailed`
  when Better Auth fails or the stored address does not decode, logged as
  `Contact lookup failed` with its cause redacted. No event, state, receipt or
  log on the Onboarding Worker carries the address. The one exception is the
  deployed test stacks' recording entry, which stores each message, recipient
  included, in `ReminderRecords` KV.
- The auth Worker serves `DeleteAuthUser { userId, accountWriteKey }` on
  `AccountWriteRpcs` (`deleteAuthUser` in `apps/backend/src/auth/Session.ts`).
  Its one caller is the Onboarding Worker's `AccountStatus.deleteAuthUser`
  (`apps/backend/src/onboarding/AccountStatus.ts`), which `CaseErasure` calls
  after it erases a deleted account's onboarding history ("Delete an account on
  request" under "Durable onboarding workflows"). It checks the account write
  key first, exactly as for `MarkOnboarded`, and logs a refusal with
  `operation=DeleteAuthUser`. It then runs one Better Auth adapter `deleteMany`
  on `user` where the id matches and `role` is `client`. The `ON DELETE CASCADE`
  from `session` and `account`
  (`packages/db/migrations/20261022071851_migration/migration.sql:62-64`)
  removes their rows in that one statement, so a failed statement leaves the
  user whole. Better Auth's `internalAdapter.deleteUser` is not used, because it
  issues three separate deletes. A delete that removes the row logs
  `Account deleted` with `operation=DeleteAuthUser` and no id or email. A delete
  that matches nothing reads the user: none answers `AccountDeleted`, as a
  repeat does; a user that remains is not a `client`, so a superadmin is never
  deleted this way, and answers `AccountNotDeletable`, logged as
  `Account not deletable`. A store failure answers `AccountUpdateFailed`, logged
  as `Account deletion failed` with its cause redacted. That answer does not
  prove nothing was deleted. A reply lost after the commit answers
  `AccountUpdateFailed` too, though the rows are gone, and a repeat then answers
  `AccountDeleted`. Before the user delete it removes the address's pending
  magic links, because a link's `verification` row carries no user key and
  Better Auth's verify would create a new account for its email
  (`better-auth/dist/plugins/magic-link/index.mjs:91-99`, `:173-195` at 1.7.10;
  `makeAuthOptions` sets no `disableSignUp`). It reads the user first: none
  answers `AccountDeleted`, a role other than `client` answers
  `AccountNotDeletable` and touches no link. It then finds the `magic-link:`
  rows whose value contains the address, case-insensitively, through the
  adapter's `findMany`, and deletes by identifier only those whose stored
  `email` equals the user's in lowercase, the comparison verify itself makes
  (`better-auth/dist/db/internal-adapter.mjs:583-589`). The search alone
  over-matches: the Drizzle adapter's `relations-v2` entry escapes `\`, `%` and
  `_` before its `ILIKE`
  (`@better-auth/drizzle-adapter/dist/relations-v2/index.mjs:8-11`, `:57`), but
  `contains` still finds every value the address is part of, such as
  `xada@example.com`'s. A failed search or link delete answers
  `AccountUpdateFailed` with `stage=links` and keeps the user, so the redelivery
  can still read its address. The search reads pages of 1000 rows in identifier
  order, skipping the rows it kept, until a page is short, so a flood of rows
  that name the address cannot hide its own link. A link requested between the
  link delete and the user delete, or verified just before, can still create a
  new account. No address is logged. The runtime role holds every privilege on
  `user`, `session`, `account` and `verification` (`AuthGrantPolicy.ts:29`).
  `Session.postgres.test.ts` runs it through Better Auth's Drizzle adapter on
  Postgres, with near names and a `_` wildcard among the kept links, and with
  the user's link behind 1200 rows that name the address.
- The auth Worker serves `DescribeAuthUser { target, accountWriteKey }` on
  `AccountWriteRpcs`, never on the gateway's `AuthRpcs` (`describeAuthUser` in
  `apps/backend/src/auth/Session.ts`). Its one caller is the Onboarding Worker's
  `AuthUserDirectory`
  (`apps/backend/src/onboarding/maintenance/AuthUserDirectory.ts`), which the
  owner's deletion preview reads. `target` is `UserId { userId }` or
  `Email { email }`, the address a `Schema.Redacted` `EmailAddress`. It checks
  the account write key first, exactly as for `MarkOnboarded`, and reads nothing
  on a refusal. It reads `internalAdapter.findUserById`, or
  `internalAdapter.findUserByEmail`, which lowercases the address
  (`better-auth/dist/db/internal-adapter.mjs:583-598` at 1.7.10), and answers
  `{ userId, kind }`: `client` when the role is `client`, `not-client`
  otherwise, the line `DeleteAuthUser` draws. No user is `AuthUserMissing`, and
  a store failure is `AuthUserLookupFailed`, logged as `Auth user lookup failed`
  with its cause redacted. Nothing else is logged, so no line carries the id or
  the address. `AuthUserDirectory` answers `None` for `AuthUserMissing` and
  `AuthUserLookupUnavailable` for every other failure, the 4-second deadline
  included, logged as `Auth user lookup unavailable` with the error's tag
  (`AuthUserDirectory.test.ts`). Proven on the memory adapter
  (`Session.test.ts`) and on Postgres (`Session.postgres.test.ts`).
- The auth Worker sweeps auth rows at minute 17 of every hour
  (`Cloudflare.Workers.cron` in `apps/backend/src/auth/worker.ts`,
  `runAuthRetention` in `AuthRetention.ts`), only under periods the owner sets
  in `RetentionPeriods.layer` (`apps/backend/src/auth/RetentionPeriods.ts`). The
  owner set both on 2026-11-10 (D4 and D2): `expiredRowGrace` is
  `Duration.zero`, so a `session` or `verification` row goes at the first run
  after it expires, and a session's IP address and user agent stay for its life;
  `unverifiedSignUp` is 7 days from `createdAt`. Every stage, the test stacks'
  recording entry included, sweeps under them once it deploys. An employee
  invite's expiry is not decided, and the sweep never selects an invite (below).
  `make` reads the periods at init and passes them to each run: a cron handler
  sees only the services Alchemy provides per event, so a service it yields dies
  (measured). `expiredRowGrace` deletes `session` and `verification` rows
  expired longer than the grace through `adapter.deleteMany`. `unverifiedSignUp`
  selects users with `emailVerified = false`, a `createdAt` older than the
  period and a `credential` account, so an employee account, which has none,
  stays. It pages them by `id`, because Better Auth's `findMany` caps every read
  at 100 rows, and deletes each page with one `adapter.deleteMany` that repeats
  the `emailVerified` and `createdAt` conditions, so a user who verified after
  the read is kept. The `ON DELETE CASCADE` from `session` and `account` removes
  their rows in the same statement. `RetentionPeriods.layerOf` refuses an
  `unverifiedSignUp` no longer than `emailVerificationLinkLifetime` (one hour),
  a negative or infinite `expiredRowGrace` and an infinite `unverifiedSignUp`
  with a `ConfigError`, which fails the deploy (measured on local workerd),
  because Alchemy runs the Worker's init to bind the cron. Each run logs
  `Auth retention swept` with counts only; any failure, a defect included
  (`stage=defect`), logs `Auth retention failed` at ERROR with its stage and a
  redacted cause, and the next run is the retry, because Alchemy's cron ignores
  a failed handler (`packages/cloudflare/src/Workers/CronEventSource.ts:246` in
  `repos/alchemy`). An interruption is not a failure and is not logged. Changing
  a period is the owner's decision, in its own reviewed change (authentication
  guide section 8, "Retention sweep").
- A user changes a password with `POST /api/auth/change-password` or resets one
  with `request-password-reset` and `POST reset-password` (authentication guide
  section 13). The mail links to the www-app's `/reset-password?token=…`, not to
  Better Auth's `GET reset-password/:token`, which stays closed, because a token
  in a path reaches `url.path` in every span unredacted
  (`effect/src/http/internal/tracing.ts:27`): Effect redacts a path only for a
  route that declares `redactedParams`
  (`effect/src/http/HttpMiddleware.ts:361`), and no Pourover route does. The
  page's `Referrer-Policy` is `strict-origin`, so no request it sends names its
  address, and its first Command takes the token out of the tab's address and
  history entry; the browser's history of visited addresses keeps the full link,
  which works until it is used, a change request with the current password or a
  reset through another live link ends it, or 30 minutes pass. The
  `hooks.before` in `packages/auth/src/AuthOptions.ts` forces
  `revokeOtherSessions: true`, so a change ends every other session and starts a
  new one, which counts as a fresh sign-in for `DeleteAccount`;
  `revokeSessionsOnPasswordReset` ends every session on a reset, which starts
  none. The same hook answers a reset request for an account with no
  `credential` account, an employee's or a magic-link sign-up's, as Better Auth
  answers an unknown address, and mails nothing, because Better Auth's reset
  would create a password for it (`better-auth/dist/utils/password.mjs:35-42` at
  1.7.10); whether such accounts may set one is the owner's open decision. A
  reset link lives 30 minutes (`passwordResetLinkLifetime`). A reset through a
  live link and a change that carries the right current password delete the
  user's other pending reset links with one adapter `deleteMany` in that hook,
  before Better Auth writes anything, so a failed delete refuses a change whole
  and leaves the password and sessions as they were; a second request leaves the
  first valid until one is used. The hook checks the current password with
  Better Auth's own account read and `password.verify`, so a session cookie
  without the password ends no link, and it answers 401 when it reads no
  session. Each of Better Auth's grouped writes, a reset's, a change's and a
  sign-up's, is one transaction: Alchemy's `Drizzle` layer gives the adapter
  none, so `authDatabase` (`apps/backend/src/auth/authDatabase.ts`) builds it
  with `transaction: true`, and a failed step undoes its group (measured on
  local Postgres through node-postgres on a one-connection pool; inferred
  through Hyperdrive until the owner's cloud session checks it). The hook's link
  delete commits before the transaction, and a magic-link verify, the email
  verify and `revokeUnprovenAccountAccess` stay outside one (authentication
  guide section 13). The redacting logger drops Better Auth's
  `Reset Password: User not found`, so a request whose mail goes out logs alike
  for every address; a failed send logs a line, without the address, and only a
  held address has one to fail. `apps/backend/test/auth/password.test.ts` and
  `password.postgres.test.ts` run the scenarios through `onlyPublicAuthRoutes`.
- A session check that only builds the actor calls `getSession` with
  `query: { disableCookieCache: true, disableRefresh: true }`
  (`apps/backend/src/auth/Session.ts`). Cookie refresh stays on `/api/auth/*`.
- Better Auth logs only through `makeRedactingAuthLogger`
  (`packages/auth/src/AuthLogger.ts`). It keeps only known Better Auth message
  text visible and redacts every value, including values inside messages.
- `composeAuth` in `apps/infra/src/composeAuth.ts` is the one composition of the
  database, `AuthHyperdrive`, the auth Worker entry, the Onboarding Worker
  entry, the gateway and the `WwwApp` Website, for every stage and both deployed
  test stacks. Stages pass `SendingAuthWorker` and `SendingOnboardingWorker`;
  test stacks call `composeTestStack` (`apps/infra/test/composeTestStack.ts`),
  which passes the recording entries and binds `REMINDER_OFFSETS`. It binds the
  auth Worker's `PUBLIC_API_URL` from the gateway's `url`, and `PUBLIC_APP_URL`
  from the app's `url` to the auth Worker and to the Onboarding Worker, whose
  reminder links point at the app. Better Auth's `baseURL` is `authBaseUrl`
  (`apps/backend/src/auth/authBaseUrl.ts`): `allowedHosts` holds the app and
  gateway hosts, plus the optional backoffice website host when its URL is
  supplied. With valid backoffice setup, `composeAuth` binds the Website's
  generated URL; otherwise it leaves that optional host out (authentication
  guide section 12). Links, callbacks and trusted origins follow the host a
  request came through, and `fallback` is the app origin, for direct calls whose
  headers carry no host, such as the actor lookup's `getSession`. The Onboarding
  Worker's `MailerCloudflare` declares its own `Mail` send binding, whose only
  allowed sender is `MAIL_FROM`, as the auth Worker's does. On both Workers a
  send the binding has not answered within 5 seconds fails as `MailUnavailable`
  and is logged as `Mail send timed out` (`mailSendDeadline` in
  `apps/backend/src/mail/MailerCloudflare.ts`), so a slow mail provider adds at
  most that long to a magic-link request. It mints `AccountWriteKey` with
  Alchemy's `Random` and binds it as the `ACCOUNT_WRITE_KEY` secret to the auth
  and Onboarding Workers, never to the gateway. `composeAuth` builds the
  Onboarding Worker with `Layer.provideMerge(authWorker(...))`, because
  `bindWorker(AuthWorker)` needs the auth Worker's layer at runtime and its type
  does not say so. A Worker that binds another Worker must be built in that
  Worker's provide scope. `apps/infra/test/stack/secret-bindings.test.ts` holds
  the table of the secrets each Worker or Website may hold, one row of lines per
  Worker; a Worker without a row may hold none. A line names a binding and where
  its value comes from: a resource attribute, `Config.<KEY>`, "from Config or a
  literal", or a native binding's type and the attributes it names. The table
  has no field for an exception, so a new holder is a reviewed edit to its row.
  - **What it compiles.** Inside `pnpm check` it compiles in memory `prod` and
    `dev`, each with its `stageSettings` row, and `prod` with every optional
    Worker and switch on, which passes `record` and a maintenance credential and
    sets `BACKOFFICE_OWNER_EMAIL`, `BACKOFFICE_ACCESS_ISSUER` and
    `MAIL_ZONE_ID`. It follows every Config key the compile leaves unset, but
    those in `unfollowedConfigKeys`, with a secret marker: a read outside any
    Worker gets the marker as its value, and a Worker's startup read binds the
    marker to that Worker as a secret and still sees its key unset. Each key
    answered outside a Worker gets one more compile with that key alone unset,
    dropped when the stack refuses to compile without it and its `ConfigError`
    names the key as the test recorded it. Its other cases compile planted
    stacks, to show what it reports for each plant.
  - **What it reads.** Every resource attribute is a secret marker, but those
    `plainAttributes` lists. In each `Cloudflare.Worker` it classifies every
    native binding and every `env` value whose name no native binding has, and
    searches every other prop but `main` and `exports` for a secret marker. It
    reads nothing else: not the bound `cache`, `observability`, `crons`,
    `hyperdrives` or `devRemote`, not another resource beyond its type, not a
    Worker's source or built assets, and not the deployed test stacks
    (`composeTestStack`).
  - **What it guarantees.** In every compile of those three cases, the test
    fails, naming the Worker, the line and what to change, when a Worker holds
    beyond its row: in `env` or a native binding, a secret, a secret in plain
    text or a resource bound whole; in `env`, a value that resolves to nothing;
    a native binding of a type neither `secretTypes` nor `credentialFreeTypes`
    lists; or, in another prop, a secret marker. So the account write key bound
    on the gateway fails both stage cases naming `Api`. The test also fails on a
    resource of another type that `inertTypes` does not list, a prop or bound
    key it does not list, a container, a value that fails to decode, a read
    outside any Worker that cannot decode its marker and does not catch the
    error, and, in the every-optional case, a line of a row that its Worker does
    not hold.
  - **What it does not see.** It sees only the branches those compiles take, and
    a secret only where it reads and only while the secret carries its marker.
    Each instance below either was planted in a review and passed the test, or
    is read from the code:
    - a value derived from a secret by more than unwrapping it, such as base64
      (planted);
    - a branch taken only when two followed keys are both unset (planted);
    - a read or binding a Worker's startup makes only when a followed key is set
      (planted);
    - a branch on a followed key's value, which is only ever the marker or unset
      (planted);
    - a followed key read as an optional typed setting whose `ConfigError` the
      stack catches, so a credential bound only when the setting is on passes
      (planted). `readBackofficeSetup` catches that error the same way
      (`apps/infra/src/Backoffice.ts:22-32`), but its own keys are unfollowed
      and the every-optional case sets them, so its on branch is compiled;
    - a branch on a key in `unfollowedConfigKeys` that the every-optional case
      does not set (planted);
    - a resource bound whole into a prop other than `env` (planted);
    - a `Redacted` that no resource attribute supplies, which JSON prints as
      `<redacted>`, inside a native binding of a type `credentialFreeTypes`
      lists (planted), inside another prop or nested in an `env` value (read
      from the code).
- Client web and native apps are publicly accessible; protected operations still
  require authentication and authorization. The internal backoffice is initially
  restricted to the project owner's `superadmin` account. Partner membership
  does not grant internal backoffice access.
- Protect the backoffice with Cloudflare Access, provisioned through Alchemy.
  Start with an explicit allowlist containing the owner's email and add
  authorized employees as needed. Protect its API surface as well as its UI;
  backoffice routes live only on the private BackofficeGateway. Validate Access
  JWTs at the Worker boundary, including signature, issuer, and audience.
- Turnstile is optional bot protection for public signup/login forms; it does
  not provide employee access control. Verify Turnstile tokens server-side.
- Persist application roles, partner memberships, and permissions in Postgres.
  Application roles are `client` and `superadmin`; partner membership roles are
  `partner-admin` and `partner-employee`, scoped to a partner account. A user
  may belong to multiple partners with different roles. Define these models
  under `packages/auth/src/roles/{ClientRole,PartnerRole,SuperRole}.ts`. Enforce
  permissions in backend services, not only in client navigation. Public
  registration assigns `client` server-side and must never grant partner
  membership or superadmin privileges. Partner admission is controlled by an
  authorized administrator. Partner checks validate the membership's user,
  partner, and role using trusted storage; superadmin has no implicit bypass of
  partner membership checks.
- Application roles are separate from Postgres connection roles. Provision
  service-specific, least-privilege credentials with Alchemy's
  `Planetscale.PostgresRole` and separate Hyperdrive connections where
  credentials differ. Apply schema/table grants as required; separate
  credentials alone do not restrict table access. Keep elevated migration
  credentials out of runtime Workers. An application `superadmin` does not
  require a Postgres superuser.
- Disable Hyperdrive caching for Better Auth so session and verification reads
  remain fresh. Run migrations through a direct origin connection with suitable
  schema permissions.
- The `AuthRuntimeRestricted` role has no server-side `statement_timeout` yet.
  The Onboarding adapter's 4-second deadline only stops the Onboarding Worker
  waiting (`apps/backend/src/onboarding/AccountStatus.ts:125`); the auth
  Worker's query has no cancellation
  (`apps/backend/src/auth/Session.ts:184-195`), so it may keep running in
  Postgres after that deadline. The same holds for `GetActor`, whose 4-second
  deadline (`apps/backend/src/auth/ActorLookup.ts:57`) stops only the gateway or
  the Onboarding Worker waiting, while its `getSession` query keeps running. The
  candidate mechanism is a role default (`ALTER ROLE … SET statement_timeout`),
  which applies at login. Whether it survives Hyperdrive's pooling, which resets
  session `SET`s between uses, is inferred from Cloudflare's connection-pooling
  page and unverified for this application. It is blocked at the pinned Alchemy.
  `Planetscale.PostgresRole` has no settings prop (`PostgresRoleProps` and
  `createRole` in
  `repos/alchemy/packages/planetscale/src/Postgres/PostgresRole.ts:57-99`,
  `:321-329`). Branch migrations cannot name the role, whose name PlanetScale
  assigns per stage (`:107`), and changing `inheritedRoles` replaces it
  (`:225-228`). Hyperdrive does not document connection startup parameters. The
  candidate fix is a role-settings option upstream, or a small Alchemy resource
  keyed to the role's `id` that runs `ALTER ROLE … SET statement_timeout`, with
  a value below that 4-second deadline.
- Durable Object SQLite migrations live in
  `packages/db/durable-migrations/<name>/`. Generate them with a `packages/db`
  script of their own and commit them. The Durable Object reads them with
  `Cloudflare.SqlMigrations` and a literal path relative to `apps/infra`. Never
  generate them with `Drizzle.Schema` in the stack, and never put them under
  `packages/db/migrations/`. `docs/guides/database.md` section 6 gives the
  reasons, their Alchemy sources and a worked example. No Durable Object uses
  them today: Domain's objects keep their state through the storage API.
- `pnpm check` runs the drift test and the rebuild guard on every Durable Object
  schema listed in `durableObjectMigrations`
  (`packages/db/test/DurableMigrations.ts`). Add each new schema to that list.
  Prefer Durable Object schemas without foreign keys. In Durable Object SQLite a
  rebuilt parent table deletes its cascading children or fails the migration,
  and a Durable Object whose migration fails dies on activation (measured on
  local workerd, database guide section 6).
- `docs/guides/personal-data.md` lists every personal-data field: its store,
  retention, region, processor and erase path. It is the engineering input to
  the owner's privacy notice and Art. 30 record. A change that stores, sends,
  logs or erases personal data updates its row in the same change.

Use `repos/alchemy/` as the read-only implementation reference alongside these
official guides:

- [Cloudflare Access](https://alchemy.run/cloudflare/security/access/)
- [Turnstile](https://alchemy.run/cloudflare/security/turnstile/)
- [PlanetScale credentials](https://alchemy.run/planetscale/data/credentials/)
- [Better Auth with Hyperdrive](https://alchemy.run/better-auth/databases/cloudflare-hyperdrive/)
- [Better Auth roles and permissions](https://better-auth.com/docs/plugins/admin)

## Durable onboarding workflows

Onboarding is a resumable, persistent workflow owned by a Durable Object. It
continues tracking progress and scheduled events while the user is away, rather
than existing only as a sequence of client screens.

- Backoffice and client onboarding run separately while sharing a similar path
  and reusable domain transitions. Employee onboarding follows authorized
  admission; client onboarding follows public registration.
- Give each audience its own aggregate keyed by `UserId`: `ClientOnboarding`
  now, and a backoffice aggregate later. Domain names each instance's object
  after its aggregate and key, `getByName("<Model>.<Name>Aggregate/<id>")` in
  the model's one class (`@alchemy.run/domain/src/DurableObjects.ts:4422`,
  `Cloudflare/DomainClass.ts:67`), so the audience is the aggregate. Progress,
  reminders, completion, and churn state must remain independent even for the
  same person. Web and native client apps resume the same client workflow.
- For incomplete sessions, remind after 12 hours, one week and one month, then
  churn one day after the last reminder. Keep timing anchors and the churn
  transition explicit in the domain. Drive them with Domain scheduled commands,
  not hand-written alarms: a policy calls the aggregate client's `schedule`
  (`@alchemy.run/domain/src/Aggregate.ts:450-462`), and the host keeps one
  durable callback job per name on the aggregate's object (`timers` and
  `schedule`, `@alchemy.run/domain/src/DurableObjects.ts:2429-2440`,
  `:2603-2637`). Since beta.88 the command names its instance in its input, so
  `schedule(command, { at, commandId })` takes no target. Since beta.86 the
  `commandId` option is only the job's name; each arming commits under its own
  command id, derived like a send's (alchemy-run/alchemy#2806;
  `Model.ts:1450-1470`). Only a command that never rejects can be scheduled
  (`Aggregate.ts:541-545`). Schedule at an absolute time (`at`) computed from
  the triggering event's commit time, so a redelivered policy does not move the
  deadline.
- Let the aggregate decide the race, rather than cancel. beta.85 added
  `unschedule(target, commandId)`
  (`@alchemy.run/domain/src/Aggregate.ts:463-473`; host
  `@alchemy.run/domain/src/DurableObjects.ts:2638-2660`), and no Pourover code
  calls it. A timer that fires after its moment has passed records nothing, so
  completing, submitting or any new activity stops the earlier reminders
  (`repos/alchemy/website/src/content/docs/domain/deadlines.mdx`, "Let the
  aggregate decide the race"). Since beta.86, scheduling again under the same
  name replaces the earlier job, pending or already run, and `schedule` has no
  error channel (`Aggregate.ts:450-462`). The same arming again, a policy that
  runs again for the same delivery, changes nothing: the host keeps the latest
  arming's command id in `armed:<name>` and returns early when it matches
  (`DurableObjects.ts:2610-2612`; `deadlines.mdx:67-69`). A policy run's ids are
  `<source>:<seq>:<policy>:<n>` (`Kernel.ts:2460-2464`), so a redelivery repeats
  them only while it calls `schedule` and `send` in the same order on every run.
  Each policy keeps that order, with sequential `Effect.all` and
  `Effect.forEach` and no send that only a redelivery takes before its
  schedules. So each name has one trigger, and a fired name fires again only
  when a different trigger arms it: `AccountCaseRetention` arms a case's timers
  only from the event that opened the case
  (`AccountCaseRetention.policy.ts:35`), because a later failure on the same
  case would otherwise fire its review again
  (`packages/onboarding/test/AccountCaseRetention.story.test.ts`, "reviews a
  case once when a retry fails again after its review", measured failing without
  the filter). `packages/onboarding/test/AccountCaseRetention.test.ts`,
  `AccountWrite.test.ts` and `Reminders.test.ts` redeliver a policy's trigger
  after its timer fired and observe one fire. A reminder already handed to a
  mail provider cannot be taken back. Policies run at least once. Domain's
  policy inbox drops a delivery it has already accepted (`seen:<source>:<seq>`,
  `@alchemy.run/domain/src/DurableObjects.ts:3353-3376`), but a delivery that
  sent its mail and then failed or lost its isolate before the inbox deleted its
  row runs again. Cloudflare's `send_email` binding takes no idempotency key, so
  that rare duplicate was accepted on 2026-10-28. Each send carries a delivery
  key, `<stream>:<seq>` of its `ReminderDue` (`deliveryKeyOf` in
  `packages/onboarding/src/Client/ReminderMail.external.ts`), which the adapter
  logs with the provider's `messageId`. A provider with idempotency keys would
  take that key.
- Define states, transitions, validation, reminder policies, and service
  contracts in `packages/onboarding`. Implement External Systems, middleware,
  delivery integrations, and dependency wiring in `apps/backend`. Domain owns
  the Durable Object storage and alarms.

The client workflow, its reminders, their mail, churn and the retention of an
unresolved account case are built on Alchemy Domain
(`docs/guides/onboarding.md`, `docs/guides/account-case-retention.md`).
Backoffice onboarding is not. The alarms running are Domain's own delivery
callbacks and its scheduled commands: the account write's `RecheckAccountWrite`,
`RemindClient` and `ChurnClient`, a case's `ReviewAccountCase` and
`ExpireAccountCase`, and a churned workflow's `ExpireWorkflow`. The one
hand-written alarm is the erasure ledger's, which deletes expired rows. These
decisions shape the next changes:

- The aggregate's `decide` and `evolve` are the state model. `decide` makes no
  I/O. It reads its state, the command, `DecideContext` (`id`, the instance
  `keyOf` routed the command to, `now` from the Durable Object's clock, and
  since beta.85 `commandId`, `stream` and `version`,
  `@alchemy.run/domain/src/Aggregate.ts:40-51`) and what middleware provides
  (`CurrentActor`). No branch reads `command.userId`; every one decides from
  `id`, which is that field, so a field and a key that disagree cannot exist
  (`ClientOnboarding.aggregate.ts:280`). Domain runs it inside the object's
  exclusive section, `blockConcurrencyWhile` on Cloudflare (`exclusive` in
  `@alchemy.run/cloudflare/src/Workers/ObjectHost.ts:79-83`, around `commit` in
  `send`, `@alchemy.run/domain/src/DurableObjects.ts:2420-2424`), so an outbound
  call there would hold the object's input gate.
- Persist intent through the outbox. A command that needs an external effect
  records an event, and a Policy reacts to it after the commit through an
  External System. Submit records `OnboardingSubmitted` and replies `finishing`.
  The event, its outbox rows and the drain's alarm job commit in one storage
  transaction (`persist` and the queue's `stage`,
  `@alchemy.run/domain/src/DurableObjects.ts:1741-1760`, `:727-736`).
  `AccountWrite` schedules its recheck, calls `markOnboarded`, then sends
  `CompleteOnboarding`. Its handler dies on failure (`Effect.orDie`), which is
  how a policy asks for redelivery. It also dies when it has run for 50 seconds,
  as `CaseErasure`'s does, after logging `Account write delivery timed out` or
  `Case erasure delivery timed out` at ERROR with the user id beside Domain's
  `domain.seq` and `domain.event` (`DeliveryDeadline` in
  `packages/onboarding/src/Client/DeliveryDeadline.ts`), under the 60-second
  lease its inbox drain holds (`LEASE_MS`, `DurableObjects.ts:531`), because
  each object call it makes retries in transit for about a minute
  (`TRANSIT_RETRY`, `alchemy/src/Workers/ObjectHost.ts:179-183`). A drain hands
  on to a new run after 5 seconds, but checks that only between rows (`PASS_MS`,
  `DurableObjects.ts:620-626`, `:701-702`), so one row can still hold the lease
  for its whole run, and the 50 seconds keep it inside the lease (traced). Rows
  that together run past the lease are left to the drain's ownership checks
  ("Check ownership" below). Delivery is at least once, so every External System
  call must converge, as `MarkOnboarded` does by setting the same value again.
  Each retry sends the account write key again, so a write refused while a new
  key deploys completes on a later try.
- Know the redelivery schedule. Since beta.88 a queue drains only from its own
  alarm callback, never in the background of the call that staged it: there is
  no kick and no 10-second backstop (`DurableObjects.ts:628-649`). Staging
  schedules the drain `after: 0`, with the staged rows as progress
  (`DurableObjects.ts:735`), so a drain staged inside another alarm pass starts
  with no attempts
  (`repos/alchemy/packages/alchemy/src/Workers/Workerd/AlarmCallback.ts:335-358`).
  Each hop is an alarm of its own: on the in-process host an alarm runs at least
  1 ms after it is set (`DurableObjectAlarmStorage.ts:119` in the same folder),
  so an outbox drains 1 ms and a policy inbox 2 ms after the commit (measured,
  `apps/backend/test/support/InProcessCloudflare.test.ts`). On local workerd a
  failed account write's first claim came 115 ms after the commit
  (`apps/infra/test/local/redelivery.test.ts`, fast case, measured on
  2026-12-08). A claim stores a recovery wake 2 seconds ahead before it runs; a
  callback that fails is run again 2 seconds after it ends, doubling for 12
  attempts, then hourly, and is never dropped (`defaultRetryPolicy`,
  `AlarmCallback.ts:41-51`). A drain that finds the lease held reschedules
  itself at the lease's expiry (`DurableObjects.ts:687-693`), and the scheduler
  takes the later of the requested time and the pass's retry time
  (`AlarmCallback.ts:373`). The in-process host measures each step on its
  virtual clock: a failed write is retried at 2,002 ms and 6,002 ms after the
  Submit ("fast: the drain's callback retries a failed write 2 s, then 4 s,
  after each failure, and one Submit completes"), and a reminder whose commit
  lands in its own alarm pass while another drain holds the outbox lease starts
  its drain with no attempts, finds the lease busy and mails at the lease's
  expiry ("a reminder's commit in its alarm pass, …", measured on 2026-12-08).
  The policy inbox has its own callback and lease; do not treat its timing as
  the aggregate outbox's timing. These are retry schedules, not delivery
  deadlines. On beta.85 to beta.87 a commit also started a kick at once and
  staged a 10-second backstop, and a failed callback backed off from 30 seconds
  for 8 attempts; that history is why the deadlines below were first set.
- Keep busy queues scheduled. Upstream beta.88 does it: a drain that finds the
  lease held schedules itself at the lease's expiry, and a scheduling failure
  fails the callback, which is then retried
  (`packages/domain/src/DurableObjects.ts:589-595` in `repos/alchemy`). That was
  the beta.84 to beta.87 patch's first purpose, so it is gone from the patch.
  Upstream still acknowledges each row and deletes the lease without asking
  whose lease it is (`:606`, `:609`), which the next bullet covers.
- Check ownership before starting each row, acknowledging it or releasing the
  lease. The patch checks that the drain still holds the lease before it starts
  a row, before it deletes one and before it releases the lease, and stops once
  another drain has taken it (`isHeldBy`, `acknowledge` and `release`,
  `@alchemy.run/domain/src/DurableObjects.ts:655-672`; the loop at `:696-706`).
  A drain that lost its lease schedules nothing and leaves the rows to the drain
  that took it; one whose lease was deleted rather than taken schedules a new
  run at once (`:707-716`). It cannot cancel an already-started external call,
  so account writes and mail must still tolerate repeats. Stored numeric leases
  remain readable and writable. Structured leases are readable, but
  `WRITE_OWNER_LEASES` stays false until the rollout condition in the
  patched-dependency section is met.
- Keep the account-write recheck as a second recovery path. `AccountWrite` first
  reads the current state ("Account write outcomes" below), then schedules
  `RecheckAccountWrite` at the event's commit time plus 2 minutes, before
  calling auth. Its name, `recheck:<seq>`, has one trigger, so a redelivery,
  before or after the recheck fired, repeats the same arming, which changes
  nothing, and the account write still runs: a redelivery after the recheck
  fired makes one more write attempt and no second recheck
  (`packages/onboarding/test/AccountWrite.test.ts`, measured). The command
  records `AccountWriteRechecked`, under the pending attempt, only while
  `Finishing` holds a `Pending` attempt, and nothing after completion, a
  resolution or an abandonment. The queue's own retries recover a slow failed
  write before that recheck. The slow case of
  `apps/backend/test/support/InProcessCloudflare.test.ts` shows it on the
  in-process host's virtual clock: a first write that outlives its claim's
  2-second recovery wake runs once, and when it fails after 12 seconds it is
  written again 2 seconds later, with no second Submit (measured on 2026-12-08).
  Submit while `Finishing` with a pending attempt stays the manual rescue: it
  records `SubmissionRepeated`, which stages new work.
- Scope reliability claims to their evidence. The in-process host
  (`apps/backend/test/support/InProcessCloudflare.test.ts`) runs the patched
  queue over Alchemy's alarm scheduler on a virtual clock in Vitest, not on
  workerd, and covers on beta.88: two overlapping 12-second failures that each
  release their lease and are completed by the retries 2 and 4 seconds after
  them ("overlap: …"); a write that outlives its 60-second lease, which no
  second drain starts while it runs and which acknowledges its own row or
  releases its own lease ("takeover: …"); a drain whose lease was taken, which
  acknowledges no further row ("stale owner: …"); foreign, structured and
  corrupt stored leases, a refused reschedule and a failed lease release
  ("stored leases and storage faults: …"); and a retried drain whose row and
  lease release both fail, which logs both in one Cause ("cleanup Cause: …"; all
  measured on 2026-12-08, each red under a planted fault in the installed
  `lib`). That the host, like workerd, runs one alarm of an object at a time,
  which the takeover case rests on, is inferred for workerd. On local workerd,
  `redelivery.test.ts`'s fast case is the smoke of the whole path: a failed
  account write redelivered by the real alarm, with the callback backoff, until
  the workflow completes, and `queue-faults.test.ts`'s lost-answer case
  completes a delivery whose answer a process replacement lost from the retained
  inbox row and alarm, by the callback's retry at least 2 seconds later and
  before the 2-minute recheck (both measured on 2026-12-08). Its view-outbox
  case holds a View's delivery until workerd resets the policy, and the row is
  taken again at least 25 seconds after the fault, with no other command
  (measured on 2026-12-08); the in-process `ack-failed` cases own queue
  redelivery on its own, and this case shows only that a hung View delivery
  arrives by either path (Alchemy's transit retry or Domain's queue retry). Its
  ended-pass case retired with the kick beta.88 removed; the in-process case "a
  reminder's commit in its alarm pass, …" holds its promise that a busy queue
  keeps its rows and wake. One limit is open: a delivery whose handler hangs
  outside `blockConcurrencyWhile` holds its object's alarm until the runtime
  ends the handler, so nothing on that object runs meanwhile, its 2-second
  recovery wake included (measured on local workerd, 157 seconds with no claim).
  On Cloudflare, Durable Object alarm handlers have a 15-minute maximum
  wall-time limit; when a hung handler hits it, the runtime terminates the
  invocation and automatically retries the alarm (up to 6 retries with
  exponential backoff from 2 seconds; Cloudflare Workers changelog 2024-02-23
  and Durable Objects alarms docs, read through web search on 2026-12-08, not
  measured on Cloudflare). `AccountWrite` and `CaseErasure` (50 seconds) and
  `ReminderDelivery` (9 seconds) bound their own deliveries, and the other
  policies call only Domain's objects, whose calls workerd's 30-second reset
  bounds (inferred). A per-row deadline in the patched queue, below the
  60-second lease, would close it generally; it is proposed, not built.
  `domain-erasure.test.ts` shows on local workerd that a drain whose lease
  another drain took neither acknowledges its row nor releases that lease, and
  that a drain whose lease was deleted runs its row again. On beta.84 to beta.86
  full `test:local` runs on one host failed some queue cases in ways their files
  run alone did not (measured on 2026-11-11 and 2026-11-17), and the full suite
  passed on beta.86 in the `local-tests` workflow at `6cf4f3d562` on 2026-11-13
  (run 43399684642) and at `cab8c2d80d` on 2026-11-15 (run 43735808827). These
  are local-host results, not production Cloudflare deployment proof or an
  exactly-once guarantee. Existing rows already stuck without a callback are not
  awakened by installing the patch; their recovery needs a separate operation.
- Account write outcomes. `Finishing.accountWrite` is
  `Pending { attempt } | ResolutionRequired { attempt, reason, at } | Abandoned { attempt, reason, at }`
  (`packages/onboarding/src/Client/AccountWriteOutcome.ts`). A temporary fault
  (`AccountUpdateFailed`) and a configuration fault
  (`AccountWriteConfigurationFailed`, logged at ERROR) die for redelivery. A
  confirmed `AccountNotWritable` makes `AccountWrite` send
  `RequireAccountResolution` and return only after it commits, so the delivery
  is acknowledged after the outcome is saved. A send that fails before its
  commit, or whose answer is lost after it, dies and is redelivered: the first
  saves on redelivery, and the second finds the saved resolution and writes no
  more through the queue's retry and a rolled-back restart, proven on the
  in-process host's virtual clock across a `HostProcess` restart, not on workerd
  (`apps/backend/test/onboarding/account-resolution-faults.test.ts`; measured on
  local workerd until 2026-11-30, in a file of `apps/infra/test/local` that this
  replaced). `ResolutionRequired` and `Abandoned` stop rechecks, Submit and
  completion: each records nothing unless its attempt is still `Pending`. The
  recheck still fires at 120 seconds for a `ResolutionRequired` attempt and
  starts no write, proven on the in-process host's virtual clock, not on workerd
  (`apps/backend/test/support/InProcessCloudflare.test.ts`, "record: the
  2-minute recheck fires at 120 s for an attempt that required resolution, and
  no write follows it"). A model rebuilt under `retry` on that storage writes
  the account no more when that recheck fires through it, proven on
  `Domain.InMemory`, not across a workerd restart
  (`apps/backend/test/onboarding/ClientOnboardingApi.test.ts`, "rebuilt under
  retry on the storage where record required resolution"). `Domain.InMemory`
  fires a job through the build that armed it (`timer` in
  `@alchemy.run/domain/src/InMemory.ts`), so the case arms the same name at the
  same time from the rebuilt model, which replaces the timer, as Cloudflare
  fires a stored job into the code deployed now. A plant in which the recheck
  records for any `Finishing` attempt and `AccountWrite` writes again unless the
  setting is `record` turns it red; changing `AccountWrite` alone does not,
  because the recheck records nothing for a resolved attempt. `AccountWrite`
  first reads the current state with the aggregate client's `get`, because a
  delivery from an aggregate carries no state (`state: undefined`,
  `@alchemy.run/domain/src/Kernel.ts:1273`) and a queue drain runs the rows it
  listed after any later commit (`drain` in the patched
  `@alchemy.run/domain/src/DurableObjects.ts:696-706`). A delivery whose attempt
  is no longer pending, or that runs at or past its case's expiry, schedules and
  writes nothing (`AccountWrite.policy.ts:50-55`). That read cannot stop a call
  already running, nor a decision committed after it; the aggregate's attempt
  guards still refuse a stale result. `RetryAccountResolution` starts the next
  attempt and `AbandonAccountResolution` keeps the decision; neither is on any
  Api. The owner's manual recovery is `ResolveAccountResolution` on the opt-in
  `ClientMaintenanceApi`, sent with `pnpm client-maintenance`
  (`docs/guides/client-maintenance.md`). It is off by default and proven on
  local workerd only.
- Account write outcomes ship reader first. `ACCOUNT_RESOLUTION`, a plain-text
  binding on the Onboarding Worker, is the only switch. The Worker parses it
  once at init (`readAccountResolution` in
  `apps/backend/src/onboarding/AccountStatus.ts`) and passes the value to both
  the adapter (`accountStatusLive`) and the `AccountWrite` policy
  (`composeOnboarding(accountResolution, timings)`). The writer authority sits
  in the aggregate. `RequireAccountResolution`, `RetryAccountResolution` and
  `AbandonAccountResolution` declare `AccountResolutionGate`, so every sender
  must provide an `AccountResolutionAuthority` request context, and their
  `decide` rejects with `AccountResolutionDisabled` unless it is `record`, a
  missing one included. Since beta.85 a typed sender cannot leave the authority
  out, because `send` requires the context the command's middleware provides
  (`@alchemy.run/domain/src/Aggregate.ts:432-448`), so only a request context
  restored without it reaches that branch;
  `packages/onboarding/test/missing-authority.test.ts` drives it through the
  host's aggregate kit with such a context. The policy provides the Worker's
  value on its send, so a refused resolution fails the delivery and it is
  redelivered, never acknowledged. A command that can reject cannot be scheduled
  (`@alchemy.run/domain/src/Aggregate.ts:541-545`), so each of the three is a
  direct send carrying its sender's authority at that moment; no stored job can
  replay an older one. Absent or invalid, the adapter also keeps answering a
  not-onboardable account as a failed update, as before. Retained resolutions
  stay readable, and `evolve` still applies their events. `composeAuth` binds it
  on the Onboarding Worker only for a stage whose `accountResolution` is
  `record`. Each stage's value is a row of the typed `stageSettings` table
  (`apps/infra/src/StageSettings.ts`), beside its `clientMaintenance`, and
  `alchemy.run.ts` passes the row to `composeAuth`. Every row is `retry`, so
  every stage deploys reader-only. Enabling is a later, explicit change to one
  row, deployed only after the reader-only release runs on that stage
  (`docs/guides/account-case-retention.md` section 12).
  `apps/infra/test/node/composeAuth.test.ts` compiles the stack in memory and
  checks the binding for both values and for each stage's row. The rollback
  floor is the first release that both reads the three events and gates their
  writers in `decide`; rolling back below it after one is stored fails decoding
  (`Kernel.ts:433-438`), and earlier commits on this branch read them but do not
  gate them. Rolling the binding back to absent keeps every reader and refuses
  every new resolution, retry and abandonment.
  `packages/onboarding/test/mixed-version.test.ts` decodes writer-enabled
  fixtures (`fixtures/account-resolution`) and refuses all three commands on
  them without `record`. `apps/infra/test/local/account-resolution.test.ts` runs
  `record` on local workerd through the real gateway, Onboarding entry and
  adapter. `apps/infra/test/local/client-maintenance.test.ts` redeploys the real
  Onboarding entry without the binding, which starts a new workerd process on
  the same Durable Object storage, and finds a stored resolution still read and
  the maintenance writers refused with 403 `MaintenanceDisabled`;
  `apps/backend/test/onboarding/account-resolution-faults.test.ts` measures the
  rollback's queued work on the in-process host.
- Retain an unresolved account case for 30 days from its first permanent
  failure, then erase its personal data. `docs/guides/account-case-retention.md`
  is the full account; these are the rules. The first
  `AccountResolutionRequired` opens `AccountCase { openedAt, openedSeq }` on
  `Finishing`, and a retry or a later failure keeps it
  (`ClientOnboarding.aggregate.ts:547`). A case is open while `Finishing`, an
  abandoned write included; a retry that completes keeps it on `Completed`.
  `AccountCaseRetention` reads the current state and, only for the event that
  opened the case, schedules `ReviewAccountCase` at 7 days (`review`) and 28
  days (`final-notice`) and `ExpireAccountCase` at 30 days, each at an absolute
  `at` from `openedAt`, with names `case-review:<openedSeq>`,
  `case-final:<openedSeq>` and `case-expire:<openedSeq>`
  (`AccountCase.ts:28-46`, `AccountCaseRetention.policy.ts:35-63`). The timings
  are model constants. A timer records only for the case whose `openedSeq` it
  names (`namedCase`, `ClientOnboarding.aggregate.ts:189-202`), so no stale
  timer acts on a later case. Expiry turns an open case into
  `Expired { expiredAt, caseOpenedAt, erasedThrough, reminders }`, with no
  profile, and drops the anchor from a resolved `Completed`, which keeps its
  profile as account data (`ClientOnboarding.aggregate.ts:648-670`).
  `toProgress(Expired)` is `not-started` with no `next`.
- Erase through the expiry event. `CaseErasure` reacts to `AccountCaseExpired`.
  It reads the current state and erases only an `Expired` whose `erasedThrough`
  is the event's `seq`, or a `Completed` without a case
  (`CaseErasure.policy.ts:33-36`). `CaseStoreLive`
  (`apps/backend/src/onboarding/CaseStore.ts`) first records the erase in the
  client's erasure ledger (next bullet) and erases nothing until the row is
  stored. A ledger that fails or misses its 4-second deadline is
  `CaseStoreUnavailable`, logged as `Case erasure ledger unavailable`; that is
  the error's only producer (`CaseStore.ts:132-149`). It then calls the patched
  `DomainErasure.eraseHistory` through that seq, cancelling every scheduled job
  in `Expired` and otherwise only the case's three timer ids, then purges every
  other policy's undelivered inbox rows through it, a list derived from
  `Onboarding.definitions.policies` (`CaseStore.ts:59`), then erases the
  `ClientProgress` View's input rows of that client through it with the patched
  `DomainErasure.eraseView`, for every view of `Onboarding.views`
  (`CaseStore.ts:61`, `:102-121`). The View keeps its snapshot, which holds what
  the aggregate keeps, as a tombstone: its checkpoint turns a late redelivery of
  an erased seq into a no-op. `Behind`, a stored version below the seq, logs
  `Account case erase skipped` and acknowledges. A View behind the seq logs
  `View erase behind` at ERROR with the user id, the seq, the view and its
  checkpoint, and dies, so the delivery is redelivered: the View's row for that
  seq is staged before `CaseErasure`'s in the same queue, so a View behind it is
  transient. Any other failure dies for redelivery. For an expired case the
  policy then raises the `expired` alert and sends
  `ConfirmCaseErased { userId, through }`, whose `CaseErased` returns the
  workflow to `NotStarted` with its reminder preference
  (`ClientOnboarding.aggregate.ts:672-686`), so the client can start again. The
  erase keeps the version, so `CaseErased` is numbered after the expiry and
  after any event recorded while `Expired`, such as a stop
  (`packages/onboarding/test/CaseErasure.story.test.ts:209-231`). The auth
  account stays.
- Delete an account on request. `DeleteAccount { userId }`, with `Session`, is
  on `ClientOnboardingApi`. `ownWorkflow` runs first, so only the client
  themself deletes; anyone else gets `OnboardingForbidden`. In `Deleted` it
  records nothing, so a resend changes nothing. In any other state it requires a
  recent sign-in (`recentSignIn` in
  `packages/onboarding/src/Client/recentSignIn.ts`): `CurrentActor`'s
  `sessionStartedAt` at most 10 minutes before the Durable Object's `now`, the
  owner's decision D5 of 2026-11-10. A later or missing start rejects with
  `ReauthenticationRequired` and records nothing, so an impersonated session, an
  auth Worker that predates the field, or a stolen cookie older than the window
  cannot delete. Both times are server-minted. The owner's `DeleteClientAccount`
  has its own gate and no such check (`DeleteAccount.story.test.ts`,
  `ClientOnboardingApi.test.ts` in `apps/backend/test/onboarding`). Otherwise it
  records `AccountDeletionRequested { at }`, which `evolve` turns into
  `Deleted { requestedAt, erasedThrough }`, with no profile. It replies
  `toProgress(Deleted)`, `not-started` with no `next`, so no new `Progress`
  value ships. The commit is the intent; the erase and the auth delete follow
  from the outbox at least once. `CaseErasure` reacts to
  `AccountDeletionRequested` too. It reads the current state and acts only on a
  `Deleted` whose `erasedThrough` is the event's seq
  (`CaseErasure.policy.ts:38-39`). `CaseStore.eraseDeletion` is a second
  operation because an External System's args are struct fields, never a union
  (`repos/alchemy/packages/domain/src/ExternalSystem.ts:209-218`).
  `CaseStoreLive` records a `Deletion` ledger row first, then erases the history
  through the seq with `cancelAllScheduledInState: "Deleted"`, so every job
  stored at the erase goes, and `unlistInState: "Deleted"`, then purges every
  other policy's undelivered rows through it and erases the View's input rows
  with the same `unlistInState`, which also unlists the View's key and closes
  its open sockets (`CaseStore.ts:63-126`, `:134-145`). Only then does
  `AccountStatus.deleteAuthUser` call the auth Worker's `DeleteAuthUser` with
  the account write key, for the aggregate's own id, never a payload field.
  Postgres goes last, because once the user row is gone nothing can sign in as
  that user. `Behind` logs `Account deletion erase skipped` with the user id and
  seq and acknowledges, deleting no auth user. A store failure dies for
  redelivery, and so do `AccountUpdateFailed` (the auth Worker's failure, an
  unreachable Worker, a reply lost between the Workers, or the 4-second
  deadline) and `AccountWriteConfigurationFailed`. A redelivery erases again,
  which converges, and calls auth again, where a repeat answers
  `AccountDeleted`. `AccountNotDeletable`, an account that is not a client's,
  logs `Account not deletable` at ERROR and acknowledges, because its onboarding
  data is already erased. Nothing writes after `Deleted`: `AccountWrite` finds
  no pending attempt, `ReminderDelivery` no remindable generation, and every
  scheduled command records nothing
  (`packages/onboarding/test/CaseErasure.test.ts`,
  `ReminderDelivery.story.test.ts`, `DeleteAccount.story.test.ts`). Two races
  remain, traced, not tested. A policy delivery that read the state before the
  request committed can still schedule a job after the erase, such as
  `AccountWrite`'s `recheck:<seq>`; it records nothing when it fires. A reminder
  `ReminderDelivery` was already sending when the request committed can still go
  out while the auth user exists, as for a stop. `Deleted` is final for that
  user id. The user id itself outlives the erase: as the name of every object
  that held the workflow, in the `Deletion` ledger row for 37 days, in the six
  policies' `seen:` markers for good, because both Onboarding entries keep every
  delivery mark (`retention`,
  `apps/backend/src/onboarding/onboardingPlatform.ts`; pinned by
  `apps/backend/test/onboarding/onboardingPlatform.test.ts`, and both deployable
  entries' wiring pinned by `apps/infra/test/node/composeAuth.test.ts`), and in
  log lines such as `Account deletion erase skipped` and `Account not deletable`
  (`docs/guides/personal-data.md` rows O8, O9 and L1; whether that is acceptable
  is the owner's open decision D6 there). The `ClientProgress` View keeps it
  too, as the name of its object and in its snapshot's checkpoint key
  `ClientOnboarding/<userId>`, which the erase keeps as the tombstone that turns
  a late redelivery into a no-op (personal-data row O12). Its snapshot also
  keeps, since beta.88, the last command id that reached it from the aggregate
  (`emitted[stream].commandId`), and a `ClientCommandId` starts with the user id
  (`StoredViewSnapshot`, `packages/domain/src/Platform.ts:850-888` in
  `repos/alchemy`; inferred from source). Each policy object that accepted a
  delivery keeps, beside each `seen:` marker, its retention index row
  `aged:deliveries:<stamp>:seen:ClientOnboarding/<userId>:<seq>`, which beta.88
  writes under any retention (personal-data row O9). Domain's backfill directory
  lists the aggregate, the View's key and, since beta.88, each policy object,
  under `ClientOnboarding/<userId>` for an unkeyed policy, and each of them
  stores `bf:id` (`registryName` and the policy's `receive`,
  `packages/domain/src/DurableObjects.ts:1129-1130`, `:2858-2862` in
  `repos/alchemy`). Upstream lists an instance after its first accepted commit,
  through a job stored in that commit, and retries a failed listing every 2
  seconds; a rejected command stores nothing (measured on local workerd in
  `apps/infra/test/local/domain-erasure.test.ts`, "a rejected command stores
  nothing, so upstream lists only an instance that committed"). The deletion
  erase deletes `bf:id` and sets the id-free `registered` flag and `bf:unlisted`
  mark on the aggregate, the View's key and each of the six policy objects,
  creating one for a policy that never received a delivery, then walks each
  object's directory row out ("Patched dependencies"). A listing still in flight
  when the erase commits, or one that fails, schedules a durable take-back job
  in the transaction that sees the mark; the job's payload holds the user id
  until a walk succeeds, and a failed walk is redelivered 2 seconds later,
  doubling, then hourly, never dropped, each failure logged as
  `Directory take-back failed; the job is delivered again, and reapply repeats the walk`
  with the row's `source` and no id (measured on local workerd in
  `domain-erasure.test.ts`, the take-back cases). A later delivery or event
  stores no `bf:id` and lists nothing. So the directory keeps the id only while
  a take-back is unconfirmed, and when the erase falls inside a directory leaf's
  split, which copies its rows outside one transaction (a leaf splits only past
  256 instances; inferred from source, not tested; personal-data row O11). An
  owner's resent deletion or a `reapply` repeats the erase and its walks. An
  erased case or an expired churn keeps the listings, because that workflow
  lives on. A signed-in client's rejected command or refused read that names
  another id stores that id nowhere (`account-deletion.test.ts`, local workerd;
  "Patched dependencies"). After a restore or a rollback, `reapply` repeats the
  deletion and calls `DeleteAuthUser` again (`docs/guides/client-maintenance.md`
  section 7). The www-app's `/account` screen sends it once the client types
  their own email address, read through `AuthSession.signedInEmail` and compared
  trimmed and case-insensitively in the browser only, under one
  `ClientCommandId` that a retry after a lost reply reuses, then signs out
  through `AuthSession` and shows the deleted notice on the signed-out home page
  (`apps/www-app/src/pages/account/`). The typed address stops accidents; the
  freshness check is the control, so the address is never sent. Without a loaded
  address the form stays closed and offers a retry. On
  `ReauthenticationRequired` the page asks "Confirm it's you" and offers both
  proofs to every client: a password, sent to Better Auth's
  `/api/auth/sign-in/email`, which on success starts a new session and resends
  the deletion under the refused `ClientCommandId`, and a sign-in link through
  `/api/auth/sign-in/magic-link` whose callback is `/account`, where the client
  confirms again. After a link goes out the button reads "Send again" and stays
  disabled for 30 seconds, whatever the password does meanwhile. A refused
  password returns focus to the password field. "Cancel" returns to the delete
  form with the typed address cleared, and the next deletion gets a new id. A
  password or link reply that lands after it, or after a later confirmation
  under that new id, changes nothing: each carries the id of the confirmation
  that sent it (`account/update.ts`, `isRound`). The sign-in may still have
  renewed the session. A refusal after a sign-in or a resend says "That took
  longer than 10 minutes." An expired or used link comes back as
  `/account?error=INVALID_TOKEN`
  (`better-auth/dist/plugins/magic-link/index.mjs:157-166` at 1.7.10); the page
  says so on the delete form and clears the query from the address. The resend
  is decided afresh because a rejected command stores no receipt
  (`@alchemy.run/domain/src/DurableObjects.ts:1633`;
  `ClientOnboardingApi.test.ts`, "deletes on a resend under the id a stale
  session's deletion was refused under"). A retry rarely gets the stored reply:
  `DeleteAuthUser` usually runs right after the commit and removes the user's
  sessions, so `Session` refuses the resend with `Unauthorized` before the
  aggregate looks up its receipt
  (`apps/backend/src/onboarding/Session.ts:24-25`). The page reads
  `Unauthorized` on a resend (`Deletion.Resending`) as the deletion having
  landed, signs out and shows the same notice. On a first send it is a lost
  session, which goes to the login page. A session that ended for another reason
  between a lost reply and its retry also shows the notice (inferred, rare).
  Until `DeleteAuthUser` runs, the user's other sessions still sign in. The path
  is proven on `Domain.InMemory` and in backend unit tests. The browser suite
  (`apps/infra/test/browser/account.spec.ts`) sends it through the real gateway
  and onboarding model on local workerd with a stub auth delete that deletes
  nothing. The case clears the session cookie before the retry, as the real auth
  delete ends the session, and checks only the screens and the resent id, not
  the erase. The one local workerd deletion through the maintenance path is the
  owner's, below.
- Let the owner delete an account on a request that arrives outside the app,
  such as an emailed one from a client locked out of their session.
  `DeleteClientAccount { userId, requestId }` is the only request on
  `ClientMaintenanceDeletionApi`, on its own path,
  `/maintenance/client-account-deletion`, under the same `MaintenanceCommandId`
  middleware as `ClientMaintenanceApi`, and is sent with
  `pnpm client-maintenance delete <user id or email>`
  (`docs/guides/client-maintenance.md` section 10). It decides by the client's
  own rule, `requestDeletion` (`ClientOnboarding.aggregate.ts:235-236`): any
  state but `Deleted` records `AccountDeletionRequested`, so the same
  `CaseErasure` erase and auth delete follow, and `Deleted` records nothing. It
  is a second command, not `DeleteAccount` with a second authorisation, because
  a command's middleware is fixed on the command and every Api serving it must
  provide it (`@alchemy.run/domain/src/Command.ts:32-36`, `:350-354`;
  `Api.ts:528-534`), so `DeleteAccount` on the maintenance Api would need a
  `Session`, and `ownWorkflow` admits only the client. Instead it declares
  `MaintenanceDeletionGate`, and `decide` rejects with
  `MaintenanceDeletionRefused` unless the sender provides
  `MaintenanceDeletionAuthority`, which only the receiver's deletion Api does
  (`ClientOnboarding.aggregate.ts:231-233`). Being able to reject keeps it off
  every schedule (`@alchemy.run/domain/src/Aggregate.ts:541-545`). The receiver
  admits it, after the capability check, whether or not `ACCOUNT_RESOLUTION` is
  `record`
  (`apps/backend/src/onboarding/maintenance/clientMaintenanceReceiver.ts:289-293`),
  because deletion on request must not wait for the retention switch;
  `ResolveAccountResolution` keeps its own path and its `MaintenanceDisabled`
  refusal. The gate logs `Client account deletion requested` with the user id
  and the request id, and no address (`ownerDeletion`, `:80-90`), because the
  erase then deletes the event. A target that never started onboarding records
  the deletion too, so its auth user is still deleted and a later sign-in starts
  no workflow (`Deleted` is final). It replies `{ outcome, requestedAt }`,
  `deleted` when this request recorded it and `already-deleted` otherwise. Its
  command id is `maintenance:v1:<request id>:request`, so a resend before the
  erase returns the first receipt. The erase deletes receipts through its seq,
  so a resend after it is decided again and answers `already-deleted` with the
  same `requestedAt` (traced from the patched
  `@alchemy.run/domain/src/DurableObjects.ts:2531-2544`, not measured).
- Know the target before deleting it. The receiver serves a JSON preview,
  `/maintenance/client-account-deletion/preview`
  (`packages/onboarding/src/ClientMaintenanceDeletionPreview.ts`), under the
  same admission, also with writers off
  (`clientMaintenanceReceiver.ts:285-287`). It takes `UserId { userId }` or
  `Email { email }`, checks the address with `EmailAddress` (400 otherwise),
  asks `AuthUserDirectory`, and answers `Resolved { userId, account, state }`,
  where `account` is `client`, `not-client` or `missing` and `state` is the
  inspect diagnostic, or `NoUser` for an address no auth user holds. An
  unavailable lookup answers an empty 503. The CLI's `delete` always previews
  first and prints `stage:`, the ingress host, `target:` (the resolved user id),
  `account:` and `state:`. Without `--confirm <user id>` and `--stage <stage>`
  it writes the request file and sends nothing, exit 1. It sends only when
  `--confirm` is the resolved id, the request file's target is too, and
  `--stage` is the deployment file's stage. It refuses `not-client`, and
  `missing` with `NotStarted`, `Deleted` or `NoUser` ("nothing to delete").
  Flags, not a prompt, so scripted runs work. After sending it prints
  `accepted: deletion recorded` (or `already recorded`) and that the erase and
  auth delete follow: the reply cannot know their outcome. Nothing checks who
  asked: the owner verifies the requester is that client first, a process that
  is the owner's open decision D13; the preview shows which account an id or
  address names, not who holds it. An ingress without the paths answers an empty
  404, `transport`, exit 4. An older Onboarding Worker behind a current ingress
  routes the paths to `ClientOnboardingApi`, which answers the JSON preview with
  415 (`transport`) and an NDJSON deletion with an `Unknown request tag` defect
  (`effect/src/rpc/RpcServer.ts:1054-1057`), so the CLI reports
  `Unconfirmed (defect)`, exit 4 (traced, not measured). Either way nothing is
  recorded, and only deploying the current release lets a rerun succeed. Proven
  in `DeleteAccount.story.test.ts`, `clientMaintenanceReceiver.test.ts`, the
  CLI's tests and on local workerd through the real ingress with writers off
  (`apps/infra/test/local/client-maintenance-cli.test.ts`), whose auth stub
  holds no users.
- Record every erase in the EU erasure ledger. `CaseErasureLedger` is a
  hand-written Durable Object on the Onboarding Worker, one per client, reached
  as `jurisdiction("eu").getByName(userId)`
  (`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:59-68`). A row is
  one kind of `CaseErasureRequest` with the ledger's `recordedAt`: a case
  `{ userId, through, openedSeq, openedAt, mode }`, encoded without `_tag`, a
  `Deletion { userId, through, requestedAt }` or a
  `Churn { userId, through, generation }`
  (`packages/onboarding/src/Client/CaseStore.external.ts:26-35`,
  `ledger/CaseErasureLedgerRpcs.ts:8-10`). `CaseStoreLive` records case,
  deletion and churn rows; `reapply` records every row again. A row is keyed by
  `through` alone and holds no profile (`ledger/ledgerEntries.ts:38`). It lives
  37 days past its latest record, then the object's own alarm deletes it
  (`ledgerEntries.ts:104-147`). 37 days is Cloudflare's 30-day point-in-time
  recovery plus a 7-day margin (`ledger/durable.ts:12-21`). The 30 days come
  from Cloudflare's SQLite storage API page, where `getBookmarkForTime` takes a
  time "within the last 30 days"
  (https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/,
  read through a search excerpt on 2026-11-06).
  `@cloudflare/workers-types@5.20261108.1` declares `getBookmarkForTime` and
  `onNextSessionRestoreBookmark` (`index.d.ts:790-791`) and states no window.
  `CaseStoreLive` and `reapply` write rows, and only `reapply` reads them. The
  deployed retention drill read its EU placement inside the object on Cloudflare
  on 2026-11-06, at commit `7d112d939f`. `docs/guides/account-case-retention.md`
  sections 5 and 6 are the full account.
- Keep an aggregate's seqs monotonic across a restore. A point-in-time restore
  rewinds the aggregate's version, while every policy keeps its
  `seen:<source>:<seq>` markers, which both Onboarding entries never prune
  (`onboardingPlatform.ts`; beta.88's default would prune them after 7 days,
  `retentionWindows`, `@alchemy.run/domain/src/DurableObjects.ts:372-376`), and
  the ledger keeps its rows. Every policy `from: ClientOnboarding`,
  `AccountWrite` and `Reminders` included, drops a new event at a reused seq as
  already seen (the inbox's `seen:` check,
  `@alchemy.run/domain/src/DurableObjects.ts:3361-3376`), and the
  `ClientProgress` View drops it below its checkpoint. So after a restore a
  Submit never reaches the account write, and a step schedules no reminders,
  until the version passes what the policies saw. On a stage that has erased a
  case, deleted an account or expired a churned workflow, the restore also
  brings erased data back, and a restored deletion keeps its workflow. Rolling
  `record` back does not end that, because `ExpireAccountCase` has no gate
  (`ClientOnboarding.aggregate.ts:431-437`), so a case `record` opened still
  expires and is erased. Therefore, on every stage, before any restore of a
  client's onboarding aggregate, the owner has the maintenance ingress deployed
  and a usable key, and runs `pnpm client-maintenance reapply` for that client
  as soon as the restore completes (`docs/guides/client-maintenance.md` section
  7). The ingress is a separate opt-in from `ACCOUNT_RESOLUTION=record`, and
  nothing pauses a restored workflow in between. The owner restores only the
  object `Onboarding.ClientOnboardingAggregate/<userId>` of the class
  `Onboarding.Domain`, never the client's `CaseErasureLedger`, a policy object
  or the `ClientProgress` View, which `reapply` seeds from the aggregate: a
  ledger restored to before an erase has lost its row (`CaseStore.ts:134-145`),
  and `reapply` then lists no row for that erase and leaves its erased data.
  `CaseReapply.reapply` (`CaseStore.ts:554-602`) reads the ledger and raises the
  version to the highest of the patched host's `seenThrough`, which reads every
  policy of the aggregate's model `from` the aggregate and the checkpoint of
  every View keyed by it (`@alchemy.run/domain/src/DurableObjects.ts:5181-5217`,
  as patched), and every row (`advanceVersion`, which never lowers it). It then
  resets the View's key to the aggregate's current state and version with the
  patched `DomainErasure.seedView`, which raises the View's own version, so an
  open watch receives the restored state (`advance` in `CaseStore.ts:256-276`).
  Without the seed, the View drops the next event, and a re-expiry stalls the
  client's queue (measured on local workerd with the seed removed, the
  churn-restore case of `apps/infra/test/local/account-deletion.test.ts`). It
  records every row again. A client with a `Deletion` row, or a `Deleted`
  workflow whose history is still stored without one, takes the deletion path:
  on a `Deleted` workflow it erases every row again; on any other state it sends
  `DeleteRestoredAccount`, which records `AccountDeletionRequested` under the
  oldest row's `requestedAt` above every seen seq, so `CaseErasure` erases and
  deletes the auth user again; then it calls `DeleteAuthUser` itself and reports
  the answer on each `Deletion` row. Any other client: it completes a stranded
  `Expired` whose expiry is still stored or whose confirmation was lost, erases
  again each case or `Churn` row that `lastEventThrough` shows still held, and
  re-expires the oldest diverged one, a case with `ExpireAccountCase` or
  `ExpireRestoredCase` and, with no diverged case, a churned or incomplete
  workflow with `ExpireRestoredWorkflow`, so `CaseErasure` erases it above every
  seen seq. That command names the newest diverged `Churn` row's seq and records
  nothing for a generation started after it, which cannot be the restored
  workflow, such as one the client started after an earlier run's re-expiry that
  `CaseErasure` has not yet erased. For such a workflow, as for `NotStarted`,
  `reapply` erases the rows' history again instead. `ExpireRestoredCase`,
  `ExpireRestoredWorkflow` and `DeleteRestoredAccount` declare `CaseReapplyGate`
  and reject without `CaseReapplyAuthority`, so no schedule can hold them and
  only `reapply` sends them
  (`packages/onboarding/src/Client/ExpireRestoredCase.command.ts`,
  `ExpireRestoredWorkflow.command.ts`, `DeleteRestoredAccount.command.ts`,
  `ClientOnboarding.aggregate.ts:438-457`). A `DeleteAuthUser` that fails, or
  whose account write key is missing or refused, fails the run with a 503, and
  running it again is safe; a user who is not a `client` is reported as
  `not-deletable`. `reapply` needs the maintenance key only, not
  `ACCOUNT_RESOLUTION=record`, and a repeat is safe. Known limits, traced, not
  measured: a restored alarm or a client step that runs before `reapply` commits
  at a reused seq and is dropped, except that `reapply` arms the expiry of a
  workflow such an alarm churned; a watch open across the restore keeps showing
  the View's state from before it until `reapply` seeds the View, after which
  the client's next steps reach it
  (`apps/infra/test/local/case-erasure-ledger.test.ts`, measured); a restore to
  a point after a case opened but before `AccountCaseRetention` armed its timers
  leaves the case with no timers, because the policy's `seen:` marker drops the
  opening event and `reapply` arms no case timer, so the case never expires and
  keeps its profile past 30 days (the gap is normally milliseconds, longer only
  while that delivery is failing); `reapply` for an id that never had a workflow
  stores that id in the View's object through `seedView`, which only the owner
  can send; the View keeps the input rows of seqs the restore lost until the
  next erase whose seq passes them, because `seedView` resets only its snapshot
  (inferred); two restores into one case can keep a resolved case's history,
  because rows are keyed by seq alone, reset a workflow the client started in
  the same few requests, or leave a stranded `Expired` unconfirmed under a
  `resolved` row; and in a short race with `CaseErasure` the CLI's `confirmed:`
  line can wrongly say no row exists. A churn expiry's erase reads no state:
  after a restore to before the expiry, an undelivered `WorkflowExpired` row
  erases the history through its seq, the restored profile's and any reused-seq
  events alike, and keeps the state, so no live profile is lost. If the version
  stays below that seq it answers `Behind`, and `reapply` expires the restored
  workflow again. A guard there would skip the `Churn` row too, leaving
  `reapply` nothing to repeat, so there is none
  (`docs/guides/account-case-retention.md` section 3). `reapply` cannot repair a
  `Deleted` workflow whose history is gone and whose row has expired, and
  nothing lists the clients a restore stranded. The drills
  (`apps/infra/test/local/case-erasure-ledger.test.ts` and
  `account-deletion.test.ts`, over
  `apps/backend/test/support/EmulatedRestore.ts`) emulate a restore on local
  workerd by rewriting the object's storage, and
  `apps/backend/test/onboarding/case-erasure-ledger.test.ts` runs the ledger
  drill's other restore cases over the in-process host's fake state, the
  `CaseErasureLedger` object and its alarm included; no Cloudflare restore has
  run. Those cases call `CaseReapply` without the receiver, so three expected
  values differ from workerd's: the ledger-failure case asserts
  `CaseErasureLedgerUnavailable` where workerd asserted the receiver's 503, and
  two cases no longer assert the fixture route's `recorded` statuses, one of
  them asserting the auth deletions' user ids where workerd counted them.
- Late work cannot bring a case back. `AccountWrite` writes nothing at or past
  `expiresAt`. A write already running at expiry may still mark the account
  onboarded, as the owner accepted on 2026-11-05; its `CompleteOnboarding`
  records nothing in `Expired`. `ReminderDelivery` re-reads the state, so a row
  a drain listed before the erase sends no mail. Maintenance refuses a retry or
  abandon at or past `expiresAt` from the 30-day constant (`maintainableReason`,
  `ClientOnboarding.aggregate.ts:183-184`), with `MaintenanceNotApplicable` on
  `Expired` and `MaintenanceTargetMissing` after the erase
  (`apps/backend/test/scenarios/retention/scenarios.ts`, run fast on the
  in-process host and full on local workerd). A retry accepted just before the
  deadline replies `Retried`, never writes, and the case then expires. A request
  resent after a resolved case's erase gets `MaintenanceNotApplicable`, not its
  first receipt, because the erase deleted the receipt. An `unresolved` erasure
  that finds no matching `Expired`, such as on an empty object, an old namespace
  after the EU cutover or an erase already confirmed, is acknowledged without a
  log line. A late outbox delivery to `Reminders` can arm jobs that later decide
  nothing (inferred from source, not tested). A late attempt-1 completion can
  complete a restarted workflow's own `Pending { attempt: 1 }`; the account was
  onboarded, so the state is true (inferred from source, not tested).
- Alerts are log lines (owner decision, 2026-11-05). `AccountCaseAlertLive`
  (`apps/backend/src/onboarding/AccountCaseAlert.ts`) logs
  `Account case review due`, `Account case final notice` or
  `Account case expired` at WARN, annotated with `userId`, `stage` and
  `expiresAt`, and nothing of the profile. `AccountCaseAlerts` raises the first
  two only while the case is still open. `CaseErasure` owns the expiry alert,
  because the erase purges `AccountCaseAlerts`' undelivered rows through the
  expiry. It raises the alert after the erase and before the confirmation, so a
  failure between them raises it again. It is at least once, not exactly once
  (`apps/backend/test/scenarios/retention/scenarios.ts`, on the in-process
  host's virtual clock and on local workerd).
- Substitute case timings only in test stacks. `CaseTimings`
  (`apps/backend/src/onboarding/CaseTimings.ts`) holds the constants for
  `SendingOnboardingWorker`. `RecordingOnboardingWorker` reads the optional
  `ACCOUNT_CASE_TIMINGS`, JSON in whole seconds with review before final notice
  before expiry, and uses the constants when it is unbound
  (`onboarding/recording/CaseTimings.ts`). Bind it only through
  `caseTimingsBinding`, which binds its JSON text as `REMINDER_OFFSETS`'s does.
  `composeTestStack` binds 20, 40 and 60 seconds
  (`apps/infra/test/composeTestStack.ts:37`). Short timings reach the timers,
  the alerts and the `AccountWrite` skip, not the maintenance guard in `decide`,
  which reads the 30-day constant.
- Retention ships dormant and has a floor. A case opens only on
  `AccountResolutionRequired`, whose writer `decide` refuses without
  `ACCOUNT_RESOLUTION=record`, and every `stageSettings` row is `retry`, so the
  release runs on every stage without opening a case. Deploy it whole first:
  Workers, the www-app and `tools/client-maintenance`, built from one head.
  Binding `record` stays the later explicit change above. The rollback floor is
  that release's head. Domain decodes the stored state with the running schema
  on every command (`@alchemy.run/domain/src/Kernel.ts:1636`) and the events it
  delivers by tag (`Kernel.ts:433-438`), and does not replay history at the pin,
  so an older Worker fails on a stored `Expired` or a retention event. A
  rollback below it through Alchemy also deletes every ledger row: a Durable
  Object class the previous deploy hosted and the current one does not is
  exported as `{ state: "deleted" }`
  (`repos/alchemy/packages/cloudflare/src/Workers/WorkerProvider.ts:3606-3616`,
  `:3720-3723`, `:3748-3750`, `:6291-6293`), and Alchemy's own comment says
  deleting destroys the namespace's data (`:3641-3645`; not measured). Retire
  `CaseErasureLedger` only once no case has been erased for 37 days. The
  retention values are engineering defaults chosen with the owner, not legal
  deadlines.
- Count reminders from the last activity, in generations. Each
  `OnboardingStarted`, `ProfileSaved`, `TermsAccepted` and `OnboardingResumed`
  starts one: its `seq` (`generationOf` in
  `packages/onboarding/src/Client/Generation.ts`; Domain numbers events from 1,
  `@alchemy.run/domain/src/Aggregate.ts:62-63`). `evolve` reads it from the
  envelope (`Aggregate.ts:222-227`) into `NeedsProfile`, `NeedsTerms` and
  `ReadyToSubmit`. The `Reminders` policy
  (`packages/onboarding/src/Client/Reminders.policy.ts`), separate from
  `AccountWrite` so one failing cannot hold the other, reacts to the same four
  events. It schedules `RemindClient { stage, generation }` for `12h`, `1w` and
  `1m`, and `ChurnClient { generation }`, at the event's commit time plus the
  offsets. Their names are `remind:<stage>:<generation>` and
  `churn:<generation>`, one per intended fire. A name has one trigger, the event
  whose seq is its generation, so a redelivery of that event repeats the same
  arming and the timer fires once (`Reminders.test.ts`, "mails each reminder
  once when the activity that armed it is delivered again after it fired").
  `RemindClient` records `ReminderDue { stage, generation }`, and `ChurnClient`
  records `Churned`, only in those three states and only for their current
  generation. Anywhere else they record nothing, so `Finishing` and `Completed`
  are never reminded or churned. A step that records nothing, such as saving an
  equal profile, starts no generation. `ClientOnboardingApi` exposes neither
  command.
- Mail each `ReminderDue` through its own policy. `ReminderDelivery`
  (`packages/onboarding/src/Client/ReminderDelivery.policy.ts`) calls the
  `ReminderMail` External System with the user id, the stage and the delivery
  key. It is separate from `Reminders` because a policy's inbox drains in order
  and stops at a failed row (`drain` in
  `@alchemy.run/domain/src/DurableObjects.ts:696-706`), so a mail outage would
  hold the scheduling of the next generation's timers. `ReminderMailLive`
  (`apps/backend/src/onboarding/ReminderMail.ts`) fetches the address with
  `GetContact`, renders the stage's English copy
  (`apps/backend/src/onboarding/ReminderEmails.ts`), sends it through `Mailer`,
  and logs `Reminder sent` with `deliveryKey`, `stage` and `messageId`. The copy
  is a draft for review. The templates live beside the adapter, not in
  `packages/onboarding`, because the model package is imported by browsers and
  may not import `@pourover/mail`, and because the links come from the Worker's
  `PUBLIC_APP_URL`. A user without a contact or a message the provider rejects
  is `ReminderUndeliverable`, which the policy acknowledges, because sending
  again cannot succeed and the next stage's reminder is its own attempt. Every
  other failure, including a refused key, is `ReminderMailUnavailable`, which
  dies for redelivery. Both are logged as `Reminder not sent` with the delivery
  key and the failure's tag, never the address. `ReminderDelivery` first reads
  the current state, as `AccountWrite` does, and sends nothing for a reminder
  that is no longer due, such as one a drain listed before an erase deleted its
  row. The mail attempt has an 8-second deadline (`ReminderMail.ts:87`), within
  which `MailerCloudflare` bounds the send itself at 5 seconds, and the policy
  bounds the whole delivery, the state read included, at 9 seconds
  (`ReminderDelivery.policy.ts:40-43`). The 9 and 8 seconds were set under
  beta.87's 10-second backstop, so a failed first attempt had ended when the
  backstop redelivered it. beta.88 has no backstop: a failure is redelivered 2
  seconds after the attempt ends, and the claim's 2-second recovery wake starts
  no second run while the first holds the object's alarm (measured on the
  in-process host; inferred for workerd). The bounds were kept on 2026-12-08
  because each still bounds one attempt and nothing they guard breaks (traced).
  The state read and `GetContact` have no bound of their own, so a delivery that
  does not finish ends at the first of the three bounds to fire, and that bound
  decides the lines: the send's 5 seconds logs `Mail send timed out` and then
  `Reminder not sent` with `error=MailUnavailable`, the attempt's 8 seconds logs
  only `Reminder not sent` with `error=TimeoutError`, and the delivery's 9
  seconds logs `Reminder delivery timed out` at ERROR with `userId`, `stage` and
  `deliveryKey` (`ReminderDelivery.policy.ts:44-51`); each dies for redelivery
  (inferred from the three deadlines; `docs/guides/onboarding.md` section 2,
  "Reminder mail", lists which fires first). The 9-second line is measured on
  `Domain.InMemory` (`ReminderDelivery.story.test.ts`, "ends a delivery whose
  mail has not finished after 9 seconds"). The reminder case in
  `apps/backend/test/support/InProcessCloudflare.test.ts` measures the
  redelivery on the in-process host's virtual clock in Vitest, not on workerd: a
  delivery that fails when the reminder falls due, 2,002 ms after the start, is
  sent once by the callback's retry 2 seconds later, under the same delivery key
  (measured on 2026-12-08).
- Let a client stop reminders. `StopReminders { userId }`, with `Session`,
  records `RemindersStopped` once, in any state but `Completed` and `Deleted`
  (`ClientOnboarding.aggregate.ts:353-357`). Every state but `Completed` and
  `Deleted` carries `reminders: "active" | "stopped"`, `NotStarted`,
  `Finishing`, `Expired` and `Churned`'s `resume` included, and every step
  carries it forward, so a stop before the start, before a churn or before an
  expired case's erase still holds after them. `CaseErased` returns to
  `NotStarted` with the preference `Expired` held. A `Finishing` stored before
  this preference decodes `active`, so a stop sent before such a submit is lost,
  and the client must stop reminders again. `RemindClient` records nothing once
  it is `stopped`; `ChurnClient` still churns, because churn is a state, not a
  message. Nothing sets it back. A `Deleted` workflow keeps no preference, and
  nothing reminds it. `StopReminders` does not resume a churned workflow or
  start a generation. Reminder mail links to
  `<app origin>/onboarding?stop-reminders`. The www-app sends the command once
  the visitor is signed in, then clears the query from the address
  (`apps/www-app/src/Landing.ts`). Its reply changes only the stop notice, never
  the watched progress.
- Inject the timings. `ReminderOffsets`
  (`packages/onboarding/src/Client/ReminderOffsets.ts`) is a service the
  `Reminders` policy yields. `ReminderOffsets.layer` holds the defaults, 12
  hours, 7 days and 30 days, with churn 1 day after the last reminder, and
  `expireAfterChurn` as 59 days after the churn ("Expire an abandoned workflow"
  below). `ReminderOffsets.layerOf` builds it and refuses an `expireAfterChurn`
  that is not positive and finite with a `ConfigError`, so a typo fails init
  instead of erasing active workflows. `composeOnboarding` requires it, its
  caller provides it, and `SendingOnboardingWorker` passes the defaults.
  `RecordingOnboardingWorker` passes `ReminderOffsetsFromConfig`
  (`onboarding/recording/ReminderOffsets.ts`), which reads `REMINDER_OFFSETS`,
  JSON in whole seconds with an optional `expireAfterChurn`, and fails init on a
  missing or invalid value. `composeTestStack` binds 60 seconds. Bind it only
  through `reminderOffsetsBinding` in that module, which binds the JSON text
  itself as a plain-text binding. Since beta.88 a Worker's `Config` hands a
  bound string to the schema unchanged and unwraps only Alchemy's Redacted
  marker (`runtimeConfigProvider`, `alchemy/src/Runtime.ts:57-75`, installed
  over the Worker's environment at `alchemy/src/Workers/Worker.ts:142-148`), so
  beta.87's `packEnvValue`, which quoted the JSON, is gone; quoted, the read
  fails `Expected object` (measured:
  `apps/backend/test/onboarding/recording/ReminderOffsets.test.ts` and
  `CaseTimings.test.ts`, red on the quoted binding). Those tests build the
  provider by hand as the Worker does; the real path runs on local workerd in
  `apps/infra/test/local/onboarding-entry.test.ts`. Only test files under
  `apps/infra/test` bind it, `composeTestStack`
  (`apps/infra/test/composeTestStack.ts`), the local entry test and
  `local/churn-expiry.test.ts` among them, so no stage can receive short
  offsets.
- Churn is resumable. `Churned { churnedAt, resume }` keeps the state it left,
  and `toProgress` reports it as `churned` with `resume`'s fields and `next`.
  The next client step decides exactly as it would from `resume`, and
  `OnboardingResumed` is recorded before that step's events (`resuming` in
  `ClientOnboarding.aggregate.ts`). `OnboardingResumed` restores `resume` with a
  new generation, so the clock restarts even when the step itself records
  nothing, as `StartOnboarding` does. A step `resume` refuses is refused with
  `churned` progress and records nothing, so the workflow stays churned.
  Resuming is its own event, not part of the step's event, because the step's
  event does not exist for every resume and evolving it from `Churned` would add
  a `Churned` branch to every step's `evolve`.
- Expire an abandoned workflow 59 days after its churn, about 90 days after the
  client's last recorded step (the owner's decision D1, 2026-11-10). `Reminders`
  also reacts to `Churned`. It reads the current state, because a delivery
  carries none, and for a `Churned` one schedules
  `ExpireWorkflow { generation }` at its `churnedAt`, the `Churned` event's
  commit time (`@alchemy.run/domain/src/Kernel.ts:1253-1260`, `:1638`), plus
  `ReminderOffsets.expireAfterChurn`, name `expire:<generation>` of
  `resume.generation` (`churnExpiry` in
  `packages/onboarding/src/Client/churnExpiry.ts`, called from
  `Reminders.policy.ts:38-60`). So every workflow that churns gets one expiry
  job, whenever its last activity was, and an activity arms none. A delivery
  that finds the workflow resumed schedules nothing, and one that finds a later
  churn arms that churn's job at that churn's time. `ExpireWorkflow` records
  `WorkflowExpired` only for a `Churned` workflow whose `resume` has that
  generation, or an incomplete state of it whose churn job fired late, and
  `evolve` makes it `NotStarted` with the reminder preference. So a resume, a
  later step or a completion turns the job into a no-op. `CaseErasure` then
  calls `CaseStore.eraseChurn`, which records a `Churn` ledger row, erases the
  history through the event's seq cancelling no job, purges every other policy's
  inbox through it and erases the View's input rows through it. Every job of
  that generation was due earlier, and any still stored, such as one in retry,
  records nothing; a restarted generation's jobs are later than the seq.
  `Behind` logs `Workflow expiry erase skipped` and acknowledges; every other
  failure dies for redelivery. The auth account stays. The period is a code
  constant in `ReminderOffsets.defaults`, so changing it is a code change that
  reaches each stage with its deploy. `Reminders` uses the running Worker's
  period when it handles the `Churned` delivery, so a workflow already `Churned`
  on a stage before a release with the period set gets no expiry job, and a
  later change of the period does not re-time jobs already armed. Such a
  workflow keeps its profile until the client returns. A churn needs about 31
  idle days after the last step (`1m` plus `churnGrace`,
  `packages/onboarding/src/Client/ReminderOffsets.ts:34-35`), and churning
  reached `main` on 2026-10-28 (`f2cdfcf6e7`), whatever the period. So a stage
  that has run onboarding for 31 days or more before this release can hold one.
  None does today, because nothing is deployed (`tmp/ARCHITECTURE_PLAN.md` row
  12; that rests on the plan, not on measured deploy history). This release must
  therefore run on a stage before any workflow there churns, in practice before
  the stage has run onboarding for 31 days; otherwise
  `pnpm client-maintenance reapply` must run there first for each churned
  client, which arms its missing expiry (plan row 12). A job an earlier build
  armed from an activity, which only a test stack with `expireAfterChurn` bound
  could hold, names the same `expire:<generation>`, so the `Churned` delivery
  replaces it with the later churn-anchored time
  (`@alchemy.run/domain/src/Aggregate.ts:450-462`; the host keys the timer by
  name, `@alchemy.run/domain/src/DurableObjects.ts:2603-2637`); one that fires
  first decides exactly as before, and the delivery's arming then arms the name
  again, and its second fire records nothing, because `WorkflowExpired` already
  made the state `NotStarted`. After a restore, `reapply` erases a held `Churn`
  row again and expires a restored workflow again with `ExpireRestoredWorkflow`.
  It also arms the expiry of a workflow that is `Churned` when it runs, through
  the same `churnExpiry`, and logs `Workflow expiry armed`: a churn alarm that
  fires before `reapply` commits at a reused seq, and `Reminders` drops that
  `Churned` delivery as seen. The job has the same name and time as the one
  `Reminders` arms, and each `reapply` run arms it under a fresh arming id, so a
  repeat replaces the pending job at the same time and it fires once; once that
  expiry has run, the state is `NotStarted` and `reapply` arms nothing. Each run
  that arms logs the line (`apps/backend/src/onboarding/CaseStore.ts:534-552`;
  `CaseStore.test.ts`, "arms the expiry of a workflow that churned unseen by
  Reminders, from its churn, once"). `ExpireWorkflow.story.test.ts`,
  `Reminders.story.test.ts`, `Reminders.test.ts` (a `Churned` delivery that runs
  after a resume or a later churn) and
  `apps/infra/test/local/churn-expiry.test.ts` (local workerd, profile gone from
  the aggregate's storage) cover it.
- Make repeats explicit in `decide`. A repeat that changes nothing decides no
  events, such as `AcceptTerms` in `ReadyToSubmit`, `StartOnboarding` after the
  start, `Submit` in `Completed`, or a reminder for a stale generation. `Submit`
  in `Finishing` records `SubmissionRepeated` and keeps the first `submittedAt`.
  `next` comes from `toProgress`
  (`packages/onboarding/src/Client/ClientOnboardingState.ts`). It lists the
  steps that would change the saved progress, plus Submit while the account
  update is pending. It is not a list of remaining steps.
- Take no cross-request primitives for concurrency. Domain's host serializes the
  commands of one object with `blockConcurrencyWhile`
  (`@alchemy.run/cloudflare/src/Workers/ObjectHost.ts:79-83`); our code adds no
  semaphore, queue or lock. No command makes an outbound call, so the commands
  of one workflow run one at a time.
- Bound what a client may send. A new display name is at most 64 Unicode code
  points: `SaveProfile` takes `ProfileInput`
  (`packages/onboarding/src/ProfileInput.ts`), and the www-app's profile form
  checks the trimmed name against the same `DisplayNameInput`
  (`apps/www-app/src/pages/onboarding/profileForm.ts`). The form says "Display
  name must be at most 64 characters" and does not save. Code points, not UTF-16
  units, so an emoji counts once. Not graphemes either: a joined emoji or a
  combining mark counts per code point, because Effect Schema has no grapheme
  check at the pin (`isMaxCodePoints`, `effect/src/Schema.ts:8704-8719`) and a
  grapheme count would not bound the body. A longer name fails the RPC payload
  decode, so the server answers a defect before `Session` or `decide` runs
  (`effect/src/rpc/RpcServer.ts:1062-1083`). Only a client built before the
  limit can send one; its call dies (`effect/src/rpc/RpcClient.ts:797-804`,
  inferred for the www-app). `withRequestBounds`
  (`apps/backend/src/onboarding/RequestBounds.ts`) wraps
  `ClientOnboardingApi.fetch` in `onboarding/worker.ts`, because the RPC server
  reads the whole body (`RpcServer.ts:1391-1393`). Since Effect 4.1 a Web
  request's `text` honours `MaxBodySize` when it is set
  (`effect/src/http/HttpServerRequest.ts:601-603`, `:661-686`), but it is unset
  by default (`effect/src/http/HttpIncomingMessage.ts:142-145`) and the
  Onboarding Worker sets none. A `POST` without `application/x-ndjson`, the type
  `Domain.protocolHttp` sends (`@alchemy.run/domain/src/Api.ts:1636-1639`,
  `effect/src/rpc/RpcSerialization.ts:192`), gets an empty 415. One whose body
  passes 2048 bytes gets 413, read no further than the chunk that passes it, and
  one with an empty or missing body gets 400: Effect 4.1 reads a missing body as
  an empty stream, so the two answer alike
  (`effect/src/http/HttpServerRequest.ts:596-598`, `:986-995`;
  `RequestBounds.test.ts`). A `GET`, so every live read, passes through. The
  largest `SaveProfile` the client sends measured 754 bytes on beta.88, with 64
  control characters escaped to six bytes each, the profile and `userId` under
  `input`, and the client's `"consistency":"eventual"`, which adds 25 bytes
  (`RequestBounds.test.ts`, measured on 2026-12-08; 729 on beta.85 to beta.87,
  719 at beta.84). The www-app reads 413 and 415 as `RpcClientError`, so as
  `OnboardingUnavailable`: a step shows "We could not confirm that step" and
  keeps its intent and id (`Unconfirmed`). The gateway's raw forward stays
  unbounded.
- A client names a `commandId` only in its own namespace. The aggregate returns
  the stored receipt for a known `commandId` before it runs `decide`
  (`commitOnce` in `@alchemy.run/domain/src/DurableObjects.ts:1613-1618`), so an
  unchecked id would return another user's reply without `ownWorkflow`. Since
  beta.88 a receipt stores a SHA-256 fingerprint of the command when the caller
  names the id, and a resend under it with another input fails `CommandIdReused`
  before `decide` (`StoredReceipt` and `reusedBy`,
  `@alchemy.run/domain/src/Platform.ts:323-364`); the same input still returns
  the first receipt, and a rejection is decided again. A scheduled command fires
  through the same check, under its arming's command id, not its name
  (`DurableObjects.ts:2447-2462`). Before beta.86 the name was that id, so a
  client's resend under `remind:…`, `churn:…` or `recheck:…` would have
  swallowed the timer. Now an arming id is a policy run's
  `<source>:<seq>:<policy>:<n>` or, outside a policy, a fresh UUID
  (`commandIdFor`, `@alchemy.run/domain/src/Aggregate.ts:915-928`). A
  `ClientCommandId` (`packages/onboarding/src/ClientCommandId.ts`) is the
  sender's `userId`, a colon and a lowercase UUID v4, minted only by
  `makeClientCommandId`, so it is neither. `SessionLive`
  (`apps/backend/src/onboarding/Session.ts`) refuses with
  `ClientCommandIdRefused` any `commandId` that is not a `ClientCommandId`, or
  that a `client` other than the actor owns, or that any non-`client` actor
  sends. A payload without one passes, and Domain mints a fresh id
  (`@alchemy.run/domain/src/Aggregate.ts:915-928`). Reads carry no `commandId`;
  their payload schema drops one (`ClientOnboardingApi.test.ts`, "reads ignore a
  commandId").
- `Session` checks the id because only `Session` knows the actor. Since beta.85
  a Domain Api has no Api-level middleware (`ApiClass`,
  `@alchemy.run/domain/src/Api.ts:441-513`); each command and read declares its
  own (`Command.ts:350-354`). Since beta.88 a command's `middleware: [...]` runs
  in the order written: Domain adds the list to the RPC in reverse, and Effect's
  RPC server runs the last one added first (`apply`,
  `@alchemy.run/domain/src/Middleware.ts:37-46`;
  `effect/src/rpc/RpcServer.ts:622-629`). On beta.85 to beta.87 a later entry
  ran first. The maintenance commands therefore declare `MaintenanceCommandId`
  first, before their gate, so it refuses a foreign id before the gate runs, as
  the beta.84 Api-level middleware did
  (`packages/onboarding/src/Client/ResolveAccountResolution.command.ts:32`,
  `DeleteClientAccount.command.ts:19`);
  `packages/onboarding/test/ClientMaintenanceApi.test.ts` pins that order, and
  failed with the beta.87 order on beta.88 (measured). Every command and read on
  a Domain Api a client reaches declares `Session`.
  `packages/onboarding/test/ClientOnboardingApi.test.ts` enforces it: it lists
  every request of `ClientOnboardingApi.group` and fails for any without
  `Session`. Scheduled commands are not on the Api, so they stay outside it.
  This keeps Alchemy's optimistic-update pattern open to clients, resending
  their own `commandId`
  (`packages/domain/skills/alchemy-domain/references/frontend.md:160` in
  `repos/alchemy`). Its offline queue (`:161`) is not built.
- Address every hand-written Durable Object namespace through
  `jurisdiction("eu")` before calling `getByName`. Objects never move after
  creation, and a name in the `eu` jurisdiction addresses a different object
  than the same name in the unrestricted namespace
  (`@alchemy.run/cloudflare/src/Workers/DurableObject.ts:86-100`), so adding it
  later orphans every existing object. `CaseErasureLedger` is the one such
  namespace today (`ledger/CaseErasureLedger.ts:64`), EU from its first deploy.
  Keep stateful pieces in the EU, near the Frankfurt database. Set no location
  hint beside it; Cloudflare does not document how the two combine.
- Domain's objects select `eu` too. Both deployable Onboarding entries build
  their platform from `onboardingPlatform`,
  `DomainCloudflare.layerDurableObjects({ jurisdiction: "eu", retention })`
  (`apps/backend/src/onboarding/onboardingPlatform.ts:13-20`), the upstream
  factory since beta.85, in `@alchemy.run/domain` since beta.86
  (`packages/domain/src/Cloudflare/index.ts:689` in `repos/alchemy`), which
  beta.84 had only through Pourover's backport of alchemy-run/alchemy#2601, and
  `layerErasure` erases through that same platform. On beta.88 the jurisdiction
  places the model's one class and its migration Workflow,
  `AlchemyDomainMigrationEu`, whose runs carry object ids
  (`workflowJurisdictionOf`,
  `@alchemy.run/domain/src/Cloudflare/Version.ts:42-51`). Local workerd ignores
  the option. The deployed placement gate
  (`apps/infra/test/domain-placement.test.ts`) passed on 2026-11-06, at commit
  `7d112d939f`, under the beta.84 patch, and again on 2026-11-13, at
  `8ca6b4b91b`, under the beta.86 patch `45136cf2…` (run alone, 1 of 1). Pull
  request #105 then rewrote the gate's test and helpers without changing the
  patch, and the gate has not run since: not on beta.87's patch `c18af836…`, and
  not on beta.88's `56630788…`, whose layout it was moved to without a deploy
  (compiled, not run). Rerun it whenever that hash changes. On beta.88 it
  observes, inside the model's one class, each object its fixture model's host
  builds by the block label in the object's name, the `CounterTotal` View's
  `Counters.CounterTotalView` among them
  (`apps/infra/test/domain-placement/NativeObservation.ts`;
  `apps/infra/test/local/domain-jurisdiction/model.ts:179`, `:203`;
  `apps/infra/test/domain-placement.test.ts:155`), but not the `DomainDirectory`
  or the migration Workflow, which it does not list. On local workerd every
  observed object's name is its label and key
  (`apps/infra/test/local/domain-placement-smoke.test.ts`, measured on
  2026-12-08). The retention drill read `jurisdiction: "eu"` on Cloudflare
  inside nine per-block classes of the Onboarding Worker's layout at the time on
  2026-11-06, at `7d112d939f`, in the drill's own entry of the Onboarding Worker
  (`apps/infra/test/account-case-retention/worker.ts:384`): the aggregate,
  `Onboarding.ClientProgressView`, the six policies and `CaseErasureLedger`.
  That entry still selects `eu` without `onboardingPlatform`'s retention, and it
  has not run on beta.88. So nothing has measured beta.88's one class or its
  migration Workflow in the EU on Cloudflare; both are declared through the same
  placed path (`placed`, `@alchemy.run/domain/src/Cloudflare/index.ts:431`;
  `DomainClass.ts:171-188`; inferred from source). An object never moves, so a
  stage that ran the unrestricted entry starts on new, empty objects and orphans
  the old ones. Run the stage cutover gate in
  `docs/guides/domain-jurisdiction-patch.md` section 7 first. After EU writes, a
  rollback keeps the EU namespace; serving the unrestricted objects again is not
  a recovery. Local fixtures under `apps/infra/test/local/**` that host the
  onboarding model keep the no-option call. Three pass `eu` to cover that
  factory path on local workerd: `domain-jurisdiction/eu/worker.ts` and
  `domain-jurisdiction/faulty/worker.ts` for the selection and its narrow
  fallback, and `domain-erasure/eu/worker.ts` for erasure through it
  (`docs/guides/domain-jurisdiction-patch.md` section 3). The in-process host
  hosts on `onboardingPlatform` itself, so every host test runs the shipped
  setting (`layerPlatform`,
  `apps/backend/test/support/InProcessCloudflare.ts:1035`).
- A client acts only on its own workflow. It names its own `userId` in a
  command's input, which `keyOf` routes by, or as a read's `key`. `ownWorkflow`
  (`packages/onboarding/src/Client/ownWorkflow.ts`) runs first in every client
  `decide` branch and in `ClientProgressLive`, the `ClientProgress` View's
  `validate`, and refuses with `OnboardingForbidden` unless `CurrentActor` is a
  `client` with that `userId`. Only `Session` provides `CurrentActor`, so no
  payload field can set it. Domain judges a View's `events` read on the entries
  it emits and, since beta.88, judges the key's current state when the read
  sends no entry, as with this View, which emits none (`withCaughtUp`,
  `@alchemy.run/domain/src/Api.ts:661-701`; `markCaughtUp`, `Watch.ts:152-170`),
  so the beta.87 patch's read-validation hunks retired ("Patched dependencies");
  a foreign `events` read fails `OnboardingForbidden` on both transports
  (`packages/onboarding/test/ClientProgress.test.ts`,
  `apps/infra/test/local/case-erasure-ledger.test.ts`). The deployed test checks
  foreign reads and commands.
- Mirror the workflow in one View, the `ClientProgress` View
  (`packages/onboarding/src/Client/ClientProgress.view.ts`), which is what the
  page reads. It is `from: [ClientOnboarding]`, keyed by the aggregate, with
  `events: []`, and folds every event with the aggregate's own `evolve`, so its
  state is the aggregate's `ClientOnboardingState`; the owner chose the raw
  state on 2026-11-12. `ClientOnboardingApi` serves its five reads, `get`,
  `watch`, `snapshot`, `events` and `list`. `events` and `list` answer no
  entries, because the View emits none; the page uses only `watch`. A key never
  written reads as `null`. Keep three rules. Never make it lazy and never give
  it a `version`: either makes the View fill a key from the aggregate's stored
  log before it answers (`selfFilled`,
  `@alchemy.run/domain/src/Model.ts:878-889`; `filled` and `computed`,
  `@alchemy.run/domain/src/DurableObjects.ts:3140-3150`, `:4605-4615`), and
  after an erase that log starts mid-history, so the fold is wrong or throws
  (inferred from source). The aggregate never replays history, so a change to
  `evolve` takes effect from the next event on both sides.
  `pourover-domain-hosting/no-host-options` rejects any option on
  `Onboarding.layer`, `lazy` included, and `single-host` lets only
  `composeOnboarding.ts` host the model outside tests
  (`.oxlintrc.json:108-116`); `ClientProgress.test.ts` pins `version` absent and
  `events` empty. Let nothing read it: a downstream view or projection would
  copy its state into its own input log, so the same test fails when any
  consumer lists it in `from`. And treat a failing fold as a held queue: the
  aggregate's outbox is one ordered queue, the View's row is staged before every
  policy's row, and a failing row holds every later one, so a View `evolve` that
  throws holds that client's `AccountWrite`, `Reminders` and `CaseErasure`
  deliveries. Only a restore before `reapply` runs can make the View diverge,
  and `seedView` ends it.
  `tools/vendored-repos/test/domain-erasure-patch.test.ts` fails when upstream
  changes that delivery order.

## Contract evolution

A deployed client or Worker reads contracts written by other versions of the
code. An installed native app outlives every deploy. One `composeAuth` deploy
updates the gateway, auth and Onboarding Workers, but they do not switch at the
same moment (authentication guide, section 6, "Account write key"). Stored
Domain events, state and scheduled jobs outlive the code that wrote them.
Cloudflare asks for forwards- and backwards-compatible changes between a Durable
Object and its Worker, with or without gradual deployments
([Gradual deployments with Durable Objects](https://developers.cloudflare.com/workers/versions-and-deployments/gradual-deployments/with-durable-objects/)).

- **Expand, migrate callers, contract.** Ship a change that a deployed client or
  Worker reads in three steps. That covers an `HttpApi` or `Domain.Api` schema,
  a private `RpcGroup`, a Domain event, aggregate state and a scheduled command.
  Expand: the reader accepts the old and the new form. Migrate: writers and
  callers move to the new form. Contract: delete the old form once a named,
  observable condition shows nothing still sends or stores it. Write that
  condition beside the compatibility code, as the `StoredGeneration` default
  below and the Cloudflare patch's hunks ("Patched dependencies") do.
- **Readers deploy before writers.** For a change that spans two Workers, deploy
  the side that reads the new value first, then the side that starts writing it,
  in a later deploy. A callee that gains an operation or a payload field goes
  first. A caller that must decode a new error or success goes first. One deploy
  may carry both sides only when every mix of old and new converges.
  `AccountNotOnboardable` is the reference. It joined `MarkOnboarded`'s errors
  on both Workers in one change. That is safe because an Onboarding Worker that
  does not know the tag still fails the account write, and the policy redelivers
  it after the switch (inferred).
- **The beta.85 upgrade changed the Domain wire, so it deploys whole.** Domain
  beta.85 nests a command's fields under `input`,
  `{ target, commandId?, input }` (`@alchemy.run/domain/src/Command.ts:47-52`,
  `:249-253` at beta.87), sends each `watch` frame as `{ state, cursor }`
  (`@alchemy.run/domain/src/ReadRpcs.ts:27-28` at beta.87), ends an `events`
  read's history with a `CaughtUp` frame (`Read.ts:53-61`) and adds
  `correlationId` to every envelope (`Aggregate.ts:57-73`). It ships no reader
  for the old forms, so no expand step was possible. A client built before the
  upgrade, such as a www-app tab opened before the deploy or an older
  `tools/client-maintenance` build, sends a flat payload, which the new server
  refuses with a payload defect, `Missing key at ["input"]` (measured on
  2026-11-11 with the old bodies against `ClientOnboardingApi.test.ts`'s
  server), and decodes a new frame as raw state and fails (inferred). A beta.84
  server refuses a new client the same way (inferred). So the Workers, the
  www-app and `tools/client-maintenance` deploy from one head, and an open tab
  must reload before its next command. Events, state and receipts encode as
  before (`Kernel.ts:147-155`), and every committed fixture decodes unchanged
  (`packages/onboarding/test/mixed-version.test.ts`). Stored scheduling and
  backfill data did change. A scheduled job gains a `token`, held beside it
  under `scheduled:<commandId>`, and each aggregate gains `registered`, `bf:id`
  and a row in its model's `DomainDirectory` (as patched, only with an accepted
  command, "Patched dependencies"). beta.85 reads every older form: a job stored
  without a token runs, and an envelope without `correlationId` takes its
  `commandId` (`Kernel.ts:178`). No older Domain is a supported reader of the
  new forms, because the beta.85 head was the rollback floor (next bullet); the
  beta.88 head now is ("The beta.88 upgrade" below). Nothing is deployed today
  (`tmp/ARCHITECTURE_PLAN.md` row 12), so no stage holds an older tab yet.
- **The first beta.85 deploy renames the Domain classes.** A Worker deployed
  before Domain versions existed is migrated on its next deploy: each class it
  hosts moves to its `<Model>.<Block><Kind>` name, such as
  `ClientOnboardingAggregate` to `Onboarding.ClientOnboardingAggregate`, through
  a Durable Object rename that keeps its data. At beta.85 the Cloudflare package
  also tagged the Worker `alchemy:domain:v0` and refused an older Alchemy's
  deploy (`refuseDowngrade`). beta.86 dropped both: `@alchemy.run/domain`'s
  Cloudflare host declares each class with `renamedFrom` its bare name on every
  deploy (`DOMAIN_VERSION`, 0 then; `renamedFrom`,
  `@alchemy.run/domain/src/Cloudflare/index.ts:187-192`; traced from source, not
  deployed), and `rg refuseDowngrade` finds nothing in `packages/cloudflare/src`
  or `packages/domain/src`. `Onboarding.DomainDirectory` starts empty. A beta.84
  deploy after either would declare the old names, and Alchemy deletes a class
  the previous deploy hosted and the current one does not, with its data
  ("Retention ships dormant" above; inferred, not measured). So the beta.85 head
  was the rollback floor of every Worker that hosts a Domain model, the
  Onboarding Worker included, then the beta.86 head (next bullet), and now the
  beta.88 head, whose deploy moves every object out of these per-block classes
  ("The beta.88 upgrade" below).
- **The beta.86 upgrade removes the aggregate read, so it deploys whole too.**
  beta.86 serves no aggregate read on an Api (alchemy-run/alchemy#3078;
  `@alchemy.run/domain/src/Api.ts:1615-1618` picks only commands, views, streams
  and queries), so `ClientOnboarding.get`, `.watch` and `.events` are gone from
  `ClientOnboardingApi`, and the page reads the `ClientProgress` View instead. A
  www-app tab from before it names reads the new server does not serve: a
  one-off read gets the RPC server's `Unknown request tag` defect
  (`effect/src/rpc/RpcServer.ts:1054-1057`), and a watch's upgrade gets 400
  `Unknown live read` (`@alchemy.run/domain/src/Api.ts:1132`; both inferred, not
  measured). A new client finds no View on an older server. So the Workers and
  the www-app deploy from one head again, and an open tab must reload.
  `tools/client-maintenance` sends no aggregate read: both maintenance Apis
  declared none before beta.86 and serve the same commands on it, and the
  receiver serves the same JSON paths (`ClientMaintenanceApi.api.ts`,
  `ClientMaintenanceDeletionApi.api.ts` in `packages/onboarding/src`,
  `clientMaintenanceReceiver.ts` in `apps/backend/src/onboarding/maintenance`;
  inferred from source, not measured). Run it from the head the stage runs or a
  newer one, as for every release, because it decodes that release's inspect and
  reapply answers ("Account deletion and workflow expiry ship their readers
  first" below). The Onboarding Worker gains `Onboarding.ClientProgressView`,
  `Onboarding.ClientProgressViewRun`, the `Onboarding.DomainBackfill` Workflow
  and its `Onboarding.DomainBackfillRun` resource ("Backend entrypoint naming").
  A scheduled job now carries its `name`, its token sits under
  `scheduled:<name>`, and `armed:<name>` keeps its latest arming (still so on
  beta.88, `@alchemy.run/domain/src/DurableObjects.ts:2429-2462`, `:2603-2637`).
  beta.86 reads a job stored before names, whose command id stands in (`:2445`,
  `:2448`). A beta.85 host reads a beta.86 job's token under its arming's
  command id, which is not the name, so it would skip every job armed on beta.86
  (`scheduled:${job.meta.commandId}` in the beta.85 host; inferred from source).
  Rolling below the beta.86 head would also delete the View's classes and their
  data, harmless for a derived view, but leave the View keys' rows in
  `Onboarding.DomainDirectory`, and rolling forward again would run a real
  backfill over them. So the beta.86 head became the rollback floor of the
  Onboarding Worker, until beta.88's. The View's state is
  `ClientOnboardingState`, so `mixed-version.test.ts`'s fixtures already cover
  what a tab and the View's snapshot decode, and "a new state case reaches an
  open tab as itself" holds unchanged, now through the View.
- **The beta.87 upgrade tightens an empty command input and stores nothing
  new.** Domain beta.87 types a command or query that declares no input fields
  as an empty JSON object (alchemy-run/alchemy#3291): its RPC payload's `input`
  is `Schema.Record(Schema.String, Schema.Never)` where it was
  `Schema.Struct({})` (`inputSchema`,
  `@alchemy.run/domain/src/internal.ts:65-68`, called at `Command.ts:336` and
  `Query.ts:342`). The old schema accepted any value but `null`, a string, an
  array or an object with keys included; the new one refuses all of them and
  accepts `{}` (measured with a probe on 2026-12-01). Every Pourover sender
  sends `input: {}` to `StartOnboarding`, `AcceptTerms`, `Submit`,
  `StopReminders` and `DeleteAccount`, which both forms accept and encode alike,
  so a tab built on beta.86 and a beta.87 server, or the reverse, converge
  (traced; `middleware-wire.test.ts` and the byte counts of
  `RequestBounds.test.ts` pass unchanged, measured). The maintenance Apis
  declare no command without input. Only the OpenAPI documents change: those
  five requests' `input` reads
  `{ "type": "object", "additionalProperties": false }` where it read
  `{ "not": { "type": "null" } }`
  (`packages/onboarding/openapi/ClientOnboardingApi.json`). A stored job's input
  is not decoded through this schema (traced from the two call sites). beta.87
  leaves `DurableObjects.ts`, `Cloudflare/index.ts`, `Kernel.ts` and `Api.ts` of
  `@alchemy.run/domain` as beta.86 had them, so no stored form or class name
  changes and the beta.86 head stayed the rollback floor of the Onboarding
  Worker. The Workers, the www-app and `tools/client-maintenance` still deploy
  from one head, as every release does.
- **The beta.88 upgrade moves the instance id into the command's input, lays the
  model out in one class, and deploys whole.** On the wire a command's payload
  is `{ commandId?, input, consistency? }` with no `target`: the input names the
  instance and the aggregate's `keyOf` reads it, so every Onboarding command
  gained `userId: UserId` in its input
  (`@alchemy.run/domain/src/Command.ts:71-76`, `:333-338`; `keyOf`,
  `packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:280`). A
  command's success adds `commits` and an optional `sig`, and its error union
  adds `ConsistencyTimeout` and `CommandIdReused` (`Command.ts:340-348`). A
  View's `snapshot` and `watch` frames add a required, nullable `position`
  (`@alchemy.run/domain/src/ReadRpcs.ts:31-33`). The OpenAPI documents changed
  with them (`packages/onboarding/openapi/`; `pnpm openapi`). Middleware runs in
  the order written, so the maintenance commands now list `MaintenanceCommandId`
  first (`Session` checks the id, above). The middleware errors' encoded `Exit`s
  are unchanged (`packages/onboarding/test/middleware-wire.test.ts` passed
  without an edit, measured). A tab or CLI built before the upgrade sends
  `target` and an input without the id, which the new payload decode refuses,
  and a beta.87 server refuses a new client's payload the same way; a beta.87
  tab would ignore the new `position`, and a beta.88 tab refuses a frame without
  it (all inferred from the schemas, not measured). So the Workers, the www-app
  and `tools/client-maintenance` deploy from one head again, and an open tab
  must reload. In storage, a receipt is now
  `{ _tag: "Accepted", stored: { version, count, reply, fingerprint? } }`, its
  events read back from the log, and beta.88 still reads the older
  `{ _tag: "Accepted", receipt }` form
  (`@alchemy.run/domain/src/Platform.ts:323-352`; `receiptVersion` in the patch
  and `EmulatedRestore.receiptVersion` read both). Every receipt and policy
  delivery mark gains a retention index row, `aged:<kind>:<stamp>:<key>`, and
  `armed:<name>` gains `executed` (`DurableObjects.ts:326-332`). Stored events
  and state decode unchanged: no state, event or reply schema of the model
  changed, and every older fixture's state, event and reply still decodes
  (`mixed-version.test.ts`, measured). A scheduled job stored before beta.88
  does not: its encoded command has no `userId`, and the kernel decodes it with
  the running command's codec (`@alchemy.run/domain/src/Kernel.ts:1635`), so the
  job dies and is redelivered, on the callback backoff and then hourly, forever.
  `mixed-version.test.ts` pins that every stored job of the four older fixture
  sets is refused with `Missing key at ["userId"]`, and that the new
  `fixtures/keyed-commands` set, one job of each of the six schedulable
  commands, decodes. No compatibility reader was built, because nothing is
  deployed, so no stage holds such a job (default taken on 2026-12-08, owner may
  overrule). The reader it would need is two lines: give each schedulable
  command's `userId` a decode-only default, such as
  `Schema.withDecodingDefaultKey` with a placeholder `UserId`. A fired job
  routes by the id stored beside it, `commit(job.id, …)`, never through `keyOf`,
  and no `decide` reads `command.userId`, so the placeholder would never be read
  (traced; not built or run). Its risk is later code that reads `command.userId`
  on a scheduled command or re-encodes a decoded job. Since beta.88 Domain keeps
  a model's objects in one class ("Backend entrypoint naming"). A deploy over
  the per-block classes moves each object into `Onboarding.Domain` through the
  `AlchemyDomainMigrationEu` Workflow, which finds them through the model's
  directory and through Cloudflare's listing, then deletes the old classes
  (`Cloudflare/Version.ts:3-12`, `Cloudflare/Migration.ts`; traced from source,
  not deployed; nothing is deployed, so no stage has per-block classes to move).
  A rollback below the beta.88 head would declare classes whose data that deploy
  deleted, and would refuse every job stored on beta.88, so the beta.88 head is
  the rollback floor of the Onboarding Worker (inferred). The Domain patch was
  re-created for beta.88 ("Patched dependencies"), and both Onboarding entries
  now keep every receipt and delivery mark, which beta.88 would otherwise prune
  after 30 and 7 days ("Keep an aggregate's seqs monotonic across a restore").
- **Domain events are append-only.** Never rename, remove or retag an event, and
  change an event's schema only additively, with a new optional field or a new
  event beside the old ones. Domain decodes each stored or delivered event by
  its tag with the running code's schema, and an unknown tag dies with a
  `DefinitionError` (`@alchemy.run/domain/src/Kernel.ts:433-438`). An older
  schema strips a new optional key, because Domain decodes with Schema's default
  `onExcessProperty: "ignore"` (`Kernel.ts:147-155`;
  `effect/src/SchemaAST.ts:491`). An older version still cannot decode a new
  event, so a new event follows "Readers deploy before writers" too. The
  account-write recheck is the reference: it added `AccountWriteRechecked` and
  changed no existing event. Scheduled commands follow the same rule. A stored
  job names its command, and a command the running aggregate does not declare
  dies (`Kernel.ts:1627-1634`), so keep a command while jobs for it may still
  fire.
- **A new state value ships with a mixed-version decode test.** Domain decodes
  the stored state with the running code's schema on every command
  (`Kernel.ts:1636`). Clients decode with the schemas they were built with. A
  command's reply is `Progress` (`ProgressState` in
  `packages/onboarding/src/Progress.ts:10`), but a watching tab decodes the raw
  `ClientOnboardingState` from the `ClientProgress` View and maps it with
  `toProgress` itself (`toMessage` in
  `apps/www-app/src/pages/onboarding/watchClientProgress.ts`), and
  `pnpm client-maintenance inspect` decodes `CaseDiagnostic`
  (`packages/onboarding/src/ClientMaintenanceInspection.ts`). So a new state
  case reaches an open tab as itself, whatever `toProgress` maps it to. Any new
  `ClientOnboardingState` case or `ProgressState` value needs a test that
  decodes committed fixtures, encoded by the previous release, with the new
  schemas: state, events and replies. A value the previous release cannot
  decode, such as a new `ProgressState` reaching an installed app, needs the
  expand step first: ship readers that accept it, then start writing it.
  `packages/onboarding/test/mixed-version.test.ts` is that test. Reminders added
  `Churned` and `churned` and a `generation` to three states. A state stored
  before them decodes with generation 0 (`StoredGeneration` in
  `packages/onboarding/src/Client/Generation.ts`), which no timer matches.
  Contract the default only once every retained stage holds no stored state
  without a generation, including a `Churned` state's nested `resume`, and no
  running Worker writes one; keep both fixture sets in the test until then. The
  test also shows that a client built before `churned` cannot decode it, so its
  call dies (`effect/src/rpc/RpcClient.ts:797-804`). `churned` skipped the
  expand step because no client app existed before it; the www-app was built
  with it. Every stage now deploys the www-app, and an open tab keeps the bundle
  it loaded, so a new `ProgressState` value needs the expand step. Reminder mail
  added a `reminders` preference to `NotStarted`, `NeedsProfile`, `NeedsTerms`
  and `ReadyToSubmit`, including a `Churned` state's `resume`. A state stored
  before it decodes as `active` (`StoredReminderPreference` in
  `packages/onboarding/src/Client/ClientOnboardingState.ts`), the behaviour it
  had. The `pre-reminder-mail` fixtures pin that. Contract that default under
  the same condition as generation's, and keep all three fixture sets until
  then. A Worker rolled back past it strips the field, because Domain ignores
  excess keys (`Kernel.ts:147-155`), so a client's stop is lost and reminders
  resume (inferred). Retention added `Expired`, an optional `case` on
  `Finishing` and `Completed`, and a `reminders` preference on `Finishing` and
  `Expired`. The `pre-account-case-retention` fixtures, encoded before it,
  decode with this release, and the test shows that a Worker or watching tab
  built before it refuses a stored `Expired`. So the www-app and
  `tools/client-maintenance` are readers too, and deploy before any release
  stores `Expired`, as "Retention ships dormant" above orders.
- **Account deletion and workflow expiry ship their readers first.** One release
  adds the `Deleted` state, the `AccountDeletionRequested` and `WorkflowExpired`
  events, the `Deleted` inspect diagnostic and the `Deletion` and `Churn`
  erasure ledger rows, and writes none of them. Domain collects an aggregate's
  events only from its commands (`@alchemy.run/domain/src/Aggregate.ts:987`), so
  the aggregate declares `DeleteAccount` and `ExpireWorkflow` too, but no Api
  served `DeleteAccount`, no policy scheduled `ExpireWorkflow`, and
  `CaseStoreLive` recorded only case rows. Its `CaseErasure` subscribed to both
  events and erased neither: it logged `Erasure held for a writer release` at
  ERROR, whose `domain.event` names the event, and died
  (`CaseErasure.policy.ts:29-32` and `:77-81` at `9b0e9cae23`). Nothing on that
  release wrote either event, so the subscription staged no row. A row a writer
  release staged before a rollback to it therefore stays in the client's
  `CaseErasure` inbox, retried on the callback backoff and then hourly, until a
  writer release erases it. Acknowledging it would lose the deletion, because
  `DeleteAccount` records nothing in `Deleted`
  (`ClientOnboarding.aggregate.ts:235-236`). The held row also holds the
  client's later `CaseErasure` rows (`drain` in
  `@alchemy.run/domain/src/DurableObjects.ts:696-706`). After a deletion no
  later row exists, because no timer records in `Deleted`. After a workflow
  expiry a later row needs a new case that `record` opens and that expires 30
  days later, or a `reapply`, and it too is erased after the roll forward. Until
  then that client stays `Expired` and cannot start again, and the case's erase
  waits past its 30 days. That needs `record` bound, which no stage binds.
  `apps/backend/test/onboarding/readers-hold.test.ts` measures the hold, the
  waiting case and the hand-on to a stand-in writer on the in-process host, with
  that release's hold pinned in its world. The writer is a second composition
  that the host runs over the readers' storage after a restart at rest, as a
  deploy replaces workerd's process (`HostProcess` in
  `apps/backend/test/support/InProcessCloudflare.ts`); no workerd case runs the
  swap. The next release is the deletion writer: `ClientOnboardingApi` serves
  `DeleteAccount`, `CaseErasure` erases `AccountDeletionRequested` and still
  holds `WorkflowExpired` the same way, and `CaseStoreLive` records `Deletion`
  rows. It calls `DeleteAuthUser`, which the auth Worker served from the release
  before ("Readers deploy before writers"). The deletion writer never reaches a
  stage without `DeleteAccount`'s freshness rejection,
  `ReauthenticationRequired`, and a www-app that decodes it. Without the
  rejection an old session can delete the account, and a www-app built before
  the tag gets a defect for it (`effect/src/rpc/RpcClient.ts:797-804`). The
  stack deploys from its head, so the release that first serves `DeleteAccount`
  carries `ReauthenticationRequired` and its www-app reader too. The release
  after it is the churn expiry writer: `Reminders` armed `expire:<g>` from each
  activity, with the period unset, so it armed nothing; `CaseErasure` erases
  `WorkflowExpired`, and `CaseStoreLive` records `Churn` rows. A stored
  `expire:<g>` job names a command the readers' release declares, so it needs no
  expand step. The release after it moves the arming to `Churned` and sets the
  period, 59 days, together, as a code change to `Reminders` and
  `ReminderOffsets.defaults`; once a stage runs with the period set, the churn
  writer release's head is the floor there. Below it, a pending
  `WorkflowExpired` delivery reaches a `CaseErasure` that holds it, as above, so
  it dies and is redelivered on the backoff (30 seconds, doubling for 8
  attempts, then hourly) until the roll forward erases it. It also holds that
  user's later `CaseErasure` rows, a deletion included, behind it, because the
  policy's inbox drains in order. A job that fires there records an expiry whose
  row waits the same way (inferred from source; `readers-hold.test.ts` measures
  the hold). The `pre-account-deletion` fixtures, encoded at `ddb1653a8a`,
  decode with that release, and the `account-deletion` fixtures fail the state,
  event and job decode of the schemas before it (`mixed-version.test.ts`). So
  its head is the rollback floor of the writers, and the Workers, the www-app
  and `tools/client-maintenance` built from it deploy before any writer. A
  ledger row is a union whose case kind is encoded without `_tag`
  (`Schema.tagDefaultOmit`), so a case row stays what earlier releases stored,
  and a row without `_tag` decodes as a case
  (`apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`). A ledger built
  before the kinds cannot decode a `Deletion` or `Churn` row: its `ListErasures`
  dies and its alarm keeps that row forever (`ledger/ledgerEntries.ts`). The
  reapply answer's entries follow the same rule. An Onboarding Worker from the
  readers release up to the reapply writers lists another kind's row as
  `NotReapplied`, leaves it as recorded and still advances the version past its
  seq. The reapply writers handle every kind and never answer it, but the answer
  schema keeps it, so the CLI still decodes an older Worker. They add the
  `ReDeleted` result and an optional `authUser` on a `Deletion` entry. A CLI
  built before them fails only on `ReDeleted` (exit 4, `undecodable`). It
  decodes every other entry and drops `authUser` without a word, because Schema
  ignores an unknown key by default, so it never prints the auth answer and
  hides a `not-deletable` user. Run `pnpm client-maintenance` from the head the
  stage runs or a newer one. The untagged default is how a case row is still
  written, so it has no contract step yet. Contract it only after a release
  writes case rows with their `_tag`, once every row recorded before that
  release has expired on every stage, 37 days (`ledgerRetention`) after its
  deploy, counting from the latest `reapply` that recorded a row again.
- **Account deletion has a floor.** The readers release is the rollback floor
  for the deletion writers, as it is for their decode. A rollback to it, or to
  the auth release after it, keeps a pending `AccountDeletionRequested`
  delivery: Domain fixed its target when the event committed (`fanOut`,
  `repos/alchemy/packages/domain/src/Kernel.ts:984-1003`, `:1271-1284`), and the
  readers' `CaseErasure` dies on it (the bullet above), so the row stays in the
  client's inbox, retried on the callback backoff and then hourly. A failed
  retry normally logs `Durable Object alarm callback failed` with its cause on
  the `Onboarding.CaseErasurePolicy` object
  (`repos/alchemy/packages/alchemy/src/Workers/Workerd/AlarmCallback.ts:568`).
  That line names no client, and an attempt that workerd ends first, by a reset,
  a limit or a deploy, logs nothing. Rolling forward completes it with no owner
  action, whether or not `eraseHistory` committed before the rollback:
  `isDeletedThrough` still holds, `eraseDeletion` erases again, which converges,
  and `DeleteAuthUser` answers success for a user already gone
  (`apps/backend/src/auth/Session.ts:367-369`). Traced from source; the hold and
  the hand-on are measured with a stand-in writer on the in-process host
  (`apps/backend/test/onboarding/readers-hold.test.ts`). A release below the
  readers cannot decode the stored `Deleted` state (`Kernel.ts:1636`). A restore
  can still leave a deletion half done; after one, run `reapply` for the client.
  It erases a `Deleted` workflow's rows again, records a `Deletion` row for one
  whose history is still stored without a row, and calls `DeleteAuthUser`
  (`docs/guides/client-maintenance.md` section 7;
  `apps/infra/test/local/account-deletion.test.ts`, local workerd). It cannot
  repair one whose history is gone and whose row has expired. Some failure lines
  name their client, but nothing lists them all, so the owner names them.
- **An input bound tightens new input only.** `ProfileInput` bounds what
  `SaveProfile` accepts. `Profile`, `ProfileSaved`, the state and `Progress`
  keep the unbounded schema, so a name saved before the limit still decodes; the
  `pre-display-name-limit` fixtures pin that (`mixed-version.test.ts`). Such a
  user keeps the name until they edit their profile, and the edit must fit. The
  limit adds no tag, so no reader deploys first: a client built before it that
  sends a longer name gets a payload defect, not a rejection it cannot decode.
  Tightening a stored schema needs the expand step.
- **`GetContact` shipped on both Workers in one change.** An Onboarding Worker
  that calls it before its auth Worker serves it gets the RPC server's
  `Unknown request tag` defect, so the delivery dies and the policy redelivers
  the reminder after the switch (inferred). `RemindersStopped` and
  `StopReminders` live on the Onboarding Worker alone. An older version cannot
  decode `RemindersStopped` (`Kernel.ts:433-438`), so a gradual deployment that
  runs both versions would need the expand step first (inferred).
- **`DeleteAuthUser` ships on the auth Worker before any caller.** The callee
  deploys first, as "Readers deploy before writers" orders. An Onboarding Worker
  that calls it before its auth Worker serves it gets the RPC server's
  `Unknown request tag` defect (`effect/src/rpc/RpcServer.ts:1054-1057`), so the
  delivery dies and the policy redelivers it after the switch (inferred).
- **Password change and reset ship in one deploy.** The auth Worker opens the
  three routes and the www-app starts calling them in the same release. Every
  mix converges, so no expand step is needed. A www-app that reaches an older
  auth Worker gets 404 on each new call, which it shows as auth being
  unavailable until the switch. An older auth Worker mails no reset link, and a
  link the new one mailed that reaches an older www-app shows its not-found page
  until the www-app switches. A tab opened before the deploy has no new link or
  form, so it sends nothing new; it shows them after a reload. The auth Worker
  deploys first if the two are ever split (inferred from source; nothing is
  deployed).
- **`DescribeAuthUser` shipped on both Workers in one change.** A preview that
  reaches an Onboarding Worker before its auth Worker serves the operation gets
  the same defect. It is not a typed failure, so the preview dies, the
  Onboarding Worker answers 500, and the CLI reports
  `Deletion preview got no usable answer (transport)`, exit 4, and sends nothing
  (inferred). The CLI reads the preview: run it only against a stage that serves
  the current release.

## Vendored Repositories

This project vendors external repositories under @repos/ as git subtrees.

- Use vendored repositories as read-only reference material when working with
  related libraries
- Prefer examples and patterns from the vendored source code over generated
  guesses or web search results
- Do not edit files under @repos/ unless explicitly asked, except to update a
  subtree as below
- Do not import from @repos/ - application code should continue importing from
  normal package dependencies
- The root `.ignore` keeps `repos/` out of ripgrep searches of the whole tree.
  Search a vendored repository by naming it, `rg <pattern> repos/<name>`, or
  pass `--no-ignore-dot` to include every one.

When you bump a package that a vendored repository publishes, update that
repository to the matching upstream ref in the same change, so the reference
source matches what installs. Use one squash commit per repository:

```sh
git subtree pull --prefix=repos/<dir> <url> <ref> --squash
```

A remote serves a commit only by its full SHA, and a pin suffix such as
drizzle's `ab785fc` is abbreviated. Resolve it first, for example with
`gh api repos/drizzle-team/drizzle-orm/commits/<suffix> --jq .sha`, then run the
same command with the full SHA:
`git subtree pull --prefix=repos/drizzle-orm <url> <full-sha> --squash`.

Effect UI ships in `effect` as `effect/ui`, so `repos/effect` holds it, and its
DevTools, `@effect/ui-devtools`, in `packages/ui/devtools`. Until 2026-12-08 the
web apps ran on pkg.pr.new snapshots of the archived `Effect-TS/ui`, vendored as
`repos/effect-ui`; both went with the move to `effect/ui` in Effect 4.2.1.

| Directory           | Upstream                                          | Upstream ref                                                                                         | `package.json` → catalog key                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `repos/alchemy`     | `https://github.com/alchemy-run/alchemy.git`      | `v<version>`                                                                                         | `packages/alchemy` → `alchemy`; `packages/<name>` → `@alchemy.run/<name>` for `acme`, `better-auth`, `cloudflare`, `docker`, `domain`, `drizzle`, `github`, `planetscale` and `sql`; `packages/alchemy-test` → `@alchemy.run/test`                                                                                                                                                                        |
| `repos/effect`      | `https://github.com/Effect-TS/effect.git`         | `effect@<version>`                                                                                   | `packages/effect` → `effect`; `packages/platform/browser` → `@effect/platform-browser`; `packages/platform/node` → `@effect/platform-node`; `packages/platform/node-shared` → the `@effect/platform-node-shared` override; `packages/sql/pg` → `@effect/sql-pg`; `packages/sql/sqlite-do` → `@effect/sql-sqlite-do`; `packages/vitest` → `@effect/vitest`; `packages/ui/devtools` → `@effect/ui-devtools` |
| `repos/drizzle-orm` | `https://github.com/drizzle-team/drizzle-orm.git` | the full SHA of the pin's suffix (`1.0.0-rc.5-ab785fc` → `ab785fcd99710d6d136ffbfd121b7aeb96e4d51d`) | `drizzle-orm` → `drizzle-orm`; `drizzle-kit` → `drizzle-kit`                                                                                                                                                                                                                                                                                                                                              |

`pnpm check` fails when a vendored `package.json` names another package or a
version other than its catalog or `overrides` pin in `pnpm-workspace.yaml`.
`vendoredPackages` in `tools/vendored-repos/src/VendoredRepos.ts` owns the
mapping above; add an entry when you pin another package that a vendored
repository publishes. An override pin is looked up by the package it targets. A
pin with a commit suffix, `-<sha>`, such as drizzle's `1.0.0-rc.5-ab785fc`, is
compared by its release version, because the `package.json` at that commit reads
`1.0.0-rc.5`, and the suffix must start the `git-subtree-split` trailer of the
latest squash commit for that directory. That trailer comes from git history, so
a shallow clone that ends before that commit fails with `SubtreeHistoryMissing`.
A failed git command, such as one outside a repository, fails with
`GitCommandFailed` and git's stderr. Run git in this package only through
`runGit`, which clears the repository variables listed by
`git rev-parse --local-env-vars`. Hooks in a linked worktree export `GIT_DIR`,
which would otherwise send every git call to the pushing repository.

## Patched dependencies

`pnpm-workspace.yaml` lists four patches under `patchedDependencies`, created
with `pnpm patch` and `pnpm patch-commit`: the Domain patch, below, the Drizzle
patch, the workerd start patch and the RPC stub patch, the last three bullets of
this section.

- `patches/@alchemy.run__domain@2.0.0-beta.88.patch` patches the Domain host,
  `@alchemy.run/domain/src/DurableObjects.ts`, shared by the Cloudflare, Rivet
  and Effect Cluster adapters, and `Cloudflare/index.ts`, for one re-export,
  each in `src` and in `lib` JavaScript and declarations. beta.88 rewrote the
  host, so the patch was ported by hand, not reapplied. It holds two hunk
  groups, each with its own guard in `tools/vendored-repos/test` and its own
  retirement condition: queue lease ownership, and erasure and restore, which
  also unlists an erased object from its model's backfill directory. Its SHA-256
  is `56630788…` (`docs/guides/domain-jurisdiction-patch.md` section 2 holds
  every hash). A citation `@alchemy.run/domain/src/<file>:N` reads the
  installed, patched package; `packages/domain/src/<file>:N` in `repos/alchemy`
  reads upstream.
- The queue hunks check lease ownership. Upstream beta.88 drains a queue only
  from its alarm callback, reschedules a drain that finds the lease busy at the
  lease's expiry and hands on after a 5-second pass (`queue`,
  `packages/domain/src/DurableObjects.ts:571-640` in `repos/alchemy`), which the
  beta.84 to beta.87 patch did itself, so the wake and kick hunks are gone. It
  still deletes a processed row and the lease without asking whose lease it is
  (`:606`, `:609` there). The patch checks that the drain holds the lease before
  it starts a row, before it acknowledges one and before it releases the lease
  (`isHeldBy`, `acknowledge` and `release`,
  `@alchemy.run/domain/src/DurableObjects.ts:655-672`), and starts a new run at
  once when the lease was deleted rather than taken (`:707-716`). No check stops
  a row already started, so a row can run twice. `domain-erasure.test.ts` on
  local workerd shows a drain whose lease another drain took neither
  acknowledging its row nor releasing that lease, and a drain whose lease was
  deleted running its row again; each went red with its check reverted in the
  installed `lib` (measured on 2026-12-08). The in-process host's slow, overlap,
  takeover, stale owner, stored leases and cleanup Cause cases
  (`apps/backend/test/support/InProcessCloudflare.test.ts`) run the patched
  queue on its virtual clock, not on workerd, and the plants that remove a check
  turn them red ("Scope reliability claims" under "Durable onboarding
  workflows"). Those cases plant the successor's lease, a stored lease and each
  storage failure through the host's fault API (`HostQueues` in
  `apps/backend/test/support/InProcessCloudflare.ts`).
  `tools/vendored-repos/test/queue-wake-patch.test.ts`, which keeps its name,
  fails when the vendored `queue` stops deleting a processed row right after
  `process` or stops deleting its lease in an unconditional `ensuring`. Retire
  the queue hunks only after the unpatched upgrade passes those cases and the
  queue cases of `apps/infra/test/local/redelivery.test.ts` and
  `queue-faults.test.ts`. `WRITE_OWNER_LEASES` remains false during the reader
  phase (`@alchemy.run/domain/src/DurableObjects.ts:550`). The patch reads
  numeric and structured leases while writing numbers. Enabling structured owner
  leases needs a separate deployment and evidence that every host has compatible
  readers and no pre-patch invocation can still delete a successor's lease. A
  lease interval passing does not prove that an old external call ended. The
  supported generation-drain procedure is still a release gate. The patch cannot
  wake objects already stranded without an alarm; their owner-operated rearm
  procedure is separate work.
- Durable Object jurisdictions are upstream since beta.85, so the patch carries
  none: `DomainCloudflare.layerDurableObjects(options?)`
  (`packages/domain/src/Cloudflare/index.ts:689`),
  `Cloudflare.Workflows.layerDurableObjectEngine(options?)`
  (`packages/cloudflare/src/Workflows/DurableObjectEngine.ts:86`), one memoized
  Layer per set of options (`packages/domain/src/Cloudflare/index.ts:704-706`),
  and the local-workerd fallback for its known unsupported-jurisdiction error
  only (`packages/cloudflare/src/Workers/DurableObject.ts:249-259`), all in
  `repos/alchemy`. `apps/infra/test/local/domain-jurisdiction.test.ts` checks
  the factory paths on local workerd, which cannot show placement. Both
  deployable Onboarding entries select `eu` through it ("Durable onboarding
  workflows").
- The erasure hunks add Domain erasure, Pourover's own and not a backport:
  `DomainErasure` (`@alchemy.run/domain/src/DurableObjects.ts:5039`), from
  `layerErasure` (`:5110`) over the platform `makePlatform` built, which
  `DomainCloudflare.layerDurableObjects` uses, with the same seven calls,
  signatures and answers as on beta.87: `eraseHistory`, `purgeInbox`,
  `eraseView`, `seenThrough`, `advanceVersion`, `lastEventThrough` and
  `seedView`. `@alchemy.run/domain/Cloudflare` re-exports them. Each hosted
  model's aggregates, policies, views and directory walk are kept in a record
  under a symbol key of the platform (`HostedNamespaces`, `:4074-4097`), so they
  reach the routes of the model's one class.
  `docs/guides/domain-jurisdiction-patch.md` section 5 describes each call with
  its lines; in short: `eraseHistory` deletes one aggregate's events, receipts,
  their `aged:` retention index rows and undelivered outbox rows through a seq
  in one storage transaction, through upstream's `whenFree`, keeps its state and
  version, answers `Behind` below the seq, and cancels the scheduled commands it
  names, or every one in the state `cancelAllScheduledInState` names, deleting
  each one's `scheduled:` token, `armed:` arming and index rows. A receipt is
  read in either stored form. In the state `unlistInState` names, it deletes
  `bf:id` and sets the id-free `registered` flag and `bf:unlisted` mark in that
  transaction, then walks the instance's directory row out and, for each unkeyed
  policy of the model that reads the aggregate, marks the policy object and
  walks its row out, because beta.88 lists each policy object under its source
  stream. A listing in flight when the erase commits, or one that fails,
  schedules a durable `domain:takeback` job in the transaction that sees the
  mark; its payload holds the row's source and id until a walk succeeds, and a
  failed walk is redelivered 2 seconds later, doubling, then hourly, never
  dropped, each failure logged with the row's `source` and no id. Every other
  write of `bf:id` goes through `keepId`, which writes nothing once the mark is
  set. `purgeInbox` deletes an unkeyed policy's undelivered rows for one source
  and keeps its `seen` markers; `eraseView` deletes a View key's input rows
  through a seq, keeps its snapshot as a tombstone and, in the unlisting state,
  unlists the key and closes its sockets; `seenThrough`, `advanceVersion`,
  `lastEventThrough` and `seedView` serve `reapply`, `seedView` now setting the
  snapshot's `last` position too. `CaseStoreLive` calls `eraseHistory`,
  `purgeInbox` and `eraseView`, and `CaseReapply` all seven
  (`apps/backend/src/onboarding/CaseStore.ts`).
  `apps/infra/test/local/domain-erasure.test.ts` covers it on local workerd,
  under both the EU and the unrestricted factory, 300 events past the 128-key
  delete limit included; local workerd enforces neither that limit nor
  jurisdictions. Its 21 beta.87 cases keep a counterpart each, twelve are new,
  and it passed 33 of 33 in each of five runs alone with the workerd start patch
  (measured on 2026-12-08). Its cases read which named object holds a text from
  each object's SQLite file (`apps/infra/test/local/objectsHolding.ts`).
  `tools/vendored-repos/test/domain-erasure-patch.test.ts` counts the words an
  upstream erasure API would use (`erase`, `rewrite`, `purge`, `forget`,
  `compact`, `redact`, `prune`, `truncate`, `restore`, `rewind`,
  `advanceVersion`, `seenThrough`, `lastEventThrough`, `unlist`, `unregister`,
  `seed` and `seedView`) in each of the vendored host's files, the platform
  contract and the backfill, and fails when a count differs from its reviewed
  list, which says why beta.88's `Domain.Rewrite`, `Domain.Compaction`,
  retention pruning, `seed` and the D1 key store's restore are none of them. It
  also pins the backfill formats and registration lines the unlisting restates,
  the order the View erase relies on (each View's row staged before every
  policy's, rows drained in key order), the upstream lines that write each key
  the erase reads, every writer of the backfill id, and a reviewed list of every
  storage key the host and the backfill spell, each marked erased, kept,
  id-free, backfill-only, unused or not a key; seven self-tests run the checks
  on planted copies. A key built with none of the spellings it scans passes it,
  and its likeliest miss is a key inside an object literal that a `put` later
  takes by name (`docs/guides/domain-jurisdiction-patch.md` section 6). Retire
  the erasure hunks only once an upstream API with all seven calls passes every
  case in `domain-erasure.test.ts`, both `case-erasure-ledger.test.ts` files
  (`apps/infra/test/local` and `apps/backend/test/onboarding`) and
  `account-deletion.test.ts`.
  `packages/onboarding/test/Onboarding.model.test.ts` holds the other side:
  every View of the model mirrors `ClientOnboarding` alone, keyed by it, with
  `events` declared and empty and its state; every policy is unkeyed; and no
  projection reads the aggregate. `CaseStore` erases every View and purges every
  policy, and the patched calls die for any other shape, so a keyed policy or an
  emitting View would make every erase die and redeliver forever. That test
  fails in `pnpm check` instead.
- The registration hunk retired with beta.88. beta.87 listed an instance before
  deciding, so a command `decide` rejected stored the commanded id; the hunk
  listed only after an accepted commit. beta.88 does that upstream: it stores
  the listing in the commit's own transaction and a job that retries a failed
  listing every 2 seconds, and returns a rejection before any transaction
  (`listAfterCommit` and `commitOnce`,
  `packages/domain/src/DurableObjects.ts:1078-1083`, `:1361-1363` in
  `repos/alchemy`). `domain-erasure.test.ts`, "a rejected command stores
  nothing, so upstream lists only an instance that committed", passes on the
  unpatched registration code (measured on 2026-12-08). Its guard,
  `domain-registration-patch.test.ts`, was deleted. The `bf:unlisted` mark moved
  into the erasure hunks. The beta.87 gaps "an instance whose only accepted
  commit failed to list stays unlisted" and "a take-back that fails is never
  retried" are closed by upstream's retry and the take-back job.
- The read-validation hunks retired with beta.88. beta.87 judged an `events`
  read only on the entries it sent, so a View that emits none let any reader
  follow any key. beta.88 judges the key's current state when the history sends
  nothing, on the RPC and the live path (`withCaughtUp`,
  `packages/domain/src/Api.ts:661-701`, and `markCaughtUp`,
  `packages/domain/src/Watch.ts:152-170`, in `repos/alchemy`).
  `tools/vendored-repos/test/domain-read-validation-patch.test.ts` runs a small
  model with a non-emitting View and a Stream on `Domain.InMemory`, unpatched,
  and goes red with upstream's judgement of an empty history removed from the
  installed `lib/Api.js` (measured on 2026-12-08); it covers the RPC path, and
  `ClientProgress.test.ts` and
  `apps/infra/test/local/case-erasure-ledger.test.ts` refuse a foreign `events`
  read on both transports. For a key with a history, upstream judges each sent
  entry's own state rather than the current state first, which Pourover's
  key-only `validate` does not notice.
- Every snippet guard refuses an anchor that occurs more than once in the
  vendored source (`ambiguousAnchors` in
  `tools/vendored-repos/test/support/ambiguousAnchors.ts`), because a presence
  or order check on a duplicated anchor can read a copy that is not the code it
  guards.
- The `lib` files are tsrs's emit of the patched `src`, which reproduces the
  published `lib` of both modules from the unpatched `src` byte for byte, apart
  from the trailing `sourceMappingURL` line, declarations included (measured on
  2026-12-08 with tsrs `7.1.0-beta.tsrs2`; upstream built with
  `7.1.0-beta.tsrs3`). `docs/guides/domain-jurisdiction-patch.md` gives the
  build (section 2), the hunks (section 5) and each retirement condition
  (section 6).
- The hunk groups retire separately. The Domain patch is keyed by the exact
  version, and pnpm refuses to install an unused patch, so every
  `@alchemy.run/domain` bump must re-create or delete it.
- `apps/infra` depends on `@alchemy.run/domain` at runtime, not as a
  devDependency, because `apps/infra/src/providers.ts` merges
  `DomainCloudflare.providers()` into every stage's providers.
- The `@alchemy.run/domain` manifest still blocks `./internal`
  (`packages/domain/package.json`), and nothing needs it: the host lives in the
  Domain package and imports its neighbours by relative path.
- The vendored-version check above is unaffected: no patch changes a version,
  and `@alchemy.run/domain` is compared against `repos/alchemy` like every other
  pin. The retirement tests read `repos/alchemy`, so they rely on that check to
  keep the vendored copy at the installed version.
- `patches/@alchemy.run__drizzle@2.0.0-beta.88.patch` lets every stack that
  declares `Drizzle.Schema` over existing migrations plan. Since beta.85,
  `detectDrift` copies `out` into an absolute temporary folder and upgrades the
  copy with `drizzle-kit up` (`makeTempDirectoryScoped` and `upgradeFolder`,
  `packages/drizzle/src/Schema.ts:531-534`, `:428` in `repos/alchemy`).
  drizzle-kit's `up` lists each snapshot as `join(out, …)` and reads it at
  `./${path}` (`prepareOutFolder` and `validateWithReport`,
  `repos/drizzle-orm/drizzle-kit/src/utils/utils-node.ts:116-118`, `:324`), so
  an absolute folder resolves under the working directory. A plan of `Pourover`
  `prod` failed with `DrizzleKitFailed` and an ENOENT on
  `.//tmp/alchemy-drizzle-…/snapshot.json` (measured on 2026-11-13); `dev` and
  the deployed test stacks with a database take the same path (inferred from
  source, not planned). One hunk hands `up` the folder relative to the working
  directory, through the provider's own `relativeOut`, in `src` and `lib`
  (`@alchemy.run/drizzle/src/Schema.ts:428-430`, as patched). The `lib` line is
  written by hand with the same text as `src`, because the statement has no type
  syntax; unlike the Domain patch, it is not rebuilt with tsrs. `regenerate`
  upgrades the real `out` through the same function, so it is covered too. The
  patch is on Alchemy's side because drizzle-kit carries the read in three
  bundles (`cli.mjs`, `cli.js`, `bin.cjs`) and ships no source.
  `tools/vendored-repos/test/drizzle-up-path-patch.test.ts` fails when the
  vendored `upgradeFolder` stops calling `up` with the folder it was given, or
  the vendored drizzle-kit stops reading at `./${path}`. Retire the patch when
  either holds, and only once
  `pnpm --filter @pourover/infra run plan --stage prod`, with `MAIL_FROM` set,
  computes a plan without it. Like the Domain patch, it is keyed by the exact
  version, so every `@alchemy.run/drizzle` bump must re-create or delete it. The
  beta.88 patch is byte for byte the beta.87 one, because beta.88's published
  `Schema.ts` and `Schema.js` carry the same lines at the hunk (SHA-256
  `4cc7c732…`, measured on 2026-12-08).
- `patches/@alchemy.run__cloudflare-runtime@2.0.0-beta.88.patch` makes a local
  workerd start that dies after a compatibility notice start again. Since
  beta.88 Alchemy's default compatibility date is `2026-11-17` while it still
  adds `new_module_registry` to every Worker, so every workerd prints a notice
  that the flag became the default. Alchemy's `classifyWorkerdError` takes that
  first `service <name>:` line for a fatal configuration error, and `serve`
  retries only a `SystemError`, so a workerd that then dies with `SQLITE_BUSY`,
  which two Workers of one stack starting together over the shared Workflows
  storage can cause, is never started again; the dev server still reports it
  ready and every request to it fails
  (`packages/cloudflare-runtime/src/core/workerd/Workerd.ts:263-267`, `:647-657`
  in `repos/alchemy`). The one-line hunk skips the notice line, in `src` and in
  the published `dist`, whose line is written by hand. It never reaches a
  deployed Worker: no module of the package is in any bundle the `prod` stack
  builds (measured on 2026-12-08). With it, `domain-erasure.test.ts` passed five
  runs in a row, three after a retried `SQLITE_BUSY` death, and
  `domain-jurisdiction.test.ts` five (measured on 2026-12-08); without it, local
  workerd files whose stack starts two or more Workers that host a Domain model
  fail often. `tools/vendored-repos/test/workerd-notice-patch.test.ts` ties the
  patch to the vendored version, fails when the hunk no longer applies as
  reviewed, and fails when upstream stops causing the failure; retire the patch
  then, and only after both files pass five runs in a row without it
  (`docs/guides/workerd-start-patch.md`). Taken as a patch on 2026-12-08; the
  owner may prefer to wait for upstream, where the classifier is still to be
  reported.
- `patches/@alchemy.run__cloudflare@2.0.0-beta.88.patch` makes Alchemy's Durable
  Object stub take a new stub after any failed call when it has `renew`, not
  only after a placeholder reset (`makeRpcStub`,
  `packages/cloudflare/src/Workers/Rpc.ts:83-90` in `repos/alchemy`).
  Cloudflare's "Error handling" page for Durable Objects says many exceptions
  leave a stub broken, failing every later call at once, and to create a new
  stub for any later request. Domain's `unwrapDefects` retries a call between
  objects on the same stub for about a minute (`TRANSIT_RETRY`,
  `packages/alchemy/src/Workers/ObjectHost.ts:179-200` in `repos/alchemy`), so
  after workerd reset a policy all 35 retries failed at once and the delivery
  landed only after the caller's alarm callback retried, about 95 seconds after
  the fault: `apps/infra/test/local/redelivery.test.ts`, "aggregate outbox",
  failed (measured on 2026-12-08). The patch changes `src`, which Worker bundles
  take, and `lib`, which Node takes; the `lib` lines are written by hand and
  equal tsrs's emit of the patched `src`. It runs in every deployed Worker, on
  failure paths only. A renewed stub names the same name or id in the same,
  already placed, namespace, and the repeat it allows earlier, a call whose
  answer was lost after it committed, the caller's redelivery already made on a
  new stub (`docs/guides/rpc-stub-patch.md` section 4).
  `tools/vendored-repos/test/rpc-stub-renew-patch.test.ts` fails when the
  replaced condition, the placeholder retry, the three `renew` callers or
  `unwrapDefects`'s retry change, or when the patch's version differs from the
  vendored one. Retire it when upstream renews after any failed call or
  `unwrapDefects` takes a new stub per try, and keep it deleted only when the
  aggregate-outbox case passes five runs in a row without it. Like the others,
  it is keyed by the exact version, so every `@alchemy.run/cloudflare` bump
  re-creates or deletes it.

## Effect design skill and anti-slop rules

Two things are vendored from `k-mistele/anti-slop`, a fork of
`dmmulroy/anti-slop`, at commit `5360c123dfe89a20edab7b277099dd423247a8dd`: the
lint plugins in `tools/oxlint/anti-slop/` and the `effect-program-design` skill
in `.agents/skills/effect-program-design/`, which
`.claude/skills/effect-program-design` links to. Both are copied byte for byte,
and each carries the fork's MIT `LICENSE` beside it, the one file added to
either (`UPSTREAM.md`, "Deviations"). A test in `tools/vendored-repos` fails
when a folder that holds an `UPSTREAM.md`, or that one names by its path from
the repository root, has no `LICENSE`. `tools/oxlint/anti-slop/UPSTREAM.md`
records the source, what is enabled and how to update. Never edit either copy in
place; a local change is a deviation that `UPSTREAM.md` must list.

Pourover's own skill, `.agents/skills/proving-loop/`, linked from
`.claude/skills/proving-loop`, is loaded before you run tests to prove a change
or report a test result.

- **Load the skill before writing or reviewing Effect code** in `apps/backend`,
  `apps/infra`, `packages/*` and `tools/*`: `SKILL.md` first, then only the
  references the task touches. A brief that delegates Effect work names the
  skill, this section and the commands that check the work, `pnpm lint <paths>`
  and `pnpm typecheck`, so the delegate starts from the same rules.
- **This file wins where the two differ.** The skill's own "Source rule" puts
  the nearest `AGENTS.md` first. On 2026-11-15 the owner adopted the skill's
  rules on tests, services and operation inputs; the first three bullets say
  what still differs there. The departures after them bind until the owner
  changes them; each is a decision to make, not an oversight. Each names what
  pins it, a lint rule, a test or a suppression, or says what nothing pins.
  - **Where tests live.** The skill's rule holds since 2026-11-15: every test,
    fake and test helper lives in its workspace's `test/` directory ("File
    naming"). Two things stay where they are. `apps/www-*` keep their tests
    beside the code, as Effect UI's testing guide puts them
    (`repos/effect/ai-docs/src/90_ui/10_testing/10_story.ts:13-14`), with
    `src/testing/**`. The recording Worker entries (`auth/recording/worker.ts`,
    `onboarding/recording/worker.ts`) are deployable entries for the test
    stacks, not fakes, and `apps/infra/.oxlintrc.json` keeps them out of every
    stage. Pinned: `pourover-test-placement/in-test-folder` refuses a test file
    outside its workspace's `test/`, or outside `src/` in an `apps/www-*` app
    ("File naming"), except the vendored suites under `tools/oxlint/anti-slop/`,
    which stay beside their rules, as upstream lays them out (that copy is byte
    for byte, above), and which lint does not read, so the rule does not cover
    them. The `apps/www-*` `vitest.config.ts` files include only
    `src/**/*.test.ts`, and `tools/oxlint/vitest.config.ts` only
    `test/**/*.test.ts`. Nothing pins that a test sits at the path of the module
    it tests; that stays in review.
  - **How a service is written.** The skill's service pattern holds since
    2026-11-15 ("Effect endpoint composition"): `make` in the `Context.Service`
    options and `static readonly layer = Layer.effect(this, this.make)`. Two
    things differ. A constructor that is generic in its requirements is a
    `static readonly make` in the class body, because the option drops its type
    parameters, and its `layerWith` takes the effect that declares the binding,
    so a test passes a stub (`ActorLookup.layerWith(bindAuthWorker)` in
    `apps/backend/test/api/Authentication.test.ts`). And the `Live` suffix stays
    on layers that are not a service class's own: `<Group>ApiLive` for an
    `HttpApi` group, `<Noun>Live` for the implementation of an Alchemy Domain
    block or middleware, as Alchemy's Domain docs name them, such as
    `SessionLive` and `CaseStoreLive`, `AuthenticationLive`, and composition
    constants such as `onboardingLive`. Pinned: `tsrs --build` fails a generic
    constructor in the options with TS2339, `Authentication.test.ts` builds
    `layerWith` over a stub, and `pourover-effect-services/live-suffix`
    (`tools/oxlint/pourover/effect-services.ts`) fails a `<X>Live` constant or
    static field built over a `Context.Service` class declared in the same file.
    A service class imported from another file,
    `Function.pipe(…, Layer.effect(X))` and `Layer.provide(X.layer, …)` pass it
    ("Linting and formatting").
  - **Operation inputs.** The skill's rule holds since 2026-11-15: a service
    operation takes one named input object, as
    `onboarding.submit({ userId, commandId })` does. The one reading here is
    that a lone domain record, a Schema struct or tagged union, is that object,
    so `ledger.record(request)` takes its `CaseErasureRequest` as it is. A
    Domain command already takes one. Pinned:
    `pourover-effect-services/one-input` fails an operation with two or more
    parameters, or a rest parameter, in a `Context.Service` class's service type
    written in the same file. A service class bound to a `const`, a service
    typed only from its `make`, an operation typed `((a, b) => …) | undefined`
    and a member an interface inherits pass it. It counts parameters only, so
    whether a lone parameter is a domain record or a primitive that should be a
    named field stays a review rule.
  - **Construction and imports.** The skill's examples write
    `new AppNotFound({ slug })` and `import { Effect } from "effect"`. Here a
    Schema class is built with `.make(...)` and Effect modules are namespace
    imports ("Linting and formatting"). Pinned: `effecttsgo/new-schema-class`,
    the `newSchemaClass` build diagnostic,
    `pourover-effect-imports/namespace-imports` and
    `effecttsgo/prefer-namespace-import`.
  - **`orDie`.** The skill forbids `orDie` on initialization failures, config
    loading and platform errors kept only to simplify a signature
    (`references/SERVICES_LAYERS.md:151`, `references/CONFIG_SECRETS.md:106`,
    `references/PLATFORM.md:198` under `.agents/skills/effect-program-design`),
    not everywhere. Here a Domain policy handler also dies on every failure,
    because that is how a policy asks for redelivery ("Durable onboarding
    workflows", "Persist intent through the outbox"). Pinned: the policy tests
    that redeliver a failed delivery, such as
    `packages/onboarding/test/AccountWrite.test.ts`, and
    `apps/infra/test/local/redelivery.test.ts` on local workerd.
  - **Providing a captured service.** The skill leaves every dependency in `R`
    and provides its Layer once. Here a Worker's init reads what a later request
    or a cron needs and closes over it ("Effect endpoint composition"), so a
    service read at init is provided per call in four places. Each carries an
    `anti-slop/no-reprovide-ambient-service` suppression that says so:
    `apps/backend/src/mail/MailerCloudflare.ts`,
    `apps/backend/src/onboarding/ReminderRecorder.ts` and the Action inits in
    `apps/infra/test/auth.test.ts` and `apps/infra/test/onboarding.test.ts`.
  - **Waits in workerd, browser and deployed tests.** The skill bans real sleeps
    and polling as synchronisation (`references/TESTING.md:112-114`, `:249`). A
    case that checks only timing, such as a lease, a retry schedule or a case
    timer, runs on the in-process host's virtual clock
    (`apps/backend/test/support/InProcessCloudflare.ts`) or a `TestClock`, not
    on local workerd. A local workerd case is for what only workerd shows, one
    case per mechanism: an isolate reset, a real crash or process restart, a
    socket, or real Durable Object storage. Such a case, a browser case and a
    deployed suite may poll and retry on real time, because Alchemy's alarm
    scheduler, the browser and Cloudflare's edge run in another process, which a
    `TestClock` does not drive (inferred); "Test cleanup and isolation" keeps
    those waits. Only nine files under `apps/infra/test` may call `Effect.sleep`
    or `Effect.delay`, each for the wait named beside it:
    - `apps/infra/test/auth.test.ts`: KV's one write a second to one key;
    - `apps/infra/test/auth-hyperdrive-rotation.test.ts`: a 2-second poll for
      Hyperdrive's credential switch;
    - `apps/infra/test/client-maintenance.test.ts`: batches of three answers 2
      seconds apart until the deployed ingress answers steadily;
    - `apps/infra/test/onboarding.test.ts`: an activity 8 seconds after the
      start, and 30 seconds for late reminders to reach the recorder's KV;
    - `apps/infra/test/browser/onboarding/worker.ts`: a 3-second account write
      that keeps the finishing screen up;
    - `apps/infra/test/local/backoffice.test.ts`: past the real 3-second key
      fetch deadline after an interrupted request;
    - `apps/infra/test/local/backoffice/auth/worker.ts`: a 5-second native call
      stall, past the 2-second deadline the gateway fixture gives
      BackofficeGateway;
    - `apps/infra/test/local/backoffice/keys/worker.ts`: stalled and slow key
      fetches, whose pending timer keeps workerd's request open;
    - `apps/infra/test/local/redelivery/worker.ts`: account writes held for a
      scripted time, so the real alarm retries and lease meet them.

    A poll that advances only the in-process host's virtual clock or a
    `TestClock`, such as the fast driver's `until`
    (`apps/backend/test/scenarios/fastDriver.ts`), passes no real time and
    cannot race the machine, so it is allowed in any test. The shared world's
    `holdUntil` (`apps/backend/test/scenarios/retention/RetentionWorld.ts`)
    polls on whichever clock hosts it: virtual in fast mode, real in full mode,
    which no check runs. That departs from the skill, which bans polling loops
    outright (`references/TESTING.md:112-114` under
    `.agents/skills/effect-program-design`). It is a default taken on
    2026-11-22, pending the owner's word, and no check tells a virtual poll from
    a real one. Bound it by virtual time, as `until` does. Where the test itself
    releases the step, a `Latch` or `Deferred` says so more plainly than a poll.
    One local workerd fixture polls on a `setTimeout` Promise under its own
    suppressions, `apps/infra/test/local/domain-erasure/probe.ts`. Three tests
    elsewhere wait on real time, each under a suppression that says why:
    `tools/client-maintenance/test/ClientMaintenance.test.ts`, whose fake
    ingress holds a preview open while the test sends the real CLI process
    Ctrl-C, and `tools/proof/test/HeavyRunLock.test.ts` and
    `tools/proof/test/killed-run.test.ts`, whose real runner processes judge the
    heavy-run lock by its age in wall-clock time. Two test helpers do too, under
    the same kind of suppression: the fake PlanetScale call in
    `tools/teardown/test/support/world.ts`, which stays open in the real
    teardown child process while the test signals it, and
    `tools/proof/test/support/holdLock.ts`, a real runner process that holds the
    lock for a wall-clock time. Pinned: the root `.oxlintrc.json` turns on
    `no-restricted-properties` for `Effect.sleep`, `Effect.delay` and
    `page.waitForTimeout` in every `*.test.ts` and `*.spec.ts`, every `.ts` file
    under a `test/` folder, every file under `src/testing/` and any
    `src/vitestSetup.ts`, which no web app has today, with a message that names
    the in-process host, and `apps/infra/.oxlintrc.json` turns it off only for
    the nine files above, by name.
    `tools/oxlint/test/pourover/effect-services-lint.test.ts` refuses a sleep in
    an unlisted local workerd test or fixture, an unlisted browser fixture and a
    test directly under `apps/infra/test`, and passes it in two listed files. So
    a new file that sleeps fails lint until it joins the list on purpose. The
    rule matches the member `Effect.sleep` or `Effect.delay` only, so an aliased
    `Effect` namespace, `Clock.sleep`, `Schedule.spaced`, a `Schedule`-driven
    retry and polling on real time pass anywhere, and a sleep a `TestClock`
    drives is refused as well.

  - **Spans.** The skill gives every public operation a stable
    `Effect.fn("domain.operation")` or an `Effect.withSpan`
    (`.agents/skills/effect-program-design/SKILL.md:141-142`). Here
    `Effect.fnUntraced` is as accepted as `Effect.fn`: `apps/*/src`,
    `packages/*/src` and `tools/*/src` hold 111 `Effect.fnUntraced`, 51 named
    `Effect.fn` and 20 unnamed ones (measured on 2026-11-17 with `rg -o`).
    Pinned: `"effectFn": ["span", "untraced"]` in `tsconfig.base.json` lets
    `effecttsgo/effect-fn-opportunity` accept either.
  - **Layers as construction arguments.** The skill's constructors take only
    plain values, never a Layer (`references/SERVICES_LAYERS.md:51-52`,
    `:145-146`). The Worker entry constructors, `onboardingLive`,
    `composeOnboardingWorker`, `authWorkerImplementation`, `composeAuthWorker`,
    `backofficeGatewayImplementation` and `composeAuth`, still take Layers, and
    whether they move is not decided ("Effect endpoint composition"). Pinned:
    `tools/oxlint/test/layer-arguments.test.ts` parses every source under a
    workspace's `src` that holds the text `Layer`, tests left out, lists each
    function, method and constructor with a parameter whose type names
    `Layer.Layer`, and holds the list equal to these six and to the sites
    outside the departure, which is written about Worker entry constructors (a
    default taken on 2026-11-19, pending the owner's word). They are the
    teardown CLI's four, in `tools/teardown/src`, and one www-app test helper.
    `ReadOnlyAccount` and `WritingAccount` wrap the account Layer they were
    handed in a nominal class, so that a command runs only against the account
    its flags confirmed. `releasing` wraps the state store Layer so that one
    destroy plan reads a `protect` row as `destroy`. `Destroyer.make` takes the
    providers and that state store as Layers, because it builds each stack by
    name over them. The helper `clientOnInMemory`
    (`apps/www-app/src/testing/hostedOnboarding.ts`) hosts the onboarding model
    on `Domain.InMemory` under a test's `Session`. It cannot see a Layer behind
    a type alias, such as `AuthWorkerEntry<R>` in
    `apps/infra/src/composeAuth.ts`, an interface field or a generic bound
    (`<T extends Layer.Layer<…>>`), `Layer.Any`, `typeof` a Layer value, a
    return type, or a test file.
  - **Config that degrades.** The skill fails malformed supplied config
    (`references/CONFIG_SECRETS.md:43`, `:106`). Seven reads log a malformed
    value and fall back to the safe, off state instead, so a typo disables a
    feature rather than failing the deploy: `readAccountResolution`
    (`apps/backend/src/onboarding/AccountStatus.ts`, to `retry`),
    `readClientMaintenanceCapability`
    (`apps/backend/src/onboarding/maintenance/MaintenanceAdmission.ts`, to no
    capability), `readAccountWriteKey`
    (`apps/backend/src/auth/AccountWriteKey.ts`, to no key), the reminder links'
    `PUBLIC_APP_URL` (`apps/backend/src/onboarding/ReminderMail.ts`, to no
    links), two reads in `apps/backend/src/access/BackofficeAccess.ts`, and
    `readBackofficeSetup` (`apps/infra/src/Backoffice.ts`, to no backoffice).
    Pinned: `apps/backend/test/onboarding/AccountStatus.test.ts` ("retries a
    not-onboardable account unless ACCOUNT_RESOLUTION is record", "treats an
    empty ACCOUNT_WRITE_KEY as no key"),
    `apps/backend/test/access/BackofficeAccess.test.ts` ("keeps invalid values
    optional") and `apps/infra/test/node/backoffice-setup.test.ts`. The
    `PUBLIC_APP_URL` and capability fallbacks have no test of a malformed value.
  - **Effects run from Better Auth and Vitest callbacks.** The skill does not
    call `Effect.runPromise` inside services
    (`references/SERVICES_LAYERS.md:149`). Better Auth calls its mail senders
    and its logger outside any Effect, and Vitest calls a reporter's
    `onTestRunEnd` the same way, so four adapters run Effects from those
    callbacks: `Effect.runPromiseWith` in
    `apps/backend/src/auth/sendingAuthMail.ts` and
    `apps/backend/src/auth/MailRecorder.ts`, which capture their context,
    `Effect.runSyncWith` in `packages/auth/src/AuthLogger.ts`, and
    `Effect.runPromise` in `tools/proof/src/HookTimingReporter.ts`, once per run
    over `NodeServices.layer`. None is a `Context.Service`. Pinned:
    `sendingAuthMail.test.ts` and `MailRecorder.test.ts` in
    `apps/backend/test/auth`, `packages/auth/test/AuthLogger.test.ts`, and
    `tools/proof/test/HookTimingReporter.test.ts`, and the `runLocal` case in
    `tools/proof/test/LocalRun.test.ts` that records each file's hook timings.
    `pourover-effect-runtime/sanctioned-run-sites` fails an `Effect.run…`
    anywhere else outside tests, and
    `tools/citations/test/run-sites-map.test.ts` holds its `allowed` list equal
    to the source files this bullet names, so a new site joins both in one
    change ("Linting and formatting").
  - **References that do not apply.** `PLATFORM_NODE.md` covers a Node process
    edge, which only `tools/*` have; Workers get their platform from Alchemy.
    `EFFECT_ATOM.md` covers React state; the web apps are Effect UI ("Effect UI
    web apps"). No code uses Redis.
- **The anti-slop rules are all on, at `error`.** `anti-slop` has 20 rules and
  `anti-slop-effect` has 7; the root `.oxlintrc.json` lists them. Fix a finding
  in the rule's own terms before suppressing it:
  - `_tag` is never written in a type. Select a member of a tagged union with
    `Types.ExtractTag<U, "A">` or `Types.ExcludeTag<U, "A">`
    (`repos/effect/packages/effect/src/Types.ts:165`, `:201`), or with
    `typeof U.cases.A.Type` for a `Schema.TaggedUnion`. Type a helper that logs
    `error._tag` with the errors its callers pass, not
    `{ readonly _tag: string }`.
  - `_tag` is never written in an object literal, a Schema field map included. A
    closed tag is `Schema.TaggedStruct`; a tag read off an unknown value for a
    log line is `Predicate.hasProperty(value, "_tag")` with
    `Predicate.isString`. The two `Schema.tagDefaultOmit("Case")` structs keep a
    suppression, because their wire form omits the tag ("Contract evolution").
  - A ternary, `??`, `||` or `&&` is never spread. Bind the value first, or use
    `Array.fromNullishOr` or `Array.fromOption`, whose spread is a call.
  - A broad `Effect.catch` never branches on the error's tag. Use
    `Effect.catchTag`, or `Effect.catchIf` with a refinement. Order matters: a
    handler that fails with a new tagged error before a broad catch has that
    error caught too (`answer` in `apps/infra/test/onboarding.test.ts`).
  - A ternary nests at most two deep (`anti-slop/max-ternary-depth`).
- **Type-safety rules from `@cloudflare/oxlint-config` are on, not the preset.**
  The root `.oxlintrc.json` turns on its built-in `switch-exhaustiveness-check`,
  the five `no-unsafe-*` rules, `use-unknown-in-catch-callback-variable`,
  `only-throw-error`, `no-misused-promises`, `no-non-null-assertion`,
  `no-self-compare` and `no-promise-executor-return`, and turns the
  `no-unsafe-*` rules off in tests, as the preset does. The package itself is
  not installed: its rule plugin is nkzw's copy of anti-slop, which this
  repository already runs, and the rest clashes with namespace imports and the
  pinned Oxlint. `tools/oxlint/anti-slop/UPSTREAM.md`, "Cloudflare config",
  records what was taken, what was left off and why. Narrow an `any` from a
  foreign type before it reaches a typed binding; a suppression names the
  foreign type.
- **Every Effect language service rule is on but five.** `anti-slop`'s own setup
  turns every `@effect/tsgo` rule to `error` except
  `missing-pipeable-signature`. Here the `strict` preset's 100 rules, but for
  `unstable-api-usage`, and 51 named ones are on. 42 of the named ones were
  turned on on 2026-11-15: 17 had no finding, and 25 had 1,972 findings, all
  cleared (`tools/oxlint/anti-slop/UPSTREAM.md:89-91`). Four outside the preset
  stay off. `api-stability-leak` reports every exported type that names an
  `effect/unstable/*` API, which the HTTP API, RPC and platform layers here all
  do, 1,262 findings on 2026-11-15; it stays off by the owner's decision.
  `missing-pipeable-signature` stays off, as in the fork. `prefer-barrel-import`
  is the opposite of namespace imports. `prefer-schema-over-json` is deprecated
  for `global-json` and `global-json-in-effect`
  (`node_modules/@effect/tsgo/README.md`, the rule table), which are on.
  `unstable-api-usage`, which the preset holds, stays off in oxlint ("Lint
  warnings fail" below). `apps/infra/.oxlintrc.json` turns `async-function` off
  for `test/browser/**`, because Playwright's test, fixture and page callbacks
  are async functions by its API. The rules ask for these forms:
  - Effect's `Array` and `String` functions instead of native array and string
    methods (`prefer-effect-array`, `prefer-effect-string`), data-first, as
    `Array.map(xs, f)`, and a chain as
    `Function.pipe(xs, Array.filter(p), Array.map(f))`. Since Effect 4.2,
    `String`'s search and slice functions take both forms,
    `String.includes(text, token)` and `String.includes(token)(text)`
    (`repos/effect/packages/effect/src/String.ts:566-570`). Never pass one
    point-free as a callback: a second argument picks the data-first form. A
    lookup returns an `Option`: `Array.findFirst` and `Array.findFirstIndex`
    (`repos/effect/packages/effect/src/Array.ts:1724-1809`), and
    `String.indexOf`, `String.lastIndexOf`, `String.match` and `String.charAt`
    (`repos/effect/packages/effect/src/String.ts:700-839`).
  - `effect/Function` as a namespace import too,
    `import * as Function from "effect/Function"` (`prefer-namespace-import`).
  - A service key that is its module's path under the workspace's package name,
    with the class name after it when the two differ:
    `@pourover/backend/auth/ActorLookup`,
    `@pourover/backend/api/Forward/AuthForward` (`deterministic-keys`).
  - JSON through Schema:
    `Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))` and its decode,
    with `{ space: 2 }` for indented output (`fromJsonString`,
    `repos/effect/packages/effect/src/Schema.ts:9836-9845`).
    `Schema.UnknownFromJsonString` is `@internal` (`:9846-9847`); do not use it.
  - `DateTime` for time; a fixed `Date` that a foreign interface needs is
    `DateTime.toDate(DateTime.makeUnsafe(…))`. A random id is the `SecureRandom`
    service's `uuidV4()` (`effect/crypto/SecureRandom`), which Alchemy's Worker
    platform provides as `SecureRandom.layerWebCrypto`
    (`repos/alchemy/packages/alchemy/src/Workers/Workerd/WorkerBridge.ts:56`); a
    Node tool provides that layer itself (`tools/pr-media/src/main.ts`).
  - An explicit `concurrency` option on every `Effect.all` and `Effect.forEach`
    (`missing-concurrency-option`, on since 2026-11-18). Both run one effect at
    a time without it, so each of the 232 calls it found then got
    `{ concurrency: 1 }`, which keeps that order; the policies rely on it ("Let
    the aggregate decide the race"). Choose a number or `"unbounded"` only where
    the effects are independent and their order does not matter.
  - `Effect.provide([a, b])`, an array, instead of `Layer.mergeAll`
    (`provide-merge-all-to-array`). `strict-effect-provide` reports no such
    call, so the five exceptions on calls rewritten to the array form were
    removed on 2026-11-15 as unused directives. `Effect.map` next to
    `Effect.mapError` is `Effect.mapBoth` (`map-map-error-to-map-both`).
  - `Schema.is(Class)(value)` instead of `instanceof` for a Schema class
    (`instance-of-schema`). It is looser: it accepts another class with the same
    tag and fields, and rejects a plain object (measured on 2026-11-15 with two
    `Schema.TaggedError` classes). `isKnown` in
    `apps/infra/test/domain-placement/Lifecycle.ts` keeps `instanceof` under a
    suppression, because `domain-placement-lifecycle.test.ts` spoofs a class
    that must stay unknown.
  - A suppression only where a foreign interface requires a Promise-returning or
    synchronous callback outside any Effect, named in the reason: a Better Auth
    hook or adapter, a Drizzle transaction callback, Durable Object storage, a
    `ReadableStream` source, a `pg` client fake, Playwright page code, or a
    plain Workers module's `fetch`. The 2026-11-15 change added 85 directives,
    most for `async-function`, `new-promise`, `global-json`, `global-date` and
    `global-timers`. `node-builtin-import` is suppressed in
    `tools/oxlint/pourover`, whose rule visitors are synchronous ("Linting and
    formatting"), and in
    `tools/client-maintenance/test/ClientMaintenance.test.ts` and
    `tools/pr-media/test/PrMedia.test.ts`, because `NodeHttpServer.make` takes
    Node's `createServer`.
  - `assert(Exit.isFailure(exit))` stays a direct call, because
    `exit.pipe(Exit.isFailure, assert)` drops the assertion signature that
    narrows `exit` for the lines below. Since `@effect/tsgo` 0.74.1
    `missed-pipeable-opportunity` no longer reports such a call, so it takes no
    suppression (measured: the bump left 24 of them unused).
  - Bind `actual` to a `const` before `assert.deepStrictEqual(actual, expected)`
    when it holds generic calls such as `Array.map`. Both arguments share one
    type parameter (`deepStrictEqual<T>(actual: T, expected: T)` in
    `@types/chai`), so the calls are inferred against `expected` and can fail to
    typecheck
    (`apps/backend/test/backoffice/auth/EmployeeAccounts.postgres.test.ts`).

## Pourover's skills and vision

Beside `proving-loop`, four skills are Pourover's, linked from `.claude/skills/`
the same way. Load `bump-a-pin` before you move a pin in `pnpm-workspace.yaml`
or pull a subtree under `repos/`; `add-a-domain-block` before you add a block to
a Domain model or wire its adapter; `change-a-stored-contract` before you change
a schema that a stored record, a deployed client or another Worker reads; and
`add-a-www-app` before you create an `apps/www-*` app. `VISION.md` says who the
starter is for, what it will not do and some of what needs the owner's sign-off.
`tools/proof/test/agent-skills.test.ts` fails when it or one of the five skills
is missing.

## Linting and formatting

- Git hooks (lefthook): pre-commit runs `pnpm lint:write` and `pnpm fmt:write`
  on staged files and restages the fixes. Pre-push runs three jobs in order and
  stops at the first failure: `pnpm proof verify --pushed --remote {1}`, which
  refuses a pushed ref whose commit has no passing local run unless that commit
  is already the tip of a ref on the destination remote, or another ref of the
  same push points at a descendant of it with a run of its own, then
  `pnpm check` on the working tree, then `pnpm proof scenarios-on-tag`, which
  runs the shared scenarios' full mode only when the push carries a tag, and
  only on a clean checkout at the commit every pushed tag names. They are the
  only test gate, because CI runs no tests. Never bypass them (`--no-verify`,
  `-n`, `LEFTHOOK=0`, `LEFTHOOK_EXCLUDE`, `core.hooksPath`). In a Claude Code
  session the PreToolUse guard in `.claude/settings.json`
  (`tools/proof/src/HookBypass.ts`) refuses the spellings its table marks
  refused (`tools/proof/test/HookBypass.test.ts`, described in local gate guide
  section 5), and blocks the call when the guard itself fails. It is for habit
  and accident, not a barrier against an agent that sets out to get past it:
  another spelling of the same intent may pass, and section 6 lists the kinds of
  route the table shows passing. If a hook asks for `pnpm install`, run it in
  that worktree.
- Run `pnpm check` (`fmt`, lint, `knip`, typecheck, citations, tests) before
  handing work back. Use `pnpm lint`, not a bare `oxlint`: oxlint loads the
  configs under `repos/` and fails.
- The long suites run on the developer's machine through `pnpm proof run local`
  (`tools/proof`, `docs/guides/local-gate.md`): `pnpm check`, then
  `test:postgres` and `test:grants-local`, then `test:local` two files at a time
  (`localWorkers` in `tools/proof/src/LocalRun.ts`), under one stage made for
  the run, `ALCHEMY_TEST_STAGE=test_<user>_<8 hex>`. It refuses a tree that git
  reports as different from `HEAD`, at its start and its end: a `git status`
  line, or an index entry marked assume-unchanged or skip-worktree, which a
  sparse checkout sets (local gate guide section 2). Only when every suite
  passed does it write a receipt, keyed by a hash of the commit's tree without
  `docs/` and `*.md`, in the git directory all worktrees share. So a receipt
  says that everything CI ran before the local gate passed on the commit's files
  as git reports them, `pnpm check` included, which the run starts with
  `--force` so Turbo replays no cached pass; section 6 of the guide lists what
  git does not report. A commit that changes only Markdown keeps its receipt;
  any other change needs a new run. A missing suite configuration, a skipped
  test, a moved `HEAD` or an entry that `HEAD`'s reflog gained during the run,
  as a switch to another branch and back adds, writes none, and so does a reflog
  that lost the entry that was newest at the start. A `git gc` that prunes older
  entries leaves the run passing, and where `HEAD` keeps no reflog the run does
  not start. Ctrl-C, SIGTERM or SIGHUP stops every process below the running
  suite and its process group, writes nothing, and prints the command that
  removes the interrupted stage's Alchemy local state; run it (local gate guide
  section 2). One run at a time per user: a second run waits on
  `~/.local/state/pourover-proof/heavy-run.lock` while the first run's process
  or its suite's process group exists, or the file is younger than 60 seconds.
  Run it on the commit each pushed ref points at before the push. A stack pushed
  whole needs one run, on its top (owner's decision, 2026-11-19): that receipt
  covers every lower layer in the same push, which is then proven only as part
  of the stack, never alone, so merge the stack whole. A lower layer is covered
  only if its top lands in the same push, so push a stack with
  `git push --atomic`: a push that is not atomic, such as `gh stack push`, can
  leave a lower branch on the remote whose covering top was refused. A lower
  layer pushed on its own needs its own run (local gate guide section 3). It
  took 43m 0s on 2026-11-17, on Oxlint 1.88.0 with `oxlint-tsgolint` 7.0.2004,
  so an agent starts it in the background. For the two Postgres suites the run
  starts a PostgreSQL 18 through Alchemy's Docker resources
  (`tools/proof/src/ProofPostgres.ts`), on a loopback port Docker picks, with
  `POUROVER_TEST_POSTGRES_URL` on its own `backend_test` database and
  `AUTH_GRANTS_LOCAL_ADMIN_URL` on `postgres`, whose `public` schema the grants
  suite drops, and removes it when the run ends. A variable the developer sets
  wins, and without Docker the run stops before any suite (local gate guide
  section 2). Of the reflog cases above, an expiry of `HEAD`'s reflog alone can
  hide a switch away and back, so a run passes that should have refused (local
  gate guide section 6). `pnpm --filter @pourover/infra test:local` needs no
  Cloudflare credentials (measured with only `PATH`, `HOME`, `ALCHEMY_HOME`,
  `CI` and `TERM` set, and both homes empty). `apps/backend`'s `test` excludes
  `*.postgres.test.ts`, so `pnpm check` needs no database. `test:local` took
  43m49s in CI on PR #103 (beta.86), up from 35-42 minutes on `main` (2026-11-08
  to 2026-11-12).
- The retention scenarios are written once
  (`apps/backend/test/scenarios/retention/scenarios.ts`) and run in two modes
  (owner's decision, 2026-11-22). `pnpm test:scenarios`, fast on the in-process
  host's virtual clock, is part of `pnpm check`. `pnpm test:scenarios:full` runs
  them on local workerd with no credentials, outside `pnpm check`, `test:local`
  and the proof run, by hand or on a tag push: the pre-push hook's third job,
  `pnpm proof scenarios-on-tag`, runs it before a push that carries a tag
  leaves, and a failure refuses the push. A branch push skips it. It refuses a
  tag whose commit is not `HEAD` and a checkout with changes, and runs under the
  heavy-run lock in a stage of its own. A full run removes its Workers' local
  Durable Object storage after its destroy, unless `NO_DESTROY` is set.
  `apps/infra/test/node/scenario-drivers.test.ts` compares, in process, what
  each full-driver operation answers over the fixture's routes with what the
  fast world holds, for users whose records hold an entry in every field and a
  residue that is not zero. It sees a drift that this data reaches, not one in a
  value the data never takes (local gate guide section 7).
- CI (`.github/workflows/ci.yml`) runs `pnpm fmt`, `pnpm lint` and
  `pnpm typecheck` on every pull request and every push to `main`, and nothing
  else (owner's decision, 2026-11-16), except on one that changes only Markdown
  and `docs/`, where it runs nothing (owner's decision, 2026-11-19). It runs for
  no draft pull request until it is marked ready. It checks no receipt, so a
  push with the hooks skipped, an edit in GitHub's web editor and GitHub's merge
  commit reach `main` untested (local gate guide section 6). GitHub-hosted
  minutes are billed per job, rounded up to the minute. CI deploys nothing and
  reads no secrets. The repository's two Actions secrets, `CLOUDFLARE_API_TOKEN`
  and `CLOUDFLARE_ACCOUNT_ID`, belong to the `Demos` bucket ("Pull requests"
  above), and no job reads them yet.
- Node is pinned in `.node-version`, `26.12.1`, the version the checks were
  measured on, and CI installs it from that file. The root `engines.node` is
  `>=26`, and `engineStrict` in `pnpm-workspace.yaml` makes `pnpm install`
  refuse an older Node (measured on Node 24.21.0). Move both together.
- Lint warnings fail. `pnpm lint` passes `--deny-warnings`, so a warning fails
  `//#lint`, `pnpm check` and CI as an error does. Configure a rule as `error`
  or `off`, not `warn`. `effecttsgo/unstable-api-usage` is off in oxlint, and
  the editor still shows it as a suggestion through `unstableApiUsage` in
  `tsconfig.base.json`, which `tsrs --build` leaves out ("Effect diagnostics in
  the build" below). The editor shows these Effect diagnostics only when its
  TypeScript SDK is the patched tsrs, `./node_modules/tsrs/tsdk`, such as VS
  Code's `js/ts.tsdk.path` with `js/ts.experimental.useTsgo` (tsrs
  `docs/LSP.md`, "Editor setup"). The repository commits no editor settings.
  Measured on 2026-11-04 through `node_modules/tsrs/tsdk/tsgo --lsp --stdio`
  with pull diagnostics: `Forward.ts` reports six `unstableApiUsage` entries at
  severity 4 (hint), and `ownWorkflow.ts`, which then held a `newSchemaClass`
  directive, reported it at severity 1 (error) once the directive was removed.
  An editor on its bundled TypeScript shows neither. `lint:write`, which
  pre-commit runs, does not deny warnings; pre-push and CI do.
- Turborepo runs the repository's tasks (`turbo.json`). `pnpm check` is
  `turbo run fmt lint knip typecheck auth:check citations proof:plan test`: the
  root tasks `//#fmt`, `//#lint`, `//#knip`, `//#typecheck` and `//#citations`,
  `@pourover/db#auth:check`, `@pourover/proof#proof:plan` ("The proof plan"
  below), and every package's `test`. Turbo runs them in parallel and stops at
  the first failure; `pnpm check --continue` reports every failure. `pnpm test`
  is `turbo run test`. The root `fmt`, `lint`, `knip` and `typecheck` scripts
  hold the commands themselves, so `pnpm lint` still runs oxlint directly,
  uncached.
- Turbo caches every `check` task but `//#lint`, `//#typecheck`, `//#citations`,
  `@pourover/vendored-repos#test` and `@pourover/proof#proof:plan`, and caches
  only their logs: no task declares `outputs`, and a hit replays the logs. Root
  tasks hash every tracked file except `repos/**`. A package task hashes its own
  files, and `test` and `auth:check` depend on the `transit` node, so a change
  in a workspace dependency misses them too (the transit-node pattern in
  Turborepo's "Configuring tasks"). `test` also hashes `tsconfig.base.json`.
  `@pourover/oxlint-plugins#test` also hashes the three lint configs its
  real-oxlint tests copy, `.oxlintrc.json`, `apps/www-app/.oxlintrc.json` and
  `packages/auth/.oxlintrc.json`, and `lintFixture`
  (`tools/oxlint/test/support/real-lint.ts`) fails a test that copies a config
  the task's `inputs` do not list. It hashes every file oxlint loads a config
  from, `.oxlintrc.json`, `.oxlintrc.jsonc`, `oxlint.config.ts` and
  `oxlint.config.mts`, anywhere but `repos/`, by glob too, because the rule
  proof compares each one, and the proof fails when a config extends a file
  outside them. It hashes every `tsconfig*.json` outside `repos/` too, because
  the proof reads each one in a linted folder. It also hashes
  `pnpm-workspace.yaml` and every workspace's `package.json`, which the
  workspace-map test reads. The root `package.json`, the lockfile and
  `turbo.json` are in every hash.
- `@pourover/citations#test` also hashes `docs/**`, because
  `tools/citations/test/docs.test.ts` reads `docs/README.md` and
  `docs/GLOSSARY.md`, and `AGENTS.md` and `.oxlintrc.json`, because
  `tools/citations/test/run-sites-map.test.ts` reads the run-site departure and
  the root lint config. That test lives there, not in the lint plugins' task, so
  an edit to `AGENTS.md` misses only this task's cache, not that task's roughly
  25 seconds.
- Five `check` tasks are never cached. `//#citations` reads installed packages
  under `node_modules`, which no task input sees, and takes about 4 seconds.
  `//#lint` runs the oxlint binding and the tsrs that `effect-tsgo patch`
  rewrites in `node_modules`, and no task input sees them. Cached, it replayed
  green after `pnpm exec effect-tsgo unpatch --oxlint`, while `pnpm lint` failed
  with `Unknown plugin: 'effecttsgo'` (measured). `//#typecheck` runs the tsrs
  binary that the same patch rewrites. Unpatched, tsrs passed a `new` Schema
  error that the patched build fails with `newSchemaClass` (measured), so a
  cached pass could hide it. tsrs's own incremental build keeps the uncached
  task at about 0.07 s when nothing changed, and its build info records the
  compiler version: after patching again, the build rechecked and failed a
  project the unpatched build had just passed (measured).
  `@pourover/vendored-repos#test` reads `git-subtree-split` trailers from git
  history, which no file input captures. `@pourover/proof#proof:plan` reads test
  files, run records and the plan's view in every workspace, which a package
  task's inputs do not hold. `@pourover/oxlint-plugins#test` runs the patched
  oxlint binding and the patched tsrs through its real-oxlint tests, so it stays
  cached only because it hashes both under `node_modules/.pnpm`: the binding's
  `.node` file and the `@tsrs/*` binary that `tsrs-lint` starts. On 2026-11-19
  `pnpm exec effect-tsgo unpatch --oxlint`, and separately `unpatch --tsrs`,
  each made it miss the cache and fail 53 tests, and after patching again it hit
  the cache and passed (measured). The patch also rewrites oxlint's
  `dist/index.d.ts`, which only types read, and the `tsgolint` of an installed
  `oxlint-tsgolint`, which oxlint does not start while `tsrs-lint` is there.
  Since the `@effect/tsgo` 0.74.1 bump none is installed (below). Cache another
  task that runs these binaries only on the same evidence. A miss costs time:
  the rule proof's comparison test starts oxlint, and through it tsrs, 18 times,
  one at a time, and took 11.6 s at load 6.7, 12.9 s for the file (measured on
  2026-11-19), and the whole package task takes about 25 s inside `pnpm check`.
- Typecheck is one root task, `tsrs --build` over the root project references,
  not a `typecheck` script per package. tsrs (`oxc-project/tsrs`) is a Rust
  drop-in replacement for the TypeScript 7 compiler; `7.1.0-beta.tsrs2` tracks
  TypeScript 7.1.0-beta, and `--build` orders the references and rebuilds them
  incrementally, as `tsc --build` did. Measured on one machine on 2026-11-04 on
  tsrs `0.20.1`, three runs each: 0.81 to 0.96 s cold, 0.07 s with nothing
  changed and 0.68 to 0.76 s after a `packages/mail` edit that changes its
  declarations, against 3.44 to 4.31 s, 0.11 to 0.13 s and 2.03 to 2.18 s for
  `tsc --build` on TypeScript 7.0.2. The gap is less CPU time, not more
  parallelism: two more cold runs took 1.00 to 1.06 s wall and 3.9 s user CPU on
  tsrs, against 3.61 to 3.78 s wall and 19.4 to 19.8 s user CPU on tsc. tsrs
  also ran the Effect diagnostics, which the unpatched tsc baseline did not.
  Both builds emit the same 270 declaration files. The 29 that differ do so in
  union-member order, in which alias names a type, or, in five www-app files, in
  a Subscription's `messages` tuple, which tsrs infers as `readonly [...]` where
  tsc 7.0.2 inferred `[...]`. Every file has the same count of `unknown` in
  both. Per-package builds in parallel race on shared references and fail with
  false TS2306 errors (measured with tsc). Build one project with
  `pnpm exec tsrs --build apps/backend`. No script runs `tsc`, and no workspace
  depends on `typescript`. It stays in the lockfile only as the optional peer
  that `capnp-es` (under `@alchemy.run/cloudflare-runtime`) and `valibot` (under
  `drizzle-orm`) resolve. TypeScript #64757 is open at this tsrs: nested generic
  inference drops an Effect requirement to `unknown`, as on TypeScript 7.1. The
  build passes without a cast or suppression, which shows no failure from it,
  not that no requirement is inferred as `unknown`. A new `unknown` requirement
  after an edit may be that bug; report it, never hide it with a cast or a
  directive.
- Effect diagnostics in the build. `effect-tsgo patch --tsrs` adds the Effect
  language service to tsrs, so `tsrs --build` reports the plugin's diagnostics
  from `tsconfig.base.json` beside TypeScript's. Errors and warnings fail the
  build (`ignoreEffectErrorsInTscExitCode` and
  `ignoreEffectWarningsInTscExitCode` keep their default `false`). Suggestions
  never fail it and `includeSuggestionsInTsc: false` leaves them out of its
  output, so `unstableApiUsage` is a `suggestion`: an editor on the patched tsrs
  shows it, and the build stays quiet. At `message` it printed 635 lines on
  every build (measured). Do not add a rule at `message`; choose `suggestion`
  for advice and `warning` or `error` for a rule the build enforces. A
  deliberate exception takes
  `// @effect-diagnostics-next-line <rule>:off -- <reason>`, which both the
  compiler and the Effect rules in oxlint honour, so it replaces the
  `oxlint-disable-next-line effecttsgo/...` comment (measured). That holds for a
  rule the build also reports. A rule the language service leaves off, such as
  `strictEffectProvide` (off by default in `@effect/tsgo`'s `schema.json`),
  keeps its `oxlint-disable-next-line effecttsgo/...` comment, as the
  `strict-effect-provide` exceptions do, and so do the 2026-11-15 suppressions
  of rules such as `asyncFunction`, `newPromise` and `globalJson`, which are off
  there too. `tsconfig.base.json` raises only `newSchemaClass` and
  `unstableApiUsage`. The two directives today are `apps/infra/src/providers.ts`
  (`layerMergeAllWithDependencies`) and one test's foreign `Error`
  (`apps/infra/test/node/domain-placement-lifecycle.test.ts`,
  `globalErrorInEffectFailure`). The onboarding rejections are
  `Schema.TaggedError` classes built with `.make`, which beta.85 accepts in a
  command's `rejects` (`@alchemy.run/domain/src/Rejection.ts:11-17`), so they no
  longer carry the `newSchemaClass` directives `Domain.Rejection` needed.
- `turbo.json` sets `concurrency` to 4. At Turbo's default of 10, seven vitest
  runs start beside the compiler (then tsc) and type-aware oxlint, and a vitest
  worker died by SIGKILL in 2 of 7 measured runs; at 4, none did in 7 runs, and
  no run was slower. Each Vitest run also takes a quarter of the cores, 4 of 16
  here, through the `workerShare` plugin
  (`tools/vitest-config/src/workerShare.ts`) that every workspace's config
  loads, and `every-workspace.test.ts` fails a config without it. Vitest's own
  default, cores minus one, put 33 to 39 workers beside the compiler and the
  linter at load 24 to 37, and 8 of 11 `pnpm check --force` runs failed a
  timeout in a test nobody had changed: the `test-scripts.test.ts` hook, whose
  six `vitest list` spawns took over its 10 seconds, or a 5-second
  `password.test.ts` case, 0.9 s alone. With the share, 7 of 7 passed at 17 to
  20 workers and load 18 to 33, and a passing run took 2m08 to 2m19 against 2m16
  to 2m19 (measured on 2026-11-21, alternated, report C1 of the proof-speed
  work). At load 50 and above those two still failed, with
  `layer-arguments.test.ts`, so each now does less work. The hook asks Vitest in
  its own process, not six child processes; the password scenarios hash with a
  cheap test hasher, not Better Auth's scrypt; and the Layer check parses only
  sources that hold the text `Layer`. Under 48 busy loops on 16 cores, load
  about 50, the hook's case went from 5.3 to 8.6 s to 0.5 to 0.9 s, the slowest
  password case from 2.0 to 2.5 s to 0.2 to 0.3 s and the Layer check from 0.7
  to 0.8 s to 0.4 s, three runs each (measured on 2026-11-22). `--maxWorkers`,
  `--no-file-parallelism` and `VITEST_MAX_WORKERS` still win over it, so the
  proof runner still sets `test:local`'s width itself (`localWorkers`). The
  in-memory stack compiles keep Alchemy's folder in a temporary folder
  (`apps/infra/test/support/temporaryAlchemyContext.ts`), because
  `StageLock.test.ts` removes an empty `apps/infra/.alchemy` while another
  worker's `mkdir -p` of it fails with ENOENT. `cacheDir` is `.turbo/cache`, so
  each worktree keeps its own cache. Without it Turbo writes every linked
  worktree's cache into the main checkout.
- Turbo's strict environment mode gives a task only the variables `turbo.json`
  names; the `check` tasks need none. The Alchemy tasks (`dev`, `plan`,
  `deploy`, `destroy`, `test:local`, `test:deployed`) and `test:browser` are
  never cached and never part of `check`, and receive every variable
  (`passThroughEnv: ["*"]`), because Alchemy reads credentials and settings
  through `Config`, such as `CLOUDFLARE_ACCOUNT_ID`
  (`@alchemy.run/cloudflare/src/Auth/AuthProvider.ts:477`, through
  `alchemy src/Auth/Env.ts:18-21`). `dev` is persistent. Run `deploy` and
  `destroy` through pnpm with `run`, such as
  `pnpm --filter @pourover/infra run deploy`, so Alchemy's plan approval reads
  the terminal (`alchemy/src/Cli/LoggingCli.ts:234-245`). Turbo gives terminal
  input only to persistent tasks (its `interactive` option; inferred, not
  measured). Without `run`, `pnpm --filter @pourover/infra deploy` runs pnpm's
  own `deploy` command, which shadows the script and fails with
  `unexpected argument '--stage'` (measured on 2026-11-13).
- `pnpm knip` reports unused exports and exported types, never files or
  dependencies, against the entries in `knip.jsonc`, package `exports` maps
  included. Delete an export nothing imports; mark public API with
  `// @public -- <reason>` on the line above it.
- Formatting has one config, the root `.oxfmtrc.json`. Never add a package-level
  `.oxfmtrc.json` (nested oxfmt configs replace the root instead of merging);
  use `overrides` in the root config. The `fmt` scripts pass
  `--disable-nested-config`; otherwise vendored configs under `repos/` override
  the root `ignorePatterns`.
- Shared lint rules live in the root `.oxlintrc.json`. A package gets its own
  `.oxlintrc.json` only for rules specific to it, and it must start with
  `"extends": ["../../.oxlintrc.json"]`, otherwise it replaces the root config.
  `ignorePatterns`, `env`, `globals` and `settings` are not inherited, so repeat
  them where needed.
  - Root: `pourover-import-boundaries/dependency-direction`
    (`tools/oxlint/pourover/import-boundaries.ts`) enforces "Implementation and
    domain boundaries" on every file in a workspace, tests included. The
    plugin's three rules share one coverage contract, in their `meta.docs`. They
    check every load form, `import`, `export … from`, `import()`,
    `typeof import()`, `require()` and `import x = require()`, whose source is a
    string or a template without expressions, behind a transparent TypeScript
    wrapper such as `satisfies`. A `require` call is skipped only when its
    reference resolves to a function, class, variable, parameter, catch binding
    or value import that is not a `declare`. Every other resolution is checked
    as the loader: a type, an interface, a type-only import, a `declare`, an
    `enum`, a `namespace`, and no binding at all. They deliberately skip
    computed sources, loader aliases and members (`const load = require`,
    `module.require`, `createRequire`) and bundler aliases: they catch
    accidental crossings, not deliberate evasion. A path import counts as
    crossing if it crosses as Node's ESM loader resolves it, as a URL against
    the importing file, or as the filesystem does, and fails when the loader
    cannot resolve it to a file, such as through an encoded `/`.
    `dependency-direction` resolves a relative or absolute path from the
    importing file and a `@pourover/*` import through its `workspaces` option,
    which maps each workspace package to its directory. A package never imports
    an app. An app never imports another app, and only `apps/infra` imports
    apps, such as `@pourover/www-app/binding`. A relative import into another
    workspace fails, so every crossing goes through a package name, where the
    importer's allowlist applies. An unmapped `@pourover/*` name fails, so add
    each new workspace package to the option;
    `tools/oxlint/test/pourover/workspace-map.test.ts` fails when the option and
    the workspaces `pnpm-workspace.yaml` lists differ. A source that is not a
    path but parses as a URL, as Node's ESM resolver reads it, must use `node:`
    or `cloudflare:`; every other scheme fails, `file:`, `data:` and `https:`
    included. `tools/oxlint/test/pourover/import-boundaries-lint.test.ts` runs
    the real oxlint with the root, `apps/www-app` and `packages/auth` configs
    over fixtures in a temporary workspace, so it fails when any of their import
    rules is removed.
  - Effect UI web apps (`apps/www-*`): browser code, `src/**` but
    `src/worker.ts`, has a `pourover-import-boundaries/allowed-packages`
    allowlist in the app's own `.oxlintrc.json`. Both allow `effect`, and with
    it `effect/ui`, `clsx` and the shared controls of `@pourover/ui-www`.
    `apps/www-app` adds `@effect/platform-browser`, `@alchemy.run/domain`,
    `@pourover/api`, `@pourover/auth/Identity` and `@pourover/onboarding`;
    `apps/www-backoffice` adds `@effect/platform-browser/BrowserRuntime` and
    `@pourover/auth`'s `BackofficeApi` and `BackofficeRpcs`. Their tests, and
    the www-app's `src/testing/**`, may also import Effect UI's test harness,
    `@effect/vitest` and `vitest`, and the www-app's
    `@alchemy.run/domain/InMemory`. The rule's `deny` option, which wins over
    `allow`, keeps Effect UI's test harness (`effect/ui/testing/**`,
    `effect/ui/html/testing/**`) out of browser code, and its barrels, kit and
    Node-only server modules (`HtmlServer`, `HtmlServerHttp`, `HtmlServerVite`,
    `HtmlServerViteDocument`, `MarkdownVite`) out of browser code and tests
    alike, in each `www-*` workspace and `packages/ui/www`. `@pourover/auth`'s
    root, `AuthOptions` and `AuthLogger` stay out of the browser. It covers what
    `dependency-direction` covers, which the built-in `no-restricted-imports`
    does not, and leaves path imports to `dependency-direction`.
    `typescript/no-require-imports` rejects CommonJS there. The Node project
    (`binding.ts`, `src/worker.ts` and the configs) has neither.
  - `packages/api`: `no-restricted-imports` allowing only `effect`, relative
    imports and `@pourover/auth/Identity` (the browser imports this package).
  - `packages/auth`: browsers import `@pourover/auth/Identity`, so
    `src/Identity.ts` and `src/roles/**` may import only `effect` and the role
    modules. `pourover-import-boundaries/allowed-packages` allows only `effect`,
    and `pourover-import-boundaries/local-imports-within` fails a path import
    that resolves outside `packages/auth/src/roles`, so
    `./roles/../AuthOptions.ts` fails however it is spelled,
    `./roles/%2e%2e/AuthOptions.ts` included. `typescript/no-require-imports`
    rejects CommonJS.
  - `packages/onboarding`: `no-restricted-imports` allowing only `effect`,
    `@alchemy.run/domain`, relative imports and `@pourover/auth/Identity`,
    because browsers import the model and its Api. Its tests may also import
    `@alchemy.run/domain/Story`, `@effect/vitest` and `vitest`. The package sets
    `"sideEffects": false`, as Alchemy's domain package does
    (`packages/domain/skills/alchemy-domain/references/layout.md:72-82` in
    `repos/alchemy`).
  - `apps/infra`: `no-restricted-imports` rejects the recording auth and
    Onboarding Worker entries (`**/auth/recording/worker`,
    `**/onboarding/recording/worker`) and every `@pourover/backend/test/**`
    export, such as the restore drills' storage rewriter `EmulatedRestore` and
    the fixtures' cookie actor lookup `CookieActorLookup`, turned off for
    `test/**`. `effecttsgo/async-function` is off for `test/browser/**`, because
    Playwright's test, fixture and page callbacks are async functions by its
    API.
  - `apps/backend`, `apps/infra` and `packages/db`:
    `pourover-drizzle/enforce-delete-with-where` and
    `pourover-drizzle/enforce-update-with-where` from
    `tools/oxlint/pourover/drizzle.ts`, with `drizzleObjectName: ["db", "tx"]`.
  - Root: `pourover-domain-hosting/no-host-options` and
    `pourover-domain-hosting/single-host`
    (`tools/oxlint/pourover/domain-hosting.ts`) keep the `ClientProgress` View
    never lazy ("Mirror the workflow in one View"). The first rejects an
    `Onboarding.layer(...)` call with a second argument or a spread, everywhere,
    tests included. The second rejects any such call outside
    `apps/backend/src/onboarding/composeOnboarding.ts`, and is off for
    `**/*.test.ts` and `apps/www-app/src/testing/**`, which host the model on
    `Domain.InMemory`. Both resolve the model through a named or namespace
    import of a module ending in `Onboarding.model`. They catch accidents, not
    evasion: a captured `Onboarding.layer` reference or an aliased loader
    passes.
  - Root: `pourover-module-state/no-module-level-mutable-state` and
    `pourover-module-state/shared-waiters`
    (`tools/oxlint/pourover/module-state.ts`, ported from rat-stack under MIT,
    with a container check, more constructors and a fiber check of its own)
    check part of "Effect endpoint composition". The first rejects a
    module-level `let` or `var`, and a module-level array, object, `Map`, `Set`,
    `WeakMap` or `WeakSet` that a function in the same file writes through a
    member chain rooted at its name. The second rejects Effect's `Deferred`,
    `Cache`, `Ref`, `Semaphore`, `Queue`, `Latch`, `PubSub`,
    `PartitionedSemaphore`, `TxSemaphore`, `Scope`, `FiberSet`, `FiberMap`,
    `FiberHandle`, `SynchronizedRef`, `SubscriptionRef`, `MutableRef`,
    `MutableHashMap`, `MutableHashSet` and `MutableList` built in a module
    `const` or a class field, except a Durable Object instance field and a
    construction that `Layer.effect`, `Layer.effectContext`,
    `Layer.effectDiscard` or `Layer.unwrap` defers, directly, curried or piped.
    It also rejects a fiber started as the module loads, with `Effect.runFork`,
    `runCallback` or their `With` forms. Timers are left to
    `effecttsgo/global-timers`. They are syntax checks, so they catch accidents,
    not evasion: a write through an alias, a destructured member,
    `Object.assign`, `Reflect.set` or another module passes, and so do a class
    `static` object field, a module instance of a class whose field a function
    writes, a constructor reached through a re-export or a local wrapper, an RPC
    client or server kept in a module `const`, and `Effect.cached`. Both are on
    for `**/src/**` but tests, specs, `src/testing/**` and `src/vitestSetup.ts`,
    and off for `tools/**` and, in `apps/infra/.oxlintrc.json`, for
    `apps/infra/src`, which Alchemy runs once per deploy in Node.
    `tools/oxlint/test/pourover/module-state-lint.test.ts` runs the real oxlint
    over a fixture in each in-scope workspace's `src`, with that workspace's own
    config, so it fails when either rule leaves the root config or a nested
    config turns one off.
  - Root, everywhere, tests included: `pourover-effect-fn/no-scoped-gen-wrapper`
    (`tools/oxlint/pourover/effect-fn.ts`) and
    `pourover-effect-deadlines/log-before-timeout-die`
    (`tools/oxlint/pourover/effect-deadlines.ts`), which the `Effect.fnUntraced`
    bullet and "Log a cause before a user-facing mapping drops it" below
    describe. Both read `Effect` only as a namespace import of `effect/Effect`,
    so an alias of that import counts and a named import, a re-export or a local
    alias of a member passes.
    `tools/oxlint/test/pourover/effect-shapes-lint.test.ts` runs the real oxlint
    over a fixture of each rule in every workspace that has its own config, and
    in `packages/mail` and `tools/proof`, so it fails when either rule leaves
    the root config or a nested config turns one off.
  - Root: `pourover-effect-runtime/sanctioned-run-sites`
    (`tools/oxlint/pourover/effect-runtime.ts`) everywhere but the test files
    `pourover-effect-tests/no-manual-effect-runtime-in-tests` checks, and
    `pourover-effect-globals/shadowed-native-type`
    (`tools/oxlint/pourover/effect-globals.ts`) everywhere, tests included,
    which the run-site bullet and the `Array`, `Record` and `BigInt` bullet
    below describe. `tools/oxlint/test/pourover/effect-shapes-lint.test.ts` runs
    the real oxlint over a fixture of each in the same places as the two rules
    above, so it fails when either leaves the root config or a nested config
    turns one off. In a test folder the run fixture is refused by the test rule
    alone, and a run in `tools/proof/src/HookTimingReporter.ts`, which the
    `allowed` option lists, passes.
  - Root: `pourover-effect-services/live-suffix` and
    `pourover-effect-services/one-input`
    (`tools/oxlint/pourover/effect-services.ts`) pin two departures under
    "Effect design skill and anti-slop rules", everywhere, tests included. The
    first rejects a `<X>Live` constant built over a class in the same file that
    extends `Context.Service`, by a `Layer` constructor (direct, curried or
    piped) or by the class's own `layer…` member, and a static `<x>Live` field
    of such a class built the same way. The second rejects an operation with two
    or more parameters, or a rest parameter, in the service type such a class
    names, when that type is written there or is a type literal alias or
    interface in the same file; a `this` parameter does not count. Both read
    `effect/Context` and `effect/Layer` through namespace imports under any
    name. They catch accidents, not evasion: a service class or service type
    imported from another file, a type built with `&` or `Pick`, a member typed
    through a function type alias, an aliased `Layer` member and a layer made by
    a helper pass, and a `Live` layer over a Domain block, middleware or
    `HttpApi` group is the allowed case. The first also misses
    `Function.pipe(…, Layer.effect(X))` and `Layer.provide(X.layer, …)`. The
    second also misses a service class bound to a `const`, a service typed only
    from its `make`, an operation typed `((a, b) => …) | undefined` and a member
    an interface inherits, and cannot judge a lone parameter.
    `tools/oxlint/test/pourover/effect-services-lint.test.ts` runs the real
    oxlint with every checked-in config, which it reads from git, over one file
    that breaks all three pins in each workspace the `dependency-direction` map
    names: in its `src`, in a `test/support` helper, in a nested test file and
    in a test file directly under `test/`. A web app instead uses `src/testing`,
    a test beside the code and `src/vitestSetup.ts`. In `apps/infra` it also
    refuses a sleep in an unlisted local workerd test, an unlisted local workerd
    fixture and an unlisted browser fixture, and passes one in two files the
    config lists by name. The test fails when either rule, or the widened sleep
    restriction, leaves the root config, or a nested config turns it off at top
    level, or in an override whose `files` reach one of those paths. An override
    whose `files` reach none of them is not covered, such as `test/local/**`
    outside `apps/infra`, or `src/pages/**` in a web app.
- Import Effect modules by namespace: `import * as Effect from "effect/Effect"`,
  never `import { Effect } from "effect"`. That includes `effect/Function`:
  `import * as Function from "effect/Function"`, then `Function.pipe(...)`.
  `pourover-effect-imports/namespace-imports` still allows named helpers from
  `effect/Function`, but `effecttsgo/prefer-namespace-import`, configured by
  `namespaceImportPackages: ["effect", "@effect/*"]` in `tsconfig.base.json`,
  rejects them. `@effect/vitest`'s `describe`, `it` and `expect` stay named
  imports.
- Use named imports for relative modules and workspace packages. Reserve
  namespace imports for third-party packages.
- Bind each yielded value to a named constant before using it, so each step
  reads on its own line. Write
  `const url = yield* Config.URL("PUBLIC_API_URL"); return url.href;`, not
  `return (yield* Config.URL("PUBLIC_API_URL")).href;`. Do not nest `yield*`
  inside calls, property access, conditions, object or array literals, or
  another `yield*`. `pourover-effect-fn/no-nested-yield` enforces this. A
  `yield*` may stand only as a whole statement, a `return`, a variable
  initializer or the right of a plain `=`, through `as`, `satisfies` or `!`. A
  compound or logical assignment, a loop's iterable and a `throw` count as
  nested. `effecttsgo/yield-in-call-argument` also rejects a `yield*` passed as
  a call or `new` argument in an Effect generator.
- Use Effect's `FileSystem` and `Path` services for filesystem operations and
  file URL conversion. Provide platform implementations such as
  `NodeServices.layer` or `NodePath.layer` at tooling boundaries instead of
  importing Node filesystem/path APIs directly. The synchronous rules in
  `tools/oxlint/pourover/` import `node:path` under an
  `effecttsgo/node-builtin-import` suppression, as `effect-tests.ts:7-8` does,
  and `import-boundaries.ts` also imports `node:url`, because oxlint calls a
  rule's visitors synchronously and Effect 4.2.1 exposes its POSIX `Path`, file
  URL conversion included, only through `Path.layer` (`effect/src/Path.ts:931`),
  which needs an Effect runtime.
- Read environment variables through Effect `Config`, never `process.env`.
  `effecttsgo/process-env` and `effecttsgo/process-env-in-effect` enforce this
  outside and inside Effect code. They catch `process.env.X` and
  `process.env["X"]`, not a destructured or aliased `process.env`.
- Construct Schema errors with their static `.make(...)` method rather than
  `new`, such as `Forbidden.make({})`. Enforce Schema construction through
  `effecttsgo/new-schema-class` and the `newSchemaClass` diagnostic, which
  `tsrs --build`, and an editor whose TypeScript SDK is the patched tsrs ("Lint
  warnings fail" above), report as an error.
- Use Effect's `Array`, `Record` and `BigInt` over the native statics
  (`pourover-effect-globals/prefer-effect`), and Effect's `Array` and `String`
  functions over native array and string methods
  (`effecttsgo/prefer-effect-array`, `effecttsgo/prefer-effect-string`; the
  forms are under "Effect design skill and anti-slop rules"). The first rule
  also rejects native `Uint8Array` construction, constructor references, and
  `from`/`of` operations. Preserve existing buffers through Effect HTTP
  body/stream helpers and use Effect encoding or Schema codecs for encoded
  bytes. Effect 4.2.1 has no general `effect/Uint8Array` module; do not invent
  that import. Byte type annotations remain valid. Where an Effect import
  shadows a native type, write `globalThis.Array<T>`.
  `pourover-effect-globals/shadowed-native-type` fails a bare `Array<T>`,
  `Record<K, V>` or `BigInt` type in a file that imports `effect/Array`,
  `effect/Record` or `effect/BigInt` under that name, and `pnpm lint:write`
  rewrites it to `globalThis.<name>`. TypeScript reads the bare name as the
  global type, because a namespace import has no type meaning (measured with
  tsrs on all three), but a reader takes it for the Effect module. A type
  parameter, type alias or interface of that name in scope is not the import, so
  a reference to it is neither reported nor rewritten. Its `meta.docs` lists
  what it does not see, such as an `extends` clause.
- Every suppression (`oxlint-disable*`, `@ts-expect-error`,
  `@effect-diagnostics*`) needs a ` -- reason`. Since beta.88 Domain types every
  External System operation as requiring Alchemy's `RuntimeContext`, which the
  host provides (`Shape`, `@alchemy.run/domain/src/ExternalSystem.ts:230-239`),
  so `AccountStatus` and `CaseStore` carry
  `@effect-expect-leaking RuntimeContext` in their doc comment, the
  `leaking-requirements` rule's own opt-out, with the reason beside it
  (`packages/onboarding/src/AccountStatus.external.ts:35-40`,
  `packages/onboarding/src/Client/CaseStore.external.ts:71-75`). The budget
  below does not count that tag. `CaseReapply.reapply` keeps the requirement
  visible, and the receiver runs it inside the Worker's request, which provides
  it; tests run an operation through
  `apps/backend/test/support/inWorkerEvent.ts`, whose `RuntimeContext` dies on
  any read.
- The count of each kind may only fall. `tools/suppressions/budget.json` holds
  one number per kind for each workspace, and `pnpm suppressions` prints them.
  It reads each comment of every source file git does not ignore, outside
  `repos/` and `tools/oxlint/anti-slop/`, with the same `directiveOf` that
  `pourover-directives/require-reason` uses. The test
  `tools/suppressions/test/Suppressions.test.ts` fails when a count rises, and
  when it falls, so the number is lowered in the change that removes a
  directive. Its Turbo inputs list every counted file. A file it cannot read or
  parse fails the count; only a tracked file the working tree has lost counts as
  none. Raising a number is a deliberate change, made in the same commit as the
  suppression whose ` -- reason` carries the why; the `budget.json` diff shows
  it in review.
- Log a cause before a user-facing mapping drops it. A handler that turns a
  defect or an unexpected outcome into a Message, a problem screen or a die
  without context first logs a line that names the cause and what it concerns,
  such as the client id, at ERROR when it fails and WARN when it acknowledges.
  Reviews of the beta.86 migration found two such drops: a View erase that died
  without the client id, now `View erase behind`
  (`apps/backend/src/onboarding/CaseStore.ts:102-121`), and a watch defect whose
  Cause the page dropped, now logged by the page's watch
  (`apps/www-app/src/pages/onboarding/watchClientProgress.ts:38-44`). On the
  Onboarding Worker such a line carries each reason's tag or class, static block
  context and validated code locations, never its value: `OnboardingLogCauses`
  replaces every reason of a logged cause before any logger sees it, cutting
  each native `Error`'s exact `${name}: ${message}` header by length and keeping
  only V8 frames and Effect `Cause.StackTrace` frames that match a strict
  location grammar (dropping any non-V8, mutated or data-bearing stack), and
  `LogDomainObjectFailures` logs each Domain object call's cause inside its
  Durable Object before Alchemy's `reportDefects` stringifies it across the RPC
  boundary (`apps/backend/src/onboarding/OnboardingTelemetry.ts:134-163`,
  `:297-423`; `apps/backend/src/onboarding/onboardingPlatform.ts:13-20`;
  `docs/guides/personal-data.md` section 2). Name what the line concerns in its
  annotations, which stay. A test that captures the logs and asserts the line is
  the check (`CaseStore.test.ts`, "dies when the progress view has not applied
  the erase yet"; `watchClientProgress.test.ts`, "logs a frame the page cannot
  decode, then shows the watch as unavailable"). One shape has a lint rule:
  `pourover-effect-deadlines/log-before-timeout-die`
  (`tools/oxlint/pourover/effect-deadlines.ts`) rejects an `Effect.timeout` that
  reaches `Effect.orDie` in one `.pipe(…)` or `Effect.fn` argument list, or in a
  data-first `Effect.orDie(Effect.timeout(x, d))`, with no step between them
  that sees the `TimeoutError`. A step that sees every failure counts: a tap,
  catch, `onError`, `onExit`, `exit`, `result`, `option`, match or `ignore`, and
  any inline function, such as
  `(effect, { source }) => Effect.tapErrorTag(effect, "TimeoutError", …)`
  (`AccountWrite.policy.ts`). A filtered step counts only when it names the
  timeout as the rule reads it: `catchTag` or `tapErrorTag` with the literal
  `"TimeoutError"`, `catchTags` with a `TimeoutError` key, `catchIf` or
  `catchFilter` with `Predicate.isTagged("TimeoutError")`,
  `Filter.tagged("TimeoutError")` or `Cause.isTimeoutError`, or any of those
  four with an `orElse`. Another tag, a tag in a constant and a predicate it
  cannot read are reported. It proves a step is there, not that it logs, or logs
  the client; a die inside a called function, a timeout inside the `Effect.fn`
  body, `timeoutOrElse` whose `orElse` dies, a catch that dies and an aliased
  `Effect` pass, and its `meta.docs` lists the rest. A
  `pourover-effect/no-ignored-cause` rule that rejects an `onDefect` or
  `catchCause` handler that never reads its cause is a follow-up, and it could
  show only that the cause is read, not that it is logged with context.
- A named function whose whole body returns `Effect.gen(function* () { … })`
  fails lint; write `Effect.fnUntraced(function* (…) { … })` with the same
  parameters, and `Effect.gen.Return<A, E, R>` as the generator's return type
  where one is needed. `effecttsgo/effect-fn-opportunity`, with
  `"effectFn": ["span", "untraced"]` in `tsconfig.base.json`, rejects it without
  a return type, and `pourover-effect-fn/no-annotated-gen-wrapper` with one. A
  named function whose whole body is `Effect.scoped(Effect.gen(…))` fails too,
  with or without a return type (`pourover-effect-fn/no-scoped-gen-wrapper`):
  write `Effect.fnUntraced(function* (…) { … }, Effect.scoped)`. A named
  function is a declaration, a function bound to a variable, an object member, a
  class field or a class method, each with a static name. An inner
  `yield* Effect.scoped(Effect.gen(…))` region, a test body passed as an
  argument, a getter, a computed or string-keyed member and an
  `Effect.gen(…).pipe(…)` body pass.
- Tests run Effects through `@effect/vitest` (`it.effect`, `it.layer`), never
  `Effect.run*` or `ManagedRuntime.make`.
- Outside tests, `Effect.run*` is called only in the four foreign-callback
  adapters that "Effects run from Better Auth and Vitest callbacks" names.
  `pourover-effect-runtime/sanctioned-run-sites`
  (`tools/oxlint/pourover/effect-runtime.ts`) fails any `Effect.run…` member,
  called, passed on, or destructured in a declaration or an assignment, in a
  file that is not a test, unless its `allowed` option in the root
  `.oxlintrc.json` lists the file. Each entry is a path relative to the
  repository root, and it matches a file whose path is the entry or ends with
  `/` and the entry, as `pourover-domain-hosting/single-host` matches its
  `host`, so the rule reads the same from any directory.
  `tools/citations/test/run-sites-map.test.ts` holds that list equal to the
  source files the departure names. It skips the files
  `pourover-effect-tests/no-manual-effect-runtime-in-tests` checks, so the two
  split every file. It reads `Effect` only as a namespace import of
  `effect/Effect`, and a parameter or local of that name is not it. A named
  import, the `effect` barrel, an alias through a variable, a key built at run
  time and a runtime's own `runPromise` pass; its `meta.docs` lists them.
- A Vitest run in which no test ran fails, through the `failEmptyRun` plugin
  (`tools/vitest-config/src/failEmptyRun.ts`) that every workspace's Vitest
  config loads. `tools/vitest-config/test/every-workspace.test.ts` resolves the
  config of each workspace with a script that runs Vitest and fails, naming the
  workspace, when the plugin is missing.
- `expect`'s equality matchers (`toEqual`, `toStrictEqual`, `toMatchObject`,
  `expect.objectContaining` and the rest) compare an iterable error's `name` and
  `message`, and its `cause` when the expected error has one, as Vitest compares
  a plain `Error`. Effect's errors are iterable. The `errorEquality` plugin
  (`tools/vitest-config/src/errorEquality.ts`) does it, which every workspace's
  Vitest config loads and the same test checks. Vitest 5.0.5 alone compares an
  iterable error only by its enumerable fields, so a wrong message passed.
  Playwright's own `expect`, which the browser specs use, is outside it.
- `pnpm test` runs each package's `test` script through Turbo.
  `tools/vendored-repos` checks the vendored repositories against their pins.
  `packages/db`'s runs the Durable Object migration drift and rebuild tests.
  `apps/infra`'s `test` runs `apps/infra/test/stack`, `test/build` and
  `test/node`, and the browser folder's `shot-cases.test.ts` and
  `StageLock.test.ts`, which start no workerd, Postgres, browser or deploy: they
  compile stacks in memory, build bundles in Node ("Built artifacts" below), or
  drive a module against stubs. A credential can still reach them. Turbo's
  strict environment mode keeps the shell's variables out of a `check` task
  (below), and `CI=1` in the script keeps Alchemy from reading a profile under
  `~/.alchemy` (`alchemy/src/Auth/Resolve.ts:67-80`; read, not measured). But
  Alchemy also reads `apps/infra/.env`, a gitignored file in the task's folder
  that Turbo does not filter (`alchemy/src/Util/ConfigProvider.ts:126-146`), and
  takes complete credentials from it before the `CI` branch
  (`alchemy/src/Auth/Resolve.ts:51-65`). What keeps these files from an account
  is the network. The script sets `REFUSE_NETWORK=1`, and
  `test/support/vitestSetup.ts`, the setup file of
  `apps/infra/vitest.config.ts`, then makes each file the script runs, whatever
  its folder, refuse TCP connections, UDP sends and connections, and DNS queries
  for a host other than loopback, naming the host (where Node's own block list
  refuses, its `ERR_IP_BLOCKED` message names the address, and the host goes to
  the diagnostics channel below), in its own process and in each Node process it
  starts that inherits its `NODE_OPTIONS` (`test/support/refuseNetwork.ts`). TCP
  is refused at `net.Socket#connect`, which `net`, `http`, `https`, `tls`,
  `http2`, `fetch`, `WebSocket` and Effect's Node clients pass through, by the
  host asked for and again by the address a `lookup` resolves it to. UDP is
  refused by the address asked for and by the address the socket's lookup gives.
  `dns`'s callback and promise functions, `lookupService` and its `Resolver`
  classes are replaced, and a replacement that does not take fails the file at
  setup; a lookup of an IP address, which asks no server, is kept. A WebSocket's
  refusal reaches its `error` event without a message, so the host is published
  on a diagnostics channel instead. With made-up Cloudflare and PlanetScale
  credentials in `apps/infra/.env`, a planted file in `test/node` that planned
  and applied a real Cloudflare state store, a KV namespace and a PlanetScale
  database through `Alchemist` failed with
  `refused a connection to api.cloudflare.com` and `api.planetscale.com`, in a
  network namespace with only loopback up (measured on 2026-11-19).
  `test/node/network-refused.test.ts` holds one case for each way the reviews
  tried, with its outcome. It shows what the guard does not cover: a Worker
  thread, a Node process started without the parent's environment or with
  `NODE_OPTIONS` emptied, and a proxy on loopback, which the guard lets a
  request reach whatever host it names. It lets a request over a local Unix
  socket reach the daemon that listens there, such as Docker's. A check file run
  by hand outside the `test` script, as
  `pnpm --filter @pourover/infra exec vitest run <file>`, sets no
  `REFUSE_NETWORK=1` and so runs without the guard. Nor does it cover a child
  process that is not Node, a native addon or Node's internal bindings, which
  the file does not try. `test/node/test-scripts.test.ts` fails when an infra
  test file is run by no script or by two, when a script other than `test` sets
  `REFUSE_NETWORK=1` or `test` does not, and when one of these files imports
  `@alchemy.run/test`, the deploy harness. That import check reads each file's
  own static imports only, so it misses a specifier built at run time, a helper
  that imports the harness, and a deploy through `Alchemist`, which needs no
  harness; the network guard refuses those.
  `pnpm --filter @pourover/infra test:local` runs
  `apps/infra/test/local/*.test.ts` on local workerd (`Test.make` with
  `dev: true`): redelivery, the live read, the web app, and the real recording
  Onboarding entry. The live read and web app tests drive the www-app's Services
  and the Api client's `ClientProgress` watch through the app origin and the
  real gateway, to a real onboarding model behind a stub auth Worker that serves
  the real `GetActor` (`apps/infra/test/local/www-app/`). Every stack that hosts
  a model with a View merges `DomainCloudflare.providers()`, or its deploy fails
  with `Provider not found for Cloudflare.Domain.Backfill`;
  `apps/infra/test/node/composeAuth.test.ts`, in `pnpm check`, checks the
  stages' providers. On beta.88 a local stack that starts two or more Workers
  hosting a Domain model passes reliably only with the workerd start patch
  ("Patched dependencies"); without it, a start that dies with `SQLITE_BUSY` is
  never retried and every case of that Worker fails.
- Built artifacts. `apps/infra/test/build/BuiltWorkers.ts` compiles the
  `Pourover` stack in memory for each deploy stage with every switch on, both
  backoffice variables and a `clientMaintenance` row, takes every
  `Cloudflare.isWorker` resource it declares, and builds those of `prod`, so a
  Worker added to the stack is built with no list to edit. It builds each one
  through the deploy's own path, `resolveSource` and `source.build`
  (`prepareAssetsAndBundle` in
  `@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts`), and names each
  bundle's modules from its source maps. The deploy's Vite client build has no
  source maps, so a second `vite build --sourcemap hidden` names those. A worker
  that Vite bundles on its own, through `?worker`, `?sharedworker` or
  `new Worker(new URL(…))`, gets a map whose sources are relative to `dist` in
  the Website's folder, not to the build's output folder, so each client map is
  read against the folder under which most of its sources exist (`sourceFolder`
  in `BuiltWorkers.ts`; measured with all three). It counts only when the
  deploy's asset reader, `readAssets`, run over its output gives the manifest
  the deploy uploads, paths and content hashes alike, so `_headers`,
  `_redirects`, `.assetsignore` and what it names are left out of both. The
  second build gets, through its environment, each `VITE_` entry of the
  Website's `env` that is a string or a `Redacted` string, the entries the
  deploy inlines as `import.meta.env.*` (`inlinedViteEnv` in `BuiltWorkers.ts`;
  `resolveViteEnv` and `getDefine` in
  `@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts`). An Output, such as a
  resource's URL, stays unresolved in the in-memory compile, so neither build
  inlines it, while a deploy resolves it and inlines its value; code that
  depends on that value is checked as if the entry were unset. When the two
  still differ, every run fails with `CensusDiffers`, whose message names the
  files that differ and two causes: a value that changes between two production
  builds of one commit, such as a build time or a random id, which must come
  from the commit, and a `VITE_` entry that is an Effect, which the deploy
  evaluates and the second build does not get.
  `test/build/stack-coverage.test.ts`, in `pnpm check`, fails when that compile
  reads a config key that `switchesSet` in `BuiltWorkers.ts` does not set and
  its own `leftUnset` does not name with a reason, and when a stage declares a
  Worker that `prod` does not. `everySwitchOn` is a `Required<StageSettings>`,
  so a new optional stage setting fails the typecheck there. What it cannot see:
  a Worker gated on a setting's or a key's value rather than its presence, such
  as one only `accountResolution: "record"` declares, or on anything the compile
  reads other than config and the stage. The deployed test stacks' recording
  entries (`composeTestStack`) are not built.
  `test/build/built-websites.test.ts`, in `pnpm check`, takes the Vite-built
  Websites. `test/build/built-workers.test.ts`, in `pnpm check` too, takes the
  Rolldown Workers and starts no workerd. Both refuse a development tool
  (`devToolPackages` in `test/build/BundleRules.ts`) from any manifest section,
  a bundled package that a workspace module imports while its own workspace
  package, the nearest `package.json` above it, lists it in none of
  `dependencies`, `peerDependencies` and `optionalDependencies`, a workspace
  test module, and Better Auth in a Worker that `betterAuthWorkers` does not
  list. An importer is a workspace module whose source, parsed with `oxc-parser`
  (`runtimeImports` in `test/build/runtimeImports.ts`), loads the package or a
  subpath of it: an import or export declaration with that source,
  `import x = require(…)`, or `import(…)` or `require(…)` whose argument is a
  string literal or a template without expressions. Only a source whose path,
  without any `?query`, ends in `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`,
  `.mjs` or `.cjs` is parsed; any other, such as an imported JSON file, loads
  nothing. A computed specifier is not read. `import type` and `export type`
  load nothing. `import { type X } from` alone still counts: under
  `verbatimModuleSyntax` both bundlers keep it as a side-effect import (measured
  in `apps/www-app` and `apps/backend`). Comments and strings are not code, so a
  citation such as `` `alchemy/src/Phase.ts:35` `` is no import. A script the
  parser cannot parse fails the build with `SourceUnparsed`, which names the
  file and the parser's error. A module that only re-exports emits no code, so
  its source map does not name it, and a package that reaches a bundle only
  through such a module is not judged (measured). A package only third-party
  code imports is that code's to declare, as `alchemy` declares its optional
  peer `@effect/platform-node`, which its Worker bridge imports into every
  backend Worker. For each Website, a built page served through the built
  Website Worker must load its module script and every file it references from
  the uploaded manifest, transitively: `src` and `href` in the HTML, relative
  static and dynamic imports and the files of Vite's `__vite__mapDeps` preload
  list in the JavaScript, and `url()` in the CSS. A request path is decoded
  segment by segment before the lookup, as Cloudflare's asset worker, which
  Alchemy vendors, decodes it (`decodePath` in
  `repos/alchemy/packages/cloudflare-runtime/src/internal/workers-shared/workers/asset-worker/src/handler.ts:1064`).
  A navigation is an `href` on `<a>`, `<area>` or a `<link>` whose `rel` is
  `alternate`, `canonical` or `prefetch`, or an `<iframe>`'s `src`, whose last
  path segment has no file extension. Under
  `notFoundHandling: "single-page-application"` an unmatched navigation is
  answered with the page, as `notFound` in that file answers it (`:971-987`), so
  a link to a client route passes. That worker answers any unmatched path with
  the page (read from source, not measured), but the check answers only a
  navigation: a script, style or icon served as the page is still a missing
  file, and so is a path that one page links and another loads as a resource. A
  link whose last segment has an extension, such as `/brochure.pdf`, is checked
  as a file, so a static link to a client route with a dot in its last segment
  fails. Each build is bounded inside Effect, below its hook's timeout and on
  the live clock (`excludeTestServices`), so a build cut short releases its
  child processes and temporary folders, and fails with `BuildsTimedOut`, which
  names the kind of Worker and the bound and says to run the file alone before
  raising the bound. Run alone on 2026-11-17, the Websites file took 6 to 8
  seconds at a load average of 6 to 7 and the Workers file 18 seconds at 4.5;
  parsing every tracked `.ts` source under `apps/*/src` and `packages/*/src`
  takes about 0.1 seconds. So the Workers run in the local level.
- `pnpm --filter @pourover/infra test:browser` runs the Chromium suite in
  `apps/infra/test/browser/` against a local workerd stack, outside
  `pnpm check`. See `docs/guides/browser-tests.md`.
- Deployed-stack tests use `@alchemy.run/test/Vitest` (`Test.make`,
  `beforeAll(deploy(Stack))`), a devDependency of `apps/infra` since beta.85
  moved the harness out of `alchemy` (`repos/alchemy/packages/alchemy-test`), as
  cafe does; `@effect/vitest` covers everything else. The local suites'
  `Test.make` comes from the same package. Shared browser and recorder helpers
  live in `apps/infra/test/Scenario.ts`. Run the deployed files one at a time;
  see "Run one file at a time" in `docs/guides/database.md` section 3. Tear down
  with `afterAll(destroyUnlessKept(destroy(Stack)))`, which reads `NO_DESTROY`
  through `Config` when the hook runs.
- Custom lint rules live in `tools/oxlint/pourover`, each with RuleTester tests
  in `tools/oxlint/test/pourover`. `tools/oxlint/test/rule-proof.test.ts` lints
  one fixture for each `anti-slop`, `anti-slop-effect` and `effecttsgo` rule the
  root `.oxlintrc.json`'s `rules` names at `error` with the real, patched oxlint
  and that config, so turning one off there, one going quiet or one added
  without a fixture fails `pnpm check`. It also compares every config oxlint
  loads for a file `pnpm lint` lints, found as oxlint finds them (each folder
  from such a file up to the root), as oxlint merges it: `--print-config` for
  the `effecttsgo` rules, the `overrides` and `ignorePatterns`, after `extends`
  and bare rule names are resolved, and a lint of the vendored rules' fixtures
  with that config, because `--print-config` does not print a JS plugin's rules.
  It fails when such a config leaves one of those rules below `error` for its
  folder, turns one off or to `"warn"` in an override, names an `ignorePatterns`
  entry, or gives one of those rules options at any severity, in its `rules`, an
  override or a file it extends, unless its `SCOPED_OFF` list names that with a
  reason. The root's `max-ternary-depth` options and `apps/infra`'s
  `test/browser/**` entry are the two there. It also fails when a
  `tsconfig*.json` in a linted folder takes `compilerOptions.plugins` from
  anywhere but `tsconfig.base.json`, read through relative `extends`, unless
  `PLUGIN_TSCONFIGS` names it. TypeScript replaces that array rather than
  merging it, so any other value, `[]` included, drops the Effect plugin's
  options there. The two web apps' solution files, which own no file, are its
  entries. The claim is the table below, not that no rule can go quiet. It lists
  every way the K1b reviews of 2026-11-18 and 2026-11-19 and their fixers found,
  and whether this test catches it. The vendored rules' own suites run in
  `tools/oxlint`'s `test` script (`tools/oxlint/anti-slop/UPSTREAM.md`,
  "Tests").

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

- `pnpm install` runs `effect-tsgo patch --tsrs --oxlint --no-typescript`, which
  adds the Effect language service to tsrs and the `effecttsgo` rules to oxlint.
  Bump `oxlint`, `@oxlint/plugins`, `tsrs` and `@effect/tsgo` together; the
  patch only supports the versions in the "Supported Package Versions" table of
  `@effect/tsgo`'s README (`node_modules/@effect/tsgo/README.md`). `0.74.2`
  lists tsrs `7.1.0-beta.tsrs2`, `7.1.0-beta.tsrs4` and `7.1.0-beta.tsrs6`,
  Oxlint `1.93.0` to `1.95.0`, and `oxlint-tsgolint` `7.0.2006` and `7.0.2009`.
  It refuses any other installed version of these, `oxlint-tsgolint` included,
  and fails `pnpm install`. tsrs renamed its versions after
  `0.25.0-ts7.1.0-beta`, so the newest tsrs on npm may be past the table; pin
  one the table lists. In a pnpm tree `node_modules/.bin/effect-tsgo` is the
  locked version, so run `pnpm install` after changing the pin and before
  patching.
- tsrs is also oxlint's type-aware backend. Since Oxlint 1.92, oxlint runs
  `node_modules/.bin/tsrs-lint`, the tsrs package's `tsrs --lint`, before the Go
  `tsgolint` (`try_find_tsgolint_executable` in
  `crates/oxc_linter/src/tsgolint.rs` at `oxlint_v1.93.0` in `oxc-project/oxc`),
  and the patched tsrs carries the `effecttsgo` rules. `oxlint-tsgolint` is no
  dependency of this repository. pnpm kept it as oxlint's optional peer,
  `7.0.2007`, until the `@effect/tsgo` 0.74.1 bump, whose patch refused that
  version; the re-resolved lockfile installs none (`oxlint@1.94.0` in
  `pnpm-lock.yaml`). oxlint starts `tsrs-lint` and not it (measured on
  2026-11-19), and `OXLINT_TSGOLINT_PATH` overrides the choice. Measured on
  2026-11-17 on one machine, three runs each of the full `pnpm lint` over 595
  files: 5.8 to 6.9 s wall and 1.33 to 1.37 GB peak RSS on tsrs `0.25.0`,
  against 11.5 to 13.2 s and 2.5 to 2.7 GB on `oxlint-tsgolint` `7.0.2007` under
  the same Oxlint 1.93.0, and 13.6 to 16.1 s and 2.3 to 2.5 GB before the
  upgrade (Oxlint 1.88.0, tsgolint `7.0.2004`). Both backends reported the same
  9 diagnostics, at the same lines, before they were fixed. A file that trips
  `no-floating-promises`, `global-json-in-effect` and
  `missing-return-yield-star` reports all three on either backend. Oxlint's
  `--type-check` would fold the type-check into that pass; `pnpm typecheck`
  stays `tsrs --build`, whose incremental build answers in about 0.1 s when
  nothing changed.

### The proof plan

- `tools/proof/src/ProofPlan.ts` is the proof plan, in the shape of executor's
  test plan (`e2e/test-plan.ts`). It names each promise the code makes, and for
  each test level, `pnpm check`, `test:postgres`, `test:grants-local`,
  `test:local`, `test:browser` and `test:deployed`, one cell: scheduled, naming
  the tests that prove it there; not applicable, with the reason the level
  cannot prove it; or not run, with the reason, naming only tests that would
  prove it. A missing test, or one in an area not planned yet, is never "not
  applicable": cite that test, or say it is not run and why. The check reads
  titles, not assertions, so a scheduled cell's tests may prove part of its
  promise; `scheduledPart(part, …)` says which part, as `churn.local` does.
  `docs/proof/plan.md` is its generated view, which `pnpm proof plan write`
  writes.
- A cell is scheduled only when a cited test, at that level, exercises the
  promise itself: it observes the promised outcome, or a refusal or boundary the
  promise states. A test that shows only a precondition, such as the role's
  privilege or the actor a refusal judges, is named in the reason, not as proof.
  So the grants cells are not applicable: `test:grants-local` runs plain SQL as
  the auth runtime role and no Worker. A local or browser test of a recorded
  outcome reads it back, through the state, a later read, another tab or a
  recorder; a command's reply alone does not show what it recorded. A test that
  only a covered file's coverage keeps in a cell is cited `besides(adds, test)`,
  which the view prints beside the proof, and a scheduled cell needs one test
  that is not.
- `areas` names an area for every test file of the repository. The root,
  `apps/`, `packages/` and `tools/` each hold test files of more than one area,
  so no folder is left to one area by default. Client onboarding is covered:
  every promise it makes has a row. The others are named, not covered yet, and
  the view's top lists them.
- `pnpm check` runs `pnpm proof plan check`. It fails on a cell whose test file
  or title does not exist; a cited file that does not parse; an empty reason,
  part or `besides` note; a scheduled cell whose every test is beside it; a test
  file of a covered area that no cell cites; a test file that no area owns, or
  one that two areas own; a scheduled deployed cell with no passing run record;
  a run record that does not decode, whose commit is not in `HEAD`'s history,
  that was recorded on a dirty tree, that ran a file its commit does not hold,
  that holds no blob for a file it ran or a file the plan guarded at its commit,
  or whose blobs are not its commit's; a git failure other than git's own "no";
  and a view that differs from the plan. It works per file, not per test. So a
  new test file anywhere fails until an area owns it, and in a covered area
  until a cell cites it, and a renamed title fails with the fix. A new test in a
  file a cell already cites passes: give it a cell by hand. A test in an area
  the plan does not cover needs no cell.
- Titles are read from the source with `oxc-parser`, Vitest's and Playwright's
  forms included, and `describe` groups are not tests. A title built at run
  time, such as a template with an expression, cannot be cited by title; a file
  of such tests is cited whole with `builtAtRunTime(file, reason)`.
- Only the runner writes a run record: `pnpm proof run local --record` writes
  `docs/proof/runs/<date>-<commit>-<levels>.json` beside the receipt, writing a
  partial file and renaming it, removes a record only once one newer record ran
  every file it ran, and writes the view again. A failed write removes its
  partial file, and the next write removes one a killed run left (`.gitignore`
  keeps it out of the clean-tree check). No person edits a record. The check
  reads the guards from the plan at the record's commit, so a guard added later
  keeps an older record. The record checks stop a mistake, not a forger: a
  record typed by hand still passes when it names a real commit of this history
  and the blob id git holds there for each file it ran and each file the plan
  guarded. A record of a commit that a rebase moved out of `HEAD`'s history
  fails the check. `docs/` is outside the receipt key, so the commit that adds a
  record keeps the run's receipt. No deployed suite has run since pull request
  #105, so there is no deployed record, and every deployed cell says not run and
  why. oxfmt leaves `docs/proof/` alone (`.oxfmtrc.json`), because the check
  holds the view to the plan byte for byte and the runner writes the records.

### Test cleanup and isolation

Keep Vitest file isolation enabled.

Allocate mutable fixtures per test or Effect scope. Treat `it.layer` services as
shared state. Since beta.85 a `Domain.InMemory` platform keeps each model's
storage when the model is built again on it, as a redeploy
(`@alchemy.run/domain/src/InMemory.ts:561-568`), so make a platform per test.
Run Effects through `@effect/vitest` and await scoped cleanup of fibers,
processes, sockets, subscriptions and temporary files. Do not detach work beyond
its owning test. Cleanup failures fail checks.

Restore tracked stubs with `vi.unstubAllEnvs` and `vi.unstubAllGlobals`. Direct
global and environment assignments need unconditional restoration of their own.
The one exception is the infra check set's network guard
(`apps/infra/test/support/vitestSetup.ts`): it replaces Node's `net`, `dns` and
`dgram` functions once per test process and never restores them, so it does not
rely on Vitest's file isolation; every file such a process runs comes from the
`test` script that set its marker. The in-process host sets
`globalThis.__ALCHEMY_RUNTIME__`, which every Worker bundle folds to `true`, for
its own lifetime and restores it in an `acquireRelease` finalizer, because
beta.88's Domain otherwise declares the older per-block classes and dies on the
first (`apps/backend/test/support/InProcessCloudflare.ts`). Restore spies when
their lifetime ends. Keep fake-timer and process-mutation files isolated.
Clearing mock history is not restoration.

Dispose DOM nodes, listeners, observers and mounted runtimes through their
owner. Matcher setup is not disposal. `afterAll`, `vi.resetModules` and a fresh
Effect scope do not reset arbitrary module state. Shared modules need explicit
reset owners or stay isolated.

Preserve workerd alarms, recovery waits, readiness probes, sequential fixture
assumptions and awaited stack teardown. Keep `NO_DESTROY` unset in the local
gate, whose runner clears it. Report leaked resources and cleanup failures as
failures.
