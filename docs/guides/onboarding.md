# Client onboarding

Pourover tracks each client's onboarding in an Alchemy Domain aggregate, hosted
in Durable Objects on the private Onboarding Worker. A signed-in, email-verified
client starts onboarding, saves a profile, accepts the terms and submits.
Submitting marks their account `onboarded` in Postgres, through a policy that
runs after the submission is stored. The workflow resumes from any session or
device. A client who stops is emailed a reminder after 12 hours, one week and
one month, and is churned a day after the last one; the next step resumes them.
A client can stop the reminders. This guide covers what is deployed, the states
and commands, reminders, their mail and churn, the answers a client gets,
account status on `/api/me`, where state lives, how a failed account update
recovers, how to run the deployed test, teardown, cost and the known limits.

Sign-in is in [Authentication](authentication.md). The shared database is in
[The shared database](database.md). Run every command in this guide from
`apps/infra`.

## 1 Know what is deployed

```mermaid
flowchart LR
  Browser -->|"POST /api/onboarding/client (NDJSON, cookie)"| App["www-app Worker (public)"]
  Browser -->|"GET /api/onboarding/client?read=… (WebSocket upgrade, cookie)"| App
  App -->|"/api/* over the GATEWAY binding"| Gateway["Api Worker (public)"]
  Gateway -->|"raw fetch over the Onboarding binding"| Onb["Onboarding Worker (private)"]
  Onb -->|"Effect RPC GetActor over native call"| Auth["Auth Worker (private)"]
  Onb -->|"keyOf: input.userId"| Agg["Onboarding.ClientOnboardingAggregate/userId (object of Onboarding.Domain)"]
  Agg -->|"outbox delivery of every event, first"| View["Onboarding.ClientProgressView (Durable Object)"]
  View -->|"pushes each applied event to open watches"| Browser
  Agg -->|"outbox delivery"| Pol["Onboarding.AccountWritePolicy (Durable Object)"]
  Pol -->|"Effect RPC MarkOnboarded + ACCOUNT_WRITE_KEY over native call"| Auth
  Pol -->|"schedule RecheckAccountWrite (+2 min)"| Agg
  Pol -->|"CompleteOnboarding"| Agg
  Agg -->|"outbox delivery of each activity"| Rem["Onboarding.RemindersPolicy (Durable Object)"]
  Rem -->|"schedule RemindClient x3 and ChurnClient"| Agg
  Agg -->|"outbox delivery of ReminderDue"| Del["Onboarding.ReminderDeliveryPolicy (Durable Object)"]
  Del -->|"Effect RPC GetContact + ACCOUNT_WRITE_KEY over native call"| Auth
  Del -->|"send_email over the Mail binding"| Mail["Cloudflare Email"]
  Auth --> PG[("PlanetScale Postgres (user.status, user.email)")]
```

Each stage of the `Pourover` stack adds these resources to the auth resources:

