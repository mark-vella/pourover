---
name: bump-a-pin
description: >-
  Move a dependency pin in Pourover: Alchemy, Effect, Foldkit, Drizzle or the lint and compiler toolchain, with its
  vendored source, its patches and the citations it moves, in one change. Use when you change a version in
  pnpm-workspace.yaml, pull a subtree under repos/, or move the Foldkit canary.
---

# Bump a pin

Each step names the `AGENTS.md` section that holds its rules and the command that checks it. Read the section; this
page does not repeat it. The last real bumps show the commits a bump makes: the pins and lockfile (`72489335ab`), the
subtree pull (`0478d5b513`), then the code and docs that follow (`59d17733d0`, `7d33b98c96`).

1. **Move the pins together.** Edit the catalogs in `pnpm-workspace.yaml`. Its comments name the pins that move as one.
   Read "Vendored Repositories" (its table lists the packages each vendored repository publishes) and, for Foldkit,
   the canary paragraph under "Effect UI web apps". Check: `pnpm install` finishes, or names the patch step 2 handles.

2. **Re-create or delete each patch keyed to the old version.** `patchedDependencies` in `pnpm-workspace.yaml` lists
   them. Read "Patched dependencies", and section 2 of `docs/guides/domain-jurisdiction-patch.md` for how the Domain
   patch is built. Check: `pnpm install` applies every patch, and
   `pnpm --filter @pourover/vendored-repos test` passes its patch guards.
   A re-created Domain patch has a new hash: read the bullet that starts "Domain's objects select `eu` too" in
   "Durable onboarding workflows" for the deployed placement gate that hash makes due, and say in the change that it
   is due. Running it is a deploy, which needs the owner's word (`VISION.md`). Check: the new hash is in section 2 of
   `docs/guides/domain-jurisdiction-patch.md`.

3. **Pull the vendored source to the same version**, one squash commit per repository. Read "Vendored Repositories"
   for the ref and for resolving an abbreviated SHA. A pin is a release version, a commit suffix (`-<sha>` or
   `-canary.<sha>`), or a pkg.pr.new snapshot URL (`https://pkg.pr.new/<owner>/<repo>/<name>@<sha>`, Effect UI's
   form); the last two name the subtree's commit. Check: `pnpm --filter @pourover/vendored-repos test`, after the
   commit, because it reads the subtree trailers from git history.

4. **Move the toolchain as a set.** When `oxlint`, `oxlint-tsgolint`, `tsrs` or `@effect/tsgo` moves, find the
   versions in the "Supported Package Versions" table of `node_modules/@effect/tsgo/README.md`. Read the
   `pnpm install` bullet at the end of "Linting and formatting". Check: `pnpm lint` and `pnpm typecheck` both run.
   `Unknown plugin: 'effecttsgo'` means the patch did not apply.

5. **Move Effect UI, or the Foldkit canary, in one change.** Effect UI's three pins and `repos/effect-ui` move to
   the same snapshot together. `EFFECT_UI.md` follows the subtree; read the guide's diff in the pull and update
   `apps/www-backoffice/AGENTS.md` or `apps/www-app/AGENTS.md` where it meets a departure. Check:
   `pnpm --filter @pourover/www-app test` and `pnpm --filter @pourover/www-backoffice test`. No app imports
   Foldkit. A canary move rebuilds the Domain patch's adapter hunks and changes what `packages/ui/www`'s
   `test/Field.test.ts` compares against, through that package's `foldkit` devDependency; read the canary paragraph
   under "Effect UI web apps". Check: `pnpm --filter @pourover/vendored-repos exec vitest run
   test/domain-foldkit-patch.test.ts` and `pnpm --filter @pourover/ui-www test`.

6. **Read what the release changes.** For Alchemy, read its post under `repos/alchemy/website/src/content/docs/blog/`
   after step 3. Read "Contract evolution" for what a Domain release that changes the wire or the class names needs,
   and say in the change what it means for deploy order and the rollback floor. Use the `change-a-stored-contract`
   skill when a stored or served schema changes. Check: `pnpm typecheck`.

7. **Leave the compatibility date alone.** `apps/backend/src/compatibility.ts` moves only in a change of its own.
   Read the `compatibility` bullet under "Effect UI web apps". Check: `git diff --stat` does not list that file.

8. **Re-point the citations the bump moved.** Read "Writing architecture examples". Check: `pnpm citations`, on the
   committed tree.

9. **Prove it.** Follow the `proving-loop` skill: `pnpm check`, the local-runtime files the release touches, one at a
   time, then `pnpm proof run local` before the push (`docs/guides/local-gate.md`).
