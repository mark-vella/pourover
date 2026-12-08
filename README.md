# Pourover

Pourover is a starter for the C.A.F.E. stack: Cloudflare Workers and Durable
Objects, Alchemy for the infrastructure, Foldkit for the web apps and Effect for
all of it. Foldkit joined Effect, and its successor, Effect UI, now builds the
web apps. It ships one working product slice. A client signs in by email through
Better Auth on PlanetScale Postgres, then walks a durable onboarding workflow on
Alchemy Domain, with reminders, churn, retention of unresolved cases and account
deletion. An Effect UI web app is the client's screen, and an optional
backoffice behind Cloudflare Access lets the owner create employee accounts. The
Postgres database runs in Frankfurt, and the Durable Objects are created in the
`eu` jurisdiction. Not every service's region is known: section 4 of
`docs/guides/personal-data.md` lists each processor and its region.

```text
apps/       the web apps, the backend Workers, and the Alchemy stacks (infra)
packages/   contracts, domain models and shared web UI: api, auth, db, mail, onboarding, ui/www
tools/      repository tooling: lint rules and the local test gate
repos/      read-only vendored sources: alchemy, effect, drizzle-orm
docs/       guides, one per system, an index and a glossary
```

`AGENTS.md` holds the rules every change follows. The guides under
`docs/guides/` explain how each system behaves.
[`docs/README.md`](docs/README.md) lists every doc by kind, and
[`docs/GLOSSARY.md`](docs/GLOSSARY.md) defines the words this repository uses
without defining them where they appear. `VISION.md` says who Pourover is for,
what it will not do and some of what needs the owner's sign-off. The skills in
`.agents/skills/` give the steps for the tasks done most often: proving a
change, bumping a pin, adding a Domain block, changing a stored contract and
adding a `www-*` app.

## Start a project from Pourover

1. **Copy it with its history.** Clone the repository in full and point `origin`
   at your own remote. Do not start from a squashed copy or a `--depth 1` clone:
   the vendored-repository check reads the `git-subtree-split` trailers in the
   history, and fails with `SubtreeHistoryMissing` without them.

   ```sh
   git clone https://github.com/<owner>/pourover.git acme
   cd acme
   git remote set-url origin <your remote>
   ```

2. **Install the toolchain.** Use Node `26.12.1`, the version in
   `.node-version`, and pnpm `12.14.0`, the version in `package.json`. Node 26
   ships without Corepack, so install pnpm with npm. The install also patches
   the compiler and the linter with the Effect language service.

   ```sh
   npm install --global pnpm@12.14.0
   pnpm install
   ```

3. **Run the checks once, before you change anything.** This runs format, lint,
   Knip, the type check and every package's tests. It needs no account and no
   database. On a cold cache it took one to two minutes here.

   ```sh
   pnpm check
   ```

4. **Rename it.** Replace the product name and, if you want, the package scope.
   Both commands are GNU `sed`; on macOS write `sed -i ''`. Then edit the root
   `package.json` by hand: `name` is `pourover` and `author` is the owner.

   ```sh
   git grep -l 'Pourover' -- apps packages tools | xargs sed -i 's/Pourover/Acme/g'
   git grep -l '@pourover/' -- ':!repos' | xargs sed -i 's#@pourover/#@acme/#g'
   ```

   The first renames the app's titles, the mail copy, the Alchemy stack names
   and the tests that assert them. The second renames every workspace package,
   import and service key. A new name changes line lengths, so format and check
   again:

   ```sh
   pnpm fmt:write
   pnpm install
   pnpm check
   ```

5. **Replace what names the owner.** `apps/infra/src/github.ts` writes Actions
   secrets and variables into the owner's GitHub repository (`owner` and
   `repository` at its top), and declares the public `Demos` R2 bucket that
   holds pull request screenshots. Set your own repository there, or remove pull
   request media (see "Keep or cut"). The "Pull requests" section of `AGENTS.md`
   names the owner's repository and Alchemy stage; rewrite it either way.