| Resource                    | What it is                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Onboarding` Worker         | The private onboarding Worker. `workersDev: false` and no routes, so it has no public URL. Binds `Auth`, the `ACCOUNT_WRITE_KEY` secret, `PUBLIC_APP_URL` and a `Mail` send binding whose only allowed sender is `MAIL_FROM`, and serves the Domain Api                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `Onboarding.Domain`         | The model's one Durable Object class on the Onboarding Worker since beta.88. Each block is a route of it, and each object is named `<route>/<key>`: `Onboarding.ClientOnboardingAggregate/<userId>`, the `ClientProgress` View's `Onboarding.ClientProgressView/<userId>`, one object per client for each of the six policies, `Onboarding.<Name>Policy/ClientOnboarding/<userId>` (`AccountWrite`, `Reminders`, `ReminderDelivery`, which mails each `ReminderDue`, `AccountCaseRetention`, which arms a case's timers, `AccountCaseAlerts`, which logs a case's alerts, and `CaseErasure`, which erases an expired case, an expired workflow or a deleted account), the View's backfill runs and `Onboarding.DomainDirectory`, the model's backfill directory, where upstream lists each instance after its first accepted commit so a view or projection added later can reach it |
| `AlchemyDomainMigrationEu`  | A Cloudflare Workflow Domain declares for a model in the `eu` jurisdiction. A deploy over the per-block classes of beta.85 to beta.87 runs it to move each object into `Onboarding.Domain`, then deletes the old classes. Protected on `prod` with the Onboarding Worker                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `Onboarding.DomainBackfill` | A Cloudflare Workflow and its `Cloudflare.Domain.Backfill` resource, `Onboarding.DomainBackfillRun`, which Domain declares because the model has a View. A deploy that adds a View runs it over the directory, so every stack that hosts the model merges `DomainCloudflare.providers()`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `CaseErasureLedger`         | A hand-written Durable Object class on the Onboarding Worker that records each erase for 37 days, for the owner's `reapply` after a restore (`docs/guides/account-case-retention.md` section 5). One instance per client, in the `eu` jurisdiction                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `Api` binding               | The gateway has an `Onboarding` service binding beside `Auth`, and forwards `/api/onboarding/client` over it: `POST`, and `GET` with `Upgrade: websocket`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |

The two Durable Object classes are not separate Alchemy resources. They are
namespace bindings and exports on their host Worker. `Onboarding.Domain` comes
from Domain when `worker.ts` provides `onboardingPlatform`,
`DomainCloudflare.layerDurableObjects` with `jurisdiction: "eu"` and no receipt
or delivery mark pruned (`apps/backend/src/onboarding/onboardingPlatform.ts`).
Domain names the class after the model and each object after its block and key
(`domainClassName` in
`repos/alchemy/packages/domain/src/Cloudflare/DomainClass.ts:39-40`). On beta.85
to beta.87 each block had a class of its own, `Onboarding.<Block>`; a Worker's
first beta.88 deploy moves their objects into the one class
(`repos/alchemy/packages/domain/src/Cloudflare/Version.ts:3-12`; traced, not
deployed). The other, `CaseErasureLedger`, comes from `CaseErasureLedger.layer`
(`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:104-107`).
`apps/infra/test/local/backoffice-gateway.test.ts` pins the list from the
Alchemy state of a local stack. The stack adds the output
`onboardingWorkerName`.

Each part lives beside its owner:

| Path                                                                                                                    | Owns                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/onboarding/src/Client/ClientOnboarding.aggregate.ts`                                                          | The aggregate: `decide`, `evolve` and the replies                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `packages/onboarding/src/Client/ClientProgress.view.ts`                                                                 | `ClientProgress`, the View the page reads and watches, which folds the aggregate's events with its own `evolve`, and `ClientProgressLive`, its read check                                                                                                                                                                                                                                                                                                                            |
| `packages/onboarding/src/Client/ClientOnboardingState.ts`                                                               | The state union and `toProgress`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/onboarding/src/Client/*.command.ts`                                                                           | `StartOnboarding`, `SaveProfile`, `AcceptTerms`, `Submit`, `StopReminders`, `CompleteOnboarding`, `RecheckAccountWrite`, `RemindClient`, `ChurnClient`, `ReviewAccountCase`, `ExpireAccountCase`, `ExpireRestoredCase`, `ConfirmCaseErased`, `RequireAccountResolution`, `RetryAccountResolution`, `AbandonAccountResolution`, `ResolveAccountResolution`, `DeleteAccount` and `ExpireWorkflow`, each with its events. `Reminders` schedules `ExpireWorkflow` when a workflow churns |
| `packages/onboarding/src/Client/AccountCase.ts`                                                                         | `AccountCase`, a case's anchor, its timer ids and `accountCaseTimings`, the 7, 28 and 30-day constants                                                                                                                                                                                                                                                                                                                                                                               |
| `packages/onboarding/src/Client/AccountCaseRetention.policy.ts`, `AccountCaseAlerts.policy.ts`, `CaseErasure.policy.ts` | The retention policies: arm a case's timers, log its alerts, erase it at expiry or after a deletion (`docs/guides/account-case-retention.md`)                                                                                                                                                                                                                                                                                                                                        |
| `packages/onboarding/src/Client/CaseStore.external.ts`, `AccountCaseAlert.external.ts`                                  | The `CaseStore` and `AccountCaseAlert` External Systems                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/onboarding/src/Client/OnboardingResumed.event.ts`                                                             | `OnboardingResumed`, which every client command records first when it resumes a churned workflow                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/onboarding/src/Client/Generation.ts`                                                                          | `Generation`, `generationOf` and `StoredGeneration`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `packages/onboarding/src/Client/Reminders.policy.ts`                                                                    | The `Reminders` policy and its handler, `RemindersLive`, which schedules the reminders and churn                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/onboarding/src/Client/ReminderOffsets.ts`                                                                     | `ReminderOffsets`, the timings the policy yields, and `ReminderOffsets.layer` with the defaults                                                                                                                                                                                                                                                                                                                                                                                      |
| `packages/onboarding/src/Client/ReminderDelivery.policy.ts`                                                             | The `ReminderDelivery` policy and `ReminderDeliveryLive`, which mails each `ReminderDue`                                                                                                                                                                                                                                                                                                                                                                                             |
| `packages/onboarding/src/Client/ReminderMail.external.ts`                                                               | The `ReminderMail` External System, its two errors, `DeliveryKey` and `deliveryKeyOf`                                                                                                                                                                                                                                                                                                                                                                                                |
| `packages/onboarding/src/Client/ownWorkflow.ts`                                                                         | The identity check shared by every client command and the View's reads                                                                                                                                                                                                                                                                                                                                                                                                               |
| `packages/onboarding/src/Client/AccountWrite.policy.ts`                                                                 | The `AccountWrite` policy and its handler, `accountWriteLive`, which schedules the recheck                                                                                                                                                                                                                                                                                                                                                                                           |
| `packages/onboarding/src/AccountStatus.external.ts`                                                                     | The `AccountStatus` External System, with `markOnboarded` and `deleteAuthUser`                                                                                                                                                                                                                                                                                                                                                                                                       |
| `packages/onboarding/src/Session.middleware.ts`                                                                         | `Session`, `Unauthorized` and `AuthenticationUnavailable`                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `packages/onboarding/src/ClientCommandId.ts`                                                                            | `ClientCommandId`, the id a client may send, `ClientCommandIdRefused`, `isOwnedBy` and `makeClientCommandId`                                                                                                                                                                                                                                                                                                                                                                         |
| `packages/onboarding/src/ClientOnboardingApi.api.ts`                                                                    | `ClientOnboardingApi`, the public contract                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `packages/onboarding/src/Onboarding.model.ts`                                                                           | The `Onboarding` model and `onboardingHandlers`, the six policies' handlers                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/backend/src/api/OnboardingRoutes.ts`                                                                              | `OnboardingRoutes`, the gateway's `/api/onboarding/client` routes, and its 426 for a plain `GET`                                                                                                                                                                                                                                                                                                                                                                                     |
| `apps/backend/src/api/Forward.ts`                                                                                       | `makeForward` and `OnboardingForward`, the raw forward                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `apps/backend/src/onboarding/binding.ts`                                                                                | The `OnboardingWorker` class, safe for the gateway to import                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `apps/backend/src/onboarding/worker.ts`                                                                                 | `composeOnboardingWorker` and the stages' entry, `SendingOnboardingWorker`, which sends through `MailerCloudflare`                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/backend/src/onboarding/recording/worker.ts`                                                                       | `RecordingOnboardingWorker`, the deployed test stacks' entry, which records reminder mail instead                                                                                                                                                                                                                                                                                                                                                                                    |
| `apps/backend/src/onboarding/recording/ReminderOffsets.ts`                                                              | `ReminderOffsetsFromConfig`, the recording entry's offsets, read from `REMINDER_OFFSETS`                                                                                                                                                                                                                                                                                                                                                                                             |
| `apps/backend/src/onboarding/ReminderMail.ts`                                                                           | `ReminderMailLive`, over the auth Worker's `GetContact` RPC and `Mailer`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `apps/backend/src/onboarding/ReminderEmails.ts`                                                                         | The English reminder copy, one function per stage, and the links it carries                                                                                                                                                                                                                                                                                                                                                                                                          |
| `apps/backend/src/onboarding/ReminderRecorder.ts`                                                                       | `RecordingMailer`, which writes each message to the `ReminderRecords` KV namespace                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps/backend/src/onboarding/composeOnboarding.ts`                                                                      | `composeOnboarding`, which hosts the model with its middleware and requires its adapters and reminder offsets                                                                                                                                                                                                                                                                                                                                                                        |
| `apps/backend/src/onboarding/Session.ts`                                                                                | `SessionLive`, over `ActorLookup`, which also refuses a `commandId` the actor does not own                                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/backend/src/onboarding/AccountStatus.ts`                                                                          | `accountStatusLive`, over the auth Worker's `MarkOnboarded` and `DeleteAuthUser` RPCs, sending the account write key                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/backend/src/onboarding/CaseStore.ts`                                                                              | `CaseStoreLive`, which erases a case or a deleted account through the patched `DomainErasure`, and `HostedCaseStore`                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/backend/src/onboarding/AccountCaseAlert.ts`                                                                       | `AccountCaseAlertLive`, which logs each case alert as a fixed warning line                                                                                                                                                                                                                                                                                                                                                                                                           |
| `apps/backend/src/onboarding/recording/CaseTimings.ts`                                                                  | `CaseTimingsFromConfig`, the recording entry's optional case timings, read from `ACCOUNT_CASE_TIMINGS`                                                                                                                                                                                                                                                                                                                                                                               |
| `apps/backend/src/auth/ActorLookup.ts`                                                                                  | `ActorLookup`, the one `GetActor` client                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `apps/backend/src/auth/Session.ts`                                                                                      | `MarkOnboarded` and `GetContact` on the auth Worker, which check the account write key                                                                                                                                                                                                                                                                                                                                                                                               |
| `apps/infra/src/composeAuth.ts`                                                                                         | `composeAuth`, which builds the Onboarding Worker beside the auth Worker and gateway                                                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/infra/test/composeTestStack.ts`                                                                                   | `composeTestStack`, both deployed test stacks' `composeAuth`, which binds their short `REMINDER_OFFSETS`                                                                                                                                                                                                                                                                                                                                                                             |
| `apps/infra/test/onboarding.test.ts`                                                                                    | The deployed end-to-end test                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `apps/infra/test/local/redelivery.test.ts`                                                                              | The fast case, the smoke of the account write's redelivery, and the outboxes and crash that need workerd itself, on local workerd                                                                                                                                                                                                                                                                                                                                                    |
| `apps/backend/test/support/InProcessCloudflare.test.ts`                                                                 | The queue's slow, overlap, takeover, stale owner, stored lease and cleanup Cause cases, the recheck of an attempt that required resolution, and a reminder's redelivery, on the in-process host in Vitest                                                                                                                                                                                                                                                                            |
| `apps/infra/test/local/onboarding-entry.test.ts`                                                                        | The real recording Onboarding entry, booted on local workerd behind the real gateway, answering a read and a command                                                                                                                                                                                                                                                                                                                                                                 |
| `apps/infra/test/node/Scenario.test.ts`                                                                                 | The scenario helpers' session transport and progress watch, without a stack                                                                                                                                                                                                                                                                                                                                                                                                          |
| `packages/onboarding/test/Reminders.story.test.ts`                                                                      | Reminder, churn and resume stories on Domain's story clock                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `packages/onboarding/test/ReminderDelivery.story.test.ts`                                                               | One `ReminderMail.send` per `ReminderDue`, with its delivery key                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `packages/onboarding/test/StopReminders.story.test.ts`                                                                  | `StopReminders` stories                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `packages/onboarding/test/mixed-version.test.ts`                                                                        | Decodes what each earlier release stored and sent                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Section 11 follows one Submit through these files.

## 2 Walk the steps

The aggregate's state is a tagged union. A client reads it through the
`ClientProgress` View, which holds the same state (`ClientProgress.get(userId)`,
or `ClientProgress.watch(userId)` for every change), and every command replies
with `Progress`, which `toProgress` derives from the state. `next` lists the
steps the workflow accepts now.

| State           | `Progress.state` | Reached when                                       | `next`                  |
| --------------- | ---------------- | -------------------------------------------------- | ----------------------- |
| `NotStarted`    | `not-started`    | Nothing is saved yet                               | `["profile"]`           |
| `NeedsProfile`  | `in-progress`    | Onboarding started, and no profile is saved        | `["profile"]`           |
| `NeedsTerms`    | `in-progress`    | A profile is saved                                 | `["profile", "terms"]`  |
| `ReadyToSubmit` | `in-progress`    | The terms are accepted                             | `["profile", "submit"]` |
| `Churned`       | `churned`        | No activity for a month and a day before submit    | `resume`'s `next`       |
| `Finishing`     | `finishing`      | Submitted, and the account update is not confirmed | `["submit"]`            |
| `Completed`     | `completed`      | The account update landed                          | `[]`                    |
| `Expired`       | `not-started`    | An unresolved account case passed its expiry       | `[]`                    |
| `Deleted`       | `not-started`    | The client's account deletion was recorded         | `[]`                    |

`NeedsProfile`, `NeedsTerms` and `ReadyToSubmit` also carry a `generation`, the
reminder clock's anchor (below). They and `NotStarted` carry
`reminders: "active" | "stopped"`. `Churned` keeps the state it left as
`resume`, and its `Progress` carries `resume`'s profile, terms time and `next`.

The commands are below, each with its input fields. Since beta.88 the input
names the workflow as `userId`, which the aggregate's `keyOf` routes by
(`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:280`). On the
wire a command's payload is `{ commandId?, input, consistency? }`
(`repos/alchemy/packages/domain/src/Command.ts:333-338`), and the typed client
takes the input and the options, as in
`client.SaveProfile({ userId, profile }, { commandId })`
(`apps/www-app/src/service/Onboarding.ts:84`). Domain's client sends
`consistency: "eventual"`, and Pourover never asks for `"strong"`, so
`ConsistencyTimeout`, which only a strong command can get, never comes. A resend
under a named `commandId` with the same input returns the first receipt; with
another input it fails `CommandIdReused` and records nothing (section 3).

- **StartOnboarding** `{ userId }`. The onboarding page sends it on load. From
  `NotStarted` it records `OnboardingStarted` and moves to `NeedsProfile`, which
  starts the reminder clock. Anywhere else it records nothing, so a reload is
  harmless. `SaveProfile` from `NotStarted` still works without it.
- **SaveProfile** `{ userId, profile: { displayName, countryCode } }`. Allowed
  until the client submits, and each call replaces the profile. Saving an equal
  profile records nothing. `displayName` must be non-empty and already trimmed;
  a name with surrounding spaces is refused, not trimmed. `countryCode` must be
  one of the 249 assigned ISO 3166-1 alpha-2 codes in
  `packages/onboarding/src/CountryCode.ts`.
- **AcceptTerms** `{ userId }`. Allowed once a profile is saved. Accepting again
  before submitting records nothing and keeps the first `termsAcceptedAt`.
- **Submit** `{ userId }`. Allowed once the terms are accepted. It records
  `OnboardingSubmitted` and replies `finishing` at once; the account update runs
  after the commit, from the aggregate's alarm, with no order against the reply
  (section 6). Submitting again in `Finishing` records `SubmissionRepeated`,
  which runs the account update again and keeps the first `submittedAt`.
  Submitting in `Completed` records nothing and replies `completed`.
- **StopReminders** `{ userId }`. The page behind a reminder's stop link sends
  it. It records `RemindersStopped` once; after that no reminder is due, while
  churn still happens. It also records in `Finishing` and `Expired`, so the
  preference survives an erased case's restart at `NotStarted`. It records
  nothing in `Completed` or `Deleted` and does not resume a churned workflow
  (`StopReminders` and `RemindersStopped` in
  `packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:353-357`,
  `:624-635`).
- **DeleteAccount** `{ userId }`. Only the client themself may send it; anyone
  else gets `OnboardingForbidden`. From any state but `Deleted` it records
  `AccountDeletionRequested` and moves the workflow to `Deleted`, which holds no
  profile, and replies `not-started` with no `next`. In `Deleted` it records
  nothing and replies the same, so a resend changes nothing. Every step after it
  is refused with `StepNotAllowed`, and a start or a stop records nothing. After
  the commit, from the aggregate's alarm, `CaseErasure` records a `Deletion` row
  in the erasure ledger, erases the workflow's history through that event with
  every scheduled job, and only then deletes the auth user, its sessions and its
  accounts over `DeleteAuthUser`. A store or auth failure is redelivered until
  it converges. Two outcomes are acknowledged instead: `Behind`, a stored
  version below the event's seq, which erases nothing and deletes no auth user,
  and `AccountNotDeletable`, an account that is not a client's
  (`docs/guides/account-case-retention.md` section 3, "Erase kinds", and
  AGENTS.md "Delete an account on request"). The www-app sends it from
  `/account` once the client types their own email address, keeps its
  `commandId` for a retry after a lost reply, and signs out once it replies. A
  `ReauthenticationRequired` asks the client to confirm it's them, by password
  or by a sign-in link back to `/account`; a correct password resends under the
  same `commandId`. "Cancel" returns to the delete form with the typed address
  cleared, a refusal after a sign-in or a resend says it took longer than 10
  minutes, and an expired or used link, which Better Auth returns as
  `/account?error=INVALID_TOKEN`, is named on the delete form. A retry that
  `Session` refuses with `Unauthorized` also signs out onto the deleted notice,
  because the committed deletion has usually removed the session by then.

From `Churned`, each of these commands except `StopReminders` and
`DeleteAccount` decides as it would from `resume`, and records
`OnboardingResumed` before its own events. `DeleteAccount` records
`AccountDeletionRequested` alone. Section "Reminders and churn" below covers it.

`CompleteOnboarding`, `RecheckAccountWrite`, `RemindClient` and `ChurnClient`
are not in the Api. Only the `AccountWrite` policy sends the first and schedules
the second, and only the `Reminders` policy schedules the last two. The Api
tests send both reminder commands' tags over HTTP and observe a defect,
`Unknown request tag`, with the workflow unchanged.

`ClientProgress.get(userId)` reads the View's state and records nothing. A
client's first read creates no record; a never-written id reads as `null`, which
the page shows as `NotStarted`. beta.86 removed the Api-served aggregate read
(alchemy-run/alchemy#3078), so the View is the client's only read.

`next` is not a list of steps still to do. It lists each step that would change
the saved progress, plus Submit while the account update is pending. That is why
`ReadyToSubmit` lists `profile` but not `terms`. The profile can still be
replaced, and accepting the terms again changes nothing.

`decide` timestamps `termsAcceptedAt`, `submittedAt` and `completedAt` with the
Durable Object's clock. Replies carry them as UTC ISO strings.

### Reminders and churn

The clock counts from the last activity. `OnboardingStarted`, `ProfileSaved`,
`TermsAccepted` and `OnboardingResumed` each start a new generation, the event's
`seq` in the workflow's stream. `evolve` stores it in the state, and the
`Reminders` policy reacts to the same event:

| Scheduled at (from the event's commit) | Command                                             | Command id                | Records, if still current           |
| -------------------------------------- | --------------------------------------------------- | ------------------------- | ----------------------------------- |
| + 12 hours                             | `RemindClient { userId, stage: "12h", generation }` | `remind:12h:<generation>` | `ReminderDue { stage, generation }` |
| + 7 days                               | `RemindClient { userId, stage: "1w", generation }`  | `remind:1w:<generation>`  | `ReminderDue { stage, generation }` |
| + 30 days                              | `RemindClient { userId, stage: "1m", generation }`  | `remind:1m:<generation>`  | `ReminderDue { stage, generation }` |
| + 31 days                              | `ChurnClient { userId, generation }`                | `churn:<generation>`      | `Churned { at }`                    |

"Still current" means the workflow is in `NeedsProfile`, `NeedsTerms` or
`ReadyToSubmit`, and its generation is the command's. Every other timer records
nothing when it fires. Pourover cancels no timer, so that is what stops
reminders. The aggregate client can cancel a pending job by its name
(`unschedule`, `@alchemy.run/domain/src/Aggregate.ts:463-473`), but no Pourover
policy calls it: a newer activity makes the older timers stale, and `Finishing`,
`Completed` and `Churned` match no generation. A step that records nothing, such
as saving an equal profile, starts no generation and leaves the clock running.

Since beta.86 the command id is only the job's name. Each arming commits under
its own command id, which a policy run derives from its delivery,
`<source>:<seq>:<policy>:<n>`
(`repos/alchemy/packages/domain/src/Kernel.ts:2460-2464`). Scheduling under a
name replaces the earlier job, pending or already run
(`@alchemy.run/domain/src/Aggregate.ts:450-462`), and the same arming again
changes nothing (`@alchemy.run/domain/src/DurableObjects.ts:2610-2612`). The
name carries the generation, so each name has one trigger, the event whose seq
is its generation. A redelivered policy repeats the same arming, which leaves
its job as it is, at the same absolute time, whether or not it already fired. So
one fired timer neither fires again nor kills the delivery
(`packages/onboarding/test/Reminders.test.ts`, "mails each reminder once when
the activity that armed it is delivered again after it fired"). That holds only
while each policy calls `schedule` and `send` in the same order on every run of
one delivery, so the arming ids repeat (AGENTS.md "Let the aggregate decide the
race").

The timings come from the `ReminderOffsets` service. `ReminderOffsets.layer`
holds the defaults above. `composeOnboarding` requires the offsets, and its
caller provides them. `composeOnboardingWorker` takes them from its entry.
`SendingOnboardingWorker`, the entry every stage deploys, passes the defaults.
`RecordingOnboardingWorker` passes `ReminderOffsetsFromConfig`
(`apps/backend/src/onboarding/recording/ReminderOffsets.ts`), which reads
`REMINDER_OFFSETS` through `Config` when the Worker starts. The value is JSON in
whole seconds, such as `{"12h":15,"1w":45,"1m":60,"churnGrace":15}`. Every field
must be a positive integer, and the three reminders must rise in order. A
missing or invalid value fails the Worker's init with a `ConfigError`; it never
falls back to the defaults. At plan the layer reads nothing and holds the
defaults, because Alchemy binds every Config an init reads at plan from the
deploying shell (`alchemy/src/Platform.ts:614-630`).

Bind the value only through `reminderOffsetsBinding` in the same module, which
binds the JSON text itself as a plain-text binding. Since beta.88 a Worker reads
Config through `runtimeConfigProvider`, which hands a bound string to the schema
unchanged and unwraps only Alchemy's Redacted marker
(`alchemy/src/Runtime.ts:57-75`, installed over the Worker's environment at
`alchemy/src/Workers/Worker.ts:142-148`), and at runtime the interceptor passes
every read straight through (`alchemy/src/Platform.ts:614-620`). beta.85 to
beta.87 bound it through Alchemy's `packEnvValue`, which quoted the JSON; on
beta.88 a quoted value fails `Expected object at ["REMINDER_OFFSETS"]` (measured
with the quoted binding restored, on 2026-12-08:
`apps/backend/test/onboarding/recording/ReminderOffsets.test.ts`, which builds
the binding and reads it through the same provider, red, then green on the plain
text). The test builds the provider by hand as the Worker does, so the real read
on local workerd is `apps/infra/test/local/onboarding-entry.test.ts`.
`ACCOUNT_CASE_TIMINGS` is bound the same way (`caseTimingsBinding`).

No stage can receive short offsets. Only the recording entry reads
`REMINDER_OFFSETS`, `apps/infra/.oxlintrc.json` rejects importing that entry
outside `apps/infra/test/**`, and only test stacks bind the value:
`composeTestStack` in `apps/infra/test/composeTestStack.ts`, and the local
`apps/infra/test/local/onboarding-entry.test.ts`.

### Reminder mail

Each `ReminderDue` reaches the `ReminderDelivery` policy, which calls
`ReminderMail.send { userId, stage, deliveryKey }`. It is a policy of its own
because a policy's inbox drains in order and stops at a failed row (`drain` in
`@alchemy.run/domain/src/DurableObjects.ts:696-706`), so a mail outage inside
`Reminders` would hold the next activity's timers. The delivery key is
`<stream>:<seq>` of the `ReminderDue`, the same on every redelivery of it.

`ReminderMailLive` on the Onboarding Worker:

1. asks the auth Worker for the address with
   `GetContact { userId, accountWriteKey }`, over the `Auth` binding. The auth
   Worker checks the key as it does for `MarkOnboarded` and answers the address
   as a redacted value. Nothing on the Onboarding Worker stores or logs it;
2. renders the stage's copy from `ReminderEmails.ts`, with links to
   `<app origin>/onboarding` and `<app origin>/onboarding?stop-reminders`, from
   `PUBLIC_APP_URL`;
3. sends it through `Mailer` and logs `Reminder sent` with `deliveryKey`,
   `stage` and the provider's `messageId`.

| Stage | Subject                                     |
| ----- | ------------------------------------------- |
| `12h` | Finish setting up your Pourover account     |
| `1w`  | Your Pourover account is almost ready       |
| `1m`  | Last reminder: finish your Pourover account |

The copy is English and a draft for review. The whole attempt has an 8-second
deadline, and the send inside it gives up after 5 seconds as `MailUnavailable`
(`mailSendDeadline` in `apps/backend/src/mail/MailerCloudflare.ts`).
`ReminderDelivery` bounds the whole delivery, its state read included, at 9
seconds. The 8 and 9 seconds were chosen under beta.87's 10-second backstop, so
a failed first attempt had ended before the backstop redelivered it. beta.88 has
no backstop: the inbox's callback runs a failed delivery again 2 seconds after
it ends, and its claim's 2-second recovery wake starts no second run while the
first holds the object's alarm (measured on the in-process host; inferred for
workerd). The bounds were kept on 2026-12-08: each still bounds one attempt, and
nothing they guard breaks (traced).

The state read (`ReminderDelivery.policy.ts:30`) and `GetContact`
(`ReminderMail.ts:77`) have no bound of their own. A delivery that does not
finish ends at the first of the three bounds to fire, and that bound decides
what is logged. With `s` the seconds the state read took and `c` the seconds
`GetContact` took, counted from the delivery's start:

| First to fire                                              | When                                                                            | Logged                                                                       |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| The send's 5 s, at `s + c + 5` (`MailerCloudflare.ts:73`)  | `GetContact` answered, `c` under 3 and `s + c` under 4                          | `Mail send timed out`, then `Reminder not sent` with `error=MailUnavailable` |
| The attempt's 8 s, at `s + 8` (`ReminderMail.ts:87`)       | `s` under 1, and `GetContact` took over 3 s or never answered                   | `Reminder not sent` with `error=TimeoutError`                                |
| The delivery's 9 s, at 9 (`ReminderDelivery.policy.ts:43`) | `s` over 1, and `s + c` over 4 or the state read or `GetContact` never answered | `Reminder delivery timed out`, with `userId`, `stage` and `deliveryKey`      |

The three rows cover every case: with `s` under 1 the send's bound or the
attempt's fires first, and with `s` over 1 the send's bound or the delivery's.
An exact tie goes to whichever timer runs first. The attempt's bound interrupts
a send still waiting, so `Mail send timed out` never comes with
`error=TimeoutError`. Every case dies, and Domain redelivers the delivery. These
are inferred from the three deadlines, not measured.

| Failure                                                                                                | The policy                                                   |
| ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------ |
| No user has the id (`ContactNotFound`)                                                                 | Acknowledges it as `ReminderUndeliverable`                   |
| The provider rejects the message (`MailRejected`)                                                      | Acknowledges it as `ReminderUndeliverable`                   |
| Mail unavailable, lookup failed, key refused or missing, no app URL, auth Worker unreachable, deadline | Dies with `ReminderMailUnavailable`, so Domain redelivers it |

Both are logged as `Reminder not sent` with the delivery key, the stage, the
failure's tag and, for mail, the provider's code. Sending an undeliverable
reminder again cannot succeed, and the next stage's reminder is its own attempt.
The reminder case of `apps/backend/test/support/InProcessCloudflare.test.ts`
measures a delivery that fails when it falls due, 2,002 ms after the start, and
is sent once by the inbox callback's retry 2 seconds later, under the same
delivery key, on the in-process host's virtual clock in Vitest, not on workerd
(measured on 2026-12-08).

Domain's policy inbox drops a delivery it already accepted
(`@alchemy.run/domain/src/DurableObjects.ts:3361-3376`). A delivery that sent
its mail and then failed or lost its isolate before its inbox row was deleted
runs again, and Cloudflare's `send_email` binding takes no idempotency key, so
that rare duplicate is accepted (decided 2026-10-28). The logged delivery key
and `messageId` show it.

`StopReminders` sets the preference to `stopped`. Each step carries it forward,
`OnboardingResumed` included, so a stop before the start or a churn still holds
after them. `RemindClient` then records nothing. The www-app sends
`StopReminders` from the stop link once the visitor is signed in. A signed-out
visitor signs in first, and the intent travels with the sign-in, including a
verification or magic-link mail. The app then clears the query from the address
(`apps/www-app/src/Landing.ts`). The reply changes only the stop notice; the
progress on screen still comes from the watch alone.

Churn is resumable. `Churned { churnedAt, resume }` keeps the state the client
left. Their next `StartOnboarding`, `SaveProfile`, `AcceptTerms` or `Submit`
decides exactly as it would from `resume`. It records `OnboardingResumed` first,
which restores `resume` with a new generation, and then that step's own events.
So `StartOnboarding` after churn records only `OnboardingResumed`, and the clock
restarts. `Submit` from a churned `ReadyToSubmit` resumes and submits in one
command. A step that `resume` refuses, such as `Submit` from a churned
`NeedsTerms`, is refused with `churned` progress, records nothing, and leaves
the workflow churned. A resume that also records a step's event starts two
generations in one command; only the newer one's timers record anything.

A churned workflow keeps its profile for 59 days after its churn, about 90 days
after the client's last recorded step, unless the client resumes. The owner
chose that period on 2026-11-10 (decision D1).
`ReminderOffsets.expireAfterChurn` holds it, a code constant in
`ReminderOffsets.defaults`, and `ReminderOffsets.layerOf` refuses one that is
not positive and finite. `Reminders` reacts to `Churned` as well as to the four
activity events. On a `Churned` delivery it reads the current state, and for a
`Churned` workflow schedules `ExpireWorkflow` at its `churnedAt` plus the
period, under `expire:<generation>` of `resume.generation`. An activity arms no
expiry, so only a workflow that really churns gets a job, one each.
`ExpireWorkflow` records `WorkflowExpired` only for its own generation, churned
or still incomplete, which returns the workflow to `NotStarted` with its
reminder preference, and `CaseErasure` erases the history through it (retention
guide, "Erase kinds"). A resume or any later step starts a new generation, so
the earlier job records nothing. `Reminders` uses the running Worker's period
when it handles the `Churned` delivery, so a workflow already churned before a
release with the period set has no job and does not expire. A churn needs about
31 idle days after the last step, and churning reached `main` on 2026-10-28
(`f2cdfcf6e7`), whatever the period, so a stage that ran onboarding for 31 days
or more before this release can hold one. None does today, because nothing is
deployed (`tmp/ARCHITECTURE_PLAN.md` row 12; from the plan, not from measured
deploy history). So this release must run on a stage before any workflow there
churns, in practice before 31 days of onboarding on it; otherwise the one-off
arm in plan row 12 must run there first. After a restore, `reapply` arms a
`Churned` workflow's expiry itself (`docs/guides/client-maintenance.md` section
7). The client can start again afterwards. The recording entry reads the period
from `REMINDER_OFFSETS` as an optional `expireAfterChurn` in seconds.

A client built before `churned` existed cannot decode it. Its call dies
(`effect/src/rpc/RpcClient.ts:798-805`), and
`packages/onboarding/test/mixed-version.test.ts` pins the decode failure. The
only client, the www-app, was built with `churned`, so no deployed client meets
it. A later `ProgressState` value needs the expand step (`AGENTS.md`, "Contract
evolution").

## 3 Know the answers

`ClientOnboardingApi` is Effect RPC over HTTP on one path,
`POST /api/onboarding/client`, with NDJSON bodies; a live read is a WebSocket on
the same path ("Watch progress live" below). The client sends its own `userId`,
read from `GET /api/me`, as `userId` in each command's input and as the key on
reads. The server answers 200 for every command and read outcome and carries the
result in the encoded `Exit`, so those status codes carry no meaning (inferred
from `effect/src/rpc/RpcServer.ts:1469-1496`, which sets no status; the Api
tests measure 200 for a refusal and for an invalid payload).

| Outcome                                                            | The typed client sees                                                                                                            |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------- |
| The command ran, or was a repeat that records nothing              | `{ reply: Progress, stream: "ClientOnboarding/<userId>", version, commits: [{ stream, version }] }`                              |
| No session, or a revoked one                                       | `Unauthorized`                                                                                                                   |
| The session lookup failed or the auth Worker was unreachable       | `AuthenticationUnavailable`                                                                                                      |
| The actor is not the `client` whose `userId` the input names       | `OnboardingForbidden`. A `superadmin` gets it too                                                                                |
| The step is not allowed in the current state                       | `StepNotAllowed { step, progress }`, with the unchanged progress                                                                 |
| The payload carries a `commandId` the actor does not own           | `ClientCommandIdRefused`                                                                                                         |
| A resend under a `commandId` that already ran, with the same input | The first receipt, unchanged; nothing is recorded                                                                                |
| A resend under a `commandId` that already ran, with another input  | `CommandIdReused { commandId }`; nothing is recorded. The www-app dies on it, because it resends an id only with the same intent |
| A `"strong"` command whose views took over 10 seconds              | `ConsistencyTimeout`, the command committed all the same. Pourover sends none, and the www-app dies on it                        |
| A hand-built payload that is not valid, such as a bad profile      | A defect. A typed client cannot encode one                                                                                       |
| Storage or Durable Object transport failed after Domain's retries  | A defect (inferred; no test fails the storage)                                                                                   |
| The gateway could not reach the Onboarding Worker                  | `RpcClientError`; the gateway answered an empty 503                                                                              |

`packages/onboarding/openapi/ClientOnboardingApi.json` lists every request and
error above with its description, in the shape Domain's HTTP projection would
serve them. Nothing serves that projection: the client still speaks RPC on one
path, and the 401, 403 and 503 the file gives `Unauthorized`,
`ClientCommandIdRefused` and `AuthenticationUnavailable` are never sent. Run
`pnpm openapi` after changing a block's schema or description.

For example, submitting right after saving a profile fails with:

```json
{
  "_tag": "StepNotAllowed",
  "step": "submit",
  "progress": {
    "state": "in-progress",
    "profile": { "displayName": "Ada", "countryCode": "MT" },
    "next": ["profile", "terms"]
  }
}
```

A client acts only on its own workflow. `ownWorkflow` runs first in every client
command and in the View's `validate` on every read, and refuses unless the
session's actor is a `client` whose `userId` the input names. The actor comes
from the `Session` middleware, which looks the cookie up on the auth Worker, so
no payload field can set it. The check runs before any state check, so
`StepNotAllowed` never carries another user's progress. A refused command
records nothing, though it does wake the named Durable Object. beta.88 lists an
instance in the model's backfill directory only through a job its first accepted
commit stores, and returns a rejection before any transaction, so a refused
command stores the id nowhere (`listAfterCommit` and `commitOnce`,
`repos/alchemy/packages/domain/src/DurableObjects.ts:1078-1083`, `:1361-1363`;
`docs/guides/personal-data.md` row O11). beta.87 listed it before `decide`,
which a patch hunk fixed until beta.88. A refused read wakes the View's object
for that id and stores nothing
(`apps/infra/test/local/account-deletion.test.ts`). Since beta.88 Domain judges
a View's `events` read on the key's current state when the history sends
nothing, as for `ClientProgress`, which emits none, so a foreign `events` read
is refused too (domain-jurisdiction-patch guide, section 6).

### Name a command with its own id

A client may send a `commandId`, and a resend under it with the same input
returns the first receipt instead of running the command again (`commitOnce` in
`@alchemy.run/domain/src/DurableObjects.ts:1613-1618`). Since beta.88 the
receipt keeps a fingerprint of the command, and a resend with another input
fails `CommandIdReused` and records nothing
(`@alchemy.run/domain/src/Platform.ts:354-364`). That receipt check runs before
`decide`, so before `ownWorkflow`, and a scheduled command fires through it too,
under its arming's command id (`DurableObjects.ts:2447-2462`). Two attacks
follow from an unchecked id. The first is a regression test in
`apps/backend/test/onboarding/ClientOnboardingApi.test.ts` and
`apps/infra/test/onboarding.test.ts`:

1. **Another user's receipt.** A client names the owner's workflow under the
   owner's `commandId` and would get the owner's stored reply.
2. **Pre-empting scheduled work.** Before beta.86 a scheduled job committed
   under its name, so a client's command on its own workflow under `churn:1`,
   `remind:12h:1` or `recheck:1` would have stored a receipt that swallowed the
   scheduled fire. Since beta.86 a job commits under its arming's id,
   `<source>:<seq>:<policy>:<n>` from a policy or a fresh UUID outside one
   (`commandIdFor`, `@alchemy.run/domain/src/Aggregate.ts:915-928`), so a client
   id equal to a timer name no longer reaches the job. `Session` still refuses
   such an id, and the tests still send one.

So an id must be a `ClientCommandId`: the sender's `userId`, a colon and a
lowercase UUID v4 (`packages/onboarding/src/ClientCommandId.ts`). `Session`
checks it, because only `Session` knows the actor. It refuses with
`ClientCommandIdRefused` an id of any other form, one owned by another `userId`
and one sent by an actor that is not a `client`. The owner is everything before
the final `:<uuid>`, so `u-1` cannot send `u-10:<uuid>`, and
`u-sam:u-alex:<uuid>` belongs to neither. No arming id has that form, so even a
user whose id is a policy run's prefix cannot name one. A command without an id
passes, and Domain mints one (`@alchemy.run/domain/src/Aggregate.ts:915-928`).
Reads carry no id: their payload schema drops one before `Session` runs.

The app mints ids only with `makeClientCommandId(userId)`, from Effect's
`Random`. One id names one intent: the app resends it only for the same step
with the same input (see "Show a step before it commits" below).

### Watch progress live

The onboarding page watches its own workflow through the `ClientProgress` View,
with `ClientProgress.watch`. The aggregate's commit stages the View's outbox row
first, and the View's Durable Object, `Onboarding.ClientProgressView` named by
the `userId`, applies each event with the aggregate's own `evolve` and pushes
the new state to every open socket. Since beta.88 that object is
`Onboarding.ClientProgressView/<userId>` in the class `Onboarding.Domain`.
beta.86 removed the aggregate's own watch from the Api
(alchemy-run/alchemy#3078). The page's Subscription runs
`client.ClientProgress.watch(userId)` on the Api client (`watchClientProgress`
in `apps/www-app/src/pages/onboarding/watchClientProgress.ts`), and the six
commands are on the app's `Onboarding` Service
(`apps/www-app/src/service/Onboarding.ts`). `Onboarding.layerAt` merges the one
`ClientOnboardingApi.Client` both use, over `Domain.protocolWebSocket` on the
same base URL, so commands and one-off reads stay `POST`, and each watch opens a
WebSocket at `/api/onboarding/client?read=<request>` (`protocolWebSocket`,
`@alchemy.run/domain/src/Api.ts:1671-1807`). The client requires a
`Socket.WebSocketConstructor`; `ApplicationLayer` provides the browser's global
one, and the local tests provide one that sends the session cookie.

- **The route.** The www-app Worker hands `/api/*` to the gateway unchanged, and
  the gateway forwards `GET /api/onboarding/client` only when it carries
  `Upgrade: websocket`. Any other `GET` gets an empty 426. That is our choice:
  it keeps the gateway's surface to what the app uses, and what Domain's RPC
  server answers a plain `GET` (`@alchemy.run/domain/src/Api.ts:1403-1406`) is
  unmeasured. Without the route a watch fails as a slow `RpcClientError`, not a
  fast 404 (measured on local workerd while probing).
- **The source of truth.** Progress on the page comes from the watch alone, so
  another device's change shows up too. A command's reply only settles its
  button, or shows its rejection beside the watched progress. A new frame clears
  a shown rejection. The page does not order replies against frames. Since
  beta.88 each watch value is `{ state, cursor, position }`, `position` the
  stream and seq of the last event the key applied, or `null`
  (`@alchemy.run/domain/src/ReadRpcs.ts:31-33`); the page's watch turns a
  missing state into `Option.none()`, which the page shows as `NotStarted`, maps
  `Deleted` to `ReceivedDeletion` and every other state through `toProgress`,
  and ignores the cursor and the position (`toMessage` in
  `watchClientProgress.ts`). On beta.87 local workerd a frame reached the page 2
  to 5 ms before the command's reply (`apps/infra/test/local/www-app.test.ts`, 3
  runs, measured on 2026-11-12 in `live-read.test.ts` before the two files
  merged); on beta.88 the outbox drains from the aggregate's alarm, and the
  order is not measured.
- **No older value overwrites a newer one.** One watch never goes backwards. The
  View object pushes after each of its own commits
  (`@alchemy.run/domain/src/DurableObjects.ts:2897-2908`), the socket sends a
  snapshot only when its version is above its cursor
  (`@alchemy.run/domain/src/Watch.ts:191-212`), and a reconnect resumes from
  that cursor. Replies carry no progress to the page, so they cannot overwrite
  it either.
- **Failures.** `Unauthorized`, `OnboardingForbidden` and
  `AuthenticationUnavailable` end the watch with that typed failure, with no
  reconnect. A socket that closes without an `Exit` reconnects with backoff
  `min(5 s, 100 ms × 2^n)` and resumes; after 8 failed attempts in a row, about
  21 seconds, the watch fails with `RpcClientError`
  (`@alchemy.run/domain/src/Api.ts:1669`, `:1767-1776`), which `toWatchProblem`
  maps to `Unavailable` (`apps/www-app/src/pages/onboarding/problem.ts`). A
  frame the page cannot decode is a defect: the page's watch logs
  `Domain watch defect` at ERROR with the Cause, and the page shows
  `Unavailable` too, though only a reload helps
  (`apps/www-app/src/pages/onboarding/watchClientProgress.test.ts`). The page
  shows each problem with "Try again", which starts the workflow and opens a new
  watch. `Unauthorized` sends the user to sign in.
- **Stopping.** The watch runs while the onboarding page shows and has not
  failed. The signed-in shell keeps the onboarding page alive on its other
  routes, as a bound child (`children` in `apps/www-app/src/LoggedIn.ts`), so
  the page writes its watch Subscription only on the `Onboarding` route
  (`apps/www-app/src/pages/onboarding/OnboardingPage.ts:51-53`). That stops only
  the Subscription; updates and Commands such as the stop link still run, as a
  bound child's do
  (`repos/effect/ai-docs/src/90_ui/02_composition/50_bound-children.ts:105-110`).
  Leaving the page ends the watch, and returning opens a new one. Signing out or
  losing the session removes the signed-in shell and the page with it, which
  also ends the Subscription. `apps/www-app/src/App.browser.test.ts` shows both
  on the browser host, with the watch's own start and end recorded ("the
  progress watch"). Interrupting the watch completes its stop signal and closes
  its socket (`@alchemy.run/domain/src/Api.ts:1789-1799`; inferred, not
  measured).

`apps/infra/test/local/www-app.test.ts` runs the watch on local workerd through
the app origin and the gateway. It follows one workflow from `StartOnboarding`
to `Completed`, resends one step under its id and sees the first reply and no
extra frame, resends another profile under that id and sees the Service die with
`CommandIdReused` and no frame record it, checks a missing session and a foreign
workflow, and checks the 426 (11 of 11 on beta.88, measured on 2026-12-08).

### Show a step before it commits

Each step is optimistic, adapted from Alchemy's
`website/src/content/docs/domain/optimistic-updates.mdx` (in `repos/alchemy`) to
the rule above that progress comes from the watch alone. The onboarding page's
`Action` (`apps/www-app/src/pages/onboarding/model.ts:38-45`) holds the step in
flight, and `workflow` still holds only watched progress.

| `Action`                            | When                                           | The page shows                                 |
| ----------------------------------- | ---------------------------------------------- | ---------------------------------------------- |
| `Predicting { intent }`             | Sent, no frame has recorded the step           | The screen the step leads to, buttons disabled |
| `Sending { intent }`                | Sent, a frame has recorded the step            | The watched step, buttons disabled             |
| `Confirming { intent }`             | The reply succeeded before the recording frame | The screen the step leads to                   |
| `Refused { problem }`               | The step was rejected                          | The watched step and why                       |
| `Unconfirmed { intent, commandId }` | The reply was lost (`OnboardingUnavailable`)   | The watched step and "We could not confirm…"   |

- **A prediction ends at the first frame that records its step,** which confirms
  or corrects it. `isRecorded` in `update.ts` reads the profile, the terms date
  or the submit date. An earlier frame, already in flight at the click, updates
  `workflow` and keeps the prediction. The prediction is a screen, not progress:
  the Submit screen shows "Just now" for the terms until the frame brings the
  recorded date.
- **A reply that beats its frame keeps the prediction,** so the page does not
  flash back to the old step. Alchemy's guide confirms from the stream for the
  same reason.
- **A step opens only when the watch lists it.** `canTake` in `model.ts` allows
  a step while no step is in flight and the watched progress lists it in `next`.
  The update refuses any other, and the view disables its button. So the terms
  button on a predicted Terms screen stays disabled until the frame with the
  profile arrives, and a predicted Submit screen always has a profile to show.
- **A rejection rolls back.** Nothing was shown as committed, so the page shows
  the watched step and the rejection's message.
- **A lost reply rolls back too,** because the write is uncertain, but keeps the
  intent and its id. Frames that do not record the step and a restarted watch
  keep them. A frame that records the step ends them, whichever device wrote it,
  and so does taking a different intent. Taking the same step again with the
  same intent resends under that id; if the first attempt landed, the aggregate
  returns its receipt. An edited profile is a new intent and gets a new id,
  because a resend would return the first profile's receipt and drop the edit.

## 4 Read the account status on /api/me

`GET /api/me` returns
`{ "userId": "…", "role": "client", "status": "created" }`. `status` is
`created` from sign-up and `onboarded` once the `AccountWrite` policy's
`MarkOnboarded` lands. Submit replies before that, so `/api/me` can still show
`created` right after a `finishing` reply. Read the workflow until it is
`Completed`; from then on `/api/me` shows `onboarded`, because the policy
completes the workflow only after `MarkOnboarded` succeeds.

Only the auth Worker's `MarkOnboarded` RPC writes `status`, and only with the
account write key. `composeAuth` binds that key to the auth and Onboarding
Workers, never to the gateway, so the gateway's `Auth` binding cannot complete
the write even though it reaches the same native `call`. The Onboarding Worker
verifies the session cookie itself, so the gateway cannot drive another user's
workflow, or reach `MarkOnboarded` through Submit, without that user's cookie.
The gateway still carries each user's cookie in transit, so gateway code can act
as any user who sends it a request. The authentication guide's "Account status"
covers the key check. Nobody can set `status` through Better Auth's public or
admin API either:

- A `status` in the sign-up body is ignored, and the user starts as `created`.
- `POST /api/auth/update-user` with `status` answers 400 `FIELD_NOT_ALLOWED`,
  because the field is declared `input: false`.
- Every `/api/auth/admin/*` route answers an empty 404 over HTTP, even to a
  `superadmin`, because the auth Worker serves only the routes in
  `apps/backend/src/auth/PublicAuthRoutes.ts`. The Worker's own server calls to
  the admin `update-user` and `create-user` APIs with `data.status` still answer
  400 `FIELD_NOT_ALLOWED`: a `hooks.before` in
  `packages/auth/src/AuthOptions.ts` rejects them.

A disabled account is not a status. It is Better Auth's ban, which blocks
sign-in and revokes sessions.

## 5 Know where state lives

| State                       | Where                                                                                                                                                                                                                                         | Written by                                                                        |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| Events, state and receipts  | The storage of the client's object `Onboarding.ClientOnboardingAggregate/<userId>` in the class `Onboarding.Domain`, with a retention index row beside each receipt                                                                           | Domain, on each accepted command                                                  |
| Pending deliveries (outbox) | The same object's storage, with the drain's alarm callback job, scheduled in the same transaction                                                                                                                                             | Domain, in the command's storage transaction                                      |
| Deduplication and inbox     | The storage of each of the client's six policy objects, `Onboarding.AccountWritePolicy/ClientOnboarding/<userId>` through `Onboarding.CaseErasurePolicy/…` (section 1), with a retention index row beside each `seen:` marker; none is pruned | Domain, on each delivery                                                          |
| Scheduled commands          | The client's aggregate object's alarm callbacks, one job per name, a `scheduled:<name>` token and an `armed:<name>` arming beside each                                                                                                        | Domain, when a policy schedules                                                   |
| Backfill registration       | The `registered` flag and `bf:id` of the aggregate, the View key and each policy object, after a deletion their `bf:unlisted` mark, and their rows in `Onboarding.DomainDirectory`                                                            | Domain, after the instance's first accepted commit, outside its exclusive section |
| Account status              | `user.status` in Postgres                                                                                                                                                                                                                     | The auth Worker, on `MarkOnboarded`                                               |
| Email address               | `user.email` in Postgres only, read per reminder through `GetContact`                                                                                                                                                                         | Better Auth, at sign-up                                                           |

Domain keeps the aggregate's events, its current state and version, and a
receipt per command id through the Durable Object storage API, and commits them
with the outbox rows in one storage transaction (`commitOnce` and `persist` in
`@alchemy.run/domain/src/DurableObjects.ts:1613-1656`, `:1741-1760`). An
accepted command that records no events still writes its state, version and
receipt; a rejected command, and a command id that already has a receipt, write
nothing (`:1614-1618`, `:1633`). Since beta.88 the receipt holds the reply, the
event count and a fingerprint of the command, and its events are read back from
the log (`@alchemy.run/domain/src/Platform.ts:323-352`). Both Onboarding entries
keep every receipt and delivery mark: beta.88 would otherwise prune receipts
after 30 days and policies' `seen:` markers after 7, which `reapply` reads
(`apps/backend/src/onboarding/onboardingPlatform.ts`; pinned by
`apps/backend/test/onboarding/onboardingPlatform.test.ts`, measured on
2026-12-08). Its alarm callbacks keep a table of their own. The `ClientProgress`
View keeps, in its own object per client, a snapshot of the same state with its
checkpoint and an input log of every event it applied, the profile of each
`ProfileSaved` included, until an erase deletes them
(`docs/guides/personal-data.md` row O12). Nothing here uses Drizzle or the
Durable Object SQLite migrations in `packages/db`.

These objects select the `eu` jurisdiction.
`apps/backend/src/onboarding/worker.ts` builds both deployable entries on
`onboardingPlatform`,
`DomainCloudflare.layerDurableObjects({ jurisdiction: "eu", retention })`
(`apps/backend/src/onboarding/onboardingPlatform.ts:13-20`). The option is
upstream since beta.85, in `@alchemy.run/domain` since beta.86
(`repos/alchemy/packages/domain/src/Cloudflare/index.ts:689`); under beta.84 it
came from Pourover's patch (`docs/guides/domain-jurisdiction-patch.md` section
1). On 2026-11-02 the deployed placement gate,
`apps/infra/test/domain-placement.test.ts`, passed on Cloudflare: each of its
fixture's nine Domain classes read `jurisdiction: "eu"` from inside its own
object, under the queue-and-jurisdiction patch (`be570648…`, jurisdiction guide
section 2). That shows Cloudflare's routing as the runtime reports it, not a
server's location. After the erasure hunks changed the patch, the gate passed
again on 2026-11-06, at commit `7d112d939f`, under the beta.84 patch
`6f65fa35…`. On beta.86, whose patch is `45136cf2…` and whose classes carry the
model's name, it passed again on 2026-11-13, at `8ca6b4b91b`. beta.87 re-created
the patch as `c18af836…` with the same hunks, and dropping one retired hunk
group, every other hunk byte for byte, gave `4a45363c…`. beta.88 moves every
object into one class per model, `Onboarding.Domain` here, and its patch is
`56630788…`; the gate was moved to observe each block by the label in its
object's name, compiled but not run, so it is due again (jurisdiction guide
section 7). Its fixture model has one View, `CounterTotal`, so it checks a View
route, `Counters.CounterTotalView`
(`apps/infra/test/local/domain-jurisdiction/model.ts:203`), but not
`Onboarding.ClientProgressView` itself, the migration Workflow or the
`DomainDirectory`, which it does not list. Local workerd ignores the option. An
object never moves after it is created, and the same name in another
jurisdiction addresses a different object
(`@alchemy.run/cloudflare/src/Workers/DurableObject.ts:86-100`). So a stage that
deployed the unrestricted entry and then deploys this one starts on new, empty
objects and orphans the old ones; the stage cutover gate in the jurisdiction
guide (section 7) runs first.

## 6 Recover from a failed account update

Submit and the account update run in this order:

1. Submit commits `OnboardingSubmitted`, the outbox row and the drain's alarm
   job, due at once, in one storage transaction. The workflow is now
   `Finishing`, and Submit replies `finishing`.
2. The aggregate's alarm runs the drain, which delivers the event to the
   client's `AccountWrite` policy object; the policy's own inbox alarm runs it
   (on the in-process host 1 and 2 ms after the commit; on local workerd the
   first write began 115 ms after it, measured on 2026-12-08).
3. `AccountWrite` schedules `RecheckAccountWrite` on the client's aggregate, due
   2 minutes after the event's commit, with command id `recheck:<seq>`.
4. `AccountWrite` calls `MarkOnboarded` on the auth Worker with the account
   write key, with a 4-second deadline. The auth Worker checks the key and moves
   `user.status` to `onboarded` only from `created` or `onboarded`.
5. `AccountWrite` sends `CompleteOnboarding`, whose command id is derived from
   the triggering event, so a repeat records nothing. The workflow is now
   `Completed`.
6. The recheck fires 2 minutes after the commit and records nothing in
   `Completed`.

If step 4 fails with `AccountUpdateFailed` or `AccountWriteConfigurationFailed`,
the policy dies, and Domain delivers the event again. That covers an unreachable
auth Worker, a failed Postgres write, a refused or missing account write key and
the deadline. An unknown user, or a status that cannot move to `onboarded`
(`AccountNotOnboardable`), depends on the Onboarding Worker's
`ACCOUNT_RESOLUTION` binding. Without it, the default, it retries like the
others. With `record`, the adapter answers `AccountNotWritable`, and the policy
sends `RequireAccountResolution`, which saves `ResolutionRequired` before the
delivery is acknowledged. The aggregate, not the adapter, holds the writer
authority: `RequireAccountResolution`, `RetryAccountResolution` and
`AbandonAccountResolution` reject with `AccountResolutionDisabled` unless their
sender provides an `AccountResolutionAuthority` of `record`. The policy provides
the Worker's parsed value, so a refused resolution fails the delivery, which is
redelivered rather than acknowledged. A send that fails before its commit, or
whose answer is lost after it, is redelivered the same way; the redelivery finds
the saved resolution and writes no more through the queue's retry and a
rolled-back restart (measured on the in-process host's virtual clock across a
`HostProcess` restart, not on workerd, in
`apps/backend/test/onboarding/account-resolution-faults.test.ts`; measured on
local workerd until 2026-11-30, in the file of `apps/infra/test/local` it
replaced). From then on no recheck, Submit or completion acts on that attempt,
and the policy starts no write for it, because it reads the current state before
it schedules or calls auth. The recheck still fires 2 minutes after the submit
and starts no write (measured on the in-process host's virtual clock, not on
workerd, in `apps/backend/test/support/InProcessCloudflare.test.ts`, "record:
the 2-minute recheck fires at 120 s for an attempt that required resolution, and
no write follows it"). A model rebuilt under `retry` on that storage writes the
account no more when that recheck fires through it (measured on
`Domain.InMemory`, not across a workerd restart, in
`apps/backend/test/onboarding/ClientOnboardingApi.test.ts`, "rebuilt under retry
on the storage where record required resolution"). `Domain.InMemory` fires a job
through the build that armed it, so the case arms the same name at the same time
from the rebuilt model, as Cloudflare fires a stored job into the code deployed
now. A plant in which the recheck records for any `Finishing` attempt and
`AccountWrite` writes again unless the setting is `record` turns it red;
changing `AccountWrite` alone does not, because the recheck records nothing for
a resolved attempt. A call already running when the outcome changes still
finishes; its result records nothing. Retry and Abandon have one entry point,
the owner's private maintenance command, `ResolveAccountResolution` on
`ClientMaintenanceApi` (`docs/guides/client-maintenance.md`). It is off by
default, so on a stage without it a recorded resolution waits. Every queued
delivery of the old attempt is skipped once a retry starts a new one.
`MarkOnboarded` is safe to repeat. The schedule, read from Alchemy's source:

- Since beta.88 a queue drains only from its own alarm callback. A commit
  schedules the drain at once, with its rows as progress, so a drain staged
  inside another alarm pass starts with no attempts. A claim stores a recovery
  wake 2 seconds ahead. A failed callback runs again 2 seconds after it ends,
  doubling for 12 attempts, then hourly
  (`repos/alchemy/packages/alchemy/src/Workers/Workerd/AlarmCallback.ts:41-51`,
  `:335-358`). A drain that finds the lease held reschedules itself at the
  lease's expiry, and the scheduler takes the later of the requested time and
  its retry time (`:373`). The in-process host measures each: a failed write is
  retried 2 and then 4 seconds after each failure, and a reminder committed in
  its own alarm pass, while another drain holds the outbox lease, starts its
  drain with no attempts and mails at the lease's expiry
  (`apps/backend/test/support/InProcessCloudflare.test.ts`, "fast: …" and "a
  reminder's commit in its alarm pass, …", measured on 2026-12-08). The policy
  inbox is a separate queue with its own callback and lease. On beta.85 to
  beta.87 a commit staged a 10-second backstop and started a kick at once, and a
  failed callback retried from 30 seconds for 8 attempts.
- These times describe retry scheduling, not a deadline for recovery. A job that
  keeps failing parks and retries hourly with no end, logging
  `Durable Object alarm callback parked` once
  (`repos/alchemy/packages/alchemy/src/Workers/Workerd/AlarmCallback.ts:156`).
  Without `ACCOUNT_RESOLUTION=record`, an account that can never be onboarded,
  such as a deleted user, stays on this hourly retry.

**The queue's lease ownership.** Upstream beta.88 reschedules a busy drain at
the lease's expiry, which the beta.84 to beta.87 patch did itself, but still
deletes a processed row and the lease without asking whose lease it is. The
registered `@alchemy.run/domain` patch keeps three checks
(`docs/guides/domain-jurisdiction-patch.md` section 5), and starts a new run at
once when a drain finds its lease deleted rather than taken.

The drain checks lease ownership before starting each row and before deleting
it. A stale drain cannot acknowledge a successor's work or clear its lease.
Already-started external calls can still finish after losing ownership, so
`MarkOnboarded` and mail must remain safe to repeat. The patch reads old numeric
and structured leases, but still writes numeric leases. Structured writes stay
disabled until the documented rollout condition is met.

**The recheck remains.** Step 3 provides a second recovery path. While
`Finishing` holds a `Pending` attempt it records `AccountWriteRechecked` under
that attempt, which the policy handles; after completion, a resolution or an
abandonment it records nothing. Its name includes the event sequence, so it has
one trigger, and a redelivered event repeats the same arming, which leaves the
job as it is, pending or already fired, and still makes its write: a redelivery
after the recheck fired makes one more write attempt and no second recheck
(`packages/onboarding/test/AccountWrite.test.ts`, measured). The queue's own
retries can recover before the recheck fires. The slow-write test asserts
completion without a resubmit: a write that outlives its claim's 2-second
recovery wake runs once, and when it fails after 12 seconds it is written again
2 seconds later (measured on 2026-12-08). A delivery that arrives after its
attempt stopped being pending schedules and writes nothing, because the policy
reads the current state first.

**What was verified.** `redelivery.test.ts`'s fast case is the local workerd
smoke of the whole path: an account write that fails twice is redelivered by the
real alarm, with the callback backoff, until the workflow completes; its claims
came 115 ms, 2,136 ms and 6,152 ms after the commit (measured on 2026-12-08).
`queue-faults.test.ts` loses an answer after a real policy receive commits, then
replaces workerd over the same storage; its saved inbox row and alarm complete
the workflow by the callback's retry, at least 2 seconds later and before the
recheck, with no second Submit (measured on 2026-12-08). Its View-outbox case
holds the View's delivery until workerd resets the policy, and the row is taken
again at least 25 seconds after the fault (measured on 2026-12-08). A delivery
whose handler hangs outside `blockConcurrencyWhile` holds its object's alarm
until the runtime ends it, so nothing else on that object runs meanwhile
(measured on local workerd); the account write, erasure and reminder deliveries
bound themselves, and a per-row deadline in the patched queue is proposed, not
built. Two overlapping 12-second failures, a takeover after 75 seconds, whose
holder acknowledges its own row or releases its own lease and is never run twice
at once, a stale owner, whose lease another drain takes, foreign, structured and
corrupt stored leases, a refused reschedule, a failed lease release, and a
retried drain whose row and lease release both fail and are logged in one Cause,
are covered by the overlap, takeover, stale owner, stored leases and cleanup
Cause cases in `apps/backend/test/support/InProcessCloudflare.test.ts`, on the
in-process host, which runs the patched queue over Alchemy's alarm scheduler on
a virtual clock in Vitest, not on workerd. These are local results, not
production deployment proof. On beta.85 and beta.86 each queue file passed when
it ran alone (measured on 2026-11-11 and 2026-11-13), and full `test:local` runs
on 2026-11-11 failed `queue-faults.test.ts`'s lost-answer case on beta.84 and
beta.85 in ways not explained.

Installing the patch does not wake an object already stuck without an alarm.
Such an object needs a separate recovery operation. A client Submit while
`Finishing` still stages a repeated submission in this revision, but automatic
recovery of the tested overlap no longer depends on that extra command.

`user.status` and the workflow converge on `onboarded` and `Completed`. While a
delivery is pending, `/api/me` may already show `onboarded` while the workflow
is still `Finishing`, because the write landed and its completion did not.

To find a failure, search the Worker logs:

- `Account update failed` (WARN) on the Onboarding Worker, with
  `operation=MarkOnboarded` and the failure's tag: `AccountUpdateFailed` from
  the auth Worker, `RpcClientError`, or `TimeoutError` when the 4-second
  deadline passed.
- `Account write configuration failed` (ERROR), with `error=AccountWriteRefused`
  when the auth Worker refused the key or `AccountWriteKeyMissing` when the
  Onboarding Worker has no usable `ACCOUNT_WRITE_KEY`. Repair the key; the
  redelivery then lands.
- `Account not writable` (WARN), with `reason=missing-user` or
  `disallowed-status` and `resolution=record` or `retry`, which says whether the
  workflow recorded it or keeps retrying.
- `Account resolution setting invalid` (WARN), once at init, when
  `ACCOUNT_RESOLUTION` is bound to anything but `retry` or `record`.
- `Account write delivery timed out` (ERROR) on the Onboarding Worker, with
  `userId`, `domain.seq` and `domain.event`, when one delivery ran for 50
  seconds (`DeliveryDeadline`). The policy then dies and is redelivered.
- `Reminder delivery timed out` (ERROR) on the Onboarding Worker, with `userId`,
  `stage`, `deliveryKey`, `domain.seq` and `domain.event`, when one reminder
  delivery ran for 9 seconds. The policy then dies and is redelivered.
- `Durable Object alarm callback failed` and
  `Durable Object alarm callback parked` on the Onboarding Worker, from Domain's
  retries.
- `Account write key invalid` on either Worker, once at init, when the bound
  `ACCOUNT_WRITE_KEY` fails the contract's `AccountWriteKey` schema, including
  when it is empty.
- `Account write refused` on the auth Worker, with `reason=mismatch` (the keys
  differ, as during a rotation) or `reason=unconfigured` (the auth Worker has no
  usable key).
- `Account not onboardable` on the auth Worker, with `operation=MarkOnboarded`
  and `reason=missing-user` or `reason=disallowed-status`.
- `Account update failed` on the auth Worker, with `stage=context`, `write`,
  `read` or `result`, and the cause redacted.
- `Actor lookup failed` on the Onboarding Worker or the gateway, with
  `operation=GetActor` and the error tag, when a session check failed, or
  `error=TimeoutError` when the auth Worker had not answered within 4 seconds.
- `Forward failed` on the gateway, with `binding=Onboarding`, when the gateway
  could not reach the Onboarding Worker.

Domain traces each command as `Domain.decide`, and the policy and the External
System call as `Domain.policy` and `Domain.external`. Cloudflare starts a new
trace per Worker or Durable Object event, so one Submit shows as several traces;
search them by `domain.correlation_id`.

## 7 Run the deployed test

`apps/infra/test/onboarding.test.ts` deploys its own `PvOnboardTest` stack
through `composeTestStack` (`apps/infra/test/composeTestStack.ts`). It calls
`composeAuth` with `RecordingAuthWorker` and `RecordingOnboardingWorker`, and
binds `REMINDER_OFFSETS` to the Onboarding Worker as
`{"12h":15,"1w":45,"1m":60,"churnGrace":15,"expireAfterChurn":60}` (packed by
`reminderOffsetsBinding`, `apps/infra/test/composeTestStack.ts:19-25`), so
reminders fire 15, 45 and 60 seconds after the last activity, churn 75 seconds
after it, and a churned workflow expires 60 seconds after its churn. The stack
holds a PS-DEV branch off `prod`'s database, its own `AuthRuntimeRestricted`
role and `AuthHyperdrive`, the gateway, auth and Onboarding Workers with
Domain's Durable Objects, the `www-app` Website, and the `MailRecords` and
`ReminderRecords` KV namespaces. The recording Onboarding Worker writes each
reminder to `ReminderRecords` under `<to>/<ISO time>/<messageId>` and sends
nothing. `awaitRecordedReminders` in `apps/infra/test/Scenario.ts` lists `<to>/`
once a second, for up to 90 seconds, until enough reminders are visible, and
decodes each with `RecordedReminder`. The keys sort by record time. An Alchemy
`Action`, `OnboardingScenarios`, acts like a browser against the gateway, as
`AuthScenarios` does for the authentication test. It talks to onboarding through
`ClientOnboardingApi`'s typed client, built by `openOnboarding` in
`apps/infra/test/Scenario.ts` over `Domain.protocolWebSocket`. Its commands and
reads go over HTTP with the browser's cookie jar and `Origin`, and read the
`ClientProgress` View, with `atLeast` the receipt of the command they follow so
the View has applied it, and its live reads open a WebSocket whose upgrade
carries the same cookie (`@alchemy.run/domain/src/Api.ts:1701-1707`,
`:1786-1800`). Each client's first call retries transport failures for up to 30
seconds, because a fresh deploy can briefly serve a placeholder script. Every
call is recorded as encoded JSON, `{ ok }` or `{ refused }`, so each case
asserts a literal or a tag. The ten scenarios run concurrently, each with fresh
users, and eleven cases check them:

1. **Forward.** The journey's first read answers `null`, because the View holds
   no state for a key before its first event, and its first command answers from
   the stream `ClientOnboarding/<userId>`, so the gateway reached this client's
   aggregate on the Onboarding Worker.
2. **Journey.** A fresh client reads no state, and `/api/me` shows `created`.
   They start onboarding, save a profile, accept the terms twice, and submit.
   Submit replies `finishing`. Reading once a second for up to 60 seconds
   reaches `Completed`, `/api/me` then shows `onboarded`, and a second Submit
   replies `completed`.
3. **Resume.** A client saves a profile and accepts the terms on one session. A
   second password sign-in reads `ReadyToSubmit` with the same
   `termsAcceptedAt`.
4. **Out of order.** Submitting after only a profile fails with `StepNotAllowed`
   and the current progress, and a later read shows `NeedsTerms`.
5. **Cross user.** A second client reads the first one's workflow and saves a
   profile to it. Both fail with `OnboardingForbidden`, and the owner's state is
   unchanged.
6. **Client command id.** The owner saves a profile under its own
   `makeClientCommandId` id, and a resend under that id with another profile
   returns the first reply. Another client's replay of that id, and the owner's
   send under `churn:1`, fail with `ClientCommandIdRefused`. The workflow stays
   `NeedsTerms` with the first profile.
7. **Anonymous.** Every call fails with `Unauthorized` without a session. The
   Onboarding Worker has no URL.
8. **Superadmin.** A user promoted to `superadmin` gets `OnboardingForbidden`
   from a read and from Submit. Setting either `status` or `name` through
   `/api/auth/admin/update-user` answers an empty 404. `/api/me` stays
   `created`.
9. **Reminders and churn.** A client starts onboarding and does nothing else.
   Three reminders reach `ReminderRecords`, addressed to the client, with the 12
   h, 1 w and 1 m subjects in that order, each recorded no earlier than its
   offset after `startedAt`. The workflow then reads `Churned`, no earlier than
   75 seconds after the start, resuming `NeedsProfile` at the start's
   generation, and no fourth reminder exists. `StartOnboarding` then replies
   `in-progress`, the state carries a later generation, and a new 12 h reminder
   follows, no earlier than 15 seconds after `churnedAt`.
10. **Stop.** After the first reminder is visible, `StopReminders` replies
    `in-progress` and the state shows `reminders: "stopped"`. The workflow still
    churns on time, keeping `stopped` in `resume`. Thirty seconds after churn,
    past the 1 w and 1 m times, the only recorded reminder is the first.
11. **Activity resets the clock.** A client starts, waits 8 seconds and saves a
    profile, which starts a later generation; the View shows the save's
    generation above the start's. beta.86 serves no aggregate event stream on
    the Api, and a `ReminderDue` changes no state, so the scenario reads
    reminders from `ReminderRecords` alone. Thirty seconds after the first
    record is visible, the listing holds exactly one 12 h reminder, addressed to
    the client, recorded at least 15 seconds after the earliest the save could
    commit. A record carries no generation, so a 12 h reminder of the start's
    generation mailed 8 or more seconds late would pass this check; the story
    and unit tests of `RemindClient` cover the generation guard. The window ends
    before the save's 1 w reminder; the start's 1 w and 1 m timers fall outside
    it.

The cases bound each time from below only. A reminder or churn that comes late
still passes, within the scenario's time limit.

**Times are compared on Cloudflare's clocks.** `startedAt`, `churnedAt` and each
event's envelope `at` come from the aggregate's `now`, and `recordedAt` from the
recording Worker when it writes the record. The test machine's clock only
measures the 8-second wait and the observation windows.

The superadmin scenario promotes its user with one Drizzle `UPDATE` on the test
branch, connected as the stack's `AuthRuntimeRestricted` role. The role's
connection URL reaches the Action as its input, so the stack state holds it. The
same value is already in that state as the role's attributes.

**When the Action starts.** `OnboardingScenarios` takes `deployedWorkers`, the
`workerName` of the gateway, auth and Onboarding Workers, beside the gateway and
Onboarding URLs. An Alchemy `Action` waits until every resource its input
references has finished deploying, whichever attribute the input reads. The
gateway binds the auth and Onboarding Workers, the Onboarding Worker binds the
auth Worker, and the auth Worker reads the gateway's URL. That is one dependency
cycle, so each of the three deploys against the others' placeholder scripts, and
a deployed gateway says nothing about the auth Worker. Naming every Worker in
the input makes the scenarios start only after all three are deployed. The
authentication guide, section 7, lists the Alchemy sources.

Before the first run:

- The account is on Workers Paid (authentication guide, section 3).
- `prod` is deployed, so `prod`'s `Database` exists in Alchemy's state. The test
  stage is `dev`, and `dev` branches from that database.

Then run:

```sh
NO_DESTROY= pnpm run test:deployed test/onboarding.test.ts
```

The eleven cases are the acceptance gate for client onboarding. The expected
result is `11 passed`.

- `NO_DESTROY=` sets the flag empty in the shell for this run. The test reads
  the flag through Alchemy's configuration when its `afterAll` hook runs.
  Alchemy reads the shell first and then `apps/infra/.env`. Any non-empty value
  in either place, including `0` or `false`, keeps the stack. An empty shell
  value counts as unset, so it does not override the file. The stack is
  destroyed only when `NO_DESTROY` is absent or empty in both.
- Set `NO_DESTROY=1` to keep the stack for inspection. Its branch is billed
  until a run with the flag absent or empty in both places destroys it.
- Never run the same file twice at once. Both runs share one stack state and
  race on the same branch.
- Run the deployed files one at a time. `pnpm run test:deployed` with no file
  runs this test, `auth.test.ts` and the database guide's grant suites at once,
  and skips `test/local/`. Runs that overlapped another file saw intermittent
  auth Worker database errors, which surfaced here as
  `AuthenticationUnavailable`, and runs of this file alone passed all eleven
  cases (measured on 2026-10-29). The cause is not yet diagnosed; the database
  guide, section 3, has the evidence.
- Each scenario has 240 seconds and each recorded link 90 seconds, as in the
  authentication test. Reminders and churn have 420 seconds and Stop has 360,
  because each waits for churn after a sign-up. A failed step becomes that
  scenario's outcome, and its vitest case fails with the step, the status and
  what to check next.
- Reminders and churn needs about 3 minutes after its sign-up: 75 seconds to
  churn, 15 more to the new reminder, and KV's visibility delay on each read
  (estimated, not yet measured). Creating the database branch took about 2
  minutes on an earlier deploy (measured).
- Stop assumes the first reminder becomes visible within 30 seconds, before the
  1 w reminder is due at 45 seconds. A slower KV read lets the 1 w reminder in
  before `StopReminders`, and the case fails with two recorded reminders.
- No deployed case proves the account-write watchdog. That needs an account
  write that outlives its claim's 2-second recovery wake. The recording auth
  entry passes only its mail to `composeAuthWorker`, so slowing `MarkOnboarded`
  would mean changing the production auth Worker. The slow case of
  `apps/backend/test/support/InProcessCloudflare.test.ts` holds a first attempt
  for 12 seconds, then fails it, and observes the queue's retry complete it to
  `Completed` without a resubmit, on the in-process host's virtual clock in
  Vitest, not on workerd.
- `pnpm test` and `pnpm check` skip deployed tests.

`pnpm --filter @pourover/infra test:local` runs the redelivery test on local
workerd instead. It hosts the real model and middleware in a fixture Worker,
`apps/infra/test/local/redelivery/worker.ts`, with a scripted `AccountStatus`
and an `ActorLookup` that reads the user from a `session=<userId>` cookie. Its
four cases cover a fast-failing account write redelivered by the real alarm, an
aggregate's and a View's outbox delivery that hangs until workerd resets the
policy, and rows a policy committed before it crashed, which reach the restarted
instance; the other queue fault cases in section 6 run on the in-process host.
The command also runs the lost-answer/process-replacement fixture in
`apps/infra/test/local/queue-faults.test.ts`. A single-file run uses
`pnpm --filter @pourover/infra exec vitest run test/local/queue-faults.test.ts`;
passing a path to `test:local` adds a filter alongside the existing local-suite
filter and can run the whole suite.

`pnpm check` runs `apps/infra/test/node/Scenario.test.ts` in Node, without a
stack. It checks that `openOnboarding` and the app's `Onboarding` service send
commands with the browser's cookie and `Origin`, and that `watchProgress` waits
for `completed` and counts equal frames in a row once.

## 8 Tear it down

A normal run destroys its stack. After a kept or interrupted run, run the test
again with the flag empty, then check that nothing remains:

```sh
pnpm exec alchemy state ls --backend cloudflare --recursive PvOnboardTest
```

An empty list or `path does not exist` means nothing is recorded. The listing
reads Alchemy's state only. Rows ending in `/output`, `/OnboardingScenarios`,
`/AppSchema` and `/BetterAuthSecret` are local-only. Rows ending in
`/DatabaseBranch`, `/AuthRuntimeRestricted`, `/AuthRuntimeGrants`,
`/AuthHyperdrive`, `/Api`, `/Auth`, `/Onboarding` and `/MailRecords` correspond
to cloud resources. Confirm in the dashboards:

- PlanetScale lists no branch named `pvonboardtest-*`.
- Cloudflare lists no Hyperdrive or Worker whose name starts with
  `pvonboardtest-`. Alchemy lowercases these names.
- Cloudflare lists no KV namespace whose title starts with
  `PvOnboardTest-MailRecords-dev-`. Alchemy keeps the stack name's case in KV
  titles.

Destroying a stage deletes its Onboarding Worker with `force: true`
(`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:1009`), and its Durable
Objects' stored workflows go with it (inferred; not measured). `user.status`
stays in Postgres. `pnpm teardown stage --stage dev --confirm dev` destroys a
kept test stack on `dev` with the rest of the stage and proves it gone; tearing
down `prod` is `pnpm teardown prod`, in the database guide, section 4.

## 9 Know what it costs

Onboarding adds no fixed monthly fee beyond Workers Paid and the existing
database. On 2026-10-26, Workers Paid included, each month, 1 million Durable
Object requests, 400,000 GB-s of duration, 25 billion SQLite rows read, 50
million rows written and 5 GB-month of stored data.

Each client has up to four small objects, one
`Onboarding.ClientOnboardingAggregate`, one `Onboarding.AccountWritePolicy`, one
`Onboarding.RemindersPolicy` and, once a reminder is due, one
`Onboarding.ReminderDeliveryPolicy`, and one row in a shared
`Onboarding.DomainDirectory` object, written after the first accepted commit. A
step is one Durable Object request; one that records an event writes it with the
state and a receipt. Each activity also delivers to
`Onboarding.RemindersPolicy`, which schedules four alarms on the aggregate, each
with a token row, and each alarm fires later as one request that writes a
receipt, whether or not it records anything. A client who finishes in one
sitting still pays for those four wakes per activity over the following month. A
reminder that is due adds a delivery to `Onboarding.ReminderDeliveryPolicy`, a
`GetContact` call and one email. A completing Submit does more: the command, a
delivery to the policy object, the `MarkOnboarded` call, the
`CompleteOnboarding` command, a drain alarm on each object for each hop, and the
recheck 2 minutes later, an alarm on the aggregate that records no event and
writes only its state, version and receipt. A failing account write adds an
alarm wake per retry: 12, 2 seconds apart and doubling, over about two hours,
then one an hour while it stays parked (inferred from the schedule in section
6). At low template traffic this is expected to fit inside the included
allowances (an estimate, not measured). That holds only while the account's
other Durable Object use and the records it keeps leave room. Check the current
figures on
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/).
A deployed test run adds a test branch for as long as it runs, as the database
guide's cost section describes.

## 10 Know the limits

- **Client onboarding only.** `ownWorkflow` accepts only the `client` role.
  Backoffice and staff onboarding come later, as a separate aggregate.
- **A reminder can arrive twice.** A delivery that sent and then crashed before
  its inbox row was deleted sends again (section 2, "Reminder mail").
- **The stop link needs a session.** It points at
  `<app origin>/onboarding?stop-reminders`, and the app sends the stop only
  after the visitor signs in. Reminder mail carries no `List-Unsubscribe`
  header.
- **The reminder copy is a draft,** in English only.
- **Churn is onboarding state only.** `user.status` stays `created` for a
  churned client.
- **Stale timers still fire.** Every activity arms four alarms that Pourover
  never cancels, though beta.85's `unschedule` could (section 2); a stale one
  wakes the aggregate and records nothing (section 9).
- **Recovery has bounded evidence.** The queue patch covers the slow, overlap,
  takeover, stale owner, stored lease and cleanup Cause cases on the in-process
  host and the restart cases on local workerd, in section 6. Production
  behaviour remains unverified, and already-stranded objects need a separate
  recovery operation.
- **A never-onboardable account retries hourly by default.** Until a stage binds
  `ACCOUNT_RESOLUTION=record`, `AccountNotOnboardable` redelivers like any other
  failure, with no end (section 6). With it, the workflow records
  `ResolutionRequired` and stops, and only the owner's opt-in maintenance
  command (`docs/guides/client-maintenance.md`) can retry or abandon it.
- **No stage has cut over to EU placement.** The entries select `eu`, and the
  deployed placement gate passed on 2026-11-06, at commit `7d112d939f`, under
  the beta.84 patch, and again on 2026-11-13, at `8ca6b4b91b`, under the beta.86
  patch. beta.87 and beta.88 re-created the patch under new hashes, and beta.88
  moved every object into one class, so the gate is due again; no stage cutover
  has run (section 5).
- **A Domain wire change breaks open tabs.** beta.85 nests each command's input
  under `input` and sends `watch` values as `{ state, cursor }`, beta.86 removes
  the aggregate read the page used, which the `ClientProgress` View replaces,
  and beta.88 moves the instance id from `target` into the input and adds
  `position` to each View frame. So a tab or a CLI built before one of them
  fails against a newer Worker, and the other way round, until it reloads or is
  rebuilt. The Workers, the www-app and `tools/client-maintenance` deploy from
  one head (`docs/guides/account-case-retention.md` section 11; AGENTS.md
  "Contract evolution").
- **A watch outlives a revoked session.** `Session` runs once, when the socket
  opens, and the context it provides travels with the subscription
  (`@alchemy.run/domain/src/Api.ts:1145-1172`). A session revoked after that
  keeps receiving progress pushes until the socket reconnects. That is accepted
  for progress reads; nothing closes a socket on revocation. beta.88 lets a
  middleware end a live read when its verdict expires (`Domain.setExpiry`), and
  `Session` sets none.
- **Live-read latency is measured only locally.** On local workerd a push
  through the gateway arrives at about the time of the command's reply. Deployed
  latency is unmeasured.
- **Client command ids are scoped, and since beta.88 checked against the
  command.** A client that reuses one of its own ids for a different command or
  input gets `CommandIdReused`, and nothing is recorded. The app never does: it
  mints one id per intent (section 3, "Name a command with its own id"), and
  dies on `CommandIdReused` if it ever did.
- **A lost reply is not retried automatically.** The page shows "We could not
  confirm…" and the user takes the step again under the same id. Alchemy's bank
  example retries a command three times inside the command, then queues it
  (`examples/cloudflare-domain/packages/web/src/Bank.ts:124-143` in
  `repos/alchemy`); Pourover's Service does neither.
- **No offline queue.** Alchemy's offline intents
  (`packages/domain/skills/alchemy-domain/references/frontend.md:161`) are not
  built. An unreachable step shows the same notice.
- **A display name is bounded in code points, not graphemes.** `SaveProfile`
  accepts at most 64 Unicode code points (`DisplayNameInput`,
  `packages/onboarding/src/ProfileInput.ts:8`), so a joined emoji counts one for
  each code point it holds. A longer name saved before the limit still decodes
  (`packages/onboarding/test/mixed-version.test.ts:342`).

### Open investigation: choose the browser deadline from measurements

Recorded 2026-10-31, following the review of
[PR #33](https://github.com/mark-vella/pourover/pull/33). That PR proposes a
20-second deadline for one-shot onboarding and auth calls. Treat 20 seconds as a
provisional UX choice: its suitability for this application is unmeasured. This
is a follow-up plan, not a completed experiment or a new timeout decision.

The browser deadline ends waiting; it does not establish whether a command
committed. Domain's `TRANSIT_RETRY` in
`repos/alchemy/packages/domain/src/DurableObjects.ts` allows 35 retries, backing
off from 100 milliseconds to 2 seconds: roughly a minute of delays, plus time
spent in calls. A command can therefore succeed after the browser shows
uncertainty. A resend with the same `commandId` retrieves the stored receipt if
the first attempt committed. This protects correctness but does not tell us when
to show the uncertainty message.

**Question and decision criteria.** When does continued waiting become less
useful than showing uncertainty and offering a safe retry? Before comparing
deadlines, agree an acceptable rate of uncertainty messages for commands that
commit, and an acceptable waiting budget for unresolved calls. These are product
choices. Do not assume the browser must wait through every backend retry, or
that copying another application's deadline meets these criteria.

**Measurement plan.** Correlate each logical intent by `commandId`, with a
separate attempt identifier for resends. Record the click, Worker arrival,
aggregate commit, receipt received, watch confirmation, deadline expiry,
uncertainty shown, and resend outcome, plus transit retry counts. Measure
durations within each process using its monotonic clock; do not subtract clocks
on different machines without accounting for skew. Distinguish a missing receipt
from missing confirmation: the watch may confirm the step first. Measure
acknowledgement of Submit separately from the account-write policy's later
completion. Evaluate auth operations separately; they do not share this
command-id recovery protocol.

**Experiment cases.** Measure warm objects, verified cold starts, deployment
transitions, and slow or interrupted connections separately. In controlled
tests, delay a commit, delay or lose a reply after commit, force retryable
transit failures, and vary whether the watch confirms before or after the
deadline. Fault injection establishes recovery behavior; deployed observations
establish how often each condition occurs for users.

**Compare candidate deadlines.** For each candidate, report the fraction of
logical intents entering uncertainty, the fraction entering uncertainty that are
observed to commit, time to browser confirmation, waiting saved on unresolved
calls, and resend frequency. Include sample counts, observation windows and
confidence intervals for each condition, and distinguish unique intents from
attempts. Keep observing backend outcomes and watch confirmations after a
browser timeout. An unresolved observation is unknown, not a failed command.
Successful calls alone omit the slow responses the existing timeout cuts off;
evaluating a longer deadline needs controlled runs with a longer observation
window, not an assumption that the missing replies would arrive.

**Correctness checks, independent of the chosen duration.** A retry of the same
intent retains its command id and returns the first receipt without repeating
its committed effects. A changed intent gets a new id. A late timeout must not
turn progress already confirmed by the watch into uncertainty, and a later
confirming frame must clear uncertainty. Exercise both event orderings with
deterministic tests; these are requirements to verify, not claims of existing
coverage.

**Completion evidence.** Produce a measurement report comparing candidate
deadlines against the agreed criteria, then validate the selected policy on
fresh observations, including cold starts and deployments. If no fixed deadline
meets the criteria, evaluate a "taking longer than usual" state before offering
a retry. Keep this investigation open until the report records a justified
choice and its limitations; changing the constant alone does not close it.

## 11 Follow a Submit through the code

`AGENTS.md` keeps a short Submit excerpt and the call path. This section shows
every file on that path, from the domain model to `composeAuth`. The browser's
side, the www-app's `Onboarding` Service, `services.ts`, the watch Subscription
and `SendStep`, is in `AGENTS.md`'s excerpt, and the Website that forwards
`/api/*` is in the authentication guide, section 9. Imports are abbreviated, and
`// …` marks elided code. Read it before changing the onboarding domain, its
middleware or how the stack composes it.

The stored schema and progress projection live in
[ClientOnboardingState.ts](../../packages/onboarding/src/Client/ClientOnboardingState.ts).
Their defaults and attempt types live in
[AccountWriteOutcome.ts](../../packages/onboarding/src/Client/AccountWriteOutcome.ts).
These links own the complete declarations; the excerpt below starts with Submit.
An old `Finishing` record defaults to `Pending` on attempt 1. Its public
progress has `accountWrite: "pending"` and allows Submit. `ResolutionRequired`
and `Abandoned` keep the finishing state, report their outcome and allow no
client steps. Churned progress still comes from its saved resume state.

Screen selection reads the public `accountWrite` field (`finishingScreen` in
`apps/www-app/src/pages/onboarding/screen.ts`). The owner-authenticated
`ClientProgress` watch still sends the full aggregate state, including the
diagnostic reason and attempt. The page's Subscription maps that state through
`toProgress` in the browser; the notices render neither diagnostic field. A
missing or `pending` value keeps the waiting screen. `resolution-required` shows
"Your account setup needs attention" and `abandoned` shows "Account setup
stopped". Neither notice offers an action or sends a command, and the watch
stays open, so a later frame, such as `pending` after a retry or `completed`,
replaces it. A Submit prediction ends at the first finishing frame whatever its
outcome, because that frame carries the submit date (`isRecorded` in
`update.ts`).

[Submit.command.ts](../../packages/onboarding/src/Client/Submit.command.ts) and
[RecheckAccountWrite.command.ts](../../packages/onboarding/src/Client/RecheckAccountWrite.command.ts)
own the repeated-submission and recheck event schemas. Both use `StoredAttempt`,
so old events without an attempt decode as attempt 1. New senders include it.
The complete command list and replay handlers live in
[ClientOnboarding.aggregate.ts](../../packages/onboarding/src/Client/ClientOnboarding.aggregate.ts).

```ts
// packages/onboarding/src/Client/Submit.command.ts (the command and its events)
export class OnboardingSubmitted extends Domain.Event("OnboardingSubmitted", {
  at: Schema.DateTimeUtc,
}) {}

export class SubmissionRepeated extends Domain.Event("SubmissionRepeated", {
  at: Schema.DateTimeUtc,
  attempt: StoredAttempt,
}) {}

export class Submit extends Domain.Command("Submit", {
  input: { userId: UserId }, // the instance; the aggregate's keyOf reads it
  middleware: [Session],
  events: [OnboardingSubmitted, SubmissionRepeated, OnboardingResumed],
  rejects: [OnboardingForbidden, StepNotAllowed],
  reply: Progress.fields,
}) {}

// packages/onboarding/src/Client/ownWorkflow.ts (the identity check)
export const ownWorkflow = (id: UserId) =>
  Effect.flatMap(Effect.service(CurrentActor), (actor) =>
    actor.role === "client" && actor.userId === id
      ? Effect.void
      : Effect.fail(OnboardingForbidden.make({})),
  );

// packages/onboarding/src/Client/ClientOnboarding.aggregate.ts (the aggregate)
export class ClientOnboarding extends Domain.Aggregate("ClientOnboarding", {
  id: UserId,
  state: ClientOnboardingState,
  initial: NotStarted.make({ reminders: "active" }),
  commands: [
    StartOnboarding,
    SaveProfile,
    AcceptTerms,
    Submit,
    StopReminders,
    CompleteOnboarding,
    RecheckAccountWrite,
    RequireAccountResolution,
    RetryAccountResolution,
    AbandonAccountResolution,
    RemindClient,
    ChurnClient,
    // …ExpireWorkflow, the case, deletion and reapply commands
  ],
  keyOf: (command) => command.userId, // every command names its workflow
  decide: {
    // …StartOnboarding, SaveProfile and AcceptTerms
    Submit: Effect.fn(function* (state, _command, { id, now }) {
      yield* ownWorkflow(id);

      // resuming decides on Churned's resume and prepends OnboardingResumed.
      return yield* resuming(state, now, (current) =>
        Match.valueTags(current, {
          NotStarted: () => refuse("submit", state),
          NeedsProfile: () => refuse("submit", state),
          NeedsTerms: () => refuse("submit", state),
          ReadyToSubmit: () =>
            Effect.succeed([OnboardingSubmitted.make({ at: now })]),
          // Repeats only a pending account write, under its attempt.
          Finishing: ({ accountWrite }) =>
            Effect.succeed(
              Predicate.isTagged(accountWrite, "Pending")
                ? [
                    SubmissionRepeated.make({
                      at: now,
                      attempt: accountWrite.attempt,
                    }),
                  ]
                : [],
            ),
          Completed: () => Effect.succeed([]),
        }),
      );
    }),
    StopReminders: Effect.fn(function* (state, _command, { id, now }) {
      yield* ownWorkflow(id);

      // wantsReminders: reminders === "active" on a remindable state, or on
      // Churned's resume; false in Finishing and Completed.
      return wantsReminders(state) ? [RemindersStopped.make({ at: now })] : [];
    }),
    // Both record only while the account write is Pending at that attempt.
    CompleteOnboarding: (state, { attempt }, { now }) =>
      isPendingAttempt(state, attempt)
        ? [OnboardingCompleted.make({ at: now })]
        : [],
    RecheckAccountWrite: (state, _command, { now }) =>
      Option.match(pendingAttempt(state), {
        onNone: () => [],
        onSome: (attempt) => [AccountWriteRechecked.make({ at: now, attempt })],
      }),
    // Each refuses with AccountResolutionDisabled unless the sender's
    // AccountResolutionAuthority is "record", then records only for its attempt.
    RequireAccountResolution: Effect.fn(function* (
      state,
      { attempt, reason },
      { now },
    ) {
      yield* writesResolutions;

      return isPendingAttempt(state, attempt)
        ? [AccountResolutionRequired.make({ at: now, attempt, reason })]
        : [];
    }),
    // …RetryAccountResolution and AbandonAccountResolution, from ResolutionRequired at their attempt
    // currentIncomplete is Some only for NeedsProfile, NeedsTerms or
    // ReadyToSubmit at this generation.
    RemindClient: (state, { stage, generation }) =>
      Option.exists(currentIncomplete(state, generation), wantsReminders)
        ? [ReminderDue.make({ stage, generation })]
        : [],
    ChurnClient: (state, { generation }, { now }) =>
      Option.isSome(currentIncomplete(state, generation))
        ? [Churned.make({ at: now })]
        : [],
  },
  evolve: {
    // …ProfileSaved and TermsAccepted; SubmissionRepeated and
    // AccountWriteRechecked keep Finishing unchanged
    OnboardingSubmitted: (state, { at }) =>
      Match.valueTags(state, {
        // …every other state is a defect (cannotApply)
        ReadyToSubmit: ({ profile, termsAcceptedAt }) =>
          Finishing.make({
            profile,
            termsAcceptedAt,
            submittedAt: at,
            accountWrite: pendingFirstAttempt,
          }),
      }),
    // …OnboardingCompleted turns Finishing into Completed with completedAt;
    // RemindersStopped sets reminders: "stopped", on Churned's resume too
  },
  reply: {
    StartOnboarding: toProgress,
    SaveProfile: toProgress,
    AcceptTerms: toProgress,
    Submit: toProgress,
    StopReminders: toProgress,
  },
  // No read: beta.86 serves none on an Api, and the ClientProgress View below
  // is what a client reads.
}) {}

// packages/onboarding/src/AccountStatus.external.ts (the port the policy calls)
export class AccountStatus extends Domain.ExternalSystem("AccountStatus", {
  markOnboarded: {
    args: { userId: UserId },
    error: Schema.Union([
      AccountUpdateFailed, // temporary: redelivered
      AccountWriteConfigurationFailed, // key missing or refused: redelivered
      AccountNotWritable, // confirmed: RequireAccountResolution
    ]),
  },
}) {}

// packages/onboarding/src/Client/RecheckAccountWrite.command.ts (no rejects,
// so it can be scheduled)
export class AccountWriteRechecked extends Domain.Event(
  "AccountWriteRechecked",
  { at: Schema.DateTimeUtc, attempt: StoredAttempt },
) {}

export class RecheckAccountWrite extends Domain.Command("RecheckAccountWrite", {
  input: { userId: UserId },
  events: [AccountWriteRechecked],
}) {}

// packages/onboarding/src/Client/AccountWrite.policy.ts (runs after the commit)
const recheckAfter = { minutes: 2 };

export class AccountWrite extends Domain.Policy("AccountWrite", {
  from: ClientOnboarding,
  on: [
    OnboardingSubmitted,
    SubmissionRepeated,
    AccountWriteRechecked,
    AccountWriteRetried,
  ],
}) {}

// accountResolution is the Worker's parsed ACCOUNT_RESOLUTION; timings are the case timings.
export const accountWriteLive = (
  accountResolution: AccountResolution,
  timings: AccountCaseTimings,
) =>
  AccountWrite.toLayer(
    Effect.gen(function* () {
      const accountStatus = yield* AccountStatus;
      const onboardings = yield* ClientOnboarding;
      // 50 seconds, under the 60-second lease the inbox drain holds.
      const deadline = yield* DeliveryDeadline;

      return Effect.fn(
        function* ({ source, event, envelope }) {
          const attempt = Predicate.isTagged(event, "OnboardingSubmitted")
            ? firstAttempt
            : event.attempt;
          // A delivery from an aggregate carries no state, and the queue may run
          // one after later commits, so read the current one.
          const current = yield* onboardings.get(source);
          const now = yield* DateTime.now;

          if (
            !isPendingAttempt(current, attempt) ||
            isPastExpiry(current, now, timings)
          ) {
            return;
          }

          // Each trigger names its own recheck, so only its redelivery arms the
          // name again, as the same arming, which the host leaves as it is.
          yield* onboardings.schedule(
            RecheckAccountWrite.make({ userId: source.id }),
            {
              at: DateTime.add(envelope.at, recheckAfter),
              commandId: `recheck:${envelope.seq}`,
            },
          );

          const outcome = yield* accountStatus
            .markOnboarded({ userId: source.id })
            .pipe(
              Effect.as(
                CompleteOnboarding.make({ userId: source.id, attempt }),
              ),
              Effect.catchTag("AccountNotWritable", ({ reason }) =>
                Effect.succeed(
                  RequireAccountResolution.make({
                    userId: source.id,
                    attempt,
                    reason,
                  }),
                ),
              ),
            );

          // A refused resolution fails the send, so the delivery is not acknowledged.
          yield* onboardings
            .send(outcome)
            .pipe(
              Effect.provideService(
                AccountResolutionAuthority,
                accountResolution,
              ),
            );
        },
        Effect.timeout(deadline),
        // Domain annotates the line with domain.key, domain.seq and domain.event.
        (effect, { source }) =>
          Effect.tapErrorTag(effect, "TimeoutError", () =>
            Effect.logError("Account write delivery timed out").pipe(
              Effect.annotateLogs({ userId: source.id }),
            ),
          ),
        Effect.orDie,
      );
    }),
  );

// packages/onboarding/src/Client/Reminders.policy.ts (the reminder clock)
export class Reminders extends Domain.Policy("Reminders", {
  from: ClientOnboarding,
  on: [OnboardingStarted, ProfileSaved, TermsAccepted, OnboardingResumed],
}) {}
// RemindersLive yields ReminderOffsets and, per event, schedules RemindClient for
// each stage at envelope.at plus its offset, named remind:<stage>:<generation>, and
// ChurnClient at the 1m offset plus churnGrace, named churn:<generation>.

// packages/onboarding/src/Client/ReminderDelivery.policy.ts (mails each ReminderDue)
return Effect.fn(
  function* ({ source, event, envelope }) {
    yield* reminderMail
      .send({
        userId: source.id,
        stage: event.stage,
        deliveryKey: deliveryKeyOf(envelope),
      })
      .pipe(Effect.catchTag("ReminderUndeliverable", () => Effect.void));
  },
  Effect.orDie, // ReminderMailUnavailable dies, so the platform redelivers it
);

// packages/onboarding/src/Onboarding.model.ts and ClientOnboardingApi.api.ts
export class Onboarding extends Domain.Model("Onboarding", {
  aggregates: [ClientOnboarding],
  views: [ClientProgress],
  policies: [
    AccountWrite,
    Reminders,
    ReminderDelivery,
    AccountCaseRetention,
    AccountCaseAlerts,
    CaseErasure,
  ],
}) {}

export const onboardingHandlers = (
  accountResolution: AccountResolution,
  timings: AccountCaseTimings,
) =>
  Layer.mergeAll(
    accountWriteLive(accountResolution, timings),
    RemindersLive,
    ReminderDeliveryLive,
    accountCaseRetentionLive(timings),
    accountCaseAlertsLive(timings),
    caseErasureLive(timings),
    ClientProgressLive,
  );

// Every kind is listed, `[]` where none: an omitted kind would be served whole.
export class ClientOnboardingApi extends Domain.Api("ClientOnboardingApi", {
  model: Onboarding,
  commands: [
    "StartOnboarding",
    "SaveProfile",
    "AcceptTerms",
    "Submit",
    "StopReminders",
    "DeleteAccount",
  ],
  views: ["ClientProgress"],
  streams: [],
  queries: [],
}) {}

// packages/onboarding/src/Client/ClientProgress.view.ts (what the page reads)
export class ClientProgress extends Domain.View("ClientProgress", {
  from: [ClientOnboarding],
  key: ClientOnboarding,
  middleware: [Session],
  rejects: [OnboardingForbidden],
  state: ClientOnboardingState,
  initial: ClientOnboarding.definition.initial,
  events: [],
  evolve: {
    // evolveOne applies the aggregate's own evolve for the event's tag.
    ClientOnboarding: (state, event, { source, envelope }) =>
      evolveOne(state, event, { ...envelope, id: source.id }),
  },
}) {}

export const ClientProgressLive = ClientProgress.toLayer(
  Effect.succeed(
    Effect.fn(function* (request) {
      yield* ownWorkflow(request.key.id);
    }),
  ),
);

// apps/backend/src/api/Forward.ts (the gateway's raw forward)
// …ForwardRejected { cause }: a Schema.TaggedError; only its tag reaches the log
const makeForward = Effect.fnUntraced(function* <
  Worker extends { readonly LogicalId: string },
  R,
>(worker: Worker, declareBinding: DeclareBinding<Worker, R>) {
  yield* declareBinding(worker);

  const logicalId = worker.LogicalId;

  const forward = Effect.fn("Gateway.forward", {
    attributes: { binding: logicalId },
  })(
    function* ({
      request,
    }: {
      readonly request: HttpServerRequest.HttpServerRequest;
    }) {
      const webRequest = yield* HttpServerRequest.toWeb(request);
      const env = yield* Cloudflare.Workers.WorkerEnvironment;
      const binding: ServiceBinding | undefined = env[logicalId];
      const target = yield* Effect.fromNullishOr(binding);

      const response = yield* Effect.tryPromise({
        try: () => target.fetch(webRequest),
        catch: (cause) => ForwardRejected.make({ cause }),
      });

      return HttpServerResponse.raw(response, { status: response.status });
    },
    // …logs Forward failed with the binding and the error tag
    Effect.orElseSucceed(() => HttpServerResponse.empty({ status: 503 })),
  );

  return { forward } satisfies ForwardService;
});
// OnboardingForward's static make is makeForward(OnboardingWorker, …), and its
// layer is layerWith(bindWorker). api/OnboardingRoutes.ts routes
// POST /api/onboarding/client to (request) => forward({ request }), and GET
// only with Upgrade: websocket (a plain GET gets an empty 426).

// apps/backend/src/onboarding/Session.ts (the Onboarding Worker's session check)
const decodeCommandId = Schema.decodeUnknownOption(
  Schema.Struct({ commandId: Schema.optional(ClientCommandId) }),
);

const make = Effect.gen(function* () {
  const lookup = yield* ActorLookup;

  return Session.of((effect, { headers, payload }) =>
    Effect.gen(function* () {
      const cookie = Option.getOrElse(Headers.get(headers, "cookie"), () => "");

      const actor = yield* lookup
        .getActor({ cookie })
        .pipe(Effect.mapError(() => AuthenticationUnavailable.make({})));

      if (actor === null) {
        return yield* Unauthorized.make({});
      }

      const isOwnCommandId = Option.exists(
        decodeCommandId(payload),
        ({ commandId }) =>
          commandId === undefined || isOwnedBy(actor, commandId),
      );

      if (!isOwnCommandId) {
        return yield* ClientCommandIdRefused.make({});
      }

      return yield* Effect.provideService(effect, CurrentActor, actor);
    }),
  );
});

// apps/backend/src/onboarding/AccountStatus.ts (AccountStatus over auth RPC)
// makeAccountStatus binds the auth Worker and reads ACCOUNT_WRITE_KEY once, at
// init. Each call builds one AccountWriteRpcs client and sends the key.
const accountWrites = Effect.gen(function* () {
  if (Option.isNone(accountWriteKey)) {
    return yield* AccountWriteKeyMissing.make({});
  }

  const client = yield* makeCloudflareNativeRpcClient(
    AccountWriteRpcs,
    (request) =>
      auth.call(request).pipe(Effect.mapError(() => authWorkerUnreachable)),
  );

  return { client, key: accountWriteKey.value };
});

const markOnboarded = Effect.fn("AccountStatus.markOnboarded")(
  function* ({ userId }: { readonly userId: UserId }) {
    const { client, key } = yield* accountWrites;

    return yield* client.MarkOnboarded({ userId, accountWriteKey: key });
  },
  Effect.scoped,
  Effect.timeout(authWorkerDeadline), // 4 seconds, from ActorLookup.ts
  Effect.catchTags({
    AccountNotOnboardable: ({ reason }) =>
      notWritable(accountResolution, reason),
    AccountWriteKeyMissing: misconfigured("MarkOnboarded"),
    AccountWriteRefused: misconfigured("MarkOnboarded"),
    AccountUpdateFailed: updateFailed("MarkOnboarded"),
    RpcClientError: updateFailed("MarkOnboarded"),
    TimeoutError: updateFailed("MarkOnboarded"),
  }),
  // notWritable fails with AccountNotWritable when ACCOUNT_RESOLUTION is
  // record, and with AccountUpdateFailed otherwise.
);
// …deleteAuthUser sends DeleteAuthUser the same way, under its own operation
// name, and maps the auth Worker's AccountNotDeletable to onboarding's.

// apps/backend/src/onboarding/composeOnboarding.ts (hosts the model)
// Requires ActorLookup, the AccountStatus, ReminderMail, CaseStore and
// AccountCaseAlert External Systems, ReminderOffsets, the Domain Platform and
// SecureRandom. The caller provides them.
// No options: `lazy` would refold the View from an erased history
// (pourover-domain-hosting/no-host-options).
export const composeOnboarding = (
  accountResolution: AccountResolution,
  timings: AccountCaseTimings,
) =>
  SessionLive.pipe(
    Layer.provideMerge(
      Onboarding.layer(onboardingHandlers(accountResolution, timings)),
    ),
  );

// apps/backend/src/onboarding/worker.ts (hosts the model, private, with no URL)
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
        // One adapters layer, provided once, to the model and to HostedCaseReapply.
        HostedCaseReapply.pipe(
          Layer.provideMerge(composeOnboarding(accountResolution, caseTimings)),
          Layer.provide(adapters),
        ),
        MaintenanceAdmission.layer(capability, accountResolution),
        AuthUserDirectory.layer,
      );
    }),
  ).pipe(
    Layer.provideMerge(timings),
    Layer.provide(onboardingPlatform), // eu, and no receipt or delivery mark pruned
  );

const make = Effect.gen(function* () {
  const api = yield* ClientOnboardingApi;

  // …the source also wraps api.fetch in withRequestBounds and hands the
  // maintenance paths to clientMaintenanceReceiver.
  return { fetch: api.fetch };
});

export const composeOnboardingWorker = <RMailer, ROffsets, RTimings>(
  main: string,
  mailer: Layer.Layer<Mailer, Config.ConfigError, RMailer>,
  offsets: Layer.Layer<ReminderOffsets, Config.ConfigError, ROffsets>,
  timings: Layer.Layer<CaseTimings, Config.ConfigError, RTimings>,
) =>
  OnboardingWorker.make(
    {
      main,
      compatibility, // from ../compatibility.ts
      workersDev: false,
      // …observability as on ApiWorker
    },
    make.pipe(
      Effect.provide(
        Layer.mergeAll(
          onboardingLive(mailer, offsets, timings),
          OnboardingTelemetry,
          RedactedQueryNames, // from ../RedactedQueryNames.ts
        ).pipe(Layer.provideMerge(Alchemy.RuntimeContext.phantom)),
      ),
    ),
  );

export const SendingOnboardingWorker = composeOnboardingWorker(
  import.meta.url,
  MailerCloudflare.pipe(Layer.provide(Cloudflare.Email.SendBinding)),
  ReminderOffsets.layer,
  CaseTimings.layer,
);

export default SendingOnboardingWorker;
// apps/backend/src/onboarding/recording/worker.ts passes RecordingMailer over
// Cloudflare.KV.WriteNamespaceBinding, ReminderOffsetsFromConfig and
// CaseTimingsFromConfig instead.

// apps/infra/src/composeAuth.ts (one composition for every stage and test stack)
export const composeAuth = Effect.fn("composeAuth")(function* <R, ROnboarding>(
  authWorker: AuthWorkerEntry<R>,
  onboardingWorker: Layer.Layer<OnboardingWorker, never, ROnboarding>,
) {
  const { database, branch, branchName } = yield* Database;
  const authDatabase = yield* AuthHyperdrive(database, branch);

  const privateWorkers = onboardingWorker.pipe(
    Layer.provideMerge(authWorker(Effect.succeed(authDatabase.hyperdrive))),
  );

  const { auth, onboarding, api } = yield* Effect.all({
    auth: AuthWorker,
    onboarding: OnboardingWorker,
    api: ApiWorker,
  }).pipe(Effect.provide(privateWorkers));

  const app = yield* WwwApp(api, compatibility); // compatibility from @pourover/backend/compatibility

  // …binds the auth Worker's PUBLIC_API_URL to api.url, and PUBLIC_APP_URL to
  // app.url on the auth and Onboarding Workers.

  const accountWriteKey = yield* Alchemy.Random("AccountWriteKey");

  yield* auth.bind`${ACCOUNT_WRITE_KEY}`({
    env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text },
  });
  yield* onboarding.bind`${ACCOUNT_WRITE_KEY}`({
    env: { [ACCOUNT_WRITE_KEY]: accountWriteKey.text },
  });

  return { database, branchName, authDatabase, auth, onboarding, api, app };
});
```

## References

- [Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
- [Durable Objects data location](https://developers.cloudflare.com/durable-objects/reference/data-location/)
- [Rules of Durable Objects](https://developers.cloudflare.com/durable-objects/best-practices/rules-of-durable-objects/)
- [Service bindings and RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)
