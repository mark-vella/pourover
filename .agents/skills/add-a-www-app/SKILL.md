---
name: add-a-www-app
description: >-
  Add an Effect UI web app to Pourover as apps/www-<name>: the workspace, its lint allowlist, its Website binding, its
  place in the stack, and the build and secrets tests that cover it. Use when you create an apps/www-* folder or
  declare a new Cloudflare Website.
---

# Add a www app

Each step names the `AGENTS.md` section that holds its rules and the command that checks it. Read the section; this
page does not repeat it. `apps/www-backoffice` is the second app built this way: `git show --stat 28af01ad52` lists
every file it added, and `git show --stat f596c52b8b` what its move to Effect UI changed.

1. **Read the Effect UI rules first.** The section "Building user interfaces with `effect/ui`" of
   `repos/effect/LLMS.md` and the topic guides it links, then `apps/www-backoffice/AGENTS.md`, whose departures bind
   every `www-*` app, then "Effect UI web apps" in `AGENTS.md`. Lay the app out as the existing apps are:
   `apps/www-backoffice` is the one-screen form, and `apps/www-app` the routed form with `src/pages/`.

2. **Make the workspace.** `apps/www-<name>/` with `package.json` named `@pourover/www-<name>`, `tsconfig.json`,
   `tsconfig.app.json`, `tsconfig.node.json`, `vite.config.ts`, `vitest.config.ts`, `index.html` and an `AGENTS.md`
   that points at Effect UI's guide and `apps/www-backoffice/AGENTS.md`'s departures. Depend on `effect` for Effect
   UI and on `@effect/ui-devtools` as a devDependency. Give `DevToolsVite.plugin` in
   `vite.config.ts` a port no other app takes. Take buttons, inputs and form fields from `@pourover/ui-www`, as both
   apps do. Check: `pnpm install`, then `pnpm --filter @pourover/vitest-config test`, which fails when its Vitest
   config does not load `failEmptyRun`, `workerShare` and `errorEquality`.

3. **Register it at the root.** A reference in `tsconfig.json`, an entry in `knip.jsonc`, and the package in the
   `workspaces` map of `dependency-direction` in `.oxlintrc.json`. Read the `dependency-direction` bullet in "Linting
   and formatting". Its solution `tsconfig.json`, with `files: []`, takes no `plugins`, so name it in
   `PLUGIN_TSCONFIGS` in `tools/oxlint/test/rule-proof.test.ts`, and add its `.oxlintrc.json` to `WORKSPACE.configs`
   in `tools/oxlint/test/pourover/module-state-lint.test.ts`, which names every config by hand. Check:
   `pnpm typecheck`, `pnpm knip`, `pnpm lint` and `pnpm --filter @pourover/oxlint-plugins test`.

4. **Fence the browser code.** `apps/www-<name>/.oxlintrc.json` extends the root config, with an `allowed-packages`
   list for `src/**` but `src/worker.ts` that allows `effect/**` and denies Effect UI's barrels, kit, test harness and
   server modules, and one for its tests that denies all but the test harness; copy both `deny` lists from
   `apps/www-backoffice/.oxlintrc.json`. Read the Effect UI web apps bullet in "Linting and formatting". Check:
   `pnpm lint apps/www-<name>`.

5. **Declare its Website beside it.** `apps/www-<name>/binding.ts` and `src/worker.ts`, which hands `/api` to its
   gateway. Copy `apps/www-app/binding.ts` for a public app, and `apps/www-backoffice/binding.ts` only for an app
   behind Cloudflare Access, because that one requires an Access application. Read the `binding.ts` and
   `compatibility` bullets under "Effect UI web apps". Give it `public/_headers` with the same three headers and the
   one-line policy as `apps/www-app/public/_headers`; read the "Each `www-*` app sends" bullet under "Effect UI web
   apps". `apps/infra/test/local/security-headers.test.ts` imports each app's Website by name, so add a case for the
   new one there. Check: `pnpm typecheck`, then
   `pnpm --filter @pourover/infra exec vitest run test/local/security-headers.test.ts`, run alone.

6. **Compose it in the stack.** Add the workspace to `apps/infra/package.json` and its `tsconfig.node.json` to the
   `references` of `apps/infra/tsconfig.json`, as `www-backoffice`'s is. Declare the Website where its gateway is
   declared (`apps/infra/src/composeAuth.ts`, or a module like `apps/infra/src/Backoffice.ts`), and add its id to
   `apps/infra/src/ownedStacks.ts`. Read "Implementation and domain boundaries" and the resource ownership bullets
   under "Effect UI web apps". Check: `pnpm --filter @pourover/infra test`, and
   `pnpm --filter @pourover/infra exec vitest run test/local/owned-names.test.ts --no-file-parallelism`.
   If its users sign in through its own origin, add its host to `allowedHosts` in
   `apps/backend/src/auth/authBaseUrl.ts`; read the `composeAuth` bullet in "Authentication, database, and access
   control". If it exports its URL, add the output in `apps/infra/alchemy.run.ts` and read the stack-output bullet
   under "Effect UI web apps". Check: a local workerd test beside `apps/infra/test/local/backoffice-website.test.ts`
   that signs in through the new origin, run alone.

7. **List its secrets.** A Website holds none unless its row in `secretBindings`
   (`apps/infra/test/stack/secret-bindings.test.ts`) names each one. Read the `secret-bindings.test.ts` sentence in
   "Authentication, database, and access control". Check:
   `pnpm --filter @pourover/infra exec vitest run test/stack/secret-bindings.test.ts`.

8. **Check what it ships.** `test/build/built-websites.test.ts` builds it as the deploy does, and
   `test/build/stack-coverage.test.ts` fails on a config key it reads that the build does not set. Read "Built
   artifacts" in "Linting and formatting". Check:
   `pnpm --filter @pourover/infra exec vitest run test/build/built-websites.test.ts test/build/stack-coverage.test.ts`.

9. **Test it beside the code.** `<Component>.story.test.ts` and `.scene.test.ts`, and `.play.test.ts` for components
   working together, beside what they test, as Effect UI's testing guide puts them
   (`repos/effect/ai-docs/src/90_ui/10_testing/10_story.ts:13-14`). Give the app's `src/` an area in
   `tools/proof/src/ProofPlan.ts`, as `apps/www-backoffice/src/` has under `backoffice`; a test file no area owns fails
   the plan check. Read "The proof plan". Check: `pnpm --filter @pourover/www-<name> test` and `pnpm proof plan check`.

10. **Show its screens.** Its pull request shows each screen at 390 and 1440 px. Read "Pull requests" and
    `docs/guides/pr-media.md` section 3. Check: `pnpm pr-media --pr <number> --sha <sha> --dry-run <files>` prints
    the Markdown and sends nothing.

11. **Prove it.** Follow the `proving-loop` skill.