6. **Review the policy choices.** Each is a constant or a row in code. The
   values are the owner's engineering defaults, not legal advice, and
   `docs/guides/personal-data.md` lists every personal-data field they govern.
   - Stages: `prod` and `dev`, in `apps/infra/src/StageSettings.ts`. `dev`
     branches `prod`'s database (`apps/infra/src/Database.ts`), and only `prod`
     creates the mail sending subdomain
     (`apps/infra/src/MailSendingSubdomain.ts`), so a renamed stage changes all
     three files. The type check flags only the `Match.when` in `Database.ts`.
     It misses the plain `"prod"` strings in the `ref` at the top of `dev` in
     `Database.ts`, in `MailSendingSubdomain.ts`, and in
     `apps/infra/test/node/composeAuth.test.ts`, which `pnpm check` runs and
     which then fails.
   - Per-stage switches: each `stageSettings` row keeps the account-resolution
     writer (`accountResolution: "retry"`) and the maintenance ingress
     (`clientMaintenance: Option.none()`) off.
   - Region: PlanetScale `PS_5` in `eu-central` (`apps/infra/src/Database.ts`),
     and Durable Objects in the `eu` jurisdiction
     (`apps/backend/src/onboarding/onboardingPlatform.ts` and
     `apps/backend/src/onboarding/ledger/CaseErasureLedger.ts`). Choose before
     the first deploy, because a Durable Object never moves.
   - Reminders after 12 hours, 7 days and 30 days, churn a day later, expiry 59
     days after churn (`packages/onboarding/src/Client/ReminderOffsets.ts`).
   - An unresolved account case is reviewed at 7 and 28 days and erased at 30
     (`packages/onboarding/src/Client/AccountCase.ts`).
   - Expired sessions go at the next hourly sweep, and unverified sign-ups after
     7 days (`apps/backend/src/auth/RetentionPeriods.ts`).
   - Deleting an account needs a sign-in within the last 10 minutes
     (`packages/onboarding/src/Client/recentSignIn.ts`).

7. **Commit, then pass the local gate before your first push.** CI runs only
   format, lint and the type check. The pre-push hook refuses to push a commit
   until the long local suites have passed for it, then runs `pnpm check`. The
   run refuses a tree with any uncommitted or untracked change, so commit the
   rename first. It takes about 45 minutes and needs Docker running, because it
   starts its own Postgres; `docs/guides/local-gate.md` section 2 says how.

   ```sh
   git add --all
   git commit --message "Rename the starter"
   pnpm proof run local
   ```

8. **Look at the app.** Two commands run it on local workerd, with the stub auth
   Worker, and need no account, secret or Docker.

   ```sh
   pnpm --filter @pourover/infra dev:local
   pnpm shots
   ```

   `dev:local` prints the app's URL and the password that signs in any address
   at `example.test`, and stops the stack on Ctrl+C or a closed terminal.
   `pnpm shots` writes each screen at 390 and 1440 px to `shots/`, the files a
   pull request shows. It needs Chromium's headless shell, and without it prints
   the command that downloads it. A run killed with `SIGKILL` leaves workerd
   running; each command prints at start the one that clears it
   (`docs/guides/browser-tests.md` sections 1, 8, 9 and 10).

## Deploy for the first time

A first deploy needs two paid accounts and a mail domain:

- **Cloudflare on Workers Paid.** Sign-up fails on Workers Free, because hashing
  a password takes longer than its CPU limit.
- **PlanetScale**, with a service token that can create databases. `prod`
  creates a `PS_5` Postgres database, and `dev` a branch of it.
- **A mail domain** that Cloudflare Email can send from. `MAIL_FROM` is its
  sender address and is required by `plan` and `deploy`. `MAIL_ZONE_ID`, the
  zone's id, is optional; with it, `prod` also creates the sending subdomain.

Expect about $15 a month while both stages exist, plus test branches by the hour
(`docs/guides/database.md` section 5). The database figures are PlanetScale's
list prices for AWS `us-east-1`, so Frankfurt may cost more or less. Store both
credentials in an Alchemy profile as `docs/guides/database.md` section 2 shows,
then deploy `prod` before `dev`:

```sh
MAIL_FROM=noreply@mail.example.com pnpm --filter @pourover/infra run deploy --stage prod
MAIL_FROM=noreply@mail.example.com pnpm --filter @pourover/infra run deploy --stage dev
```

The backoffice deploys only when `BACKOFFICE_OWNER_EMAIL` and
`BACKOFFICE_ACCESS_ISSUER` are both set (`docs/guides/authentication.md` section
12). Before a stage runs the EU entries, run the placement gate in
`docs/guides/domain-jurisdiction-patch.md` section 7. Tear down `dev` before
`prod`; `prod`'s database has deletion protection (`docs/guides/database.md`
section 4).

