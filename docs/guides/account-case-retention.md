# Account case retention

A client's account write can fail permanently, such as for a missing user.
Pourover then keeps the onboarding data while someone can still resolve the
case, and erases it when that time is up. This guide covers what is kept, for
how long, what the erase removes and what it leaves, what to do after a restore,
and how to check it locally.

The retention values are engineering defaults agreed with the owner on
2026-11-05. They are not legal deadlines, and no legal review has set them.

Every writer here is dormant on every stage. A case opens only when the workflow
records `AccountResolutionRequired`, whose `decide` refuses unless the
Onboarding Worker's `ACCOUNT_RESOLUTION` is `record` (`writesResolutions` in
`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:223-225`), and
every stage's row in `stageSettings` (`apps/infra/src/StageSettings.ts`) is
`retry`. Only test stacks set it, such as
`apps/infra/test/local/case-erasure-ledger/worker.ts`, the browser stack and the
deployed maintenance drill (`apps/infra/test/client-maintenance.test.ts`).
Section 12 is the runbook for switching a stage on.

## 1 What a case is

The first permanent failure opens an account case. `AccountResolutionRequired`
moves `Finishing` to `ResolutionRequired` and stores
`case: { openedAt, openedSeq }`, the event's time and seq, unless the state
already holds one (`ClientOnboarding.aggregate.ts:547`). A retry and a later
failure keep the first anchor, so the clock never restarts. A case stays open
while the workflow is `Finishing`, whether its account write is pending after a
retry, needs resolution or was abandoned. A retry that completes carries the
anchor onto `Completed`, where it marks diagnostic data that still expires.

## 2 The timeline

`AccountCaseRetention`
(`packages/onboarding/src/Client/AccountCaseRetention.policy.ts`) reacts to
`AccountResolutionRequired`. It reads the current state and, only for the event
that opened the case, whose seq is the case's `openedSeq`, schedules three
commands, each at an absolute time from `openedAt`
(`AccountCaseRetention.policy.ts:35`). A later failure on the same case arms
nothing. Since beta.86 a schedule's id is only its name: another trigger arming
a name fires it again even after it ran, so a later failure's arming would
repeat the review alert
(`packages/onboarding/test/AccountCaseRetention.story.test.ts`, "reviews a case
once when a retry fails again after its review", measured failing without the
filter). A redelivery of the opening event repeats the same arming, which the
host leaves as it is, pending or already fired
(`packages/onboarding/test/AccountCaseRetention.test.ts`):

| When, from `openedAt` | Command                                     | Name                      | Records, if the case is still the named one                  |
| --------------------- | ------------------------------------------- | ------------------------- | ------------------------------------------------------------ |
| + 7 days              | `ReviewAccountCase { stage: review }`       | `case-review:<openedSeq>` | `AccountCaseReviewDue`, only while unresolved                |
| + 28 days             | `ReviewAccountCase { stage: final-notice }` | `case-final:<openedSeq>`  | `AccountCaseReviewDue`, only while unresolved                |
| + 30 days             | `ExpireAccountCase`                         | `case-expire:<openedSeq>` | `AccountCaseExpired { outcome: "unresolved" \| "resolved" }` |

The timings are model constants (`accountCaseTimings` in
`packages/onboarding/src/Client/AccountCase.ts:42-46`), and the ids are
`caseTimerIds` (`:28-33`). A timer records only for the case whose `openedSeq`
it names (`namedCase` in `ClientOnboarding.aggregate.ts:189-202`). A timer left
over from an earlier case finds no match and records nothing.

`AccountCaseExpired` moves an open case to
`Expired { expiredAt, caseOpenedAt, erasedThrough, reminders }`, which holds no
profile, and drops the anchor from a resolved `Completed`, which keeps its
profile as account data (`ClientOnboarding.aggregate.ts:648-670`).
`erasedThrough` is the expiry event's own seq. A client sees `Expired` as
`not-started` with no step to take, and the www-app shows a notice that the
details are being removed.

## 3 The erase

