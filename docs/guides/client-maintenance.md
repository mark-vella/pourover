# Client maintenance: resolve, reapply or delete

This is the owner's runbook for three operations. The first is resolving a stuck
account write. A client's onboarding is `Finishing` and its account write is
`ResolutionRequired`: the auth Worker refused it permanently, such as
`missing-user`. The owner either retries the write (a new attempt) or abandons
it (the workflow keeps the decision and stops trying). On local workerd, nothing
else in client onboarding is reachable this way, and the backoffice has no route
to it. The second is `reapply`, the step after a point-in-time restore of a
client's onboarding aggregate (section 7). The third is `delete`, a client's
account deletion on a request that reached the owner outside the app (section
10). The deployed edge is not yet measured (section 9).

The path is the `pnpm client-maintenance` CLI
(`tools/client-maintenance/src/main.ts`). It calls the stage's
`ClientMaintenance` ingress Worker, which forwards only the exact maintenance
paths it receives to the private Onboarding Worker. The Onboarding Worker checks
the owner's credential and serves `ResolveAccountResolution` on
`ClientMaintenanceApi` (`packages/onboarding/src/ClientMaintenanceApi.api.ts`).
This is proven on local workerd only
(`apps/infra/test/local/client-maintenance-cli.test.ts`). No stage has been
deployed with it.

## 1. Opting in

It is off by default. Each stage's row in `stageSettings`
(`apps/infra/src/StageSettings.ts`) has `clientMaintenance: Option.none()` and
`accountResolution: "retry"`, so a stage has no ingress, no key and no writers.

- **The ingress and key.** A row's `clientMaintenance` is an
  `Option<ClientMaintenanceSettings>`, a non-secret credential id and an expiry
  (`apps/infra/src/composeClientMaintenance.ts`), which `alchemy.run.ts` passes
  to `composeAuth`. With it, the stack mints `ClientMaintenanceKey`, 32 random
  bytes as hex, and binds it as a secret to the Onboarding Worker only. The id
  and the expiry are plain text. Choose an id that names no person, such as
  `owner-2026-11`.
- **The writers.** `ACCOUNT_RESOLUTION=record` on the Onboarding Worker is a
  separate opt-in, the row's `accountResolution`. Without it, inspect, `reapply`
  and `delete` work and every `send` is refused with `MaintenanceDisabled`
  (`apps/backend/src/onboarding/maintenance/clientMaintenanceReceiver.ts:277-299`).

Opt in in a reviewed change to the stage's row, deploy, then confirm the binding
graph and a refused send before relying on it. The order per stage is
`docs/guides/account-case-retention.md` section 12.

## 2. The deployment file

The CLI reads the URL from a non-secret JSON file:

```json
{ "url": "https://<generated>.workers.dev", "stage": "prod" }
```

`url` is the `ClientMaintenance` Worker's generated workers.dev URL, from the
deploy's output or the Cloudflare dashboard. The CLI never guesses it. It
refuses a plain-`http` URL unless the host is loopback, and it follows no
redirect. `stage` is copied into every request file, and `send` refuses a
request file whose stage differs.

## 3. The credential

The key is the owner's bearer credential for one stage. Whoever holds it can
inspect any client, run `reapply` for any client, learn which account an email
address names, delete any client's account and, with writers on, retry or
abandon any client's stuck write on that stage until it expires. A deletion
cannot be undone.

- Read it once from the stack's state through a secure channel. Keep it in a
  file only you can read (`chmod 600`), outside the repository, never in a
  ticket, log or chat.
- The CLI reads it from `--credential-file` and sends it only as
  `Authorization: Bearer`. No output, log, request file or receipt holds it.
- **Rotate** by deploying a new key, which replaces the old one in the same
  deploy. On a local workerd redeploy, the old key is refused from then on,
  before any lookup, and a request accepted under the old key still returns its
  receipt when sent with the new key, because the receipt belongs to the request
  id, not the credential. A deployed rollout, where old and new Worker versions
  may overlap, is not measured (R1T4).
- **Expire** by setting the expiry. After it, every request is refused
  `MaintenanceUnauthorized`.
- **Remove** the maintenance settings to close the entry. Removing the key is
  not a cancel: nothing in the design stops work the stage already accepted,
  such as the account write a retry started. This is from the design and source;
  no drill removes the settings mid-write.

## 4. Prepare, inspect, send

```sh
# 1. Read the target's current outcome. Records nothing, prints no profile.
echo '{ "target": "<user id>" }' > case.json
pnpm client-maintenance inspect --deployment deployment.json \
  --target-file case.json --credential-file ~/.secrets/maintenance-prod

# 2. Write one request, mode 0600. Mints the request id once. Sends nothing.
pnpm client-maintenance prepare --deployment deployment.json \
  --target <user id> --action retry --expected-attempt 1 --request-file request.json

# 3. Send it and save the receipt, mode 0600.
pnpm client-maintenance send --deployment deployment.json \
  --request-file request.json --credential-file ~/.secrets/maintenance-prod \
  --receipt-file receipt.json
```

- `--expected-attempt` is the attempt inspect printed as `ResolutionRequired`.
- Inspect prints `stage:` and `outcome:`, the diagnostic's tag. A `Pending`,
  `ResolutionRequired`, `Abandoned` or `Completed` outcome that holds an account
  case adds its clock: `opened at:`, `review at:` and `expires at:`, the case's
  first permanent failure plus 7 and 30 days (`inspectLines` in
  `tools/client-maintenance/src/ClientMaintenance.ts:1044-1069`). An `Expired`
  outcome prints `case opened at:` and `expired at:` instead. Its data is being
  erased, and nothing can be retried (`docs/guides/account-case-retention.md`).
  Once the erase is confirmed, the target inspects as `NotStarted`. A `Deleted`
  outcome prints `deletion requested at:`. The client deleted their account; its
  history is erased in the background and then its auth user is deleted. It
  inspects as `Deleted` from then on, and a retry or abandon sent for it is
  `MaintenanceNotApplicable` (`docs/guides/account-case-retention.md` section 3,
  "Erase kinds"). The clock comes from the stage's own timings, so a test stack
  with short `ACCOUNT_CASE_TIMINGS` prints its short clock.
- The request file holds the stage, the target, the action, the attempt, the
  request id (a lowercase UUID v4) and its command id,
  `maintenance:v1:<request id>:request`. The command id is the stage's receipt
  key. Keep the file until you have the receipt, and never edit it.