## Keep or cut

Each optional piece, whether a team keeps it, and what removing it touches. The
steps below are written guidance, and no test checks them, so a later change can
leave them out of date. After removing a part, run `pnpm install` and
`pnpm check`, and read what fails: a test that still reads a deleted file by its
path, or a list that still names it. `pnpm check` does not run the local-runtime
suites; the push gate's `pnpm proof run local` (`docs/guides/local-gate.md`)
does.

| Piece                                              | Keep or cut                | What cutting it touches                                                                                                                                                                                                      |
| -------------------------------------------------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pull request media                                 | Cut, unless you post media | Its tool, the GitHub stack that declares its bucket, its guide and the census test that reads that stack, plus their entries in the root configs and the privacy record. "Remove pull request media" below lists each.       |
| Backoffice                                         | Off unless configured      | Leave the two backoffice variables unset and nothing of it deploys. Removing its code means first taking it out of the auth Worker, which still serves the backoffice's RPCs; "Remove the backoffice" below lists each step. |
| Maintenance ingress                                | Off by default             | Keep the code: `pnpm client-maintenance reapply` after a point-in-time restore of a client's onboarding Durable Object needs it (`docs/guides/client-maintenance.md` section 7).                                             |
| Account-resolution writer                          | Off by default             | One field in each `stageSettings` row (`docs/guides/account-case-retention.md` section 12).                                                                                                                                  |
| Mail provider                                      | Swap                       | A new `Mailer` layer (`packages/mail/src/Mailer.ts`), one line in each of the auth and Onboarding Worker entries, and the sending subdomain in the stack.                                                                    |
| Auth store                                         | Swap                       | Another Better Auth database layer, passed in `apps/backend/src/auth/worker.ts`.                                                                                                                                             |
| Better Auth                                        | Keep                       | Replacing it rewrites `packages/auth`, `apps/backend/src/auth` and the web app's sign-in calls. Callers need only the auth RPC contract.                                                                                     |
| The web app                                        | Keep                       | Removing it means rebinding the app address that auth and reminder links use (`apps/infra/src/composeAuth.ts`).                                                                                                              |
| Onboarding, with reminders, retention and deletion | Keep                       | Welded in. Removing it takes about 40 files outside its folders, and every way a client deletes their account goes with it.                                                                                                  |
| PlanetScale Postgres, Effect UI                    | Keep                       | Kept by the owner's decision, not offered as cuts. Effect UI is the released `effect/ui` in Effect 4.2.1, which replaced the snapshot of the archived `Effect-TS/ui` on 2026-12-08.                                          |
| The Domain patch and `repos/`                      | Keep                       | The patch's guard tests read `repos/alchemy`. Each hunk group retires on its own condition (`AGENTS.md`, "Patched dependencies").                                                                                            |

### Remove pull request media

If the GitHub stack was deployed, destroy it first, from a checkout that still
has `apps/infra/src/github.ts`. Then delete `tools/pr-media`,
`apps/infra/src/github.ts`, `apps/infra/test/node/owned-names-github.test.ts`
and `docs/guides/pr-media.md`, and edit:

- `package.json`: the `pr-media` script.
- `tsconfig.json`: the `./tools/pr-media` reference.
- `knip.jsonc`: `"src/github.ts"` in `apps/infra`'s entries, and the
  `tools/pr-media` workspace.
- `.oxlintrc.json`: the `@pourover/pr-media` line of the workspace map.
- `apps/infra/package.json`: the `@alchemy.run/github` dependency.
- `tools/suppressions/budget.json`: the `tools/pr-media` row.
- `tools/proof/src/ProofPlan.ts`: the paths `tools/pr-media/test/` and
  `apps/infra/test/node/owned-names-github.test.ts`; then regenerate
  `docs/proof/plan.md` with `pnpm proof plan write`.
- `docs/README.md`: the entry for the pull request media guide.
- `docs/guides/database.md`: the paragraph that says `src/github.ts` is not
  compiled by the census test and lists its resource types by hand.
- `docs/guides/personal-data.md`: row R1, the Cloudflare R2 row of the
  processors and the sentence on what the GitHub repository holds. Drop ", R the
  `Demos` bucket" from the store letters in section 2, and in section 3 change
  "M2, A4 and R1's keys outside `pr-`" to "M2 and A4".
