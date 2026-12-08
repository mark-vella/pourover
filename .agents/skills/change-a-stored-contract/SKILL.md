---
name: change-a-stored-contract
description: >-
  Change a schema that another version of Pourover reads: a Domain event, aggregate state, reply or scheduled command,
  an HttpApi, Domain.Api or private RpcGroup payload, an erasure ledger row, or a maintenance answer. Use when a change
  adds, removes, renames, tightens or retags anything that is stored, or sent between a client and a Worker or between
  two Workers.
---

# Change a stored contract

Each step names the `AGENTS.md` section that holds its rules and the command that checks it. Read the section; this
page does not repeat it. All of them are bullets of "Contract evolution" unless the step says otherwise.

1. **List every reader.** An open browser tab, the other Worker of an RPC, stored events, state and jobs, the erasure
   ledger, and `tools/client-maintenance` each read with the schema they were built with. Read the opening paragraph
   of "Contract evolution".

2. **Choose the steps.** Read "Expand, migrate callers, contract" and "Readers deploy before writers". If any reader
   from step 1 cannot decode the new form, the reader ships first, and the writer waits for a later deploy. Write the
   condition that ends the old form beside the code that accepts it.

3. **Keep events append-only.** Read "Domain events are append-only". A new event, or a new optional field, follows
   step 2 too. A scheduled command is stored too: its job is decoded with the running command's schema when it fires,
   so a new required field makes every job stored before it fail and retry forever. Read "The beta.88 upgrade moves
   the instance id into the command's input", which took that on purpose while nothing was deployed and names the
   decode-only default that would have read the old jobs.

4. **Pin what the previous release wrote.** For a new state case or reply value, commit fixtures encoded by the previous
   release, as `packages/onboarding/test/fixtures/pre-<change>/fixtures.json` in the shape of `ReleaseFixtures`
   (`packages/onboarding/test/ReleaseFixtures.ts`), with that release's commit. Read "A new state value ships with a
   mixed-version decode test". Check:
   `pnpm --filter @pourover/onboarding exec vitest run test/mixed-version.test.ts`, failing first without the new
   reader (the `proving-loop` skill, step 2).

5. **Ship the reader of a cross-Worker or client change first.** Read "Readers deploy before writers"; it names
   which side goes first for a new operation, a new payload field, a new error and a new success. The `DeleteAuthUser`
   bullet is a callee-first case. The `ReauthenticationRequired` sentences of "Account deletion and workflow expiry
   ship their readers first" are a case where the www-app reader ships with the writer, in the release that first
   sends the rejection. Check:
   `pnpm --filter @pourover/backend test`, and `pnpm --filter @pourover/www-app test` when the www-app decodes it.

6. **Keep a writer out until its readers run.** Read "Account deletion and workflow expiry ship their readers
   first", where each writer is a later release. One writer, the account-resolution writer, also has a switch: read
   "Account write outcomes ship reader first" in "Durable onboarding workflows". Check, for that switch:
   `pnpm --filter @pourover/infra exec vitest run test/local/composeAuth.test.ts --no-file-parallelism`.

7. **Tighten new input only.** Read "An input bound tightens new input only". A stored schema keeps accepting what it
   accepted.

8. **Keep old ledger rows readable.** Read "Account deletion and workflow expiry ship their readers first" for the
   untagged case row. Check: `pnpm --filter @pourover/backend exec vitest run test/onboarding/ledger/ledgerEntries.test.ts`.

9. **Name the rollback floor and the deploy order.** Read "Account deletion has a floor" and "Retention ships dormant
   and has a floor" in "Durable onboarding workflows", and say in the pull request which of the Workers, the web
   apps and `tools/client-maintenance` must deploy from one head.

10. **Prove it.** Follow the `proving-loop` skill: `pnpm check`, then the local-runtime file that redeploys over stored
    data, such as `test/local/client-maintenance.test.ts` in `apps/infra`, alone.