- `prepare` refuses to overwrite an existing request file. A new decision needs
  a new file.
- `send` never mints an id. Every send of one file is the same request.

The request file and the receipt hold the target's user id. Keep them as
protected as the case itself.

## 5. Outcomes

| Exit | Outcome                                      | What it means                                                                                                                                                                                                                                                                   | What to do                                                                                                                                                                    |
| ---- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `accepted: Retried` or `accepted: Abandoned` | The stage recorded the decision. The receipt file holds it.                                                                                                                                                                                                                     | Nothing. Inspect later to see the account write's new outcome.                                                                                                                |
| 1    | `Nothing was sent: …`                        | A local file was missing, malformed, existing or unwritable (`prepare`), for another stage, its command id does not match its request id, the URL is plain `http` to a non-loopback host, or the receipt file is the request file.                                              | Fix the file. Nothing reached the stage, with one exception: if the receipt file exists, an accepted send saved it and only printing failed (for example, stdout was closed). |
| 2    | `Not applied: <rejection>`                   | The workflow looked this request id up, found no decision under it, and did not apply the request.                                                                                                                                                                              | See "Not applied" below.                                                                                                                                                      |
| 3    | `Conflict: …`                                | This request id already holds a different decision, which the message names, or, on a beta.88 stage, its command id was sent before with another decision, which the stage refuses as `CommandIdReused` before it decides, so the message names the command id and no decision. | Nothing new was recorded. Inspect, then prepare a new request.                                                                                                                |
| 4    | `Unconfirmed (<reason>): …`                  | No usable answer arrived. The decision may or may not have been recorded.                                                                                                                                                                                                       | Send the same file again, unchanged, or inspect.                                                                                                                              |
| 5    | `Refused at entry: <refusal>`                | The stage refused this send before it looked the request up. This send recorded nothing and says nothing about earlier sends.                                                                                                                                                   | See "Refused at entry" below.                                                                                                                                                 |
| 130  | nothing                                      | Ctrl-C before `send` started its request, or during `inspect`. Nothing was sent, or inspect read nothing. Ctrl-C does not stop `prepare`: it finishes and reports its own outcome.                                                                                              | Run it again.                                                                                                                                                                 |

`inspect` uses exits 0, 1, 4 and 5 too. A refused inspect prints
`Inspect refused at entry: <refusal>. Nothing was read.`

Only a receipt (exit 0) or a "Not applied" answer (exit 2) settles a request, as
of the moment the stage answered. The stage's own client retries a call to the
workflow for about a minute, longer than the CLI's 20-second deadline, so an
earlier unconfirmed send could in principle still land after a "Not applied"
answer (inferred from source; not measured). Inspect before acting on a "Not
applied" that followed an unconfirmed send. The CLI never resends anything by
itself.

### Not applied (exit 2)

The workflow looks a request id up before it decides, so this answer proves that
no decision is stored under the id, also after an earlier unconfirmed send of
the same file. When the cause is fixed, an explicit `send` of the same file is
that request's first possible acceptance, not a replay of an earlier decision.

| Rejection                   | Cause                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `MaintenanceTargetMissing`  | The target never started onboarding, or its expired case was erased.                                                                |
| `MaintenanceNotApplicable`  | The target's write is not `ResolutionRequired` at the request's attempt, or its case reached its 30-day expiry, or it is `Expired`. |
| `AccountResolutionDisabled` | The workflow's own writer check refused it.                                                                                         |

`MaintenanceNotApplicable` for a stale attempt can never be accepted later,
because attempts only increase. Inspect and prepare a new request instead. A
case at or past its expiry is refused even before its expiry has fired, from the
30-day constant in the workflow (`maintainableReason` in
`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:183-184`). After
the erase, the target is `NotStarted` and answers `MaintenanceTargetMissing`
(`apps/backend/test/scenarios/retention/scenarios.ts`, "refuses a maintenance
retry while the case is expired and after it is erased", fast on the in-process
host and full on local workerd). A request resent after a resolved case's erase
gets `MaintenanceNotApplicable`, not its first receipt: the erase deleted the
receipt. A retry accepted just before the deadline replies `Retried`, but its
account write runs only before the deadline, so it may never write, and the case
then expires. `AccountResolutionDisabled` should not reach the CLI through the
ingress, because the entry refuses writers that are off as `MaintenanceDisabled`
first.

### Refused at entry (exit 5)

The entry refuses before the request reaches the workflow, so it never learns
whether an earlier send of the same file committed. If an earlier send was
unconfirmed (exit 4), it may have committed, and this refusal does not settle
it. Restore access, then inspect or resend the same file unchanged: a request
the stage accepted earlier is answered from its stored receipt.

| Refusal                       | Cause                                                                                                |
| ----------------------------- | ---------------------------------------------------------------------------------------------------- |
| `MaintenanceUnauthorized`     | No key, a wrong key, a rotated-out key or an expired one.                                            |
| `MaintenanceUnavailable`      | The stage has no usable maintenance key configured.                                                  |
| `MaintenanceDisabled`         | The stage's writers are off (`ACCOUNT_RESOLUTION` is not `record`).                                  |
| `MaintenanceCommandIdRefused` | The stage derives a different command id from the request id, such as a stage on another id version. |

`send` checks the command id against the request id before sending, so an
unedited request file draws `MaintenanceCommandIdRefused` only from a stage that
derives command ids differently. The stage checks it first: beta.85 has no
Api-wide middleware, and since beta.88 a command's `middleware` runs in the
order written, so each maintenance command declares `MaintenanceCommandId` first
in its own list
(`packages/onboarding/src/Client/ResolveAccountResolution.command.ts:32`,
`DeleteClientAccount.command.ts:19` in the same directory;
`@alchemy.run/domain/src/Middleware.ts:37-46`;
`packages/onboarding/test/ClientMaintenanceApi.test.ts`). On beta.85 to beta.87
the last entry ran first, and the commands declared it last.

Since beta.88 the stage also fingerprints each command it decides under a named
id. The CLI sends a request file unchanged, under the command id derived from
its request id, so a resend carries the same input and gets the first receipt. A
request id sent before with another decision for the same target, such as a
hand-edited action or attempt, is refused as `CommandIdReused` and records
nothing; `send` and `delete` print
`Conflict: command id <id> was sent before with another decision. Nothing new was recorded.`
and exit 3 (`MaintenanceRequestReused` in
`tools/client-maintenance/src/ClientMaintenance.ts`). The CLI dies on
`ConsistencyTimeout`, which only a `"strong"` command gets, and reports it as
`Unconfirmed (defect)`: it sends every command eventual. On local workerd, a
retry accepted before its key expired is refused at the entry after expiry, with
exit 5, and the rotated key then returns its original receipt (the rotation
drill).