`CaseErasure` (`packages/onboarding/src/Client/CaseErasure.policy.ts`) reacts to
`AccountCaseExpired`. It reads the current state and erases only an `Expired`
whose `erasedThrough` is the event's seq, or a `Completed` with no case
(`:32-35`). Anything else, such as a workflow that already restarted, is
acknowledged and erases nothing. It also erases `AccountDeletionRequested` and
`WorkflowExpired` ("Erase kinds" below). The readers release subscribed to both
and died on them, so a row a writer release staged waits for a writer release
after a rollback (`AGENTS.md`, "Account deletion and workflow expiry ship their
readers first"). A delivery of any of the three events that has run for 50
seconds (`DeliveryDeadline`) logs `Case erasure delivery timed out` at ERROR
with the user id and dies for redelivery.

`CaseStoreLive` (`apps/backend/src/onboarding/CaseStore.ts`) does the erase
through the Domain patch's `DomainErasure`
(`docs/guides/domain-jurisdiction-patch.md` section 5):

1. It records the erase in the client's erasure ledger (section 5) and erases
   nothing until that row is stored (`CaseStore.ts:132-149`). A ledger that
   fails or does not answer within 4 seconds is `CaseStoreUnavailable`, logged
   as `Case erasure ledger unavailable` with the user id and seq. That is the
   only place `CaseStoreUnavailable` is produced (`CaseStore.ts:141`). The
   policy dies, and Domain redelivers it.
2. `eraseHistory` deletes the aggregate's events, receipts and undelivered
   outbox rows at or below the expiry's seq, in one storage transaction, and
   keeps its state and version. In `Expired` it cancels every scheduled job. For
   a resolved case it cancels only the case's three timer ids.
3. `purgeInbox` then deletes that client's undelivered rows at or below the seq
   from every other policy's inbox. The list is
   `Onboarding.definitions.policies` without `CaseErasure` (`CaseStore.ts:59`),
   so a new policy is purged without an edit here.
4. `eraseView` then deletes that client's input rows at or below the seq from
   every view of `Onboarding.views`, today the `ClientProgress` View, and keeps
   the View's snapshot as a tombstone, whose checkpoint drops a late redelivery
   of an erased seq (`CaseStore.ts:61`, `:102-121`). The snapshot holds what the
   aggregate keeps. A View that has not applied the seq answers `Behind`; the
   erase logs `View erase behind` at ERROR with the user id, the seq, the view
   and its checkpoint, and dies, so Domain redelivers it. The View's row for
   that seq is staged before `CaseErasure`'s in the same queue, so a View behind
   it is transient.

`Behind`, a stored version below the seq, logs `Account case erase skipped` with
the user id, opening seq and mode, and acknowledges. Any other failure dies, and
Domain redelivers it. A repeat converges. It deletes the receipts of no-op
commands stored since the first erase, so a resend under such an id is decided
again and records nothing (`apps/backend/test/scenarios/retention/scenarios.ts`,
"repeats a resolved erase after a crash", fast on the in-process host and full
on local workerd).

For an unresolved case the policy then raises the `expired` alert and sends
`ConfirmCaseErased { through }`. Its `CaseErased` returns the workflow to
`NotStarted`, keeping the reminder preference
(`ClientOnboarding.aggregate.ts:672-686`), so the client can start again. That
restart is the owner's choice of 2026-11-05: only after the erase is confirmed.
The version survives the erase, so `CaseErased` is numbered after the expiry and
after any event recorded while `Expired`, such as a stop
(`packages/onboarding/test/CaseErasure.story.test.ts:209-231`).

### Erase kinds

One erase path serves every trigger. Each kind is an event that leaves a state
without a profile, a ledger row of that kind, and its own `CaseStore` operation,
because an External System's args are struct fields, never a union
(`repos/alchemy/packages/domain/src/ExternalSystem.ts:212-216`).

| Kind       | Event                      | State after it                           | `CaseStore` operation | Jobs cancelled                                    | Then                                                   |
| ---------- | -------------------------- | ---------------------------------------- | --------------------- | ------------------------------------------------- | ------------------------------------------------------ |
| `Case`     | `AccountCaseExpired`       | `Expired`, or `Completed` resolved       | `erase`               | All in `Expired`, else the case's three timer ids | `expired` alert and `ConfirmCaseErased`, if unresolved |
| `Deletion` | `AccountDeletionRequested` | `Deleted { requestedAt, erasedThrough }` | `eraseDeletion`       | All, in `Deleted`                                 | `AccountStatus.deleteAuthUser` for the aggregate's id  |
| `Churn`    | `WorkflowExpired`          | `NotStarted`                             | `eraseChurn`          | None                                              | Nothing; the auth account stays                        |

A client's own `DeleteAccount` records the request only from a session that
signed in at most 10 minutes earlier, by the auth Worker's session `createdAt`
against the Durable Object's clock. Any other session, an impersonated one
included, gets `ReauthenticationRequired` and nothing is recorded, so no erase
starts (`packages/onboarding/src/Client/recentSignIn.ts`). The owner's
`DeleteClientAccount` is not limited this way.

A deletion runs in the same order as a case: the `Deletion` ledger row, then
`eraseHistory` through the request's seq, then `purgeInbox` for every other
policy, then `eraseView` with `unlistInState: "Deleted"`, which also unlists the
View's key and closes its open sockets
(`apps/backend/src/onboarding/CaseStore.ts:63-124`, `:132-142`). Only after the
erase succeeds does the policy call the auth Worker's `DeleteAuthUser` with the
account write key, so Postgres goes last. `CaseErasure` acts only on a `Deleted`
whose `erasedThrough` is the event's seq
(`packages/onboarding/src/Client/CaseErasure.policy.ts:38-39`). `Behind` logs
`Account deletion erase skipped` with the user id and seq, acknowledges and
deletes no auth user. A store failure, `AccountUpdateFailed` and
`AccountWriteConfigurationFailed` die for redelivery, and so does a delivery
that reaches the 50-second deadline above. `AccountUpdateFailed` covers a reply
lost between the Workers, so a redelivery erases again, which converges, and
asks auth again, where a repeat answers `AccountDeleted`. Before it deletes the
user, `DeleteAuthUser` deletes the address's pending magic links, so an older
link cannot sign the address up again as a new account (authentication guide
section 2). `AccountNotDeletable`, an account that is not a client's, logs
`Account not deletable` at ERROR and acknowledges, because its onboarding data
is already erased (`packages/onboarding/test/CaseErasure.test.ts`, "CaseErasure
on a deleted account").

A churn expiry runs in the same order: the `Churn` ledger row,
`{ userId, through, generation }`, then `eraseHistory` through the expiry's seq,
then `purgeInbox` for every other policy, then `eraseView`. It cancels no job.
Every job of the expired generation, and of earlier ones, was due before
`expire:<generation>`, because their offsets are shorter. A client who starts
again before the erase runs has jobs of a later generation, and a later seq,
which the erase must keep. `CaseErasure` reads no state first. Outside a
restore, every event through the expiry's seq is the expired workflow's or older
history, and the state after it holds no profile. After a point-in-time restore
to before the expiry, an undelivered `WorkflowExpired` row can erase through
seqs the restored workflow reuses. Through that seq it deletes history, receipts
and undelivered outbox rows, and purges other policies' inbox rows: the restored
profile's history, which must go, and reused-seq events. A policy that already
saw a seq drops its new event as seen, but one that never saw it, such as
`Reminders` for a seq that once held a `ReminderDue`, accepts it, and the purge
can drop that delivery if it is still pending. It keeps the state and version,
cancels no job, confirms nothing and calls no other Worker, so no live profile
is lost and nothing erased comes back. A state or `lastEventThrough` guard would
keep the restored profile's history instead. Placed before the erase, where the
other kinds check the state, it would also skip the `Churn` row, so `reapply`
would have no row to repeat. `reapply` covers `Churn` rows (section 6), but it
repeats only what the ledger holds, so it does not make a guard safe, and no
test shows harm from the unguarded erase. So there is none. `Behind` logs
`Workflow expiry erase skipped` with the user id, seq and generation, and
acknowledges. A store failure dies for redelivery
(`packages/onboarding/test/CaseErasure.test.ts`, "CaseErasure on an expired
workflow"). `Reminders` schedules the expiry when the workflow churns: on a
`Churned` delivery it reads the current state and, for a `Churned` workflow,
schedules `expire:<generation>` at its `churnedAt` plus
`ReminderOffsets.expireAfterChurn`. The period is 59 days after the churn, about
90 days after the client's last recorded step, the owner's decision D1 of
2026-11-10. An activity arms no expiry. `Reminders` uses the running Worker's
period when it handles the `Churned` delivery, so a workflow already churned
before a release with the period set gets none, and a later change of the period
does not re-time jobs already armed. A churn needs about 31 idle days after the
last step, and churning reached `main` on 2026-10-28 (`f2cdfcf6e7`), whatever
the period, so a stage that ran onboarding for 31 days or more before this
release can hold such a workflow. None does today, because nothing is deployed
(`tmp/ARCHITECTURE_PLAN.md` row 12; from the plan, not from measured deploy
history). So this release must run on a stage before any workflow there churns,
in practice before 31 days of onboarding on it; otherwise
`pnpm client-maintenance reapply` must run there first for each churned client,
which arms its missing expiry (plan row 12). A stage rolled back below the
period keeps the jobs it stored. The period is a code constant in
`ReminderOffsets.defaults`, so changing it is a code change that reaches each
stage with that stage's deploy. `ReminderOffsets.layerOf` refuses a period that
is not positive and finite with a `ConfigError`, so a wrong value fails the
Onboarding Worker's init rather than erasing active workflows
(`packages/onboarding/test/ReminderOffsets.test.ts`). Alchemy runs that init at
plan too, so the deploy fails first (inferred,
`alchemy/src/Platform.ts:614-630`). `apps/infra/test/local/churn-expiry.test.ts`
measures on local workerd that no stored value of the aggregate holds the
profile after the erase, that no job is left, and that the client starts again
at the next seq.

The deletion erase cancels every job stored when it runs. A policy delivery that
read the state before the request committed can still schedule a job after it,
such as `AccountWrite`'s `recheck:<seq>` or a `Reminders` timer; that job
records nothing in `Deleted` when it fires. A reminder `ReminderDelivery` was
already sending when the request committed can still go out while the auth user
exists, as for a stop. Both are traced from the source, not tested. A rollback
below the deletion writer keeps a pending deletion until the roll forward
(section 11).

## 4 What remains

The erase covers the onboarding Durable Objects only.

- **After a case, the auth account stays,** with its `user.status`. Nothing in a
  case's erase reaches the auth Worker or Postgres. After a deletion,
  `DeleteAuthUser` removes the user, its sessions and its accounts in one
  statement (AGENTS.md, "Authentication, database, and access control"). The
  aggregate keeps `Deleted`, which holds the request time and seq and no
  profile. The deletion's erase also deletes the aggregate's backfill id,
  `bf:id`, and its row in `Onboarding.DomainDirectory`, and sets the
  `registered` flag and the `bf:unlisted` mark, which name no one, so neither a
  later accepted command nor a listing the erase overlapped lists the id again
  (`apps/backend/src/onboarding/CaseStore.ts:73-78`,
  `docs/guides/domain-jurisdiction-patch.md` section 5). The directory row can
  still outlive it in the cases `docs/guides/personal-data.md` row O11 lists.
  The View's erase does the same for the View's key. The user id stays as the
  objects' names, the `ClientProgress` View's included, in the six policies'
  `seen:` markers, in the View's snapshot checkpoint key
  `ClientOnboarding/<userId>`, in the `Deletion` ledger row for 37 days and in
  log lines such as `Account deletion erase skipped` and `Account not deletable`
  (`docs/guides/personal-data.md` rows O8, O9, O12 and L1). Whether a
  pseudonymous id may outlive an Art. 17 erase is the owner's open decision D6
  there.
- **A resolved case keeps its profile** on `Completed`, as account data.
- **The Durable Objects keep no profile** (inferred from the source and the
  patch's contract). The aggregate keeps `NotStarted`, its version, the
  `CaseErased` event and that command's receipt. Each policy keeps its `seen`
  markers, which name a source and seq, so a late redelivery of an erased event
  is still dropped. The `ClientProgress` View keeps its snapshot, the same state
  the aggregate keeps, and a checkpoint, and none of its input rows through the
  erased seq. The objects stay named by the user id. A case's erase keeps the
  backfill registration, the aggregate's `bf:id` and the directory row, which
  hold the user id and no profile, because the workflow lives on
  (`docs/guides/personal-data.md` row O11).
- **The erasure ledger keeps one row per erase** for 37 days (section 5): the
  user id, the seq, and the case's opening seq, time and mode or the deletion's
  request time. It holds no profile.
- **Outside the erase:** Cloudflare's point-in-time recovery copies of Durable
  Object storage, Workers logs (alerts and reminder lines carry the user id),
  mail already sent, and the owner's maintenance request and receipt files.
  Cloudflare restores to a point within the last 30 days (section 5). A restore
  brings erased data back until the owner runs `reapply` (section 6).
- **Test stacks only:** the `ReminderRecords` KV namespace holds each recorded
  reminder, recipient included, with no expiry
  (`apps/backend/src/onboarding/ReminderRecorder.ts:37`).

## 5 The erasure ledger

A point-in-time restore of the aggregate can bring back history an erase
removed. The ledger remembers each erase for longer than a restore can reach, so
the owner can erase it again.

- **One object per client, in the EU.** `CaseErasureLedger` is a hand-written
  Durable Object on the Onboarding Worker
  (`apps/backend/src/onboarding/ledger/binding.ts`, `durable.ts`), addressed as
  `jurisdiction("eu").getByName(userId)` (`ledger/CaseErasureLedger.ts:59-68`).
  It is one of the Onboarding Worker's two Durable Object classes, beside
  Domain's `Onboarding.Domain`, and the only one Domain does not declare, so it
  keeps its own name (`apps/infra/test/local/backoffice-gateway.test.ts:547`).
- **A row before every erase.** `CaseStoreLive` records a case row,
  `{ userId, through, openedSeq, openedAt, mode }`, and the ledger adds its own
  `recordedAt` (`CaseErasureRequest` in
  `packages/onboarding/src/Client/CaseStore.external.ts:26-35`,
  `ledger/CaseErasureLedgerRpcs.ts:8-10`) before `eraseHistory` runs (section
  3). It records a `Deletion` row, `{ userId, through, requestedAt }`, the same
  way before a deletion's erase, and a `Churn` row,
  `{ userId, through, generation }`, before a workflow expiry's. A row holds no
  profile. It is keyed by the seq alone, so a repeat keeps one row and moves
  `recordedAt` forward (`ledger/ledgerEntries.ts:38`, `:72-96`).
- **37 days, then deleted.** A row lives 37 days past its latest record, and the
  object's alarm deletes it (`ledgerEntries.ts:104-147`). The 37 days are
  Cloudflare's 30-day point-in-time recovery plus a 7-day margin
  (`ledger/durable.ts:12-21`). The 30 days come from Cloudflare's
  [SQLite storage API page](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/),
  where `getBookmarkForTime` takes a time "within the last 30 days", read
  through a search excerpt, not the full page, on 2026-11-06. The installed
  `@cloudflare/workers-types@5.20261108.1` declares `getBookmarkForTime` and
  `onNextSessionRestoreBookmark` (`index.d.ts:790-791`) and states no window.
  The 7-day margin is Pourover's choice. A failed expiry pass retries in an
  hour.
- **Read only by `reapply`.** It reads the rows and records each one again, of
  every kind, before it erases (section 6). Nothing else reads them.

## 6 After a restore

Restoring a client's aggregate rewinds its version. Its policies keep the
`seen:<source>:<seq>` markers they had, and the ledger keeps its rows, as long
as the owner restores only the aggregate. So the restored workflow's next events
reuse seqs that every policy drops as already seen
(`@alchemy.run/domain/src/DurableObjects.ts:3369-3371`), and the
`ClientProgress` View drops them below its checkpoint. That holds on every
stage, for `AccountWrite` and `Reminders` too, so a Submit after a restore makes
no account write. On a stage that has erased a case, an erased case can also
come back.

The invariant is that one aggregate's seqs stay monotonic across a restore. The
patch adds four host calls for it (`docs/guides/domain-jurisdiction-patch.md`
section 5): `seenThrough(ref)` reads the highest seq any policy accepted or any
View keyed by the aggregate applied, `advanceVersion(ref, to)` raises the
version without lowering it, `seedView(view, ref)` resets the View's key to the
aggregate's current state and version, and `lastEventThrough(ref, through)`
tells whether the history at a row's seq is still that case's expiry.

The procedure, for each restored client:

1. On every stage, before any restore of a client's onboarding aggregate, have
   the stage's maintenance ingress deployed and a key that has not expired. It
   is a separate opt-in from `ACCOUNT_RESOLUTION=record`
   (`docs/guides/client-maintenance.md` section 1). The dropped events above
   follow any restore, cases or none. Rolling `record` back does not end the
   erased-data reason, because a case it opened still expires and is erased
   (`client-maintenance.md` section 7, "Before any restore").
2. Restore only the client's `Onboarding.ClientOnboardingAggregate` object.
   Never restore its `CaseErasureLedger`, a policy object or its
   `Onboarding.ClientProgressView`, which `reapply` seeds from the aggregate. A
   ledger restored to before an erase has lost that erase's row, so `reapply`
   lists no row for that erase and its erased data stays, with no way to recover
   it from the ledger (`client-maintenance.md` section 7, "Restore only the
   aggregate").
3. As soon as the restore completes, run `pnpm client-maintenance reapply` for
   that client (`client-maintenance.md` section 7). Nothing pauses the restored
   workflow before it, so a restored alarm or a client step can run first (the
   limits below).
4. Act on each row as the answer table in `client-maintenance.md` section 7
   says. `ReExpired` means inspect again until `CaseErasure` confirms a case.
   `ReDeleted` means inspect again until the workflow is `Deleted`.
   `BehindUnhandled` means nothing was erased and no tool settles it today.

`reapply` advances the version past every seq the policies, the View and the
ledger saw, then seeds the View from the aggregate, so the View's checkpoint
equals the new version and the next event reaches it. Without the seed the View
drops the next event and a re-expiry stalls the client's queue (measured on
local workerd with the seed removed, the churn-restore case of
`apps/infra/test/local/account-deletion.test.ts`). For a client with a
`Deletion` row, or a `Deleted` workflow whose history is still stored without
one, it erases every row again on a `Deleted` workflow, or deletes a restored
one again with `DeleteRestoredAccount`, and calls `DeleteAuthUser` for the
client. For any other client it completes a stranded `Expired`, erases held case
and `Churn` rows again, and re-expires a diverged one, a case with
`ExpireAccountCase` or `ExpireRestoredCase` and a churned workflow with
`ExpireRestoredWorkflow`, so `CaseErasure` erases it at a new seq. A workflow
whose generation started after the newest diverged `Churn` row is not the
restored one, so it is not expired; `reapply` erases the rows' history again
instead. It records every row again, which restarts its 37 days. It needs the
maintenance key but not `ACCOUNT_RESOLUTION=record`. Running it twice is safe.

Its limits, traced from the source and review, not measured unless named:

- A restored alarm or a client step that runs before `reapply` commits at a
  reused seq, and every policy drops it. `reapply` then handles the state it
  finds. "(b) erases a workflow whose restored expiry timer expired it again"
  (`apps/backend/test/onboarding/case-erasure-ledger.test.ts`, on the in-process
  host) shows this for the expiry timer. The restored timer fires 30 s after the
  restore there, the first retry of Alchemy's alarm scheduler, because the
  snapshot caught its job mid-claim (measured on the virtual clock).
- A watch open across the restore keeps showing the View's state from before it
  until `reapply` seeds the View. After the seed the client's next steps reach
  the watch (`apps/infra/test/local/case-erasure-ledger.test.ts`, "(a) a client
  restored to before its profile, who starts over and submits after reapply",
  measured on local workerd); that the seed itself pushes is inferred from
  source.
- A restore to a point after a case opened but before `AccountCaseRetention`
  armed its timers leaves the case with no timers. The policy object is not
  restored and keeps the opening event's `seen:` marker, so the event is never
  delivered again, and `reapply` arms no case timer. The case never reviews or
  expires and keeps its profile past 30 days. The gap is normally milliseconds,
  longer only while that delivery is failing. Having `reapply` arm an open
  case's timers that are not yet due is a follow-up.
- `reapply` for an id that never had a workflow seeds the View's key for that
  id, so the View's object stores the id. Only the owner can send `reapply`.
- The View is never restored, so after a restore it keeps the input rows of seqs
  the aggregate lost, a `ProfileSaved` among them. `seedView` resets its
  snapshot but not its input log, so those rows go only with the next erase
  whose seq passes them (inferred from source, not tested).
- Two restores into one case can keep a resolved case's history, reset a
  workflow the client started in the same few requests, or leave a stranded
  `Expired` unconfirmed (`client-maintenance.md` section 7, "Known limits").
- An expiry `reapply` completes itself confirms, then alerts, so a failure
  between the two leaves the `expired` alert unraised. `CaseErasure` alerts
  first, so its alert is at least once.
- In a short race with `CaseErasure`, the CLI's `confirmed:` line can say "no
  ledger entry" when one exists. The data outcome is correct.
- The procedure has run only on local workerd and on the in-process host,
  against a restore the fixture emulates by rewriting the object's storage
  (`apps/infra/test/local/case-erasure-ledger.test.ts` and
  `apps/backend/test/onboarding/case-erasure-ledger.test.ts`). Whether a
  Cloudflare restore keeps the object's alarm is unmeasured. The deployed
  retention drill (`apps/infra/test/account-case-retention.test.ts`) read
  `jurisdiction: "eu"` inside the ledger on Cloudflare on 2026-11-06, at commit
  `7d112d939f`.

## 7 Late work

At-least-once delivery means work can arrive after the expiry. None of it brings
the data back or restarts the write.

- `AccountWrite` writes nothing at or past `expiresAt`
  (`packages/onboarding/src/Client/AccountWrite.policy.ts:50-55`).
- A write already running at expiry may still mark the account onboarded. The
  owner accepted that on 2026-11-05. Its `CompleteOnboarding` records nothing in
  `Expired`, and the case is still erased.
- `ReminderDelivery` re-reads the state, so a reminder a drain listed before the
  erase sends no mail.
- Maintenance refuses a retry or abandon at or past `expiresAt`, from the 30-day
  constant, before the expiry has fired; `MaintenanceNotApplicable` on
  `Expired`, and `MaintenanceTargetMissing` once it is `NotStarted`
  (`docs/guides/client-maintenance.md`, "Not applied").
- A late outbox delivery to `Reminders` can arm jobs that later decide nothing.
- A late first-attempt completion can complete a restarted workflow's own first
  attempt. The account really was onboarded, so the state is true.

The retention scenarios (`apps/backend/test/scenarios/retention/scenarios.ts`)
measure, fast on the in-process host, Domain's Cloudflare platform over a fake
state on a virtual clock, and full on local workerd
([local gate, section 7](local-gate.md#7-the-shared-scenarios-full-mode)), the
write that lands after expiry, the reminder a drain already listed, the
maintenance refusals, a redelivered erase after the client started again, an
erase delivered to an object that never wrote, crashes between the erase and the
purges and after the confirmation committed, and a resolved erase repeated after
a crash, which deletes the receipts later no-op commands stored. The
`AccountWrite` skip is a story in
`packages/onboarding/test/AccountCaseRetention.story.test.ts`. The last two
bullets come from the source and the fault work, not a named test.

## 8 Alerts

Alerts are Workers log lines, the owner's choice of 2026-11-05. No sink or pager
receives them. `AccountCaseAlertLive`
(`apps/backend/src/onboarding/AccountCaseAlert.ts`) logs one fixed message at
WARN, annotated with `userId`, `stage` and `expiresAt`, and nothing of the
profile:

| Stage          | Message                     | Raised by                                   |
| -------------- | --------------------------- | ------------------------------------------- |
| `review`       | `Account case review due`   | `AccountCaseAlerts`, while the case is open |
| `final-notice` | `Account case final notice` | `AccountCaseAlerts`, while the case is open |
| `expired`      | `Account case expired`      | `CaseErasure`, after the erase              |

`CaseErasure` owns the expiry alert because the erase purges
`AccountCaseAlerts`' undelivered rows through the expiry. It raises the alert
after the erase and before the confirmation, so a failure between them raises it
again. The expiry alert is at least once, not exactly once.

## 9 Short timings in test stacks

`SendingOnboardingWorker` uses the constants (`CaseTimings.layer`,
`apps/backend/src/onboarding/CaseTimings.ts`). `RecordingOnboardingWorker`, the
test stacks' entry, reads the optional `ACCOUNT_CASE_TIMINGS`: JSON in whole
seconds, `{ "review", "finalNotice", "expiry" }`, each shorter than the next
(`recording/CaseTimings.ts:18-23`), or the constants when it is unbound
(`CaseTimingsFromConfig` in
`apps/backend/src/onboarding/recording/CaseTimings.ts`). Bind it only through
`caseTimingsBinding` in that module. `composeTestStack` binds 20, 40 and 60
seconds (`apps/infra/test/composeTestStack.ts:27`). The browser stack's own
Onboarding Worker uses 10, 20 and 30 seconds (`docs/guides/browser-tests.md`).

Short timings reach the timers, the alerts, the `AccountWrite` skip and the
inspect clock. They do not reach the maintenance guard in `decide`, which reads
the 30-day constant. Test the refusal after expiry through `Expired`.

## 10 Check it locally

```sh
pnpm --filter @pourover/onboarding exec vitest run \
  test/AccountCaseRetention.story.test.ts test/CaseErasure.story.test.ts \
  test/CaseErasure.test.ts test/AccountCaseAlerts.test.ts test/mixed-version.test.ts
pnpm --filter @pourover/infra exec vitest run test/local/domain-erasure.test.ts --maxWorkers=1
pnpm test:scenarios
pnpm --filter @pourover/backend exec vitest run test/onboarding/case-erasure-ledger.test.ts
pnpm --filter @pourover/infra exec vitest run test/local/case-erasure-ledger.test.ts --maxWorkers=1
pnpm --filter @pourover/infra exec vitest run test/local/account-deletion.test.ts --maxWorkers=1
```

The first runs the model on `Domain.InMemory` with the story clock. The two
backend ones run on the in-process host, Domain's Cloudflare platform and
Alchemy's Durable Object bridge over a fake state on a virtual clock. The other
three run on local workerd. `pnpm test:scenarios` runs the 12 retention
scenarios of `apps/backend/test/scenarios/retention/scenarios.ts` fast: it
expires a case, erases it, keeps a stopped reminder preference and starts again
at the next seq; it also covers a stuck review alert, an expiry alert that fails
once and the faults of section 7, in about 4 s. `pnpm test:scenarios:full` runs
the same scenarios on local workerd, by hand or on a tag push
([local gate, section 7](local-gate.md#7-the-shared-scenarios-full-mode)).
`apps/backend/test/onboarding/case-erasure-ledger.test.ts` restores a client to
snapshots around its case, runs `reapply` and checks each answer, and the
ledger's alarm to the millisecond its 60-second window ends, in about 3 s.
`apps/infra/test/local/case-erasure-ledger.test.ts` keeps four cases on workerd:
a live `events` read refused over a real socket, a restore to before the case
with two reapplies through the real receiver, a watch opened across a restore,
and the ledger's alarm with a 12-second window. It took 36 s alone on
2026-11-30, against 414 s for its 18 cases on 2026-11-06.
`account-deletion.test.ts` deletes a client through the real gateway, restores
it to before the deletion, expires a churned workflow and restores it to before
its expiry, and strands a deletion without a row; it runs `reapply` through the
real maintenance ingress and reads every Durable Object's stored rows for the
profile. It takes about 50 s alone. Run one local file at a time. Each starts
its own workerd processes. Local workerd enforces neither jurisdictions nor the
128-key delete limit, and no test here runs on Cloudflare.

## 11 Release and rollback

Deploy the release whole first: the Workers, the www-app and
`tools/client-maintenance`, built from one head. The www-app and the CLI decode
`Expired`, and an open tab decodes the raw state on its `ClientProgress` watch,
so they must ship before anything stores it (`AGENTS.md`, "Contract evolution").
Binding `ACCOUNT_RESOLUTION=record` stays a later, explicit change (section 12).
The rollback floor is the release head: Domain decodes the stored state with the
running schema on every command and does not replay history, so an older Worker
fails on a stored `Expired` or a retention event
(`@alchemy.run/domain/src/Kernel.ts:1636`, `:433-438`).

The beta.85 upgrade raises the floor again and changes how the release ships.
Two facts decide it:

- **Clients and Workers deploy together.** beta.85 nests a command's input under
  `input` in its RPC payload, `{ target, commandId?, input }`
  (`@alchemy.run/domain/src/Command.ts:47-51`, `:249-254` at beta.87), and a
  `watch` frame is `{ state, cursor }`
  (`@alchemy.run/domain/src/ReadRpcs.ts:27-28` at beta.87). A payload without
  `input` dies on decode, `Missing key at ["input"]` (measured with a probe on
  2026-11-11), and a client built before beta.85 decodes a frame as a bare state
  and fails (inferred from the schemas). So the Workers, the www-app and
  `tools/client-maintenance` deploy from one head, an open tab from before the
  deploy fails until it reloads, and an older built CLI must be rebuilt. No
  release can be split across the two formats, because Domain offers no reader
  for both (inferred from source).
- **The first beta.85 deploy renames the Domain classes.** A Worker without an
  `alchemy:domain:v<N>` tag was deployed before Domain versions. Its first
  beta.85 deploy renames each class it hosted after its model, such as
  `ClientOnboardingAggregate` to `Onboarding.ClientOnboardingAggregate`, as
  Durable Object class renames, so the data moves with it
  (`packages/cloudflare/src/Domain/Version.ts:104-145` at beta.85; inferred from
  source, not measured on Cloudflare). beta.85 refused to deploy over a Worker a
  newer Domain version deployed (`refuseDowngrade`), but beta.84 has no such
  check, so a beta.84 deploy after a beta.85 one would declare the old names and
  drop the renamed classes with their data (inferred from source, not measured).
  The beta.85 release head was therefore the floor for every stage it reaches.

The beta.86 upgrade raises it again, to the beta.86 head, for three reasons
(`AGENTS.md`, "The beta.86 upgrade removes the aggregate read"):

- **The aggregate read is gone.** beta.86 serves no aggregate read on an Api
  (alchemy-run/alchemy#3078), so the page reads the `ClientProgress` View. A tab
  built before it cannot read the new Worker, and a newer one finds no View on
  an older Worker, so they deploy from one head again. The CLI sends no
  aggregate read, so beta.86 changes nothing it sends (inferred from source).
- **Scheduled jobs are named.** A beta.86 job keeps its token under
  `scheduled:<name>` and commits under its arming's command id. A beta.85 host
  reads the token under the command id, so it would skip every job armed on
  beta.86 (inferred from source).
- **The View's classes.** Rolling below deletes `Onboarding.ClientProgressView`
  and its run class with their data, harmless for a derived View, but leaves the
  View keys' directory rows, and rolling forward again runs a real backfill over
  them.

beta.86 itself renames no class: `@alchemy.run/domain`'s Cloudflare host
declares each class `renamedFrom` its bare name on every deploy
(`repos/alchemy/packages/domain/src/Cloudflare/index.ts:175-180`), and
`refuseDowngrade` is gone.

The beta.88 upgrade raises it again, to the beta.88 head (`AGENTS.md`, "The
beta.88 upgrade moves the instance id into the command's input"):

- **The command wire moves.** A command names its instance in its input, as
  `userId`, with no `target`, the client adds `consistency`, a reply adds
  `commits`, and a View frame adds `position`. Workers, the www-app and
  `tools/client-maintenance` deploy from one head again, and an open tab must
  reload (inferred from the schemas).
- **Older scheduled jobs do not decode.** A job stored before beta.88 carries a
  command without `userId`, so the running codec refuses it and the job is
  redelivered forever (`packages/onboarding/test/mixed-version.test.ts`). No
  stage holds one, because nothing is deployed, so no reader was built.
- **One class per model.** A deploy over the per-block classes moves their
  objects into `Onboarding.Domain` through the `AlchemyDomainMigrationEu`
  Workflow, then deletes them
  (`repos/alchemy/packages/domain/src/Cloudflare/Version.ts:3-12`; traced, not
  deployed). A rollback below would declare classes whose data that deploy
  deleted, and would refuse every job beta.88 stored.

It also keeps every receipt and delivery mark, which beta.88 would otherwise
prune after 30 and 7 days (`apps/backend/src/onboarding/onboardingPlatform.ts`).

Account deletion does not move that floor. A rollback to the readers release, or
to the auth release after it, keeps a pending `AccountDeletionRequested`
delivery. Its target was fixed at commit
(`repos/alchemy/packages/domain/src/Kernel.ts:984-1003`), and the readers'
`CaseErasure` dies on it rather than acknowledge it (section 3), so the row
stays in the client's inbox, retried on the callback backoff and then hourly. A
failed retry normally logs `Durable Object alarm callback failed` with its cause
on the `Onboarding.CaseErasurePolicy` object
(`repos/alchemy/packages/alchemy/src/Workers/Workerd/AlarmCallback.ts:568`).
That line names no client, and an attempt that workerd ends first, by a reset, a
limit or a deploy, logs nothing. Rolling forward completes it with no owner
action, whether or not `eraseHistory` committed before the rollback: the policy
finds `Deleted` erased through the event's seq, erases again, which converges,
and `DeleteAuthUser` answers success for a user already gone
(`apps/backend/src/auth/Session.ts:367-369`). That hand-on is traced from
source; `apps/backend/test/onboarding/readers-hold.test.ts` measures the hold
and the hand-on to a stand-in writer on the in-process host, which deploys the
writer over the readers' storage with a restart at rest. No workerd case runs
that swap.

A restore can still leave a deletion half done. After one, run `reapply` for the
client (`client-maintenance.md` section 7). On a `Deleted` workflow it erases
every row again, records a `Deletion` row for a deletion that has none while its
history is still stored, and calls `DeleteAuthUser`, which answers success for a
user already gone (`apps/backend/src/auth/Session.ts:367-369`).
`apps/infra/test/local/account-deletion.test.ts` measures a deletion without a
row on local workerd. It cannot repair a deletion whose history is gone and
whose row has expired, 37 days after its latest record. Some failure lines name
their client, but nothing lists every client a restore left, so the owner names
them.

## 12 Switch a stage on

Each stage's switches are one row of `stageSettings` in
`apps/infra/src/StageSettings.ts`, which `alchemy.run.ts` passes to
`composeAuth`. `accountResolution: "record"` binds `ACCOUNT_RESOLUTION=record`
as plain text on the Onboarding Worker, and `retry` binds nothing.
`clientMaintenance: Option.some({ credentialId, expiresAt })` deploys the
maintenance ingress and its key (`docs/guides/client-maintenance.md` section 1).
Every row is `retry` with `Option.none()`. The table is typed and keyed by the
stage, so a missing stage or a misspelt value fails the typecheck, and nothing
reads a switch from the deploying shell.
`apps/infra/test/node/composeAuth.test.ts` compiles the stack in memory, with no
cloud call. It checks that `record` binds the value on the Onboarding Worker
only, that `retry` binds nothing, and that each stage's stack binds what its row
says.

Run the steps for `prod` first, then repeat steps 2 to 7 for `dev`. `dev`
branches the database that `prod` declares (`apps/infra/src/Database.ts`), so it
cannot deploy before `prod` exists. Steps marked **Owner** are the owner's
alone: every census, every deploy and every change to a row.

1. **Merge the table with every stage off.** Every row is `retry` with
   `Option.none()`.
   - Done when: it is merged, and
     `pnpm --filter @pourover/infra exec vitest run test/node/composeAuth.test.ts`
     passes.
   - Rollback: revert it. With every row off, both stages compile to the same
     bindings as the release before the table (measured by compiling both heads
     in memory, 2026-11-08).
2. **Owner. Take a census of the stage.** This is the cutover gate in
   `docs/guides/domain-jurisdiction-patch.md` section 7: Workers, Durable Object
   classes and objects, alarms, KV and queued work.
   - Done when: a census record dated that day shows the stage empty, or lists
     what it holds with old alarms and producers quiesced.
   - Rollback: none, it is read-only. Stop if it finds data nobody can account
     for.
3. **Owner. Deploy the release reader-only.** Deploy the Workers, the www-app
   and `tools/client-maintenance` from one head (section 11). The row stays
   `retry`.
   - Precondition: the deployed placement gate
     (`apps/infra/test/domain-placement.test.ts`, `domain-jurisdiction-patch.md`
     section 7) has passed on the Alchemy patch this head pins. It passed on
     2026-11-06 at commit `7d112d939f`, whose patch has SHA-256
     `6f65fa355644e067825b80b09c77832d32d23361a844abae2ae8eefa95369685`
     (`git show 7d112d939f:patches/@alchemy.run__cloudflare@2.0.0-beta.84.patch | sha256sum`).
     The retention drill at that commit read `jurisdiction: "eu"` inside all
     eight Onboarding Worker classes, `CaseErasureLedger` included
     (`tmp/ARCHITECTURE_PLAN.md` row 2). The hash changed on the beta.85 release
     (`82b78b15…`), whose Onboarding Worker hosts nine classes under new names
     (section 5), and again on the beta.86 release, whose patch is
     `patches/@alchemy.run__domain@2.0.0-beta.86.patch` (`45136cf2…`) and whose
     Onboarding Worker hosts eleven classes, the `ClientProgress` View's two
     included. Both ran again under `45136cf2…` on 2026-11-13, at `8ca6b4b91b`:
     the gate passed, and the drill passed and read `jurisdiction: "eu"` inside
     nine of the eleven classes, in the drill's own entry of the Onboarding
     Worker, which selects `eu` through the same call as the deployable entries
     (`apps/infra/test/account-case-retention/worker.ts:384`): the aggregate,
     `Onboarding.ClientProgressView`, the six policies and `CaseErasureLedger`.
     Whenever the hash in `domain-jurisdiction-patch.md` section 2, or
     `sha256sum patches/@alchemy.run__domain@2.0.0-beta.88.patch`, differs from
     the one they last passed under, rerun them before this step. Pull request
     #105 then rewrote both tests' code without changing the patch, and neither
     has run on Cloudflare since. The beta.87 release then re-created the patch
     with the same hunks as `patches/@alchemy.run__domain@2.0.0-beta.87.patch`
     (`c18af836…`), and dropping one retired hunk group from it, every other
     hunk byte for byte, gave `4a45363c…`. The beta.88 release ported the patch
     by hand as `patches/@alchemy.run__domain@2.0.0-beta.88.patch` (`56630788…`)
     and moved every Domain object into one class, `Onboarding.Domain`; both
     tests were moved to observe each object's block label in that class,
     compiled but not run. So the hash asks for a rerun of the gate and the
     drill before this step. The gate observes the model host's aggregate, view,
     projection, stream and policy objects
     (`apps/infra/test/domain-placement/NativeObservation.ts:118-177`), the
     fixture's `Counters.CounterTotalView` among them
     (`apps/infra/test/local/domain-jurisdiction/model.ts:203`), but not the run
     classes or the `DomainDirectory`. The drill is rewritten for beta.86 and
     moved to beta.88's one class. It records the onboarding model's aggregate,
     View and policy objects by their `Onboarding.` labels
     (`apps/infra/test/account-case-retention/worker.ts:248-297`), and the
     View's erase and seed beside the aggregate's. Before each delivery the View
     object lists its stored keys that still hold a profile field
     (`scannedView`, `worker.ts:214-237`), and the drill requires none after the
     erase. It expects Cloudflare to list every class in `declaredClasses` and
     to see each of `hostedClasses` placed
     (`apps/infra/test/account-case-retention/DrillStack.ts`), and
     `apps/infra/test/node/retention-drill-classes.test.ts` compiles the drill's
     stack against that list. Its stack ran on local workerd on 2026-11-13,
     where every hook ran and every erase, scan and seed count matched the
     drill's literals; local workerd ignores the jurisdiction. Its Cloudflare
     run is the one above. The directory's and the View's backfill run objects'
     placement stays unmeasured, because no hook runs in those objects; by
     source they are declared through the same jurisdiction-restricted factory
     (inferred).
   - Done when: the deploy prints `appUrl`, `apiUrl` and `onboardingWorkerName`,
     and the app serves sign-in. The Onboarding Worker has no URL of its own
     (`workersDev: false`, `apps/backend/src/onboarding/worker.ts:92`).
   - Rollback: on a stage first deployed at this release, the way back before
     any EU write is a fixed-forward redeploy of this release's line. Deploying
     the earlier release applies only to a stage that already ran an earlier,
     unrestricted release, and only before any EU write
     (`domain-jurisdiction-patch.md` section 7). Once anything is stored, the
     retention floor applies (section 11): fix forward, and never deploy below
     it, which also deletes the ledger namespace. Never destroy `prod` to roll
     back: its database is deletion-protected (`apps/infra/src/Database.ts:21`)
     and holds the auth accounts.
4. **Owner. Open the maintenance ingress.** Set the stage's `clientMaintenance`
   in a reviewed change, with a credential id that names no person and an
   expiry, then deploy. This may also ride on step 3's deploy. The deploy mints
   the key. Read it once from the stack's state into a file only you can read,
   outside the repository (`client-maintenance.md` section 3). Write the
   deployment file (`client-maintenance.md` section 2) with `url` from the
   deploy's `maintenanceUrl` output, or from the Cloudflare dashboard, and
   `stage` set to the stage. The output is the ingress's workers.dev URL as a
   string, or `null` while the row is `None`
   (`apps/infra/test/node/composeAuth.test.ts`).

   - Precondition: the deployed maintenance drill
     (`apps/infra/test/client-maintenance.test.ts`, `client-maintenance.md`
     section 9) passed 8/8 on Cloudflare on 2026-11-04, at commit `f669f28e25`,
     on a disposable stage. Its last run, on 2026-11-13 at `8ca6b4b91b`, passed
     7 of 8, and it has not passed whole since. The retention stack changed the
     ingress after the 8/8 pass, adding `reapply`. When the ingress code has
     changed since the last pass, as it has at this head, rerun the drill on a
     disposable stage before the ingress opens on a real stage. Running it is
     the owner's decision, because it creates Cloudflare resources.

   ```ts
   // apps/infra/src/StageSettings.ts; DateTime comes from effect/DateTime and
   // MaintenanceCredentialId from
   // @pourover/backend/onboarding/maintenance/MaintenanceAdmission.
   prod: {
     accountResolution: "retry",
     clientMaintenance: Option.some({
       credentialId: MaintenanceCredentialId.make("owner-2026-11"),
       expiresAt: DateTime.makeUnsafe("2027-02-01T00:00:00Z"),
     }),
   },
   ```

   - Done when: `pnpm client-maintenance inspect` with the key prints `stage:`
     and `outcome:`, and with a wrong key exits 5 with
     `MaintenanceUnauthorized`. A `send` of a request prepared for a user id
     that never onboarded exits 5 with `MaintenanceDisabled`, because the
     writers are still off (`client-maintenance.md` sections 4 and 5).
   - Rollback: set the row back to `Option.none()` and deploy. That closes the
     entry but cancels nothing the stage already accepted
     (`client-maintenance.md` section 3).

5. **Owner. Let the reader-only release run.** `AGENTS.md` has `record` deployed
   only after the reader-only release runs on that stage, and sets no duration.
   - Done when: the owner judges it has run. On a stage that held nothing before
     step 3, no stored data predates the release, so the wait protects nothing
     stored (inferred).
   - Rollback: none.
6. **Owner. Turn the writers on.** In its own reviewed change, set the stage's
   `accountResolution` to `record`, then merge and deploy. It needs steps 4
   and 5. The precondition in `AccountCaseRetention.policy.ts:38-40`, that no
   `ResolutionRequired` without a case anchor is stored, holds on a stage that
   never bound `record`, because `decide` refused every such write.
   - Done when: step 4's request file, sent again unchanged, exits 2 with
     `Not applied: MaintenanceTargetMissing` instead of 5 with
     `MaintenanceDisabled`. The entry refused the first send, so nothing was
     recorded under its id (`client-maintenance.md` section 5). A later
     missing-user write logs `Account not writable` with `resolution=record`.
   - Rollback: set the row back to `retry` and deploy. Every reader stays, and
     every new resolution, retry and abandonment is refused. A case already open
     still expires and is erased, because `ExpireAccountCase` has no gate
     (`AGENTS.md`, "Keep an aggregate's seqs monotonic across a restore").
7. **Owner. Keep the restore duty.** From step 4 on, keep the key unexpired.
   After any restore of a client's onboarding aggregate, run `reapply` for that
   client at once (`client-maintenance.md` section 7).
   - Done when: the key expires after every planned restore. This duty does not
     end.
   - Rollback: none.
