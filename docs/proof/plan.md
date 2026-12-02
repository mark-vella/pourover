# Proof plan

Generated from `tools/proof/src/ProofPlan.ts` by `pnpm proof plan write`. Do not edit it by hand: `pnpm check` fails when the two differ.

It covers Client onboarding. It does not cover yet, and holds no promise of: Authentication: sign-up, sessions, password change and reset, /api/me, the gateway's auth rate limit, the auth Worker's RPCs and its retention sweep. The local workerd reset case lives in the backoffice area's apps/infra/test/local/backoffice-gateway.test.ts, whose stack it shares; Postgres roles, grants and the restricted Hyperdrive login; Backoffice behind Cloudflare Access, and employee accounts; The patched Domain host's erasure, unlisting and restore primitives, on a fixture model; EU placement of Domain's objects; Mail, database migrations, RPC transport, the web apps' shared form fields and controls, repository tooling, and the test suites' own runners and helpers; The shared scenarios' full mode on local workerd, run by hand or on a tag push, and the in-process check of its driver; What the stack deploys: the resources, bindings and deploy order of the stage stack, the secret bindings each Worker holds, what the build ships for each Worker and Website, and the web apps' security headers; Teardown: the census of what a stage leaves on the account, the generated names it reads back, the stage and prod teardowns, and prod's protection from a plain destroy. Their test files are listed below. Each promise has one cell for each test level: scheduled, naming the tests that prove it there; not applicable, with the reason the level cannot prove it; or not run, with the reason, naming only tests that would prove it. A scheduled cell's tests may prove only part of its promise, and a cell that says so names the part they prove. The check reads titles, not assertions, so read the tests.

No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record. So no deployed cell is scheduled: each says not run, and why.

26 promises and 156 cells: 51 scheduled, 58 not applicable, 47 not run.

## Levels

| Level | Suite |
| --- | --- |
| check | `pnpm check (every workspace's test script)` |
| postgres | `pnpm --filter @pourover/backend test:postgres` |
| grants | `pnpm --filter @pourover/infra test:grants-local` |
| local | `pnpm --filter @pourover/infra test:local` |
| browser | `pnpm --filter @pourover/infra test:browser` |
| deployed | `pnpm --filter @pourover/infra test:deployed` |

## Run records

`pnpm proof run local --record` writes a record into `docs/proof/runs/`. No person edits one, and `pnpm check` fails on a record that does not decode.

| Record | Commit | Started | Suites | Tests | Outcome |
| --- | --- | --- | --- | --- | --- |
| `2026-12-01-a9402f68bb-check-postgres-grants-local.json` | `a9402f68bb` | 2026-12-01T23:51:02.953Z | check (local), postgres (local), grants (local), local (local) | 145 | passed |

## Areas not yet in the plan

Their test files need no cell until the area is covered. Every test file of the repository belongs to exactly one area, so a new test file fails the check until an area names it.

- Authentication: sign-up, sessions, password change and reset, /api/me, the gateway's auth rate limit, the auth Worker's RPCs and its retention sweep. The local workerd reset case lives in the backoffice area's apps/infra/test/local/backoffice-gateway.test.ts, whose stack it shares. Tests: `packages/auth/test/`, `apps/backend/test/auth/`, `apps/backend/test/api/Authentication.test.ts`, `apps/backend/test/api/AuthRoutes.test.ts`, `apps/backend/test/api/AuthRateLimit.test.ts`, `apps/www-app/src/blocks/loggedOut/blocks/login/`, `apps/www-app/src/pages/login/`, `apps/www-app/src/routes.test.ts`, `apps/www-app/src/service/AuthSession.test.ts`, `apps/www-app/src/flags.test.ts`, `apps/infra/test/auth.test.ts`, `apps/infra/test/local/auth-rate-limit.test.ts`, `apps/infra/test/browser/password.spec.ts`.
- Postgres roles, grants and the restricted Hyperdrive login. Tests: `apps/infra/test/grants-local/`, `apps/infra/test/auth-runtime-grants.test.ts`, `apps/infra/test/auth-hyperdrive-rotation.test.ts`, `apps/infra/test/auth-restricted-serving.test.ts`, `apps/infra/test/node/auth-grants-probe/`, `apps/infra/test/node/auth-hyperdrive-rotation/`, `apps/infra/test/node/auth-restricted-serving/`, `apps/infra/test/node/auth-runtime-grants/`.
- Backoffice behind Cloudflare Access, and employee accounts. Tests: `apps/backend/test/access/`, `apps/backend/test/backoffice/`, `apps/www-backoffice/src/`, `apps/infra/test/node/backoffice/`, `apps/infra/test/local/backoffice-gateway.test.ts`, `apps/infra/test/local/backoffice-invalid-url.test.ts`, `apps/infra/test/node/backoffice-setup.test.ts`, `apps/infra/test/local/backoffice.test.ts`, `apps/infra/test/local/backoffice-unconfigured.test.ts`, `apps/infra/test/local/backoffice-website.test.ts`, `apps/infra/test/local/backoffice-website-unconfigured.test.ts`.
- The patched Domain host's erasure, unlisting and restore primitives, on a fixture model. Tests: `apps/infra/test/local/domain-erasure.test.ts`.
- EU placement of Domain's objects. Tests: `apps/infra/test/domain-placement.test.ts`, `apps/infra/test/local/domain-jurisdiction.test.ts`, `apps/infra/test/node/domain-placement-baseline.test.ts`, `apps/infra/test/node/domain-placement-control.test.ts`, `apps/infra/test/node/domain-placement-evidence.test.ts`, `apps/infra/test/node/domain-placement-inventory.test.ts`, `apps/infra/test/node/domain-placement-lifecycle.test.ts`, `apps/infra/test/node/domain-placement-recovery.test.ts`, `apps/infra/test/local/domain-placement-smoke.test.ts`.
- Mail, database migrations, RPC transport, the web apps' shared form fields and controls, repository tooling, and the test suites' own runners and helpers. Tests: `apps/backend/test/mail/`, `apps/backend/test/rpc/`, `apps/backend/test/RedactedQueryNames.test.ts`, `packages/db/test/`, `packages/ui/www/test/`, `tools/citations/test/`, `tools/oxlint/anti-slop/`, `tools/oxlint/test/`, `tools/pr-media/test/`, `tools/proof/test/`, `tools/openapi/test/`, `tools/suppressions/test/`, `tools/vendored-repos/test/`, `tools/vitest-config/test/`, `apps/www-app/src/golden.test.ts`, `apps/www-app/src/testing/normalizeHtml.test.ts`, `apps/www-app/src/testing/goldenPage.test.ts`, `apps/www-app/src/pages/account/AccountPage.golden.test.ts`, `apps/www-app/src/pages/onboarding/OnboardingPage.golden.test.ts`, `apps/infra/test/browser/www-app.test.ts`, `apps/infra/test/browser/shot-cases.test.ts`, `apps/infra/test/browser/StageLock.test.ts`, `apps/infra/test/node/www-app/`, `apps/infra/test/node/fixtureDatabases.test.ts`, `apps/infra/test/node/Scenario.test.ts`, `apps/infra/test/node/ClientMaintenanceDrill.test.ts`, `apps/infra/test/node/retention-drill-classes.test.ts`, `apps/infra/test/node/test-scripts.test.ts`, `apps/infra/test/node/network-refused.test.ts`, `apps/infra/test/node/local-file-order.test.ts`.
- The shared scenarios' full mode on local workerd, run by hand or on a tag push, and the in-process check of its driver. Tests: `apps/infra/test/scenarios/`, `apps/infra/test/node/scenario-drivers.test.ts`.
- What the stack deploys: the resources, bindings and deploy order of the stage stack, the secret bindings each Worker holds, what the build ships for each Worker and Website, and the web apps' security headers. Tests: `apps/infra/test/stack/`, `apps/infra/test/build/`, `apps/infra/test/local/security-headers.test.ts`, `apps/infra/test/node/stack-identity.test.ts`.
- Teardown: the census of what a stage leaves on the account, the generated names it reads back, the stage and prod teardowns, and prod's protection from a plain destroy. Tests: `tools/teardown/test/`, `apps/infra/test/node/owned-names-github.test.ts`, `apps/infra/test/node/owned-names.test.ts`, `apps/infra/test/node/prod-protection.test.ts`.

## Client onboarding