### Unconfirmed (exit 4)

**Unconfirmed** covers a transport failure, a redirect (the CLI follows none), a
deadline (20 seconds), an undecodable answer, including a success whose decision
the CLI cannot read, a `Defect` frame, an `Interrupt` frame, Ctrl-C while `send`
waits for its answer, an answer for another stream or request id, and a receipt
the CLI could not save. A `Defect` frame can follow a commit, so it never means
"not written", and its text, which can hold profile data, is never printed.
Resending the same file is always safe. The stage answers a repeat of an
accepted request from its stored receipt, with the same decision, time and
version, and records nothing new.

## 6. What nothing does

- Nothing cancels. A deadline only stops the CLI waiting (the drills measure
  this). Ctrl-C while `send` waits for its answer does the same and exits 4 with
  the unconfirmed guidance, measured against a local receiver that never
  answers. Ctrl-C before the request starts exits 130, measured against the real
  CLI process. Ctrl-C does not stop `prepare`, or a local file read that blocks.
  An accepted retry starts its account write in the background, and abandon has
  no undo.
- Abandon does not delete the auth account or the case's data. This follows from
  the source, which records a decision and calls no delete; no test observes it.
  An abandoned case still expires 30 days after its first permanent failure, and
  the expiry erases its onboarding data. The auth account stays
  (`docs/guides/account-case-retention.md`).
- A retry's receipt confirms the decision, not the account write. Inspect shows
  the write's later outcome.

## 7. Reapply after a restore

`reapply` is the step after a point-in-time restore of one client's onboarding
aggregate. A restore can bring back history that an expiry erased, and it
rewinds the aggregate's version below seqs that its policies already accepted.
Cloudflare restores a SQLite-backed object to a point within the last 30 days,
from inside that object (`getBookmarkForTime` and
`onNextSessionRestoreBookmark`, Cloudflare's SQLite storage API page, read
through a search excerpt on 2026-11-06). The repository has no restore code.
`rg -n 'onNextSessionRestoreBookmark|getBookmarkForTime' apps packages tools`
finds one comment, `apps/backend/src/onboarding/ledger/durable.ts:13`, which
cites the 30 days. So a restore is the owner's own operation, and so is this
step.

**Restore only the aggregate.** Restore the client's
`Onboarding.ClientOnboardingAggregate` object and nothing else. Never restore
that client's `CaseErasureLedger` object or one of its policy objects. `reapply`
depends on their rows and `seen` markers outliving the restore.

- A ledger restored to before an erase has lost that erase's row, because
  `CaseErasure` records the row before it erases
  (`apps/backend/src/onboarding/CaseStore.ts:132-141`). `reapply` reads only the
  rows the restored ledger still holds (`:539`), so its answer lists no row for
  that erase, only any older ones. An aggregate restored to `Finishing`
  completes nothing (`:364`), so that erase is not repeated and its erased data
  stays. The ledger cannot recover it, because the row is gone. The owner would
  have to know of that erase from elsewhere, such as the `Account case expired`
  log line. No tool in the repository erases a case without a ledger row or a
  stranded `Expired`.
- A policy object restored to before a seq loses the `seen` markers through it,
  and its restored inbox rows run again (traced, not tested). `seenThrough`
  reads every policy's markers and the `ClientProgress` View's checkpoint and
  takes the highest (`@alchemy.run/domain/src/DurableObjects.ts:5181-5217`,
  patched). The View applies every event, and its row drains before every
  policy's, so a restored policy alone does not lower how far `reapply` advances
  (inferred from source).

**Before any restore.** On every stage, before any restore of a client's
onboarding aggregate, have the maintenance ingress deployed and a key that has
not expired (sections 1 and 3). It is a separate opt-in from
`ACCOUNT_RESOLUTION=record`, and nothing ties the two. Two reasons need it.