- The "Pull requests" section of `AGENTS.md` and the media lines of
  `apps/www-app/AGENTS.md`, which still ask for uploaded screenshots.

### Remove the backoffice

The auth Worker hosts part of the backoffice, so take that out first.
`packages/auth/src/AuthRpcs.ts` merges `BackofficeRpcs` into `AuthWorkerRpcs`,
and `serveAuthRpcs` in `apps/backend/src/auth/Session.ts` serves them from a
`BackofficeHandlers` set
(`apps/backend/src/backoffice/auth/BackofficeHandlers.ts`).
`apps/backend/src/auth/worker.ts` builds that set with one call to
`admittedBackofficeHandlers`, verifies Access assertions (`AccessAssertion`,
`AccessCertificates`) and reads the website's URL with `readBackofficeUrl` for
Better Auth's optional backoffice host. Drop the backoffice group from
`AuthWorkerRpcs` and `serveAuthRpcs`, that call, the Access verifier and its
layers from the entry, and the backoffice host from `authBaseUrl`.

Then delete:

- `apps/www-backoffice`, `apps/backend/src/backoffice`,
  `apps/backend/src/access`, `apps/backend/test/backoffice`,
  `apps/backend/test/access` and `apps/infra/src/Backoffice.ts`.
- `apps/infra/test/local/backoffice` and `apps/infra/test/node/backoffice`, and
  every `backoffice*.test.ts` in `apps/infra/test/local` and
  `apps/infra/test/node`. `backoffice-gateway.test.ts` also pins the Onboarding
  Worker's two Durable Object classes, and holds the local password reset case,
  which builds its stack from the backoffice fixture (`./backoffice/client.ts`).
  Move both cases, the reset with a stack of its own, first.
- `apps/infra/scripts/backofficeCapture.ts` and its config, and
  `tools/oxlint/test/pourover/backoffice-auth-imports-lint.test.ts`.

And edit:

- `tsconfig.json`, `apps/infra/tsconfig.json`, `knip.jsonc` and
  `.oxlintrc.json`: the `www-backoffice` reference, workspace and map line.
- `apps/infra/package.json`: the `@pourover/www-backoffice` dependency and the
  `backoffice:capture` script.
- `apps/backend/package.json`: the `./access/*` and `./backoffice/*` exports,
  and `EmployeeAccounts.postgres.test.ts` in `test:postgres`.
- `apps/backend/.oxlintrc.json`: the override for `src/backoffice/*.ts`.
- `turbo.json`: the `apps/www-backoffice/.oxlintrc.json` input.
- `tools/suppressions/budget.json`: the `apps/www-backoffice` row, and the
  `apps/backend` and `apps/infra` counts lowered to what `pnpm suppressions`
  prints.
- The lint tests in `tools/oxlint/test`: the `apps/www-backoffice` config, its
  `node_modules` and its cases in `module-state-lint.test.ts`,
  `effect-shapes-lint.test.ts` and `test-placement-lint.test.ts`;
  `backofficeGatewayImplementation` in `layer-arguments.test.ts`; and the
  `apps/www-backoffice/tsconfig.json` entry in `rule-proof.test.ts`.
- `apps/infra/test/local/security-headers.test.ts`: the backoffice build and its
  case; the www-app's cases stay.
- `apps/infra/src/composeAuth.ts`: delete the backoffice gateway's Layer and its
  field of the Workers record, provide the Onboarding Layer alone, drop the
  backoffice line and its return field, then the imports and the
  `readBackofficeSetup` call that leaves unused.
- `apps/infra/alchemy.run.ts`: `backofficeUrl`.
- `apps/infra/src/ownedStacks.ts`: `WwwBackoffice` and `BackofficeGateway` in
  the Pourover entry's Worker ids, and the Access application line.
- The stack tests: the backoffice keys of the case in
  `apps/infra/test/node/composeAuth.test.ts` that checks the backoffice URL
  (keep its maintenance URL), the backoffice entries of
  `stack-identity.test.ts`, both Workers and the `BACKOFFICE_*` settings in
  `apps/infra/test/stack/secret-bindings.test.ts`, and those settings in
  `owned-names.test.ts`.
- `tools/proof/src/ProofPlan.ts`: the backoffice area; then regenerate
  `docs/proof/plan.md` with `pnpm proof plan write`.
- `docs/guides/authentication.md` section 12, "Test it", which describes the
  capture harness.