| Promise | check | postgres | grants | local | browser | deployed |
| --- | --- | --- | --- | --- | --- | --- |
| [stepsInOrder](#stepsinorder) | 15 tests | not applicable | not applicable | 2 tests | 1 test | not run |
| [ownWorkflowOnly](#ownworkflowonly) | 19 tests | not applicable | not applicable | 3 tests | not run | not run |
| [clientCommandIds](#clientcommandids) | 11 tests | not applicable | not applicable | 1 test | not run | not run |
| [liveProgress](#liveprogress) | 26 tests | not applicable | not applicable | 1 test | 3 tests | not run |
| [watchResume](#watchresume) | not run | not applicable | not applicable | not run | not run | not run |
| [optimisticSteps](#optimisticsteps) | 30 tests | not applicable | not applicable | not run | not run | not run |
| [gatewayForward](#gatewayforward) | 7 tests | not applicable | not applicable | 2 tests | 2 tests | not run |
| [oneCommandAtATime](#onecommandatatime) | not applicable | not applicable | not applicable | not run | not run | not run |
| [requestBounds](#requestbounds) | 15 tests | not applicable | not applicable | not run | not run | not run |
| [countryCode](#countrycode) | not run | not applicable | not applicable | not run | not run | not run |
| [accountWrite](#accountwrite) | 46 tests | not run | not applicable | 1 test | 1 test, part | not run |
| [queueRecovery](#queuerecovery) | 6 tests, part | not applicable | not applicable | 5 tests, part | not applicable | not run |
| [accountResolution](#accountresolution) | 29 tests | not applicable | not applicable | 2 tests | 1 test | not run |
| [ownerResolution](#ownerresolution) | 22 tests | not applicable | not applicable | 3 tests | not applicable | not run |
| [reminders](#reminders) | 21 tests | not applicable | not applicable | not run | not applicable | not run |
| [churn](#churn) | 12 tests | not applicable | not applicable | 1 test, part | not run | not run |
| [stopReminders](#stopreminders) | 45 tests | not applicable | not applicable | 2 tests, part | not run | not run |
| [workflowExpiry](#workflowexpiry) | 20 tests | not applicable | not applicable | 1 test | not run | not run |
| [caseRetention](#caseretention) | 37 tests | not applicable | not applicable | 1 test, part | 1 test | not run |
| [erasureLedger](#erasureledger) | 7 tests | not applicable | not applicable | 1 test | not applicable | not run |
| [restoreReapply](#restorereapply) | 31 tests | not applicable | not applicable | 4 tests | not applicable | not run |
| [accountDeletionByClient](#accountdeletionbyclient) | 54 tests | 3 tests | not applicable | 2 tests | 4 tests | not run |
| [accountDeletionByOwner](#accountdeletionbyowner) | 19 tests | 2 tests | not applicable | 1 test | not applicable | not run |
| [contractEvolution](#contractevolution) | 13 tests | not applicable | not applicable | not run | not run | not run |
| [accessibleScreens](#accessiblescreens) | 2 tests, part | not applicable | not applicable | not applicable | 9 tests | not run |
| [telemetryRedaction](#telemetryredaction) | 4 tests | not applicable | not applicable | 2 tests | not applicable | not run |

### stepsInOrder

A client starts onboarding, saves a profile, accepts the terms and submits, in that order; a step out of order is refused with the current progress

- **check**, scheduled:
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records the start from NotStarted, then a repeated start records nothing
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses terms and submit, ignores completion, and saves the profile
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses submit, ignores completion and an equal profile, saves a new one, and accepts terms
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses profile and terms, and ignores submit and completion
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records nothing in every state after the start, and replies the progress unchanged
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses a step out of order with the evidence of the owner's own progress
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: entering the page starts the workflow, and the watch shows its progress
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: entering the page starts the workflow, and the watch shows its progress
  - `apps/www-app/src/pages/onboarding/OnboardingPage.play.test.ts`: starts the workflow, saves a profile, and the watch moves the page to the terms
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: walks from the profile form through the terms and submit, and the watch shows the dashboard
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: walks from the profile form through the terms and submit, and the watch shows the dashboard
  - `apps/www-app/src/scene.test.ts`: a successful sign-in lands on onboarding, which starts the workflow
  - `apps/www-app/src/init.test.ts`: sends a signed-in visitor of / to onboarding and starts the workflow for the actor
  - `apps/www-app/src/service/Onboarding.test.ts`: returns the reply's progress
  - `apps/www-app/src/service/Onboarding.test.ts`: keeps a rejection typed, with its fields
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled:
  - `apps/infra/test/local/www-app.test.ts`: the app's Onboarding Service reports a refused step, a foreign workflow and a missing session by tag
  - `apps/infra/test/local/www-app.test.ts`: a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing
- **browser**, scheduled:
  - `apps/infra/test/browser/onboarding.spec.ts`: signs in and onboards by keyboard alone, with focus on each new screen's heading
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: submitting before accepting the terms is refused with StepNotAllowed and the current progress
  - would prove it: `apps/infra/test/onboarding.test.ts`: a second session for the same client resumes the same workflow
  - would prove it: `apps/infra/test/onboarding.test.ts`: a fresh client completes onboarding through the account write, repeats change nothing, and /api/me turns onboarded
  - would prove it: `apps/infra/test/auth-restricted-serving.test.ts`: a password client signs up, verifies, signs in, completes onboarding through the Website and signs out

### ownWorkflowOnly

Only the signed-in client reads or changes their own workflow; another client, a superadmin and a visitor without a session are refused

- **check**, scheduled:
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses another client's commands before any state check and records nothing
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses another client on a workflow that has not started
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses a superadmin on their own user id and records nothing
  - `packages/onboarding/test/ClientOnboarding.model.test.ts`: keeps seven laws over generated command sequences (beside the proof: generated command sequences on Domain.InMemory check, after every step, that a step by another client is refused and records nothing (law 5); dropping ownWorkflow from StopReminders broke it)
  - `packages/onboarding/test/ClientOnboardingApi.test.ts`: a client reaches only its own commands and reads, and every one of them runs Session
  - `packages/onboarding/test/descriptions.test.ts`: has a description on each error, but Domain's own ConsistencyTimeout (beside the proof: fails when an error one of the three onboarding Apis can answer, Session's Unauthorized included, has no description; removing Unauthorized's broke it)
  - `packages/onboarding/test/ClientProgress.test.ts`: lets only the client the key names read it, and no one without a session
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: starts the owner's workflow once through the Session middleware and refuses everyone else
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: answers every call without a session with Unauthorized
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: answers AuthenticationUnavailable when the session lookup fails or the auth Worker is unreachable
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses another client's and a superadmin's commands and reads, leaving the owner's workflow unchanged
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses another client's read of the owner's workflow
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses a superadmin's read of another user's workflow, even one named by the superadmin's own id
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a forbidden step keeps the page and shows why
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a forbidden step keeps the page and shows why
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a lost session is reported to the parent
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a lost session is reported to the parent
  - `apps/www-app/src/init.test.ts`: sends a signed-out visitor of /onboarding to the login page
  - `apps/www-app/src/scene.test.ts`: a signed-out visitor who opens the account address is redirected to the login page
- **postgres**, not applicable: test:postgres runs the auth Worker's session read on Postgres and no onboarding model, so no refusal is decided there. It proves only the actor every refusal judges, a precondition: apps/backend/test/auth/Session.postgres.test.ts "carries when the session was signed in, keeps it across a refresh, starts later on a new sign-in, and drops it when impersonated" reads a real session's user id and role.
- **grants**, not applicable: test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run GetActor or a refusal it informs. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".
- **local**, scheduled:
  - `apps/infra/test/local/www-app.test.ts`: a watch through the gateway and through the app refuses a missing session and a foreign workflow by tag
  - `apps/infra/test/local/case-erasure-ledger.test.ts`: refuses a live events read of a client's progress to another client and to no session
  - `apps/infra/test/local/account-deletion.test.ts`: a signed-in client's rejected command and read for another id store that id nowhere, and the id's first accepted command lists it
- **browser**, not run: No browser case signs in a second client or a superadmin.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: a client cannot read or change another user's workflow
  - would prove it: `apps/infra/test/onboarding.test.ts`: every onboarding call is Unauthorized without a session, and the Onboarding Worker has no URL
  - would prove it: `apps/infra/test/onboarding.test.ts`: a superadmin is forbidden from client onboarding and cannot set status through the admin API

### clientCommandIds

A client resends a step under its own command id and gets the first reply; an id the client does not own is refused

- **check**, scheduled:
  - `packages/onboarding/test/ClientCommandId.test.ts`: an id the app mints for a client is one that client owns, and no other actor does
  - `packages/onboarding/test/ClientCommandId.test.ts`: decodes only an owner, a colon and a lowercase UUID v4
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: accepts the owner's own commandId, and a resend under it returns the first reply and records nothing
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses another client's replay of the owner's commandId, so it returns no receipt
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses a client's send under a scheduled command's id, so the scheduled churn still records
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: accepts a commandId only as its client owner's userId, a colon and a UUID v4
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/command.test.ts`: a new step is sent for the user's own workflow under a fresh id of the user's own
  - `apps/www-app/src/pages/onboarding/command.test.ts`: a new step is sent for the user's own workflow under a fresh id of the user's own
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/command.test.ts`: a resent step goes out under the id it was first sent with
  - `apps/www-app/src/pages/onboarding/command.test.ts`: a resent step goes out under the id it was first sent with
  - `apps/www-app/src/service/Onboarding.test.ts`: dies when Session refuses the command id, which only a bug in the app sends
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled:
  - `apps/infra/test/local/www-app.test.ts`: a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing
- **browser**, not run: No browser case resends a step. account.spec.ts resends a deletion, but the resend is refused or decided again, so it never gets a first reply back.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: a client's own command id resends its first reply, and another client's replay or a scheduled id is refused

### liveProgress

The page follows the workflow through a live watch of the ClientProgress View, which holds the aggregate's own state, and runs only on the onboarding page

- **check**, scheduled:
  - `packages/onboarding/test/ClientProgress.test.ts`: follows the aggregate's state through a client's whole workflow, frame by frame
  - `packages/onboarding/test/ClientProgress.test.ts`: covers every event the aggregate records
  - `packages/onboarding/test/ClientProgress.test.ts`: holds the aggregate's state after $name
  - `packages/onboarding/test/ClientProgress.test.ts`: declares no version, so no deploy recomputes a key from a history an erase has shortened
  - `packages/onboarding/test/ClientProgress.test.ts`: emits no events, so it stores no entry that copies the profile
  - `packages/onboarding/test/ClientProgress.test.ts`: has no consumer, which would copy its state into another log
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/subscription.test.ts`: reports each progress of the user's own workflow, then the account's deletion
  - `apps/www-app/src/pages/onboarding/watchClientProgress.test.ts`: reports each progress of the user's own workflow, then the account's deletion
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/subscription.test.ts`: maps a refused watch to its problem by tag
  - `apps/www-app/src/pages/onboarding/watchClientProgress.test.ts`: maps a refused watch to its problem by tag
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/subscription.test.ts`: keeps a silent watch open past the 20-second call deadline
  - `apps/www-app/src/pages/onboarding/watchClientProgress.test.ts`: keeps a silent watch open past the 20-second call deadline
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/subscription.test.ts`: logs a frame the page cannot decode, then shows the watch as unavailable
  - `apps/www-app/src/pages/onboarding/watchClientProgress.test.ts`: logs a frame the page cannot decode, then shows the watch as unavailable
  - `apps/www-app/src/progress-watch.test.ts`: runs only on the onboarding page: it ends when the visitor leaves and starts again on return
  - `apps/www-app/src/progress-watch.test.ts`: a signed-in visitor who lands on a missing page starts no watch until they open onboarding
  - `apps/www-app/src/progress-watch.test.ts`: keeps running while signing out waits for its answer, and ends once the visitor is signed out
  - `apps/www-app/src/progress-watch.test.ts`: a watch refused for a lost session leads to the login page and does not start again
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a restarted watch shows loading until its first frame, and a stopped page stays stopped
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a restarted watch shows loading until its first frame, and a stopped page stays stopped
  - `apps/www-app/src/pages/onboarding/OnboardingPage.play.test.ts`: returning to the page commits no screen from before it left: loading shows first
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a watch that ends $name stops the page, and a retry starts it again
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a watch that ends $name stops the page, and a retry starts it again
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a watch that ends $name shows why and a retry, which starts and watches again
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a watch that ends $name shows why and a retry, which starts and watches again
  - `apps/www-app/src/scene.test.ts`: returning to onboarding shows no stale screen before the watch's first frame
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled:
  - `apps/infra/test/local/www-app.test.ts`: a watch through the app origin follows one workflow from StartOnboarding to Completed, and a resent step adds nothing
- **browser**, scheduled:
  - `apps/infra/test/browser/navigation.spec.ts`: a reload of a deep link shows the saved step, with focus on its heading
  - `apps/infra/test/browser/navigation.spec.ts`: back leaves the onboarding page and closes its live read; forward returns and opens a new one
  - `apps/infra/test/browser/navigation.spec.ts`: signing out closes the live read and returns home
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/auth.test.ts`: through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded

### watchResume

One watch never goes backwards: it skips a snapshot at or below its cursor, and a socket that closes without an Exit reconnects from that cursor with backoff min(5 s, 100 ms × 2^n), failing with RpcClientError after 8 attempts in a row

- **check**, not run: No test closes a watch's socket or offers it an older snapshot, so the cursor skip, the backoff and the eighth failure are never observed; the guides cite only the patched source. The page's handling of the final failure is liveProgress's.
- **postgres**, not applicable: A watch's socket and cursor live in the browser and the View's object; Postgres holds neither.
- **grants**, not applicable: A watch reads no Postgres table of its own; its session check is ownWorkflowOnly's.
- **local**, not run: No local-runtime case drops a watch's socket or replays an older snapshot to it.
- **browser**, not run: No browser case drops the socket; navigation.spec.ts closes it only by leaving the page.
- **deployed**, not run: No deployed suite covers it.

### optimisticSteps

A step shows the screen it leads to at once, and a lost reply keeps the intent and its id, so taking the step again resends it

- **check**, scheduled:
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a frame that differs from the prediction replaces it while the reply is still out
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a frame that differs from the prediction replaces it while the reply is still out
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a lost reply leaves the step unconfirmed, and taking it again resends it under the same id
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a lost reply leaves the step unconfirmed, and taking it again resends it under the same id
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a changed profile after a lost reply is a new intent, so it goes out under a new id
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a changed profile after a lost reply is a new intent, so it goes out under a new id
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a lost reply keeps its id through frames that do not record the step and a restarted watch
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a lost reply keeps its id through frames that do not record the step and a restarted watch
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a recorded step stays settled when a later frame from another device changes the profile
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a recorded step stays settled when a later frame from another device changes the profile
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a rejected prediction rolls back to the watched step and shows why, until the watch shows a change
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a rejected prediction rolls back to the watched step and shows why, until the watch shows a change
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a reply that settles after a newer watched state leaves that state in place
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a reply that settles after a newer watched state leaves that state in place
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: an accepted step shows the next screen at once, and the watch fills in what the server recorded
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: an accepted step shows the next screen at once, and the watch fills in what the server recorded
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a refused prediction rolls back to the watched step and shows why
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a refused prediction rolls back to the watched step and shows why
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a lost reply shows the watched step with a notice, and taking the step again resends the same id
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a lost reply shows the watched step with a notice, and taking the step again resends the same id
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a saved profile whose frame the watch skipped does not hide the completed workflow another device reached
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a saved profile whose frame the watch skipped does not hide the completed workflow another device reached
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a start that fails after the watch has shown progress keeps the page, and the watch still moves it
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a start that fails after the watch has shown progress keeps the page, and the watch still moves it
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/command.test.ts`: a failed step reports its intent, its problem by tag and the id it was sent under
  - `apps/www-app/src/pages/onboarding/command.test.ts`: a failed step reports its intent, its problem by tag and the id it was sent under
  - `apps/www-app/src/service/Onboarding.test.ts`: fails a call with no answer within 20 seconds with OnboardingUnavailable
  - `apps/www-app/src/service/Onboarding.test.ts`: reports the gateway's empty 503 for an unreachable Onboarding Worker as OnboardingUnavailable
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, not run: No local-runtime case loses a step's reply or predicts a screen; it drives the Services, not the page.
- **browser**, not run: No browser case loses a step's reply; account.spec.ts loses a deletion's, which accountDeletionByClient cites.
- **deployed**, not run: No deployed suite covers it.

### gatewayForward

The gateway hands the onboarding Api's POST and WebSocket upgrade unchanged to the private Onboarding Worker, and answers 426 to a plain GET

- **check**, scheduled:
  - `apps/backend/test/api/OnboardingRoutes.test.ts`: returns the Onboarding Worker's status, NDJSON body and every Set-Cookie unchanged
  - `apps/backend/test/api/OnboardingRoutes.test.ts`: returns an Onboarding Worker error status and body unchanged
  - `apps/backend/test/api/OnboardingRoutes.test.ts`: hands the Onboarding Worker the original request with its URL, method, cookie and body
  - `apps/backend/test/api/OnboardingRoutes.test.ts`: answers 503 with no detail and logs only the binding and error tag when the binding rejects or is missing
  - `apps/backend/test/api/OnboardingRoutes.test.ts`: forwards POST /api/onboarding/client and a WebSocket upgrade on GET, answering 426 to a plain GET and 404 elsewhere
  - `apps/backend/test/api/OnboardingRoutes.test.ts`: forwards the Domain client's POST /api/onboarding/client/ with its trailing slash
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: serves the Api over HTTP, answering 200 with typed replies and failures, and reads ignore a commandId
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled:
  - `apps/infra/test/local/www-app.test.ts`: a plain GET on the live-read path is answered 426 by the gateway and through the app
  - `apps/infra/test/local/onboarding-entry.test.ts`: the real recording Onboarding entry boots and answers a read and a command as RPC through the gateway
- **browser**, scheduled:
  - `apps/infra/test/browser/onboarding.spec.ts`: signs in and onboards by keyboard alone, with focus on each new screen's heading
  - `apps/infra/test/browser/navigation.spec.ts`: back leaves the onboarding page and closes its live read; forward returns and opens a new one
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: a Domain call through the gateway reaches the client's aggregate on the Onboarding Worker
  - would prove it: `apps/infra/test/onboarding.test.ts`: every onboarding call is Unauthorized without a session, and the Onboarding Worker has no URL
  - would prove it: `apps/infra/test/auth.test.ts`: through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded

### oneCommandAtATime

The commands of one workflow run one at a time, because Domain's host decides each inside the Durable Object's blockConcurrencyWhile and Pourover adds no lock of its own

- **check**, not applicable: Domain.InMemory orders a workflow's commands with its own semaphore (@alchemy.run/domain/src/InMemory.ts:399), not the Cloudflare host's blockConcurrencyWhile (@alchemy.run/domain/src/Cloudflare/index.ts:146-150), so a test here would prove the in-memory host's order, not the deployed one's.
- **postgres**, not applicable: Commands are ordered inside the Durable Object; Postgres runs none of them.
- **grants**, not applicable: Commands are ordered inside the Durable Object; no role takes part.
- **local**, not run: No local-runtime case sends two commands to one workflow at once, though workerd runs the host's blockConcurrencyWhile, so one could prove it.
- **browser**, not run: No browser case sends two steps of one workflow at once.
- **deployed**, not run: No deployed suite covers it.

### requestBounds

The Onboarding Worker refuses a command body over 2048 bytes, empty or not NDJSON, and a display name that is empty, untrimmed or over 64 code points, before any handler runs

- **check**, scheduled:
  - `apps/backend/test/onboarding/RequestBounds.test.ts`: $name
  - `apps/backend/test/onboarding/RequestBounds.test.ts`: leaves a GET, such as a live read's WebSocket upgrade, to the app
  - `apps/backend/test/onboarding/RequestBounds.test.ts`: passes the largest SaveProfile the client sends unchanged, with at least half the budget to spare
  - `packages/onboarding/test/ProfileInput.test.ts`: $name: $accepted
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: saves a 64-character display name and refuses a 65-character one before any handler runs
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: an incomplete profile sends nothing and marks the missing fields
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: an incomplete profile sends nothing and marks the missing fields
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a 65-character display name sends nothing and says why
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a 65-character display name sends nothing and says why
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a display name of only spaces is required, not too long
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a display name of only spaces is required, not too long
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a 65-character display name is described as too long and keeps the form from saving
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a 65-character display name is described as too long and keeps the form from saving
- **postgres**, not applicable: Refused before any handler or Session runs, so no Postgres read or role takes part.
- **grants**, not applicable: Refused before any handler or Session runs, so no Postgres read or role takes part.
- **local**, not run: No local-runtime case sends an oversized or non-NDJSON body to the client onboarding path; client-maintenance.test.ts bounds only the maintenance ingress (ownerResolution).
- **browser**, not run: No browser case covers it.
- **deployed**, not run: No deployed suite covers it.

### countryCode

SaveProfile takes a country code only from the 249 assigned ISO 3166-1 alpha-2 codes

- **check**, not run: No test sends an unassigned country code beside a valid name. The invalid profile in apps/backend/test/onboarding/ClientOnboardingApi.test.ts pairs XX with a blank name, so its refusal does not show the code was refused.
- **postgres**, not applicable: Refused before any handler or Session runs, so no Postgres read or role takes part.
- **grants**, not applicable: Refused before any handler or Session runs, so no Postgres read or role takes part.
- **local**, not run: No local-runtime case sends an unassigned country code.
- **browser**, not run: No browser case enters an unassigned country code.
- **deployed**, not run: No deployed suite covers it.

### accountWrite

After Submit the auth Worker marks the account onboarded, at least once, and the workflow completes without another Submit

- **check**, scheduled:
  - `packages/onboarding/test/AccountWrite.test.ts`: writes the account again without firing the recheck again, and the next recheck completes it
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: keeps the first terms, ignores completion, saves a new profile, then submit replies finishing and completes
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses profile and terms, and a repeated submit asks for the account update again
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records a recheck in Finishing, and the policy writes the account again and completes
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records nothing for a recheck in Completed
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records nothing for a recheck before the submit
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses terms and submit, ignores completion and a recheck, and saves the profile
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: takes the owner from a saved profile to completed, through the account write
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: rechecks a failed account write two minutes after the submit, which completes the workflow
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: redelivers an account write refused for its configuration, and completes once it is repaired
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: starts no account write for a staged delivery once its workflow completed
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: marks the user onboarded through the auth Worker with the account write key, binding it once
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: reports the auth Worker's failed account update as onboarding's account update failure
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: reports an unreachable auth Worker as onboarding's account update failure
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: gives up on an auth Worker that has not answered after 4 seconds, logging the timeout
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a finishing frame without an account write, or with a pending one, keeps the waiting screen
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a finishing frame without an account write, or with a pending one, keeps the waiting screen
  - `apps/backend/test/auth/Session.test.ts`: MarkOnboarded sets the status, and a second call succeeds and keeps it
  - `apps/backend/test/auth/Session.test.ts`: writes when the caller presents the account write key
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fast: the kick, the 10 s backstop and the scheduler's 30 s retry complete one Submit
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: slow: the kick's write outlives the 10 s backstop, which finds the lease busy and runs again when the 60 s lease expires, without a resubmit
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: overlap: the busy backstop moves its drain to the lease's expiry, and after two slow failures the recheck's kick writes the account
  - `apps/backend/test/support/in-process-cloudflare-fakes.test.ts`: implement every native state and storage member Alchemy's workerd wrappers call (beside the proof: fails when Alchemy's workerd wrappers start calling a native state or storage member the in-process host's fake lacks)
  - `apps/backend/test/support/in-process-cloudflare-fakes.test.ts`: give the Worker every member Alchemy's declare paths and Domain's backfill read (beside the proof: fails when Alchemy's Durable Object or Workflow declare path, or Domain's backfill, reads a Worker member the in-process host's fake Worker lacks)
  - `apps/backend/test/support/in-process-cloudflare-fakes.test.ts`: build each object with the bridge options Cloudflare's own bridge passes (beside the proof: fails when Cloudflare's own bridge passes its objects other options than the in-process host does)
  - `apps/backend/test/support/in-process-cloudflare-fakes.test.ts`: strip the trace context a stub appends as Alchemy's internal takeRpcTraceContext does (beside the proof: fails when Alchemy's stub carries its trace context another way than the in-process host strips it)
  - `apps/backend/test/support/in-process-cloudflare-fakes.test.ts`: select Alchemy's runtime phase through ALCHEMY_PHASE (beside the proof: fails when Alchemy stops selecting its runtime phase through ALCHEMY_PHASE, which the in-process host sets)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: starts its clock where Alchemy's alarm scheduler accepts it, so a Submit needs no advance first (beside the proof: fails when the in-process host's clock starts where Alchemy's alarm scheduler refuses a Submit's alarm)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a case that ends while its account write is still held, naming the work left (beside the proof: fails when a case on the in-process host can end with a virtual sleep still pending, or name none of the waitUntil work the sleep left)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a case that ends while a blockConcurrencyWhile section is still held, naming the object (beside the proof: fails when a case on the in-process host can end with a blockConcurrencyWhile section still holding its object)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a case whose delivery swallows a storage call the fake fails, which no test planted (beside the proof: fails when a storage call the in-process host's fake fails, which no test planted, leaves the case passing because the code swallowed it)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: does not report a planted failure of a drain's lease release: the lease stays until it expires, and the next drain completes the workflow (beside the proof: fails when a storage failure a test planted on a drain trips the in-process host's own report, or does not fail the call it names)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a case whose waitUntil work rejects after the last settle, naming the rejection (beside the proof: fails when a case on the in-process host can end with a rejected waitUntil promise unreported, or reported without its cause)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a case whose waitUntil work never settles, naming the object, without waiting on real time (beside the proof: fails when a waitUntil promise that never settles can hang the in-process host's teardown instead of failing it, naming the object)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a case whose waitUntil work never settles beside work that keeps settling, naming the object (beside the proof: fails when a waitUntil promise that never settles can hang the in-process host's teardown while other waitUntil work keeps settling)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a settle that meets two defects, naming both (beside the proof: fails when the in-process host's settle names only the first of the defects one step raised)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: names the waitUntil work that never settles beside a defect at teardown (beside the proof: fails when a teardown the in-process host stops on a defect leaves unnamed the waitUntil work that never settled)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: names the waitUntil work a held gate leaves at teardown (beside the proof: fails when a teardown the in-process host stops on a held gate leaves unnamed the waitUntil work it left)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: names a planted fault that never fired beside the work a case left in flight (beside the proof: fails when the in-process host's teardown reports work in flight without the planted faults that never fired, or the other way round)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: counts a planted fault as fired when work the case left in waitUntil fires it at teardown (beside the proof: fails when the in-process host's teardown reports as never fired a planted fault that work left in waitUntil fires while it settles)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: fails a read of a queue whose stored key names no seq, naming the key (beside the proof: fails when the in-process host's queue read meets a stored key whose seq does not parse without naming the key)
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: refuses TestClock.adjust, which would move time without stepping through the host's sleeps (beside the proof: fails when TestClock.adjust can move the in-process host's time without stepping through its sleeps)
  - `apps/backend/test/support/fakeDurableObjectState.test.ts`: reports a storage call that fails outside any gated section (beside the proof: fails when a refused storage call outside a gated section can go unreported by the in-process host's fake)
  - `apps/backend/test/support/fakeDurableObjectState.test.ts`: refuses a nested blockConcurrencyWhile, which it does not emulate, instead of waiting forever (beside the proof: fails when a blockConcurrencyWhile called synchronously inside a section waits forever in the in-process host's fake instead of dying)
- **postgres**, not run: No test:postgres case runs MarkOnboarded; apps/backend/test/auth/Session.test.ts runs it on Better Auth's memory adapter, and only deployed suites write it on PlanetScale.
- **grants**, not applicable: test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run MarkOnboarded. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".
- **local**, scheduled:
  - `apps/infra/test/local/redelivery.test.ts`: redelivers a fast-failing account write until the workflow completes, with the callback backoff
- **browser**, scheduled for part: the workflow completing after one Finish, without another Submit; the browser stack's account write is a stub that records nothing (apps/infra/test/browser/onboarding/worker.ts), so no browser case sees the account marked
  - `apps/infra/test/browser/onboarding.spec.ts`: signs in and onboards by keyboard alone, with focus on each new screen's heading
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: a fresh client completes onboarding through the account write, repeats change nothing, and /api/me turns onboarded
  - would prove it: `apps/infra/test/auth.test.ts`: through the app origin, a live read follows onboarding to Completed by the real account write, and /api/me turns onboarded
  - would prove it: `apps/infra/test/auth-restricted-serving.test.ts`: a password client signs up, verifies, signs in, completes onboarding through the Website and signs out
  - would prove it: `apps/infra/test/auth-hyperdrive-rotation.test.ts`: gate 3: the real auth Worker serves sign-up, session lookup, account completion and sign-out on generation A

### queueRecovery

A delivery that is slow, fails, hangs or loses its answer is delivered again by the patched Domain queue, without another command

- **check**, scheduled for part: a backstop that finds the lease busy moving its drain to the lease's expiry, a scheduled command's backstop staged in its alarm pass with no attempts, a busy kick after that commit scheduling nothing, a holder that outlives its lease leaving its successor's row and lease, a drain whose lease another drain took, as it listed or acknowledged a row, starting and acknowledging no further row, a foreign numeric or structured lease waited out, a corrupt one stopping the queue with its wake, a refused reschedule keeping its retry, a failed release keeping the lease until it expires, and a backstop whose row and lease release both fail logging both in one Cause, on the in-process host, which runs the patched Domain queue over Alchemy's alarm scheduler on a virtual clock; Domain.InMemory has no lease or alarm, and every other fault below runs only on local workerd; the patch guard tools/vendored-repos/test/queue-wake-patch.test.ts reads the vendored source, not the behaviour
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: overlap: the busy backstop moves its drain to the lease's expiry, and after two slow failures the recheck's kick writes the account
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: takeover: a holder that outlives its lease cannot acknowledge or release its successor's work, on success or failure
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: stale owner: a drain whose lease was taken acknowledges no further row, before its first row or after an acknowledgement
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: stored leases and storage faults: a foreign lease waits out its expiry, a corrupt one stops the queue with its wake, a refused reschedule keeps its retry, and a failed release keeps the lease until it expires
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: cleanup Cause: a backstop drain whose row and lease release both fail logs both failures, keeps its row, lease, retry and wake, and completes after the lease expires
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: a reminder's commit in its alarm pass, while another drain holds the outbox lease: the kick schedules nothing, and the backstop, due 10 s later with no attempts, finds the lease busy and mails the reminder once at its first retry, past the lease's expiry
- **postgres**, not applicable: The queue lives in Durable Object storage; what a redelivered account write does in Postgres is accountWrite's.
- **grants**, not applicable: The queue lives in Durable Object storage; what a redelivered account write does in Postgres is accountWrite's.
- **local**, scheduled for part: a delivery that hangs until workerd resets its policy, rows a crashed policy committed, and a delivery whose answer was lost, each delivered again, and a busy kick after its alarm pass ended keeping its rows, backstop and wake; no local-runtime case delivers a row that waited out a busy lease
  - `apps/infra/test/local/redelivery.test.ts`: aggregate outbox: a policy receive that hangs past the outbox backstop until workerd resets the policy is redelivered without another Submit
  - `apps/infra/test/local/redelivery.test.ts`: crash: rows a policy committed before it crashed, ahead of their kick, reach the restarted instance
  - `apps/infra/test/local/redelivery.test.ts`: view outbox: a View's delivery that hangs past the View's backstop until workerd resets its policy is redelivered without another command
  - `apps/infra/test/local/queue-faults.test.ts`: ended pass: a kick whose alarm pass has finished finds the lease busy, schedules nothing, and keeps its rows, its backstop and its wake
  - `apps/infra/test/local/queue-faults.test.ts`: lost answer: a delivery the policy committed but whose answer was lost is not staged again, and a new workerd process over the same storage completes the workflow without another Submit
- **browser**, not applicable: The queue has no screen; a browser cannot inject a queue fault.
- **deployed**, not run: No deployed case injects a queue fault.

### accountResolution

An account the auth Worker cannot onboard is recorded once as needing resolution, only where the stage binds ACCOUNT_RESOLUTION=record, and is written no more

- **check**, scheduled:
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses every resolution command whose sender has no record authority, and records nothing
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: refuses to retry or abandon a retained resolution without record authority, and keeps it
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records a confirmed unwritable account once, then records no recheck, submit or completion
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: records no resolution for an attempt that is not the pending one
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: retries as the next attempt, ignores the earlier attempt's completion, and completes on the write
  - `packages/onboarding/test/ClientOnboarding.story.test.ts`: keeps an abandoned account write, so no later retry, completion or submit records anything
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: records a confirmed unwritable account once, acknowledges it, and writes it no more
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: record: the 2-minute recheck fires at 120 s for an attempt that required resolution, and no write follows it
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: starts no account write for a repeated Submit staged behind a write that required resolution
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: starts no account write for a staged delivery or recheck whose attempt already required resolution
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: starts no account write for a staged delivery whose attempt was abandoned
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: writes a retried account once, for the new attempt, and not for the staged delivery of the old one
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: records, retries and abandons nothing on a Worker without a valid ACCOUNT_RESOLUTION, even from retained resolutions
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: fails, rather than acknowledges, a delivery whose resolution the Worker's authority refuses
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: keeps retained resolutions after a record-to-retry rollback, and its queued work records none
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: rebuilt under retry on the storage where record required resolution, writes the account no more when the 2-minute recheck fires there
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: with ACCOUNT_RESOLUTION=record, records each transition once, for its own attempt only
  - `apps/backend/test/onboarding/account-resolution-faults.test.ts`: saves a resolution whose send failed before or after its commit without a resubmit, and keeps it across a restart that rolls the writer back
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: reports each not-onboardable account as not writable, keeping the auth Worker's reason
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: retries a not-onboardable account unless ACCOUNT_RESOLUTION is record, so a default deploy records none
  - `packages/onboarding/test/missing-authority.test.ts`: is refused every account resolution, as is one whose authority is not record
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: an account that needs resolution shows a lasting notice and keeps watching, and later frames return to waiting and the dashboard
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: an account that needs resolution shows a lasting notice and keeps watching, and later frames return to waiting and the dashboard
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: an abandoned account setup says it stopped, sends nothing and keeps watching, so a later frame still replaces it
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: an abandoned account setup says it stopped, sends nothing and keeps watching, so a later frame still replaces it
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a submit whose watch reaches a resolution notice before its reply keeps the notice when the reply lands
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a submit whose watch reaches a resolution notice before its reply keeps the notice when the reply lands
  - `apps/infra/test/node/composeAuth.test.ts`: binds ACCOUNT_RESOLUTION=record on the Onboarding Worker only when the stage records resolutions
  - `apps/infra/test/node/composeAuth.test.ts`: the %s stack binds the switches its stage settings turn on
- **postgres**, not applicable: test:postgres runs the auth Worker on Postgres and no onboarding model, so it cannot record a resolution. MarkOnboarded's refusal of an account it cannot onboard is the condition the workflow records, a precondition, and no test:postgres case runs it.
- **grants**, not applicable: test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run MarkOnboarded or record its refusal. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".
- **local**, scheduled:
  - `apps/infra/test/local/account-resolution.test.ts`: records an account the auth Worker cannot onboard once through the gateway and the record binding, keeps it across requests, shows it on the watch, and old clients still decode it
  - `apps/infra/test/local/client-maintenance.test.ts`: without a capability the ingress reaches an entry that answers maintenance 503 and serves clients, and without record it refuses commands 403 and still inspects (beside the proof: a redeploy of the real Onboarding entry without the binding, over the same storage, keeps a stored resolution readable and refuses its maintenance writers with 403)
- **browser**, scheduled:
  - `apps/infra/test/browser/onboarding.spec.ts`: an account that cannot be set up shows a lasting notice, focuses its heading and keeps watching
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: through Cloudflare's edge no near spelling, other method, upgrade or oversized body reaches a decision, a near spelling with a wrong key stops at admission, and the same request with the right key records
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: the CLI inspects, retries and abandons through the deployed ingress with literal receipts, and refuses a conflict, a stale attempt, a missing target and a wrong key
  - would prove it: `apps/infra/test/account-case-retention.test.ts`: a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied

### ownerResolution

The owner inspects, retries or abandons one stuck account write with pnpm client-maintenance, through an opt-in ingress, and a resend returns the first decision

- **check**, scheduled:
  - `packages/onboarding/test/ResolveAccountResolution.test.ts`: retries as the next attempt, replies the decision, and the account write completes the workflow
  - `packages/onboarding/test/ResolveAccountResolution.test.ts`: abandons the attempt, replies the decision, and writes no account
  - `packages/onboarding/test/ResolveAccountResolution.test.ts`: answers a resend with another action or attempt with the first decision, and records nothing
  - `packages/onboarding/test/ResolveAccountResolution.test.ts`: refuses a sender without record authority, records nothing, and reserves no request id
  - `packages/onboarding/test/ClientMaintenanceApi.test.ts`: the owner reaches only the account resolution, never a scheduled case timer
  - `packages/onboarding/test/ClientMaintenanceApi.test.ts`: every maintenance request checks its command id before any other middleware runs
  - `packages/onboarding/test/MaintenanceRequestId.test.ts`: sends a request under a commandId no client owns, even one whose user id is maintenance:v1
  - `packages/onboarding/test/MaintenanceRequestId.test.ts`: accepts only a lowercase UUID v4 as a request id
  - `packages/onboarding/test/ClientMaintenanceInspection.test.ts`: shows an open case's outcome with its clock, and nothing of its profile
  - `packages/onboarding/test/ClientMaintenanceInspection.test.ts`: shows a pending write without a case as it was, with no clock
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: retries one stuck account write for an admitted request, and a later resend returns that first decision
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: abandons one stuck account write for an admitted request, and writes the account no more
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: refuses a request without the current capability before Domain looks up a receipt, so its id later records once
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: inspects one target's account write for an admitted request, and reads nothing for a refused one
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: replays an accepted decision to a rotated capability, and to no expired, revoked or disabled one
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: answers only an NDJSON POST to its one path, and keeps the key, cookie and profile out of its logs and traces
  - `apps/backend/test/onboarding/maintenance/worker.test.ts`: answers 503 with no detail and logs only the error tag when the Onboarding binding rejects or is missing
  - `apps/backend/test/onboarding/maintenance/worker.test.ts`: hands a Defect frame back byte for byte with its status, and logs none of it
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: prepare mints one lowercase v4 id, writes it mode 0600 with its command id, refuses to overwrite, and sends nothing
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: send posts the file's exact request with the credential only in Authorization, and saves the receipt mode 0600
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: inspect prints the stage and the outcome's fields, posts the target in the body, and nothing else
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: the process exits 0 accepted, 1 nothing sent, 2 not applied, 3 conflict, 4 unconfirmed and 5 refused at the entry, printing only its outcome
- **postgres**, not applicable: Decided in Durable Object storage behind the maintenance capability, with no session; the account write a retry starts is accountWrite's.
- **grants**, not applicable: Decided in Durable Object storage behind the maintenance capability, with no session; the account write a retry starts is accountWrite's.
- **local**, scheduled:
  - `apps/infra/test/local/client-maintenance-cli.test.ts`: prepare, inspect and send a retry and an abandon through the real ingress, and save literal 0600 receipts
  - `apps/infra/test/local/client-maintenance-cli.test.ts`: an answer lost after the commit is unconfirmed, and the unchanged resend gets the original receipt with no second decision
  - `apps/infra/test/local/client-maintenance.test.ts`: the real ingress carries an admitted retry, abandon and inspect into the recording Onboarding entry
- **browser**, not applicable: Maintenance is a command-line tool with no screen.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: the deployed graph has one hop, from the public ingress to the private Onboarding Worker, and only Onboarding holds the capability
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: through Cloudflare's edge no near spelling, other method, upgrade or oversized body reaches a decision, a near spelling with a wrong key stops at admission, and the same request with the right key records
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: the CLI inspects, retries and abandons through the deployed ingress with literal receipts, and refuses a conflict, a stale attempt, a missing target and a wrong key
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: an answer dropped or replaced after the commit is unconfirmed and saves no receipt, and the unchanged resends return one identical receipt
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 1: after a redeploy that changes the Onboarding Worker's recorded metadata hash, inspect answers and the accepted requests resent unchanged return byte-identical receipts
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 2: writers switched to retry refuse a send at the entry while inspect answers, and removing maintenance takes the ingress and every capability binding away
  - would prove it: `apps/infra/test/client-maintenance.test.ts`: phase 2: no CLI output, request or receipt file holds the key, the wrong key, the profile or the email, which the credentials, the stored state and the injected fault held

### reminders

An incomplete workflow is reminded 12 hours, one week and one month after its last activity, each reminder mailed once, and never once it is submitted

- **check**, scheduled:
  - `packages/onboarding/test/Reminders.story.test.ts`: fires the 12-hour, one-week and one-month reminders after the start
  - `packages/onboarding/test/Reminders.story.test.ts`: restarts the clock on new activity, so the earlier generation's timers record nothing
  - `packages/onboarding/test/Reminders.story.test.ts`: keeps the clock when a repeated step records nothing
  - `packages/onboarding/test/Reminders.story.test.ts`: never reminds or churns a workflow in Finishing, even with timers armed before the submit
  - `packages/onboarding/test/Reminders.story.test.ts`: never reminds or churns a completed workflow
  - `packages/onboarding/test/Reminders.test.ts`: mails each reminder once when the activity that armed it is delivered again after it fired
  - `packages/onboarding/test/ReminderDelivery.story.test.ts`: sends each reminder whose generation is still incomplete when it runs
  - `packages/onboarding/test/ReminderDelivery.story.test.ts`: sends nothing for reminders that run after the submit
  - `packages/onboarding/test/ReminderDelivery.story.test.ts`: ends a delivery whose mail has not finished after 9 seconds, under the 10-second backstop
  - `apps/backend/test/onboarding/ReminderMail.test.ts`: mails the 12-hour copy to the address GetContact returns, presenting the account write key
  - `apps/backend/test/onboarding/ReminderMail.test.ts`: renders each stage's own subject, and the last reminder says it is the last
  - `apps/backend/test/onboarding/ReminderMail.test.ts`: reports a user without a contact as undeliverable, so the policy acknowledges it
  - `apps/backend/test/onboarding/ReminderMail.test.ts`: reports a message the provider rejects as undeliverable, logging only the provider's code
  - `apps/backend/test/onboarding/ReminderMail.test.ts`: reports every failure that may pass on a later try as unavailable, so the policy redelivers it
  - `apps/backend/test/onboarding/ReminderMail.test.ts`: gives up on an attempt that has not finished after 8 seconds, as unavailable
  - `apps/backend/test/onboarding/ReminderRecorder.test.ts`: records each reminder under its recipient and record time, in send order, and sends nothing
  - `apps/backend/test/onboarding/ReminderRecorder.test.ts`: reports a failed KV write as unavailable mail, so the policy redelivers the reminder
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: mails each due reminder once to the owner's address, and none after the owner stops reminders
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: fails a reminder the mail service cannot take yet, so the platform redelivers it, without a send
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: serves no reminder or churn command, so no client can send one
  - `apps/backend/test/support/InProcessCloudflare.test.ts`: redelivers a reminder whose first delivery fails, and mails it once, under the same delivery key
- **postgres**, not applicable: test:postgres runs the auth Worker on Postgres and no onboarding model or mailer, so it sends no reminder. The address GetContact reads is a precondition of the mail, and no test:postgres case reads it.
- **grants**, not applicable: test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run GetContact or send a reminder. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".
- **local**, not run: No local workerd case delivers a reminder; the redelivery of a failed one runs on the in-process host, under check.
- **browser**, not applicable: A reminder is mail; the browser suite has no mailbox.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: the 12 h, 1 w and 1 m reminders are recorded in order, churn follows the last, and a step afterwards resumes with new timers
  - would prove it: `apps/infra/test/onboarding.test.ts`: a SaveProfile before the first reminder moves it to the save's time

### churn

A workflow churns one day after its last reminder, and the client's next step resumes it at the step it left

- **check**, scheduled:
  - `packages/onboarding/test/Reminders.story.test.ts`: churns one day after the last reminder, keeping the step to resume
  - `packages/onboarding/test/Reminders.story.test.ts`: resumes on a start that changes nothing else, and arms a new generation
  - `packages/onboarding/test/Reminders.story.test.ts`: resumes and accepts the terms in one step, and only the newest generation reminds
  - `packages/onboarding/test/Reminders.story.test.ts`: refuses a step the resumed state refuses and stays churned
  - `packages/onboarding/test/Reminders.story.test.ts`: resumes into a submit from a churned ReadyToSubmit, which completes
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: churns an idle workflow a month and a day after its last activity, and the owner's next step resumes it
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a churned workflow shows the step it stopped at, and taking that step resumes it
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a churned workflow shows the step it stopped at, and taking that step resumes it
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: shows a churned workflow at the step it stopped at ($name)
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: shows a churned workflow at the step it stopped at ($name)
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: resumes a churned workflow from its step
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: resumes a churned workflow from its step
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled for part: the churn after the last reminder, which keeps the step to resume; no local-runtime case resumes a churned workflow
  - `apps/infra/test/local/churn-expiry.test.ts`: arms the expiry at the churn, erases the profile from storage after the period, and lets the client start again
- **browser**, not run: No browser case churns a workflow.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: the 12 h, 1 w and 1 m reminders are recorded in order, churn follows the last, and a step afterwards resumes with new timers

### stopReminders

A client stops reminders from the mail's link, recorded once, and the stop holds through every later step, churn, expiry and erase

- **check**, scheduled:
  - `packages/onboarding/test/StopReminders.story.test.ts`: records the stop once, after which no reminder is due, while churn still happens
  - `packages/onboarding/test/StopReminders.story.test.ts`: keeps reminders stopped through every later step and a resume after churn
  - `packages/onboarding/test/StopReminders.story.test.ts`: keeps reminders stopped when the first step saves the profile without a start
  - `packages/onboarding/test/StopReminders.story.test.ts`: leaves a workflow that still wants reminders reminded
  - `packages/onboarding/test/StopReminders.story.test.ts`: records the stop once after the client has submitted, without changing the progress it replies
  - `packages/onboarding/test/StopReminders.story.test.ts`: refuses another client, who cannot stop the owner's reminders
  - `packages/onboarding/test/StopReminders.story.test.ts`: records the stop on a churned workflow without resuming it
  - `packages/onboarding/test/CaseErasure.story.test.ts`: keeps a stop sent while Finishing through expiry, erase and restart, so no reminder falls due
  - `packages/onboarding/test/CaseErasure.story.test.ts`: keeps a stop sent while Expired through erase and restart, so no reminder falls due
  - `packages/onboarding/test/ReminderDelivery.story.test.ts`: sends nothing for reminders that run after the client stopped them
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/command.test.ts`: entering from the stop link calls stopReminders once for the user, and reports the reply
  - `apps/www-app/src/pages/onboarding/command.test.ts`: entering from the stop link calls stopReminders once for the user, and reports the reply
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/command.test.ts`: a refused or unreachable stop maps to its problem by tag
  - `apps/www-app/src/pages/onboarding/command.test.ts`: a refused or unreachable stop maps to its problem by tag
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: the stop link reaching a page already open sends one stop, and again while it runs sends no second
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: the stop link reaching a page already open sends one stop, and again while it runs sends no second
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a stop's reply changes only the reminder notice, never the watched progress
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a stop's reply changes only the reminder notice, never the watched progress
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: entering without the stop link sends no StopReminders
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: entering without the stop link sends no StopReminders
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a failed stop offers a retry, which sends the stop again and confirms it
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a failed stop offers a retry, which sends the stop again and confirms it
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a stop in flight shows that reminders are being turned off, above the page
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a stop in flight shows that reminders are being turned off, above the page
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: shows the answer to a stop without an error ($name)
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: shows the answer to a stop without an error ($name)
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a failed stop shows why and retries until it works
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a failed stop shows why and retries until it works
  - `apps/www-app/src/scene.test.ts`: signing in from the mail's stop link stops reminders once, then confirms it on the onboarding page
  - `apps/www-app/src/scene.test.ts`: a signed-in visitor who follows the stop link stops reminders once, and the redirect clears the link
  - `apps/www-app/src/scene.test.ts`: a signed-out visitor who follows the stop link is redirected to the login page with the link
  - `apps/www-app/src/story.test.ts`: stops reminders once for a signed-in visitor who follows the stop link inside the app, then clears the link
  - `apps/www-app/src/story.test.ts`: sends no second stop when the link is followed again while the first stop runs
  - `apps/www-app/src/story.test.ts`: stops reminders for a signed-in visitor sent to the login page the link led to
  - `apps/www-app/src/story.test.ts`: sends no stop for a signed-in visitor who moves to /onboarding without the link
  - `apps/www-app/src/story.test.ts`: keeps the stop through a signed-out visitor's redirect to the login page
  - `apps/www-app/src/story.test.ts`: hands the stop to a sign-in in flight without restarting it or lifting its guard
  - `apps/www-app/src/init.test.ts`: stops reminders once for a signed-in visitor of the mail's link, then clears the link from the address
  - `apps/www-app/src/init.test.ts`: stops reminders for a signed-in visitor who reloads the login page the link led to
  - `apps/www-app/src/init.test.ts`: keeps the stop through the redirect of a signed-out visitor to the login page
  - `apps/www-app/src/init.test.ts`: sends no stop for a signed-in visitor of /onboarding without the link
  - `apps/www-app/src/route.test.ts`: reads the mail's stop link, with or without a value, and its absence
  - `apps/www-app/src/route.test.ts`: prints the stop only when it is asked for
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled for part: the stop holding through the later steps, a churn, an expiry and its erase; no local-runtime case starts a stopped client again after an erase, or reads back that a second stop records nothing
  - `apps/infra/test/local/case-erasure-ledger.test.ts`: (a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it
  - `apps/infra/test/local/account-deletion.test.ts`: reapply expires again a churned workflow restored to before its expiry, so its profile is erased again
- **browser**, not run: No browser case opens the stop link.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/onboarding.test.ts`: StopReminders after the first reminder records no further reminder, and churn still lands

### workflowExpiry

An abandoned workflow expires 59 days after its churn, its profile is erased, and the client can start again

- **check**, scheduled:
  - `packages/onboarding/test/ExpireWorkflow.story.test.ts`: expires a churned workflow of its generation to NotStarted, keeping the stopped reminders and no profile
  - `packages/onboarding/test/ExpireWorkflow.story.test.ts`: expires an incomplete workflow of its generation whose churn has not fired, and a late churn records nothing
  - `packages/onboarding/test/ExpireWorkflow.story.test.ts`: records nothing for an earlier generation, after a resume or a later step
  - `packages/onboarding/test/ExpireWorkflow.story.test.ts`: records nothing for an earlier generation of a workflow that churned again, then expires the latest
  - `packages/onboarding/test/ExpireWorkflow.story.test.ts`: records nothing once the workflow is submitted, completed or deleted, nor before it starts
  - `packages/onboarding/test/ExpireWorkflow.story.test.ts`: lets the client start again after the expiry
  - `packages/onboarding/test/Reminders.story.test.ts`: expires a churned workflow the set period after its churn, keeping a stop, and erases it
  - `packages/onboarding/test/Reminders.story.test.ts`: records nothing for the expiry of a generation resumed before it, and expires the resumed one later
  - `packages/onboarding/test/Reminders.story.test.ts`: arms the expiry when the workflow churns, though no activity it saw armed one
  - `packages/onboarding/test/Reminders.story.test.ts`: runs the period from the churn's commit time, not from the last activity
  - `packages/onboarding/test/Reminders.story.test.ts`: schedules no expiry while the period is unset, so a churned workflow stays churned
  - `packages/onboarding/test/Reminders.test.ts`: finds the workflow resumed: arms nothing for the old churn, and the later churn expires on its own clock
  - `packages/onboarding/test/Reminders.test.ts`: finds a later churn: arms that churn's job at that churn's time, once
  - `packages/onboarding/test/Reminders.test.ts`: replaces an expire:1 an activity armed with the churn's later time
  - `packages/onboarding/test/ReminderOffsets.test.ts`: refuses a churn expiry period that is zero, negative or infinite
  - `packages/onboarding/test/ReminderOffsets.test.ts`: accepts a positive period, and holds the owner's 59 days after churn by default
  - `packages/onboarding/test/CaseErasure.test.ts`: erases the history through the expiry, and leaves the auth account alone
  - `apps/backend/test/onboarding/CaseStore.test.ts`: records a workflow expiry, then erases its history cancelling no job, then every other policy's rows
  - `apps/backend/test/onboarding/CaseStore.test.ts`: purges no policy when the stored workflow is behind the workflow expiry
  - `apps/backend/test/onboarding/CaseStore.test.ts`: erases nothing of an expired workflow and is unavailable when the ledger cannot record it
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled:
  - `apps/infra/test/local/churn-expiry.test.ts`: arms the expiry at the churn, erases the profile from storage after the period, and lets the client start again
- **browser**, not run: No browser case churns a workflow.
- **deployed**, not run: No deployed suite covers it.

### caseRetention

An unresolved account case is reviewed at 7 days, warned at 28 and expired at 30 from its first permanent failure; the expiry erases its personal data and the client can start again

- **check**, scheduled:
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: reviews at 7 days, warns at 28 and expires at 30 from the first permanent failure
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: keeps every timer at its first time across a retry and a second failure
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: reviews a case once when a retry fails again after its review
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: records nothing for a timer that names another case's opening seq
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: expires an abandoned case at its deadline
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: expires a case whose retried write is still pending, and its late success completes nothing
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: expires a resolved case's history at its first deadline, keeping the completed profile
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: refuses maintenance on a case at its deadline though its expiry has not fired, and records nothing
  - `packages/onboarding/test/AccountCaseRetention.story.test.ts`: skips the account write when its delivery runs past the deadline before the expiry fires
  - `packages/onboarding/test/AccountCaseRetention.test.ts`: raises the review alert once when the case's opening event is delivered again after the review
  - `packages/onboarding/test/AccountCaseAlerts.test.ts`: raises the review alert of a case that is still open when it runs
  - `packages/onboarding/test/AccountCaseAlerts.test.ts`: raises nothing for a review alert that runs after the case resolved
  - `packages/onboarding/test/AccountCaseAlerts.test.ts`: raises only the expiry for a review alert that runs after the case expired
  - `packages/onboarding/test/CaseErasure.story.test.ts`: erases the history through the expiry event, alerts, and starts the workflow over at the next seq
  - `packages/onboarding/test/CaseErasure.story.test.ts`: acknowledges a store behind the expiry with no alert and no confirmation, leaving it Expired
  - `packages/onboarding/test/CaseErasure.story.test.ts`: records nothing for any erase but the one the expired workflow names
  - `packages/onboarding/test/CaseErasure.test.ts`: erases it, raises its alert and confirms it
  - `packages/onboarding/test/CaseErasure.test.ts`: dies on an unavailable store, so the delivery is redelivered, and confirms nothing
  - `apps/backend/test/onboarding/CaseStore.test.ts`: erases an unresolved case with every timer of the expired workflow, then every other policy's rows
  - `apps/backend/test/onboarding/CaseStore.test.ts`: erases a resolved case with only that case's timers, keeping the completed workflow's own
  - `apps/backend/test/onboarding/CaseStore.test.ts`: dies when the progress view has not applied the erase yet, after erasing the history, so it is redelivered
  - `packages/onboarding/test/Progress.test.ts`: holds for the progress of Expired and Deleted and of no other state
  - `packages/onboarding/test/Progress.test.ts`: holds across a transition only when an account case expires unresolved, a workflow expires or an account is deleted
  - `packages/onboarding/test/Progress.test.ts`: holds for no frame when no profile was shown
  - `apps/backend/test/scenarios/case-retention.fast.test.ts`: every test, whose titles are built at run time (each case is a scenario of apps/backend/test/scenarios/retention/scenarios.ts, registered by its title, so the fast and the full mode share one list: the 12 retention cases of the in-process host, from erasing an expired case through repeating a resolved erase after a crash. The titles are built at run time, so the plan check does not see them: deleting or renaming a scenario passes it)
  - `packages/onboarding/test/ClientMaintenanceInspection.test.ts`: shows an expired case as Expired, with when it opened and expired
  - `packages/onboarding/test/ClientMaintenanceInspection.test.ts`: shows a resolved case's clock until it expires, and none after
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: drops the erased profile from the form and opens no step until the watch starts over
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: drops the erased profile from the form and opens no step until the watch starts over
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: a reconnect that skips the expired frame still drops the erased profile from the form
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: a reconnect that skips the expired frame still drops the erased profile from the form
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/story.test.ts`: what the visitor types after the erase survives the frames that follow
  - `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`: what the visitor types after the erase survives the frames that follow
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: shows a notice with no step while the case is erased, then the watch opens an empty profile form
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: shows a notice with no step while the case is erased, then the watch opens an empty profile form
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a submit in flight when the case expires shows the notice, and its refusal leaves it until the watch moves on
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a submit in flight when the case expires shows the notice, and its refusal leaves it until the watch moves on
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled for part: an expiry, its erase and its confirmation through the real case timers; no local-runtime case observes the review or the warning, or a client starting again from the erased case without a restore
  - `apps/infra/test/local/case-erasure-ledger.test.ts`: (a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it
- **browser**, scheduled:
  - `apps/infra/test/browser/onboarding.spec.ts`: an expired account case announces that its details are being removed, offers no step, and starts over with an empty form
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/account-case-retention.test.ts`: a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied

### erasureLedger

Every erase is first recorded in the client's EU erasure ledger, with no profile, and each row is deleted 37 days after its latest record

- **check**, scheduled:
  - `apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`: deletes a row once its window has passed and arms the alarm for the next row
  - `apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`: expires the other rows past one it cannot decode, keeps that one with a pass armed, and logs it
  - `apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`: arms the alarm again an hour later when the expiry pass cannot reach storage
  - `apps/backend/test/onboarding/CaseStore.test.ts`: erases nothing and is unavailable when the ledger cannot record the erasure
  - `apps/backend/test/onboarding/ledger/CaseErasureLedger.test.ts`: logs which failure made a record unavailable when the object cannot be reached (beside the proof: an unreachable ledger object fails the record as unavailable, the answer on which CaseStore erases nothing)
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: the ledger's alarm deletes an entry exactly when its retention window has passed
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: reports nothing to erase for an entry ahead of a workflow that never started, moves it past the entry, and keeps one entry for a repeated write
- **postgres**, not applicable: Decided in Durable Object storage, which holds every onboarding record; Postgres supplies only the signed-in actor, a precondition that ownWorkflowOnly's postgres cell names.
- **grants**, not applicable: The Onboarding Worker holds no Postgres role; the auth Worker's role reads only the signed-in actor here, a precondition that ownWorkflowOnly's grants cell names.
- **local**, scheduled:
  - `apps/infra/test/local/case-erasure-ledger.test.ts`: deletes a ledger entry once its retention window has passed
- **browser**, not applicable: The ledger has no screen.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record.
  - would prove it: `apps/infra/test/account-case-retention.test.ts`: a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied

### restoreReapply

After a restore of a client's aggregate, pnpm client-maintenance reapply erases restored personal data again and moves the workflow past every seq its readers saw

- **check**, scheduled:
  - `packages/onboarding/test/DeleteRestoredAccount.story.test.ts`: deletes a workflow restored to before its deletion under the request's own time, so CaseErasure erases it and deletes the auth user
  - `packages/onboarding/test/DeleteRestoredAccount.story.test.ts`: records nothing for a workflow that is already deleted
  - `packages/onboarding/test/ExpireRestoredCase.story.test.ts`: expires a workflow restored to before the case opened, so CaseErasure erases it and starts it over
  - `packages/onboarding/test/ExpireRestoredCase.story.test.ts`: expires a submitted workflow restored to before its account write failed
  - `packages/onboarding/test/ExpireRestoredCase.story.test.ts`: keeps a churned workflow's reminder preference when it expires it
  - `packages/onboarding/test/ExpireRestoredCase.story.test.ts`: records nothing for a workflow that holds nothing, still holds the case, completed or expired
  - `packages/onboarding/test/ExpireRestoredWorkflow.story.test.ts`: expires a churned workflow restored before its expiry, under its own generation, keeping its preference
  - `packages/onboarding/test/ExpireRestoredWorkflow.story.test.ts`: expires an incomplete workflow restored to an earlier generation than the erased one
  - `packages/onboarding/test/ExpireRestoredWorkflow.story.test.ts`: records nothing for a workflow whose generation started after the erased expiry it names
  - `packages/onboarding/test/ExpireRestoredWorkflow.story.test.ts`: records nothing before the workflow starts, once it is submitted, completed or deleted
  - `packages/onboarding/test/missing-authority.test.ts`: is refused every reapply command, even with the maintenance deletion or resolution authority
  - `apps/backend/test/onboarding/CaseStore.test.ts`: seeds the progress view after advancing the version past what every reader saw, before erasing again
  - `apps/backend/test/onboarding/CaseStore.test.ts`: erases every entry of a deleted workflow again, re-records each, and reports an auth user it cannot delete
  - `apps/backend/test/onboarding/CaseStore.test.ts`: arms the expiry of a workflow that churned unseen by Reminders, from its churn, once
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: reapplies one target's ledger entries for an admitted request, even with writers off, answers 503 when the ledger or the auth Worker fails, and none refused
  - `apps/backend/test/onboarding/maintenance/worker.test.ts`: forwards a JSON reapply to the same path, and refuses one that is not JSON
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: reapply prints each ledger entry's outcome and posts the target to the reapply path
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: reapply with no ledger entries prints the version it kept and that it erased nothing
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (a) a second reapply, after the restarted workflow passes the first re-expiry, changes nothing of the newer workflow
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (b) erases a workflow whose restored expiry timer expired it again, which CaseErasure had already seen
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (b) re-expires a workflow restored before its expiry with no alarm above every seen seq, so CaseErasure erases it
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (b) re-expires a workflow restored before its expiry with no alarm whose client acted before reapply, so its profile is erased
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (b) re-expires a workflow restored before its expiry when an earlier reapply advanced it and then failed
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (c) erases a workflow restored between its expiry and the erase, and confirms it so onboarding can start again
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (c) completes a restored expiry CaseErasure already saw, under a ledger row with a different outcome, so the client can start over
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (c) completes a restored expiry CaseErasure already saw, whose ledger row has expired, so the client can start over
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (c) confirms a workflow restored between its erase and its confirmation, whose ledger row has expired, so the client can start over
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: (d) leaves a workflow restored after its confirmation, and its newer workflow, as they are, past the step a restore lost
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: advances a client without ledger entries past the seqs its policies saw, so its next step after a restore reaches Reminders
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: deletes again a workflow restored behind a deletion entry, answers every entry with that deletion, re-records each, and deletes the auth user
  - `apps/backend/test/onboarding/case-erasure-ledger.test.ts`: reapplies nothing and keeps the version for a client without ledger entries or seen seqs
- **postgres**, not applicable: Decided in Durable Object storage behind the maintenance capability; the auth delete it repeats for a deleted workflow is accountDeletionByClient's.
- **grants**, not applicable: Decided in Durable Object storage behind the maintenance capability; the auth delete it repeats for a deleted workflow is accountDeletionByClient's.
- **local**, scheduled:
  - `apps/infra/test/local/case-erasure-ledger.test.ts`: (a) re-expires a workflow restored to before its case opened above every seen seq, so CaseErasure erases and confirms it
  - `apps/infra/test/local/case-erasure-ledger.test.ts`: (a) a client restored to before its profile, who starts over and submits after reapply, reaches AccountWrite and Reminders
  - `apps/infra/test/local/account-deletion.test.ts`: reapply expires again a churned workflow restored to before its expiry, so its profile is erased again
  - `apps/infra/test/local/account-deletion.test.ts`: reapply finishes a deletion whose erase never ran, with no ledger row, and deletes the auth user
- **browser**, not applicable: Reapply is a command-line tool with no screen.
- **deployed**, not run: No deployed suite has run since pull request #105 (cab8c2d80d, 2026-11-15), which changed every deployed suite; the last cloud runs were at 6cf4f3d562 and before, and wrote no run record. No Cloudflare restore has ever run either; the retention drill reapplies without one.
  - would prove it: `apps/infra/test/account-case-retention.test.ts`: a case opened on Cloudflare is reviewed, warned and expired on time, erased in the EU, restarted and reapplied

### accountDeletionByClient

A client deletes their own account after a sign-in within 10 minutes; their onboarding history is erased first, then the auth user

- **check**, scheduled:
  - `packages/onboarding/test/DeleteAccount.story.test.ts`: records nothing for a repeated request, and refuses another client's in Deleted
  - `packages/onboarding/test/DeleteAccount.story.test.ts`: refuses another client's request before the deletion, recording nothing
  - `packages/onboarding/test/Onboarding.model.test.ts`: has only unkeyed policies, whose inboxes and seen markers the erase reads by source (beside the proof: the onboarding model's policies are unkeyed, the shape whose inboxes the erase purges by source; a keyed policy fails it)
  - `packages/onboarding/test/DeleteAccount.story.test.ts`: refuses 10 minutes 1 second after the session signed in, recording nothing
  - `packages/onboarding/test/DeleteAccount.story.test.ts`: refuses a session with no recorded sign-in, such as an impersonated one, recording nothing
  - `packages/onboarding/test/DeleteAccount.story.test.ts`: refuses each step that would change progress and records nothing for a start or a stop
  - `packages/onboarding/test/DeleteAccount.story.test.ts`: records nothing for any scheduled command, resolution or reapply, and refuses maintenance
  - `packages/onboarding/test/CaseErasure.test.ts`: erases the history through the request, then deletes the auth user, and writes no pending account
  - `packages/onboarding/test/CaseErasure.test.ts`: dies on a failed auth delete, so the erase and the delete are redelivered
  - `packages/onboarding/test/CaseErasure.test.ts`: acknowledges an account that is not a client's with one error, as its onboarding is already erased
  - `apps/backend/test/onboarding/CaseStore.test.ts`: records a deletion, then erases its history with every scheduled job, then every other policy's rows
  - `apps/backend/test/onboarding/CaseStore.test.ts`: erases nothing of a deleted account and is unavailable when the ledger cannot record it
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: deletes the auth user through the auth Worker with the account write key, every time it is asked
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: reports an account the auth Worker will not delete as not deletable
  - `apps/backend/test/onboarding/AccountStatus.test.ts`: reports a failed or unreachable auth delete as a failed update, so the deletion is tried again
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: deletes the client's own account through its Session, erasing its history before the auth user
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: refuses a deletion from a session that signed in over 10 minutes ago, or has no sign-in, recording nothing
  - `apps/backend/test/onboarding/ClientOnboardingApi.test.ts`: deletes on a resend under the id a stale session's deletion was refused under, once the client signed in again
  - `packages/onboarding/test/ReminderDelivery.story.test.ts`: sends nothing for reminders that run after the client deleted their account
  - `packages/onboarding/test/ClientMaintenanceInspection.test.ts`: shows a deleted account as Deleted, with when its deletion was requested and nothing else
  - `apps/www-app/src/blocks/loggedIn/blocks/account/command.test.ts`: a first deletion goes out for the user's own workflow under a fresh id of the user's own
  - `apps/www-app/src/blocks/loggedIn/blocks/account/command.test.ts`: a resent deletion goes out under the id it was first sent with
  - `apps/www-app/src/blocks/loggedIn/blocks/account/command.test.ts`: signing in again sends the signed-in address and the typed password, back to the account page
  - `apps/www-app/src/blocks/loggedIn/blocks/account/model.test.ts`: the preserved application model carries no password, and restores the page with an empty one (beside the proof: a page restored while it asks the client to confirm it's you keeps the deletion's state and holds no password)
  - `apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts`: shows who is signed in and keeps deletion closed until the client's own email address is typed
  - `apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts`: a deletion that commits signs out on this device, then reports the account deleted
  - `apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts`: a lost reply says the deletion is unconfirmed, and the retry resends under the same id
  - `apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts`: a deletion refused for an old sign-in asks the client to confirm it's you, with both ways offered
  - `apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts`: a correct password signs in again, then resends the deletion under the id it was refused under
  - `apps/www-app/src/blocks/loggedIn/blocks/account/scene.test.ts`: cancel returns to the delete form with the typed address cleared, and the next deletion gets a new id
  - `apps/www-app/src/pages/account/command.test.ts`: a first deletion goes out for the user's own workflow under a fresh id of the user's own
  - `apps/www-app/src/pages/account/command.test.ts`: a resent deletion goes out under the id it was first sent with
  - `apps/www-app/src/pages/account/command.test.ts`: signing in again sends the signed-in address and the typed password, back to the account page
  - `apps/www-app/src/pages/account/model.test.ts`: the recorded page carries no password, keeps the other fields, and does not decode back, so no record restores it (beside the proof: the Effect UI account page's records hold no password and restore no page)
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: shows who is signed in and keeps deletion closed until the client's own email address is typed
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: a deletion that commits signs out on this device, then reports the account deleted
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: a lost reply says the deletion is unconfirmed, and the retry resends under the same id
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: a deletion refused for an old sign-in asks the client to confirm it's you, with both ways offered
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: a correct password signs in again, then resends the deletion under the id it was refused under
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: cancel returns to the delete form with the typed address cleared, and the next deletion gets a new id
  - `apps/www-app/src/pages/account/AccountPage.scene.test.ts`: an expired link's address opens the delete form with its notice, which the address clean-up keeps
  - `apps/www-app/src/service/Onboarding.test.ts`: sends DeleteAccount for the target under the caller's command id and returns the reply
  - `apps/www-app/src/service/Onboarding.test.ts`: keeps OnboardingForbidden typed
  - `apps/www-app/src/service/Onboarding.test.ts`: reports the gateway's empty 503 as OnboardingUnavailable
  - `apps/www-app/src/progress-watch.test.ts`: a watch that sees the account deleted elsewhere lands on the deleted notice
  - `apps/www-app/src/scene.test.ts`: a sign-in link that expired or was already used lands on the account page, says so and clears the address
  - `apps/www-app/src/scene.test.ts`: the account link opens the account page, and a deletion signs out onto the deleted notice
  - `apps/www-app/src/init.test.ts`: keeps a signed-in visitor on /account and asks who is signed in
  - `apps/www-app/src/init.test.ts`: keeps a signed-in visitor whose sign-in link failed on /account, and clears the error from the address
  - `apps/backend/test/auth/Session.test.ts`: deletes a client so its session no longer resolves, and answers a repeat as deleted
  - `apps/backend/test/auth/Session.test.ts`: refuses a superadmin as not deletable and keeps it signed in
  - `apps/backend/test/auth/Session.test.ts`: deletes when the caller presents the account write key
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: a watch that sees the account deleted leaves the page for the deleted notice, not the expired one
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: a watch that sees the account deleted leaves the page for the deleted notice, not the expired one
- **postgres**, scheduled:
  - `apps/backend/test/auth/Session.postgres.test.ts`: deletes a client with its sessions and accounts, leaves another client whole, and answers a repeat as deleted
  - `apps/backend/test/auth/Session.postgres.test.ts`: refuses a superadmin and keeps its user, sessions and accounts
  - `apps/backend/test/auth/Session.postgres.test.ts`: deletes the address's pending magic links in any case, and keeps every other address's, wildcards and near names included
- **grants**, not applicable: test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run DeleteAuthUser. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".
- **local**, scheduled:
  - `apps/infra/test/local/account-deletion.test.ts`: a client's deletion through the gateway leaves no stored profile, one Deletion row and a deleted auth user, and reapply deletes a restored workflow again
  - `apps/infra/test/local/www-app.test.ts`: the app's ClientProgress watch, open when the client deletes the account, receives the Deleted state
- **browser**, scheduled:
  - `apps/infra/test/browser/account.spec.ts`: a client signed in long ago confirms it's you, by link or password, and the deletion goes out again under its id
  - `apps/infra/test/browser/account.spec.ts`: a sign-in that does not renew the session says it took too long, and cancel returns to the delete form
  - `apps/infra/test/browser/account.spec.ts`: an onboarding tab open while the account is deleted in another tab leaves for the deleted notice
  - `apps/infra/test/browser/account.spec.ts`: an onboarding tab watching when the deletion ends the session still shows the deleted notice
- **deployed**, not run: No deployed suite covers it.

### accountDeletionByOwner

The owner deletes a client's account on a request from outside the app, after a preview names the account, with pnpm client-maintenance delete

- **check**, scheduled:
  - `packages/onboarding/test/ClientMaintenanceApi.test.ts`: the owner's deletion surface serves only the deletion request
  - `packages/onboarding/test/missing-authority.test.ts`: is refused a client account deletion, a client's own session included
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: deletes one client's account for an admitted request while resolution writers are off, and a resend returns its first receipt
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: records a deletion for a target that never started onboarding, so its auth user is deleted and it cannot start
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: refuses a deletion without the current capability or under another command id, and deletes nothing
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: previews a deletion by user id or address while writers are off, naming the account and the workflow, and asks nothing for a refused one
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: logs each admitted owner deletion with its user id and request id, and no refused one
  - `apps/backend/test/onboarding/maintenance/worker.test.ts`: forwards an NDJSON deletion to its own path, with or without the client's slash, and refuses JSON
  - `apps/backend/test/onboarding/maintenance/worker.test.ts`: forwards a JSON deletion preview to its own path, and refuses NDJSON and a slash
  - `apps/backend/test/onboarding/maintenance/AuthUserDirectory.test.ts`: answers the auth Worker's user, and none for a user it does not hold, logging neither
  - `apps/backend/test/onboarding/maintenance/AuthUserDirectory.test.ts`: reports a failed lookup and a refused key as unavailable, never as a missing user
  - `apps/backend/test/onboarding/maintenance/AuthUserDirectory.test.ts`: reports a missing key as unavailable without calling the auth Worker
  - `apps/backend/test/onboarding/maintenance/AuthUserDirectory.test.ts`: reports an unreachable auth Worker as unavailable
  - `apps/backend/test/onboarding/maintenance/AuthUserDirectory.test.ts`: gives up on an auth Worker that has not answered after 4 seconds
  - `apps/backend/test/auth/Session.test.ts`: names a client by its id or its address in any case, and anyone else as not a client, without a log line
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: previews the target without --confirm and --stage: prints the stage, ingress, user id, account and state, writes the request file, and sends no deletion
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: sends the previewed request file to the deletion path with --confirm and --stage, with the credential only in Authorization, and saves the receipt
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: looks an address up, and confirms and deletes the user id it resolves to
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: a request file for another user id is refused locally and nothing is sent
- **postgres**, scheduled:
  - `apps/backend/test/auth/Session.postgres.test.ts`: names a client by its id or its address in any case, a superadmin as not a client, and a stranger as missing
  - `apps/backend/test/auth/Session.postgres.test.ts`: deletes a client with its sessions and accounts, leaves another client whole, and answers a repeat as deleted
- **grants**, not applicable: test:grants-local runs plain SQL as the auth runtime role's login and no Worker, so it cannot run DescribeAuthUser or DeleteAuthUser. It proves only that the role may insert, update, read and delete rows of user, session, account and verification, which that needs: apps/infra/test/grants-local/auth-runtime-grants.test.ts "initial deploy grants exact CRUD on all four auth tables, then an unchanged deploy changes nothing".
- **local**, scheduled:
  - `apps/infra/test/local/client-maintenance-cli.test.ts`: writers off and an expired key are refused at the entry, also for a committed request, a confirmed deletion is admitted with writers off after its preview, a rotated key refuses the old one, and the replaced runtime returns the original receipts
- **browser**, not applicable: Owner deletion is a command-line tool with no screen.
- **deployed**, not run: No deployed suite covers it.

### contractEvolution

Every state, event, reply and job an earlier release stored decodes with this release, and each rollback floor is pinned by a fixture

- **check**, scheduled:
  - `packages/onboarding/test/mixed-version.test.ts`: decode every stored state
  - `packages/onboarding/test/mixed-version.test.ts`: decode every stored event
  - `packages/onboarding/test/mixed-version.test.ts`: decode the Progress reply of every state
  - `packages/onboarding/test/mixed-version.test.ts`: decode every stored state, giving an incomplete one generation 0
  - `packages/onboarding/test/mixed-version.test.ts`: cannot decode it, so its call fails instead of showing a state it does not know
  - `packages/onboarding/test/mixed-version.test.ts`: fails the state decode of a Worker or a watching tab built before retention, so rollback stops here and this www-app deploys before any release stores Expired
  - `packages/onboarding/test/mixed-version.test.ts`: fail the state, event and job decode of a release built before them, so rollback stops at this release and this www-app and CLI deploy before any release stores them
  - `apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`: lists a row stored before deletion and workflow expiry, which has no _tag, as a case
  - `apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`: stores a case row as earlier releases did and the other kinds tagged, lists each and expires all three
  - `apps/backend/test/onboarding/ledger/ledgerEntries.test.ts`: stores rows that a ledger built before the kinds reads only as cases, so rollback stops at this release
  - `tools/client-maintenance/test/ClientMaintenance.test.ts`: reapply prints a deletion it erased or deleted again with the auth user's answer, a workflow expiry it expired again, and an older Worker's entry it left as recorded
  - `packages/onboarding/test/middleware-wire.test.ts`: is the tag alone, as the www-app decodes it (beside the proof: pins the encoded exit of Unauthorized, AuthenticationUnavailable and ClientCommandIdRefused as the tag alone, the bytes the www-app decodes; it passed before and after those errors gained HTTP statuses)
  - `apps/backend/test/onboarding/readers-hold.test.ts`: keeps a held deletion and workflow expiry for the next release, and holds that client's later case behind them
- **postgres**, not applicable: The stored forms are Durable Object storage; Postgres migrations belong to the tooling area.
- **grants**, not applicable: The stored forms are Durable Object storage; Postgres migrations belong to the tooling area.
- **local**, not run: No local-runtime case deploys a readers release and then a writer over its storage; the hold and the hand-on across that restart run on the in-process host, in check.
- **browser**, not run: No browser case loads a page built by an earlier release.
- **deployed**, not run: No deployed suite deploys an earlier release before this one.

### accessibleScreens

Every onboarding screen, the resolution and expired notices, a failed start and the account page have no serious or critical axe violations at 390 and 1440 px, and each new onboarding screen takes focus on its heading

- **check**, scheduled for part: each new screen's focus on its heading; no check-level test runs axe
  - `apps/www-app/src/blocks/loggedIn/blocks/onboarding/scene.test.ts`: the $name screen's heading is the target its focus Command moves to
  - `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`: the $name screen's heading is the target its focus Command moves to
- **postgres**, not applicable: An accessibility audit needs a rendered page; Postgres renders none.
- **grants**, not applicable: An accessibility audit needs a rendered page; a grant renders none.
- **local**, not applicable: The local-runtime suite drives the app's Services over HTTP and renders no page.
- **browser**, scheduled:
  - `apps/infra/test/browser/accessibility.spec.ts`: every onboarding screen has no serious or critical axe violations
  - `apps/infra/test/browser/accessibility.spec.ts`: an account that cannot be set up has no serious or critical axe violations on its notice
  - `apps/infra/test/browser/accessibility.spec.ts`: an expired account case has no serious or critical axe violations on its notice
  - `apps/infra/test/browser/accessibility.spec.ts`: a failed start has no serious or critical axe violations, focuses its heading, and retries through loading
  - `apps/infra/test/browser/onboarding.spec.ts`: signs in and onboards by keyboard alone, with focus on each new screen's heading
  - `apps/infra/test/browser/account.spec.ts`: a client confirms, loses the reply and the session to the deletion, retries and lands on the notice
  - `apps/infra/test/browser/account.spec.ts`: a client signed in long ago confirms it's you, by link or password, and the deletion goes out again under its id
  - `apps/infra/test/browser/account.spec.ts`: a sign-in that does not renew the session says it took too long, and cancel returns to the delete form
  - `apps/infra/test/browser/account.spec.ts`: an expired or used sign-in link lands on the account page, says so and clears the address
- **deployed**, not run: No deployed suite opens a browser.

### telemetryRedaction

No span the Onboarding Worker ends holds the saved profile, the account write key or the cookie in its Exit

- **check**, scheduled:
  - `apps/backend/test/onboarding/OnboardingTelemetry.test.ts`: ends each event span with only its outcome, and hands the caller its own result and failures
  - `apps/backend/test/onboarding/OnboardingTelemetry.test.ts`: projects only the Exit: a span outside it keeps its own, and attributes inside it stay as written
  - `apps/backend/test/onboarding/OnboardingTelemetry.test.ts`: the Onboarding registration gives every event a tracer that ends spans with only their outcome
  - `apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`: under the Onboarding event tracer, keeps the saved profile, key, cookie and request failures out of every span's Exit, and out of no span outside it
- **postgres**, not applicable: Spans end in the Onboarding Worker and its objects; neither Postgres nor a role holds one.
- **grants**, not applicable: Spans end in the Onboarding Worker and its objects; neither Postgres nor a role holds one.
- **local**, scheduled:
  - `apps/infra/test/local/client-maintenance.test.ts`: under the Onboarding event tracer no Worker or Durable Object span ends with an Exit holding the profile, which the natural tracer keeps
  - `apps/infra/test/local/client-maintenance.test.ts`: a data-bearing defect thrown inside the aggregate Durable Object records nothing and ends no owner span holding it
- **browser**, not applicable: Spans are not visible to a browser.
- **deployed**, not run: No deployed case reads an ended span, so none observes what its Exit holds. client-maintenance.test.ts's phase 1 checks only that each Worker's trace setting is on, which does not prove it.
