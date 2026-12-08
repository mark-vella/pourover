---
name: add-a-domain-block
description: >-
  Add a block to Pourover's Alchemy Domain model: a command, event, policy, view, External System, middleware or
  rejection in packages/onboarding, with its adapter in apps/backend and its tests. Use when you add or change a
  file named <Noun>.<kind>.ts, or wire a new adapter into the Onboarding Worker.
---

# Add a Domain block

Each step names the `AGENTS.md` section that holds its rules and the command that checks it. Read the section; this
page does not repeat it.

1. **Read how Domain builds the kind.** Alchemy's own skill, `repos/alchemy/packages/domain/skills/alchemy-domain/`,
   with `references/building-blocks.md` and `references/modeling.md`. Then section 11 of `docs/guides/onboarding.md`,
   which follows one command through every file here.

2. **Name and place the file.** `<Noun>.<kind>.ts` in its subdomain folder, such as `packages/onboarding/src/Client/`.
   Read "File naming". Check: `pnpm lint packages/onboarding`.

3. **Add it to the model.** List it in `packages/onboarding/src/Onboarding.model.ts`, and its handler in
   `onboardingHandlers` there. A command of `ClientOnboarding` names its workflow as `userId` in its `input`, which
   the aggregate's `keyOf` reads, and its `decide` reads the routed `id`, never the field; a policy sends or schedules
   it as `onboardings.send(Command.make({ userId: source.id, … }))`, and a Story sends it with `Story.when(command)`.
   A `middleware` list runs in the order written. Read "Durable onboarding workflows" for what a decision, a policy and a schedule may do.
   Check: `pnpm typecheck`.

4. **Give a client-reachable request its `Session`.** A command or read a client sends is listed in
   `packages/onboarding/src/ClientOnboardingApi.api.ts` and declares `Session`. Read the bullet that starts
   "`Session` checks the id" in "Durable onboarding workflows". Check:
   `pnpm --filter @pourover/onboarding exec vitest run test/ClientOnboardingApi.test.ts`.

   A command only the owner sends goes on `ClientMaintenanceApi.api.ts` or `ClientMaintenanceDeletionApi.api.ts`
   instead, with its gate. The same `Session` bullet says where `MaintenanceCommandId` goes in its `middleware`
   list. Check: `pnpm --filter @pourover/onboarding exec vitest run test/ClientMaintenanceApi.test.ts`. Nothing sends
   a new maintenance command until `tools/client-maintenance` has its subcommand; read
   `docs/guides/client-maintenance.md`. Check: `pnpm --filter @pourover/client-maintenance test`.

   A command the www-app sends also gets its call in `apps/www-app/src/service/Onboarding.ts`. A View the page
   watches gets a Subscription over the Api client, as `apps/www-app/src/pages/onboarding/watchClientProgress.ts`
   is. Check:
   `pnpm --filter @pourover/www-app test`.

5. **Implement an External System or middleware in the backend.** The package declares it; its adapter lives in
   `apps/backend/src/onboarding/<Noun>.ts`, and `apps/backend/src/onboarding/worker.ts` provides it. Read
   "Implementation and domain boundaries" and "Effect endpoint composition". Check: `pnpm typecheck` names the missing
   service until the entry provides it.

6. **Host the model in one place.** Only `apps/backend/src/onboarding/composeOnboarding.ts` hosts it. Read the
   `pourover-domain-hosting` bullet in "Linting and formatting". Check: `pnpm lint`.

7. **Treat a stored or sent shape as a contract.** A new or changed event, state, reply, rejection or scheduled
   command follows the `change-a-stored-contract` skill, step 5 included for a rejection a client decodes.

8. **Count the Durable Object routes, not classes.** Since Alchemy beta.88 a policy or view adds a route of the
   model's one class, `Onboarding.Domain`, whose objects are named `<Model>.<Block><Kind>/<key>`; the Onboarding
   Worker's two classes, `Onboarding.Domain` and `CaseErasureLedger`, do not change. Read "Backend entrypoint naming".
   The retention drill lists each block's label in `hostedClasses` of
   `apps/infra/test/account-case-retention/DrillStack.ts`, beside `declaredClasses`, the Worker's real classes. A
   policy also lists itself in the backfill directory and is marked by a deletion's erase, so its residue belongs in
   step 9. Check, one at a time:
   `pnpm --filter @pourover/infra exec vitest run test/local/backoffice-gateway.test.ts --no-file-parallelism` and
   `pnpm --filter @pourover/infra exec vitest run test/node/retention-drill-classes.test.ts --no-file-parallelism`.

9. **Keep personal data erasable.** Read the erase and deletion bullets of "Durable onboarding workflows". If the block
   stores, sends, logs or erases personal data, update its row in `docs/guides/personal-data.md` in the same change.

10. **Test the decision and the request path.** A Story test in `packages/onboarding/test/` for the decision, and the
    Api over `Domain.InMemory` in `apps/backend/test/onboarding/ClientOnboardingApi.test.ts` for the request. Read
    "Test cleanup and isolation", which gives each test its own platform. Check:
    `pnpm --filter @pourover/onboarding test` and `pnpm --filter @pourover/backend test`.

11. **Prove it.** Follow the `proving-loop` skill. A block that schedules, redelivers or erases also runs its local
    workerd file alone, such as `test/local/redelivery.test.ts` or `test/local/domain-erasure.test.ts` in
    `apps/infra`.
