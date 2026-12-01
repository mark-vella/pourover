---
name: add-a-www-app
description: >-
  Add a Foldkit web app to Pourover as apps/www-<name>: the workspace, its lint allowlist, its Website binding, its
  place in the stack, and the build and secrets tests that cover it. Use when you create an apps/www-* folder or
  declare a new Cloudflare Website.
---

# Add a www app

Each step names the `AGENTS.md` section that holds its rules and the command that checks it. Read the section; this
page does not repeat it. `apps/www-backoffice` is the second app built this way, and `git show --stat 28af01ad52`
lists every file it added.

1. **Read the Foldkit rules first.** `FOLDKIT.md`, then `apps/www-app/AGENTS.md`, whose overrides bind every `www-*`
   app, then "Foldkit web apps" in `AGENTS.md`. Copy the layout of `repos/foldkit/examples/workspace`.

2. **Make the workspace.** `apps/www-<name>/` with `package.json` named `@pourover/www-<name>`, `tsconfig.json`,
   `tsconfig.app.json`, `tsconfig.node.json`, `vite.config.ts`, `vitest.config.ts`, `index.html` and an `AGENTS.md`
   that points at `apps/www-app/AGENTS.md`, as `apps/www-backoffice` has. Check: `pnpm install`, then
   `pnpm --filter @pourover/vitest-config test`, which fails when its Vitest config does not load `failEmptyRun`.

3. **Register it at the root.** A reference in `tsconfig.json`, an entry in `knip.jsonc`, and the package in the
   `workspaces` map of `dependency-direction` in `.oxlintrc.json`. Read the `dependency-direction` bullet in "Linting
   and formatting". Check: `pnpm typecheck`, `pnpm knip` and `pnpm lint`.

4. **Fence the browser code.** `apps/www-<name>/.oxlintrc.json` extends the root config and Foldkit's
   `recommended.json`, with an `allowed-packages` list for `src/**` but `src/worker.ts`. Read the Foldkit web apps
   bullet in "Linting and formatting". Check: `pnpm lint apps/www-<name>`.

5. **Declare its Website beside it.** `apps/www-<name>/binding.ts` and `src/worker.ts`, which hands `/api` to its
   gateway. Copy `apps/www-app/binding.ts` for a public app, and `apps/www-backoffice/binding.ts` only for an app
   behind Cloudflare Access, because that one requires an Access application. Read the `binding.ts` and
   `compatibility` bullets under "Foldkit web apps". Check: `pnpm typecheck`.

6. **Compose it in the stack.** Add the workspace to `apps/infra/package.json` and its `tsconfig.node.json` to the
   `references` of `apps/infra/tsconfig.json`, as `www-backoffice`'s is. Declare the Website where its gateway is
   declared (`apps/infra/src/composeAuth.ts`, or a module like `apps/infra/src/Backoffice.ts`), and add its id to
   `apps/infra/src/ownedStacks.ts`. Read "Implementation and domain boundaries" and the resource ownership bullets
   under "Foldkit web apps". Check: `pnpm --filter @pourover/infra test`, and
   `pnpm --filter @pourover/infra exec vitest run test/local/owned-names.test.ts --no-file-parallelism`.
   If its users sign in through its own origin, add its host to `allowedHosts` in
   `apps/backend/src/auth/authBaseUrl.ts`; read the `composeAuth` bullet in "Authentication, database, and access
   control". If it exports its URL, add the output in `apps/infra/alchemy.run.ts` and read the stack-output bullet
   under "Foldkit web apps". Check: a local workerd test beside `apps/infra/test/local/backoffice-website.test.ts`
   that signs in through the new origin, run alone.

7. **List its secrets.** A Website holds none unless its row in `secretBindings`
   (`apps/infra/test/stack/secret-bindings.test.ts`) names each one. Read the `secret-bindings.test.ts` sentence in
   "Authentication, database, and access control". Check:
   `pnpm --filter @pourover/infra exec vitest run test/stack/secret-bindings.test.ts`.

8. **Check what it ships.** `test/build/built-websites.test.ts` builds it as the deploy does, and
   `test/build/stack-coverage.test.ts` fails on a config key it reads that the build does not set. Read "Built
   artifacts" in "Linting and formatting". Check:
   `pnpm --filter @pourover/infra exec vitest run test/build/built-websites.test.ts test/build/stack-coverage.test.ts`.

9. **Test it beside the code.** `story.test.ts` and `scene.test.ts`, as `FOLDKIT.md` keeps them. Check:
   `pnpm --filter @pourover/www-<name> test`.

10. **Show its screens.** Its pull request shows each screen at 390 and 1440 px. Read "Pull requests" and
    `docs/guides/pr-media.md` section 3. Check: `pnpm pr-media --pr <number> --sha <sha> --dry-run <files>` prints
    the Markdown and sends nothing.

11. **Prove it.** Follow the `proving-loop` skill.