- **Dropped events, on every stage.** Every policy that reads the aggregate,
  `AccountWrite` and `Reminders` included, declares `from: ClientOnboarding`
  (`packages/onboarding/src/Client/*.policy.ts`). Each drops a delivery whose
  seq it has marked seen (`seen:<source>:<seq>`,
  `@alchemy.run/domain/src/DurableObjects.ts:3369-3371`), and the
  `ClientProgress` View drops one at or below its checkpoint. A restored
  workflow's next events reuse those seqs. So until the version passes what they
  saw, a Submit never reaches `AccountWrite`, which makes no account write and
  schedules no recheck
  (`packages/onboarding/src/Client/AccountWrite.policy.ts:59-62`), and a step's
  reminders are never scheduled (traced from this source; the drill measures a
  dropped client step only on a stage with cases, on the in-process host:
  `apps/backend/test/onboarding/case-erasure-ledger.test.ts`, "(b) re-expires a
  workflow restored before its expiry with no alarm whose client acted before
  reapply"). Only `reapply`'s advance moves the version past every seq those
  policies and the View saw, because `seenThrough` reads all of them
  (`@alchemy.run/domain/src/DurableObjects.ts:5181-5217`, patched). It runs for
  a client with no ledger rows too
  (`apps/backend/src/onboarding/CaseStore.ts:539-540`).
- **Erased data, on a stage that has erased a case, deleted an account or
  expired a churned workflow.** The restore brings that data back until
  `reapply` erases it again, and a restored deletion keeps its workflow until
  `reapply` deletes it again. A deletion needs no setting at all: any client can
  ask for one (section 10). `record` gates only the commands that open or settle
  a case. A case it opened still expires and is erased after `record` is rolled
  back, because `ExpireAccountCase` has no gate
  (`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:431-437`) and
  `CaseErasure` checks no authority
  (`packages/onboarding/src/Client/CaseErasure.policy.ts:50-83`). So rolling
  `record` back does not end this reason.

A stage without the ingress, or with an expired key (exit 5), cannot run
`reapply` until another reviewed deploy, so do not restore there before that
deploy.

**When.** Run it as soon as the restore completes, once per restored client.
Nothing runs it automatically, and nothing pauses the restored workflow in
between. The object serves its next request, so a restored alarm or a client
step can run first (inferred; the drill emulates the restore). "Known limits"
below says what that gap costs, and the drill covers both on the in-process host
(`apps/backend/test/onboarding/case-erasure-ledger.test.ts`, "(b) erases a
workflow whose restored expiry timer expired it again" and "(b) re-expires a
workflow restored before its expiry with no alarm whose client acted before
reapply").

```sh
echo '{ "target": "<user id>" }' > case.json
pnpm client-maintenance reapply --deployment deployment.json \
  --target-file case.json --credential-file ~/.secrets/maintenance-prod
```

It takes the same deployment, target and credential files as inspect
(`reapplyCommand` in
`tools/client-maintenance/src/ClientMaintenance.ts:1141-1158`) and posts the
target to `/maintenance/client-account-resolution/reapply`
(`CLIENT_MAINTENANCE_REAPPLY_PATH`,
`packages/onboarding/src/ClientMaintenanceReapply.ts:8`). The ingress forwards
it as JSON (`apps/backend/src/onboarding/maintenance/worker.ts:40`).

**Admission only.** The Onboarding Worker admits the key, as for inspect, and
then runs `reapply` whatever `ACCOUNT_RESOLUTION` says
(`clientMaintenanceReceiver.ts:269-283`). It erases only what an earlier erase
already removed, expires what a restore put back, or deletes again an account
whose deletion a restore undid, with its auth user. One target is one client.
There is no form that reapplies every client, because each client has its own
ledger object (`getByName(userId)` in
`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:59-68`).

### What it does, in order

`CaseReapply.reapply` (`apps/backend/src/onboarding/CaseStore.ts:538-586`):

1. **Reads the ledger.** Every erase records a row first
   (`docs/guides/account-case-retention.md` section 5). `reapply` reads the
   client's rows (`CaseStore.ts:539`).
2. **Advances the version and seeds the View.** It takes the highest seq any
   policy has accepted or the `ClientProgress` View has applied for this client
   (`seenThrough`) and the highest row, and raises the version to it
   (`advanceVersion`). The version never goes down. The next event is then
   numbered above every seq a policy or the View would drop as already seen. It
   logs `Account case version advanced` with `before` and `after`. It then
   resets the View's key to the aggregate's current state and version
   (`seedView`), so the next event reaches the View and an open watch shows the
   restored state (`advance`, `CaseStore.ts:254-275`). Without the seed the View
   drops the next event and a re-expiry stalls the client's queue (measured on
   local workerd with the seed removed). It logs `Progress view seeded` with the
   view and the key's checkpoint `before` and `after`. For an id that never had
   a workflow the seed stores the id in the View's object.
3. **Takes the deletion path** when the client has a `Deletion` row, or a
   stranded deletion: a `Deleted` workflow whose history at its own seq is still
   stored and that has no `Deletion` row at that seq (`strandedDeletion`,
   `CaseStore.ts:448-468`). No known release leaves that shape: the readers'
   `CaseErasure` dies on the deletion's delivery rather than acknowledge it, so
   the roll forward erases it (`docs/guides/account-case-retention.md` section
   11); this step is a guard. A deletion covers every other row, so steps 4 to 7
   do not run (`reapplyDeletion`, `CaseStore.ts:503-520`):
   - It records every row again, the stranded one included, so each 37-day
     window starts again (`ledgerEntries.ts:69-96`).
   - On a `Deleted` workflow it erases each row again, cancelling every job, as
     `CaseErasure` does for a deletion (`Erased`).
   - On any other state, the restore went back before the deletion. It sends
     `DeleteRestoredAccount` with the oldest row's `requestedAt`, which only
     `reapply` can send
     (`packages/onboarding/src/Client/DeleteRestoredAccount.command.ts`). It
     records `AccountDeletionRequested` above every seq the policies saw, so
     `CaseErasure` records a new `Deletion` row, erases through it and deletes
     the auth user, as for any deletion. Every row answers that one deletion
     (`ReDeleted`, `deleteAgain`, `CaseStore.ts:470-486`).
   - It then calls `DeleteAuthUser` once for the client
     (`CaseStore.ts:492-501`). A user already gone answers success. Each
     `Deletion` row carries the answer: `deleted`, or `not-deletable` for an
     account that is not a client's, which also logs `Account not deletable` at
     ERROR. A failed or refused call fails the whole run (below, "Exits").
4. **Completes a stranded expiry.** If the state is `Expired` at a seq at or
   below the old version (`completeExpiry`, `CaseStore.ts:356-401`):
   - and that expiry event is still stored, it records a row for it, erases
     through it, confirms the erase, then raises the `expired` alert.
     `CaseErasure` saw that seq before the restore and drops it, so nothing else
     would. `CaseErasure` raises the alert before it confirms
     (`CaseErasure.policy.ts:81-82`), so its alert is at least once. Here a
     failure between the confirmation and the alert leaves the alert unraised: a
     rerun finds `NotStarted` and only erases the row again.
   - and nothing is stored at or below it, with no row for that seq, the erase
     already ran and only its confirmation was lost. It sends the confirmation
     only, and answers that seq as `confirmed`.
5. **Refreshes every other case and workflow expiry row,** oldest first
   (`reapplyErasures`, `CaseStore.ts:403-446`). Each is recorded again with a
   new `recordedAt`, so its 37-day window starts again
   (`ledgerEntries.ts:69-96`).
6. **Erases held rows again.** A row holds when its seq is at or below the old
   version and the history there is either gone or that row's own expiry: the
   case's `AccountCaseExpired`, or a `WorkflowExpired` of the row's generation
   (`erasureHolds`, `CaseStore.ts:346-354`). Each held row gets the same erase
   `CaseErasure` runs, and a case row the confirmation when the state is still
   `Expired` at that seq (`eraseAgain`, `CaseStore.ts:275-291`).
7. **Re-expires diverged rows.** Any other row means the restore went back
   before that row's expiry, or onto a different history. `reapply` acts once.
   With a diverged case row it acts for the oldest one (`reExpire`,
   `CaseStore.ts:293-318`): it sends `ExpireAccountCase` for that case, or, when
   the restored workflow has no such case yet, `ExpireRestoredCase`, which only
   `reapply` can send
   (`packages/onboarding/src/Client/ExpireRestoredCase.command.ts`). With only
   diverged workflow expiry rows (`reExpireWorkflow`, `CaseStore.ts:320-344`),
   it sends `ExpireRestoredWorkflow`, which expires an incomplete or churned
   workflow under its own generation and which only `reapply` can send
   (`packages/onboarding/src/Client/ExpireRestoredWorkflow.command.ts`). It
   names the newest diverged row's seq and records nothing for a generation
   started after that seq, which cannot be the restored workflow. A restored
   workflow already `NotStarted` holds no profile in its state, and a workflow
   started after that seq holds the client's own, newer input, so for either
   each row's history is erased again instead. That covers a rerun while
   `CaseErasure` has not yet erased an earlier run's re-expiry, after the client
   started over. The new expiry is numbered above every seq the policies saw, so
   `CaseErasure` erases it, as for any expiry. Every diverged row reports that
   one result, because its erase runs through a seq above all of them. Two
   diverged rows print two lines with the same `expired again through <seq>`, or
   two `BehindUnhandled` lines. That is one expiry, not two.

It logs `Account case erase reapplied` with the user id, the seq, the kind and
the result for each row (`logReapplied`, `CaseStore.ts:207-215`), then answers.

### The answer

The CLI prints `stage:`, the version line (`advanced from <before> to <after>`
or `<n>, not advanced`), `entries: <n>`, one line per row, oldest first, as
`through <seq> (<kind>, recorded at <time>): …`, where `<kind>` is a case row's
mode, `deletion` or `workflow expiry`, and the `confirmed:` line when there is
one (`reappliedLines`, `ClientMaintenance.ts:982-1031`). A `deletion` line ends
with the auth Worker's answer when there is one. Each row's result is one of
these (`ReapplyResult`,
`packages/onboarding/src/ClientMaintenanceReapply.ts:13-42`):

| Result            | What it means                                                                                                                                                                                                               | What to do                                                                                                                                                                                                                                                            |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Erased`          | The row's history was erased again. An `Expired` workflow at a case row's seq was also confirmed, so the client can start over. A `Deleted` workflow stays `Deleted`.                                                       | Nothing. Inspect shows `NotStarted`, `Deleted`, or the newer workflow the client has started since.                                                                                                                                                                   |
| `ReExpired`       | The case or the workflow expired again at a new seq. `CaseErasure` erases it in the background, and confirms a case.                                                                                                        | Inspect again. A case shows `Expired` until `CaseErasure` confirms, then `NotStarted`. A workflow shows `NotStarted` at once.                                                                                                                                         |
| `ReDeleted`       | The workflow was restored to before its deletion, and its deletion was recorded again at a new seq. `CaseErasure` erases through it and deletes the auth user in the background.                                            | Inspect again until it shows `Deleted`. The ledger holds a new `Deletion` row at that seq.                                                                                                                                                                            |
| `NothingToErase`  | The workflow was `NotStarted` when `reapply` read it: restored to before onboarding started, or confirmed back to it earlier in the same run. The version still moved past the row.                                         | Nothing.                                                                                                                                                                                                                                                              |
| `BehindUnhandled` | The workflow is behind the row, or on a different history, in a state `reapply` neither expires nor erases, such as `Completed` without that case, or a client step raced the re-expiry (Known limits). Nothing was erased. | Keep the output. The restored history through that seq stays stored, and no tool settles it today. It needs an engineering fix. Running `reapply` again answers the same until the workflow moves on. If inspect shows a newer workflow, run it again (Known limits). |
| `NotReapplied`    | Only an Onboarding Worker from the readers release up to the reapply writers answers it, for a deletion or workflow expiry row it left as recorded. What that erase removed may be back after the restore.                  | Deploy the current release to the stage, then run `reapply` again. The row expires 37 days after it was last recorded, so do it before then.                                                                                                                          |
| `confirmed`       | Not a row result. The workflow was `Expired`, already erased, and had no row. `reapply` confirmed it.                                                                                                                       | Nothing.                                                                                                                                                                                                                                                              |

A `deletion` line ends with `auth user deleted again, or already gone`, or with
`the auth user is not a client's and was not deleted, so report this output`.
The second needs an engineering decision: the onboarding data is erased, and the
Postgres account stays.

A client with no rows still gets the advance, and the answer lists no entries.

### Exits

| Exit | Output                                    | What to do                                                                                                                 |
| ---- | ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| 0    | the answer above                          | Act on each row as the table says.                                                                                         |
| 1    | `Nothing was sent: …`                     | Fix the local file.                                                                                                        |
| 4    | `Reapply got no usable answer (<reason>)` | Run it again. The reason is `transport`, `deadline` (20 seconds) or `undecodable`. Some rows may have been erased already. |
| 5    | `Reapply refused at entry: <refusal>`     | Nothing was erased. Fix the key (`MaintenanceUnauthorized`, `MaintenanceUnavailable`), then run it again.                  |

A ledger the Worker cannot reach, within 4 seconds per call
(`CaseErasureLedger.ts:41`), answers an empty 503, which the CLI reports as exit
4, `transport`. So does a deletion path whose `DeleteAuthUser` fails: an auth
Worker it cannot reach within 4 seconds or that answers a fault
(`AccountUpdateFailed`), or a missing or refused account write key
(`AccountWriteConfigurationFailed`, also logged at ERROR by the adapter,
`apps/backend/src/onboarding/AccountStatus.ts:42-46`). The receiver logs
`Client maintenance reapply unavailable` with the target's user id and the
error's tag (`clientMaintenanceReceiver.ts:168-174`). The erases before the call
have run, and each is logged as `Account case erase reapplied` before the
failure; running it again erases nothing more and asks the auth Worker again. So
does a stage built before `reapply` existed: its ingress answers 404 for the
path, and the CLI reports that as `transport` too (`unansweredReapply`,
`ClientMaintenance.ts:540-546`). Running it again there will not help; check the
stage's release first.

**Running it again is safe.** The advance never lowers the version. An erase
repeated through the same seq deletes nothing more. A confirmation records only
for an `Expired` workflow at its own seq. `DeleteRestoredAccount` records
nothing in `Deleted`, and the auth Worker answers success for a user already
gone (`apps/backend/src/auth/Session.ts:367-369`). The local drill runs
`reapply` twice around a client who started over. The second run answers both
rows `Erased` with 0 events, keeps the version at 14 and leaves the newer
`ReadyToSubmit` workflow as it was
(`apps/backend/test/onboarding/case-erasure-ledger.test.ts`, "(a) a second
reapply", on the in-process host). A rerun before `CaseErasure` has erased an
earlier run's workflow re-expiry never expires the workflow the client started
after it (`apps/backend/test/onboarding/CaseStore.test.ts`, "erases a diverged
workflow expiry row again under a workflow started after it").

### Known limits

These come from the source and its review, traced, not measured, unless a test
is named.

- **The gap before `reapply`.** A restored alarm that fires before `reapply`
  commits its event at a reused seq, and every policy drops it as already seen.
  `reapply` then handles the state it finds. The drill's "(b) erases a workflow
  whose restored expiry timer expired it again" case shows the expiry form of
  this. A client step in that gap is dropped the same way, as "(b) … whose
  client acted before reapply" shows. Such a step can also be expired with the
  restored data. A gap step that starts a generation at or below the newest
  diverged workflow expiry row's seq looks restored to `reapply`, so
  `ExpireRestoredWorkflow` expires it and `CaseErasure` erases the client's new
  input. With one row, a step at the reused seq is expired the same way. That is
  the cost of never leaving restored data. Bounding by the oldest row would
  leave a restored workflow between two rows unexpired.
- **A churn in the gap gets its expiry from `reapply`.** A restored churn alarm
  in that gap records `Churned` at a reused seq, so `Reminders` drops it and
  arms no `expire:<generation>`. `reapply` reads the state after its other work
  and, for a `Churned` workflow, arms that expiry itself, at the churn's
  `churnedAt` plus the period and under the same name `Reminders` uses, and logs
  `Workflow expiry armed`. Each run arms it under a fresh arming id, so a repeat
  replaces the pending job at the same time and it fires once; once that expiry
  has run the workflow is `NotStarted` and `reapply` arms nothing
  (`apps/backend/src/onboarding/CaseStore.ts:518-536`;
  `apps/backend/test/onboarding/CaseStore.test.ts`, "arms the expiry of a
  workflow that churned unseen by Reminders, from its churn, once", on the
  in-memory host, not on local workerd). A churn alarm that fires after
  `reapply` commits above every seen seq, so `Reminders` arms it as usual.
- **A client step can race the re-expiry.** A step that commits between
  `reapply`'s state read and its `ExpireRestoredWorkflow` starts a generation
  above every row, so the command records nothing and the row answers
  `BehindUnhandled`. Inspect then shows the newer workflow, and running
  `reapply` again erases that row's history (`Erased`).
- **An open watch can skip frames.** A tab's watch open across the restore has a
  cursor above the restored version, so it skips pushes until the version passes
  it. The advance shortens that gap. The drill's watch opens after the restore.
- **Two restores into one case** can leave data or reset a fresh workflow. Rows
  are keyed by seq alone, so a second restore into the seconds between a
  resolved expiry and its erase, on an earlier timeline, can keep that resolved
  case's history (`BehindUnhandled`). After a confirmation in the same run, the
  re-expiry reads the live state, so a client who starts onboarding within a few
  requests can be expired by `ExpireRestoredCase`. A `resolved` row at the seq
  of a stranded `Expired` leaves it unconfirmed. Each needs two restores.
- **The `confirmed:` line can be wrong about the ledger.** In a short race with
  a normal `CaseErasure`, it says "with no ledger entry" when one was just
  recorded. The data outcome is correct.
- **A deletion restored before `reapply`** is live until `reapply` deletes it
  again. Its auth user is already gone, so the client has no session and
  `Session` refuses every step, and a restored reminder finds no contact and
  sends no mail (`ReminderUndeliverable` for `ContactNotFound`, traced from
  `apps/backend/src/onboarding/ReminderMail.ts`). A restored alarm can still
  record a scheduled command's event at a reused seq, which every policy drops.
- **A deletion without a row and without history** is not detected. A `Deleted`
  workflow whose history is already erased, with no `Deletion` row left, gets no
  `DeleteAuthUser` call from `reapply`. That shape needed a rollback that
  acknowledged the deletion after the erase committed and before the auth user
  was deleted, then 37 days without `reapply`. The readers' hold keeps that
  delivery for the roll forward instead (`account-case-retention.md` section
  11), so no known path leaves it (traced from source).
- **A case restored before its timers were armed never expires.** A restore to a
  point after a case opened but before `AccountCaseRetention` armed its three
  timers leaves the case with none: the policy object keeps the opening event's
  `seen:` marker, so the event is never delivered again, and `reapply` arms no
  case timer. The case never reviews or expires and keeps its profile past 30
  days. The gap is normally milliseconds, longer only while that delivery is
  failing (traced from source, not tested). Arming an open case's timers that
  are not yet due from `reapply` is a follow-up.
- **An open watch waits for the seed.** A tab watching across the restore keeps
  the View's state from before it until `reapply` seeds the View; after the seed
  the client's next steps reach the watch
  (`apps/infra/test/local/case-erasure-ledger.test.ts`, "(a) a client restored
  to before its profile", local workerd).
- **Which clients to reapply after a restore.** `reapply` repairs one client. No
  command or log lists the clients a restore stranded; the owner names them.
- **Local only.** The drills emulate a restore by rewriting the object's whole
  storage to a snapshot they took
  (`apps/backend/test/support/EmulatedRestore.ts`).
  `apps/infra/test/local/case-erasure-ledger.test.ts` does so on local workerd,
  through the real receiver, for a restore to before a case and a watch open
  across a restore. The same file also runs the ledger's own alarm under a
  12-second window, which emulates no restore.
  `apps/backend/test/onboarding/case-erasure-ledger.test.ts` runs every other
  case row on the in-process host, over Alchemy's Durable Object bridge and the
  fake state, calling `CaseReapply` without the receiver, with a 60-second
  window on the virtual clock. `account-deletion.test.ts` runs a deletion
  through the real gateway, its restore, a churn row and a stranded deletion
  through the real maintenance ingress, and reads every Durable Object's stored
  rows from disk for the profile. No Cloudflare restore or placement check has
  run on it.

## 8. The restart drill

`client-maintenance-cli.test.ts` holds two restart phases. A run of the whole
file runs both in one process. To restart the runtime between them, run each
phase in its own process from `apps/infra`, with one directory for the files
they share:

```sh
export CLIENT_MAINTENANCE_RESTART_DIR="$(mktemp -d)"
NO_DESTROY=1 pnpm exec vitest run test/local/client-maintenance-cli.test.ts -t "restart phase 1"
pnpm exec vitest run test/local/client-maintenance-cli.test.ts -t "restart phase 2"
rm -r "$CLIENT_MAINTENANCE_RESTART_DIR"
```

The first process decides a retry and keeps the stack (`NO_DESTROY`). Its
workerd processes stop when it exits. The second deploys the same stage on the
kept local state, so the Durable Objects reopen their storage. The restarted
runtime starts its Workers on first use and answers empty until then, so the
second process first waits, up to 30 seconds each, for the gateway and for an
inspect through the ingress. It then resends the unchanged request file, expects
a byte-identical receipt, and destroys the stack. The shared directory holds the
local stack's key, the request and the receipt, so remove it after.

## 9. Open gates

- **Deployed edge.** The deployed drill below passed 8/8 on a disposable stage
  on 2026-11-04, at commit `f669f28e25`. Its last run, on 2026-11-13 at
  `8ca6b4b91b`, passed 7 of 8: phase 1 failed on stale assertions, which
  `6cf4f3d562` corrected, and the drill has not run since. Pull request #105
  changed the file again. Through Cloudflare's edge, no near spelling, other
  method, `Upgrade` or oversized body reached a decision, and previews were off
  on the ingress. Still open: whether the edge's `400` for `Upgrade` also
  applies to a well-formed WebSocket handshake, since the drill sends only
  `upgrade: websocket`. The ingress has changed since that pass, so rerun the
  drill before the ingress opens on a real stage
  (`docs/guides/account-case-retention.md` section 12, step 4).
- **Restart.** The restart result is a manual two-process measurement on local
  workerd (section 8), not a CI check: the restarted local runtime returned the
  identical receipt for the unchanged request file. A single run of the file, as
  `pnpm proof run local` does, restarts nothing. Cloudflare's own eviction is
  not measured.
- **Retention and erasure.** 30 days after an unresolved case's first permanent
  failure, the workflow drops the profile from its state, then erases the case's
  events and receipts (`docs/guides/account-case-retention.md`). The owner's
  request and receipt files hold the target's user id, and nothing erases them;
  delete them when the case is settled. A resolved case's history is erased at
  the same original expiry
  (`packages/onboarding/src/Client/CaseErasure.policy.ts:33-36`); its profile
  stays on `Completed`.
- **EU placement.** The Onboarding entries select the `eu` jurisdiction for
  every Domain Durable Object
  (`apps/backend/src/onboarding/onboardingPlatform.ts:13-20`). The deployed
  placement gate passed on 2026-11-13, at `8ca6b4b91b`, under the beta.86 Domain
  patch; it has not run on beta.88's patch or its one class per model
  (`docs/guides/domain-jurisdiction-patch.md` sections 2 and 7).

**Deployed drill.** `apps/infra/test/client-maintenance.test.ts` deploys one
disposable synthetic stage, stack `PvCmDrill` at stage `cmdrill`. It holds the
real gateway, the recording Onboarding entry and `composeClientMaintenance`,
with the no-users auth fixture from `test/local/account-resolution/auth.ts`, so
every account write is refused `missing-user`. It needs no database and sends no
mail. Phase 1 checks:

- the binding graph as the Alchemy state store recorded it;
- the edge's answers to near spellings, other methods, `Upgrade` and oversized
  bodies. The near spellings carry a wrong key and a request the right key then
  records, so each must stop at admission or before the hop;
- the CLI's inspect, retry, abandon, conflict and refusals;
- a dropped or replaced answer;
- byte-identical receipts for unchanged resends after a redeploy that changes
  the Onboarding Worker's recorded metadata hash. It does not show which version
  answered them.

Phase 2 switches writers to `retry`, removes maintenance, and scans every CLI
output and owner file for the key, the wrong key, the profile and the email. Run
it alone, with Cloudflare credentials, from the repository root:

```sh
pnpm --filter @pourover/infra test:deployed test/client-maintenance.test.ts
```

It destroys the stage afterwards unless `NO_DESTROY` is set, also when the first
deploy fails or times out. The destroy waits for any deploy still running in the
same process, within the destroy hook's 1200-second limit; a deploy that never
exits outlasts it and leaves the stage up. A process killed before its destroy
leaves the stage up; run the same file again to converge and destroy it. To read
the live stage between the phases, give both processes one owner directory and
keep the stack after the first:

```sh
export CLIENT_MAINTENANCE_DRILL_DIR="$(mktemp -d)"
NO_DESTROY=1 pnpm --filter @pourover/infra test:deployed test/client-maintenance.test.ts -t "phase 1"
pnpm --filter @pourover/infra test:deployed test/client-maintenance.test.ts -t "phase 2"
rm -r "$CLIENT_MAINTENANCE_DRILL_DIR"
```

The directory holds the stage's key, so remove it after. The drill does not read
Cloudflare's own script settings, previews or trace sink; those stay with the
runner's reads until a supported API reaches them.

## 10. Delete an account on request

A client asks to have their account deleted (GDPR Art. 17) by email or another
channel outside the app, for example because they can no longer sign in. The
app's own "delete my account" records the same request; this is the owner's path
for the rest.

**Verify the requester first.** `delete` deletes the account it is confirmed
for, and nothing in the stage checks who asked. The preview below shows which
account an id or an address names; it does not show that the person who wrote to
you holds it. How you confirm the requester is that client, and what you answer
them, is a process you own (decision D13 in the retention plan). Write it down
before the first request.

`delete` runs twice. The first run previews and sends nothing. The second run
repeats what the preview printed and sends the deletion.

```sh
# 1. Preview. Resolves the target, writes the request file, mode 0600. Sends nothing.
pnpm client-maintenance delete <user id or email> --deployment deployment.json \
  --request-file delete.json --credential-file ~/.secrets/maintenance-prod \
  --receipt-file delete.receipt.json

# 2. Confirm with the user id and the stage the preview printed. Sends the request file.
pnpm client-maintenance delete <user id or email> --deployment deployment.json \
  --request-file delete.json --credential-file ~/.secrets/maintenance-prod \
  --receipt-file delete.receipt.json --confirm <user id> --stage <stage>
```

- **The preview.** Every run first posts the target to
  `/maintenance/client-account-deletion/preview`, under the same key and
  admission as the deletion, and prints:

  ```text
  stage: prod
  ingress: client-maintenance.<account>.workers.dev
  target: <the user id the target names>
  account: client
  state: NotFinishing
  ```

  `stage:` comes from the deployment file and `ingress:` is its URL's host, so a
  wrong file shows here. `target:` is the user id the stage resolved. An
  argument with an `@` is an email address: the auth Worker looks it up in
  lowercase (`DescribeAuthUser`, authentication guide section 2), and
  `target: none` means no user holds it. `account:` is `client`, `not-client`
  (any other role, such as the owner's own `superadmin`) or `missing` (no auth
  user holds the id). `state:` is the workflow's `inspect` outcome (section 5),
  `Deleted` included. Nothing in the preview carries the address back, and no
  log line on either Worker names it.

- **What is sent, and when.** `delete` writes the request file only for a target
  it would delete:
  `{ version, stage, target, operation: "delete", requestId, commandId }`, where
  `target` is the resolved user id. It refuses, and writes nothing, for
  `not-client`, and for `missing` with `state: NotStarted` or `Deleted` or
  `target: none` ("nothing to delete"). A `missing` account with a workflow
  left, such as an auth user deleted by another path, is sent, so the workflow
  is erased. It sends only when `--confirm` names the resolved user id, which
  the request file must also hold, and `--stage` names the deployment file's
  stage. Type both from the preview's lines; they guard against a mistyped id
  and a wrong deployment file. Without them it exits 1 and says how to confirm.
  A request file for another user id is refused (`target-mismatch`), and a
  `prepare` file is refused as malformed.
- **It works with writers off.** The stage admits the preview and the deletion
  with the maintenance key alone, whatever `ACCOUNT_RESOLUTION` is, so deletion
  on request does not wait for the retention switch. The deletion goes to its
  own path, `/maintenance/client-account-deletion`, as `DeleteClientAccount` on
  `ClientMaintenanceDeletionApi`
  (`packages/onboarding/src/ClientMaintenanceDeletionApi.api.ts`).
- **What it records.** The workflow records `AccountDeletionRequested`, the
  event the client's own deletion records, in any state but `Deleted`. Its
  history is then erased in the background and its auth user deleted, at least
  once, exactly as for the client's own request
  (`docs/guides/account-case-retention.md` section 3, "Erase kinds"). A client
  that never started onboarding is recorded too: its auth user is still deleted,
  and a later sign-in under that id starts no workflow. The Onboarding Worker
  logs `Client account deletion requested` with the user id and the request id,
  and no address, because the erase removes the event itself.
- **It prints** the preview's lines, then the outcome, `deletion requested at:`,
  `receipt:` and a `next:` line. The outcome is `accepted: deletion recorded`
  when this request recorded the deletion, and
  `accepted: deletion already recorded` when an earlier one had, the client's
  own included. Neither says the account is gone: the erase and the auth delete
  run after the reply, and the reply cannot know their outcome. `inspect` shows
  `Deleted` at once. Run the preview again later: `account: missing` with
  `state: Deleted` means both are done.

| Exit | Outcome                                                                                                                     | What to do                                                                                                                                                                                                                                      |
| ---- | --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | `accepted: deletion recorded` or `accepted: deletion already recorded`                                                      | Check with the preview or `inspect` that it settled, then answer the requester by your process.                                                                                                                                                 |
| 1    | `Nothing was sent: …`: the preview without `--confirm`, a mismatch, nothing to delete. An empty target is an argument error | Read the preview's lines. Confirm with the user id and stage it printed, or fix the target, the file or the flags. After an earlier exit 4, `account: missing` with `state: Deleted` means that deletion finished; there is nothing left to do. |
| 2    | `Not applied: MaintenanceDeletionRefused`                                                                                   | Should not happen through the ingress, which always carries the authority. Report the output.                                                                                                                                                   |
| 3    | `Conflict: command id <id> was sent before with another decision. …`                                                        | The request id was used for another decision on this target, which the CLI never mints. Nothing was recorded. Prepare a new request.                                                                                                            |
| 4    | `Deletion preview got no usable answer (<reason>)` or `Unconfirmed (<reason>): …`                                           | Run the same command again, unchanged. If it keeps answering this way, see the release note below.                                                                                                                                              |
| 5    | `… refused at entry: <refusal>`: unauthorized, unavailable or command id                                                    | See "Refused at entry" in section 5. `MaintenanceDisabled` never refuses a preview or a deletion.                                                                                                                                               |
| 130  | nothing                                                                                                                     | Ctrl-C while the preview waits. Nothing was written or sent. Run it again.                                                                                                                                                                      |

**A stage on an older release.** An ingress older than `delete` answers both
paths with an empty 404, which the CLI reports as
`Deletion preview got no usable answer (transport)`. An ingress older than the
preview but with the deletion path answers the preview the same way. A current
ingress in front of an older Onboarding Worker gets its client Api instead: that
Worker routes an unknown path to `ClientOnboardingApi`, so it answers the JSON
preview with an empty 415 (`transport`) and an NDJSON deletion with an
`Unknown request tag` defect, `Unconfirmed (defect)`
(`effect/src/rpc/RpcServer.ts:1054-1057`; traced, not measured). An Onboarding
Worker ahead of its auth Worker gets that defect from `DescribeAuthUser` and
answers the preview with a 500, also `transport` (inferred). Each time nothing
is recorded, and running again cannot succeed until the stage runs the current
release: deploy it, then run the same command again. A CLI and an Onboarding
Worker built on different Domain releases also disagree on the command payload:
since beta.85 a command's input sits under `input`, and since beta.88 the input
names the user as `userId` and the payload has no `target`, so a payload of
either older form dies on decode, and an older Worker refuses a newer one
(inferred from the schemas; `docs/guides/account-case-retention.md` section 11).
Build the CLI from the head the stage runs.

A resend before the erase returns the first receipt. The erase deletes the
workflow's receipts through the deletion, so a resend after it is decided again
and answers `accepted: deletion already recorded` with the same
`deletion requested at:` (traced from the patched erase,
`@alchemy.run/domain/src/DurableObjects.ts:2531-2544`, and the reply, not
measured). Either way nothing new is recorded. Once the auth user is gone too,
the preview answers "nothing to delete" and sends nothing. The request and
receipt files hold the user id; delete them once you have answered the
requester. The user id itself outlives the erase, as the names of the objects
that held the workflow, in the erasure ledger's `Deletion` row for 37 days and
in log lines.

Proven on `Domain.InMemory`
(`packages/onboarding/test/DeleteAccount.story.test.ts`), in the receiver's
tests with writers off
(`apps/backend/test/onboarding/maintenance/clientMaintenanceReceiver.test.ts`),
in the CLI's tests (`tools/client-maintenance/test/ClientMaintenance.test.ts`)
and once on local workerd through the real ingress with writers off: a preview,
a confirmed deletion and a refused id with nothing to delete
(`apps/infra/test/local/client-maintenance-cli.test.ts`). The local auth stub
holds no users, so that run shows `account: missing`; a `client` account is
shown only in the unit tests. No stage has run it.
