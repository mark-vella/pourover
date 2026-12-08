# Glossary

The words this repository uses without defining them where they appear. Each
entry says what the word means here, with its limit where it has one, and then
where to read more. A word with more than one meaning here lists each, numbered.
Words from general programming, such as layer, schema or middleware, are left
out, and so are words other projects define: Effect UI's, such as Model,
Message, Command and Subscription, in Effect UI's guide (`repos/effect/LLMS.md`,
"Building user interfaces with `effect/ui`"), and Cloudflare's, such as Durable
Object and KV, in Cloudflare's docs.

[The index of the docs](README.md) lists every file under `docs/`.
`tools/citations/test/docs.test.ts` fails when an entry on its list is missing
here or has no text under its heading.

## Alchemy Domain

Alchemy Domain (`@alchemy.run/domain`) is the library the client onboarding is
modelled in. Its own manual is `repos/alchemy/website/src/content/docs/domain/`.
Pourover runs it with a patch (`AGENTS.md`, "Patched dependencies"), so a
citation of its source reads the patched, installed copy.

### model

One `Domain.Model` groups aggregates with what is built on their events: views,
policies, and also projections, streams, sagas and queries, which Pourover does
not use (`@alchemy.run/domain/src/Model.ts:147-167`). Pourover has one model,
`Onboarding`, with one aggregate, one View and six policies
(`packages/onboarding/src/Onboarding.model.ts:16-27`). Outside tests and the web
app's test helpers, only
`apps/backend/src/onboarding/composeOnboarding.ts:10-11` hosts it, which lint
enforces (`AGENTS.md`, "Linting and formatting").

### aggregate

The part of a model that decides. Each instance, named by an id, holds its own
state and takes one command at a time. Its `decide` turns a command into events,
possibly none, or a refusal, and its `evolve` folds each event into the state.
`ClientOnboarding`
(`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:250`) has one
instance per user id, which each command names in its input and the aggregate's
`keyOf` reads (`ClientOnboarding.aggregate.ts:280`). On Cloudflare and local
workerd each instance is its own Durable Object,
`Onboarding.ClientOnboardingAggregate/<userId>` in the model's one class
`Onboarding.Domain` since beta.88, and each command runs in that object's
exclusive section (`send`,
`@alchemy.run/domain/src/DurableObjects.ts:2420-2424`).

### exclusive section

Work a Domain object runs while every other event on that object waits
(`@alchemy.run/domain/src/DurableObjects.ts:312-321`). On Cloudflare it is the
Durable Object's `blockConcurrencyWhile`
(`@alchemy.run/cloudflare/src/Workers/ObjectHost.ts:79-83`); in memory it is a
lock (`@alchemy.run/domain/src/InMemory.ts:1103`). Cloudflare resets an object
whose `blockConcurrencyWhile` runs past 30 seconds, so a call to another object,
such as a directory listing, runs outside one.

### command

A request to one aggregate instance for a change, such as `Submit`
(`packages/onboarding/src/Client/Submit.command.ts:28`). Its input names the
instance, as `userId`, since beta.88. It names the events it may record and the
refusals it may return. The aggregate's `decide` reads only its state, the
command and its context, and makes no outside call (`AGENTS.md`, "Durable
onboarding workflows"). An Effect UI Command, capitalised, is a different thing:
work a component's update asks its runtime to do.

### command id

The id a command is committed under. An accepted command's receipt is stored
under it, so a second send with the same id and the same input gets the first
answer back, until an erase deletes it; since beta.88 one with another input
fails `CommandIdReused` and records nothing. A refused command stores none and
is decided again (see receipt). A sender may name it; a client may name only a
`ClientCommandId`, its own user id, a colon and a UUID v4
(`packages/onboarding/src/ClientCommandId.ts:14-17`), which the `Session`
middleware checks. Without one, Domain takes the next id of the run that sends
it, such as a policy run's `<source>:<seq>:<policy>:<n>`, or mints a UUID
(`@alchemy.run/domain/src/Aggregate.ts:915-928`,
`@alchemy.run/domain/src/Kernel.ts:2461-2464`). A scheduled job's name is not
its command id (see arming).

### event

A fact a command recorded, named in the past tense, such as
`OnboardingSubmitted` (`packages/onboarding/src/Client/Submit.command.ts:13`).
Events are an aggregate instance's stored history. Pourover never renames or
removes an event type and changes its schema only by adding, because Domain
decodes each stored event by its tag with the running code's schema
(`AGENTS.md`, "Contract evolution", "Domain events are append-only"). Stored
events of one client are deleted: an erase removes them through a seq. A
component's events, such as the onboarding page's `DeletedAccount`
(`apps/www-app/src/pages/onboarding/message.ts:32`), are a different thing: what
a child tells its parent.

### seq

An event's number in its aggregate instance's history, counted from 1
(`@alchemy.run/domain/src/Aggregate.ts:62-63`). A commit numbers its events from
the instance's version plus one (`@alchemy.run/domain/src/Kernel.ts:1256`).
Domain calls that history the instance's stream, named `<Aggregate>/<id>`, such
as `ClientOnboarding/<userId>` (`@alchemy.run/domain/src/Aggregate.ts:60-61`);
that is not the Stream a model can also hold.

### version

1. **An instance's version.** The number a commit counts events from: each
   commit adds the number of events it records
   (`@alchemy.run/domain/src/Kernel.ts:1713`). Normally it is the seq of the
   latest event. An erase deletes events and keeps it, and `reapply` can raise
   it with no event, so it may name no stored event.
2. **A View key's version.** Raised by each event the key applies, so an open
   watch takes the newer state; `reapply` raises it too (`AGENTS.md`, "Patched
   dependencies", `seedView`).
3. **A View's `version` option**, which makes the View fill a key from the
   aggregate's stored events before it answers. Pourover never sets it
   (`AGENTS.md`, "Mirror the workflow in one View").

### policy

1. **Domain.** A standing rule that reacts to an event after its commit: it
   calls an External System, sends commands or schedules them, such as
   `AccountWrite` (`packages/onboarding/src/Client/AccountWrite.policy.ts:24`).
   It runs at least once, so everything it does must be safe to repeat. A
   handler that dies asks for another delivery (`AccountWrite.policy.ts:80`).
2. **Postgres.** The auth role's grant policy, the tables and privileges it may
   hold (`apps/backend/src/auth/AuthGrantPolicy.ts:17`).

### External System

A service outside the model that a policy calls, declared in the model's own
words with its arguments and results, such as `AccountStatus`
(`packages/onboarding/src/AccountStatus.external.ts:41`). The package declares
it; `apps/backend` implements it, here in
`apps/backend/src/onboarding/AccountStatus.ts`.

### View

A read side that folds events into state, one state per key, and keeps it
current, which a client can read or watch by key. `ClientProgress`
(`packages/onboarding/src/Client/ClientProgress.view.ts:39-57`) has one key per
user id, folds every event with the aggregate's own `evolve`, and is what the
web app's onboarding page watches. It keeps each event it applied as an input
row, and emits no events of its own. A component's `view`, lowercase, is its
render function and has nothing to do with this.

### checkpoint

The highest seq a View key has applied from each source stream. A delivery at or
below it is dropped (`@alchemy.run/domain/src/Kernel.ts:2151`). An erase keeps
it, and `reapply` sets it to the aggregate's version (`AGENTS.md`, "Patched
dependencies", `seedView`).

### Story

1. **Domain.** A test written as given this history, when this command, then
   these events, run against the real model in memory, from
   `@alchemy.run/domain/Story`
   (`repos/alchemy/website/src/content/docs/domain/story.mdx`). Pourover's are
   the `*.story.test.ts` files in `packages/onboarding/test`.
2. **Effect UI.** A `<Component>.story.test.ts` beside a web app's code that
   drives a component's `update` with Messages and checks its Model and the
   Commands it asks for, without running them
   (`repos/effect/ai-docs/src/90_ui/10_testing/10_story.ts:1-6`), such as
   `apps/www-app/src/pages/onboarding/OnboardingPage.story.test.ts`.

### receipt

1. **Domain.** The stored answer of an accepted command, kept under its command
   id. A command sent again with the same id and input gets the receipt back and
   is not decided again; with another input it fails `CommandIdReused`
   (`@alchemy.run/domain/src/DurableObjects.ts:1613-1618`). A refused command
   stores none (`:1633`), and an erase deletes the receipts through its seq
   (`:2531-2544`). Since beta.88 a receipt stores the reply, the event count and
   a fingerprint of the command, and its events are read back from the log
   (`@alchemy.run/domain/src/Platform.ts:323-352`). `pnpm client-maintenance`
   saves such an answer to a receipt file
   ([client maintenance, section 4](guides/client-maintenance.md#4-prepare-inspect-send)).
2. **Local gate.** The file `pnpm proof run local` writes when the long suites
   pass on a commit. The pre-push hook refuses a commit without one
   ([local gate, section 3](guides/local-gate.md#3-the-receipt)).

### delivery

One event on its way to one View or policy: a row in a queue. Deliveries come at
least once, and the reader drops a repeat by its source stream and seq
(`@alchemy.run/domain/src/Platform.ts:70-76`).

### outbox

The queue of deliveries that an aggregate instance, or a View that emits events,
sends to its readers (`@alchemy.run/domain/src/DurableObjects.ts:1525`,
`:2769`). No Pourover View emits. The rows are written in the same storage
transaction as the events that cause them (`:1759`), so a commit stores both or
neither.

### inbox

A policy's queue of deliveries
(`@alchemy.run/domain/src/DurableObjects.ts:3349`). It drops a delivery it has
already accepted, by a `seen:<source>:<seq>` marker (`:3369-3371`), which
Pourover keeps for good (`apps/backend/src/onboarding/onboardingPlatform.ts`).
That does not stop a repeat: a delivery whose work ran and then failed before
its row was deleted runs again.

### drain

One pass over a queue: it takes the queue's lease, runs the rows in order, and
deletes each row only after its work succeeds
(`@alchemy.run/domain/src/DurableObjects.ts:684-718`). Since beta.88 every drain
is an alarm callback of its own, scheduled in the transaction that staged its
rows. A failed row ends the pass and holds every row behind it; the callback
runs again 2 seconds after it fails, doubling for 12 attempts, then hourly. When
another drain holds the lease, it tries again when the lease ends (`:687-693`),
and after 5 seconds it hands the rest to a new run (`:701-702`).

### lease

A queue's 60-second hold, which lets only one drain run at a time
(`@alchemy.run/domain/src/DurableObjects.ts:531`). Another drain may take over
once it expires. The patched drain checks it still holds the lease before each
row and before it deletes one (`:703-705`), but that check cannot stop a row
already started, so a row can run twice.

### kick

On Alchemy beta.85 to beta.87, the drain started in the background as soon as
rows were queued, after a commit or after a policy accepted a delivery, so they
ran without waiting for a timer; its failure was left to the backstop. beta.88
has none: a queue drains only from its own alarm callback
(`@alchemy.run/domain/src/DurableObjects.ts:628-649`). The word survives in
older tests' titles and in dated measurements.

### backstop

On Alchemy beta.84 to beta.87, the retry for a kick that failed or never ran: a
timer set with the queued rows, in the same transaction, that drained the queue
10 seconds later, backing off from 30 seconds for 8 attempts. beta.88 has none:
the drain's own callback is scheduled at once with the rows and retried 2
seconds after a failure, doubling for 12 attempts, then hourly
([onboarding, section 6](guides/onboarding.md#6-recover-from-a-failed-account-update)).
Code comments that set the reminder deadlines still name it.

### arming

One call that schedules a command on an aggregate instance under a name, such as
`remind:1w:3` (`@alchemy.run/domain/src/DurableObjects.ts:2603-2637`). A new
arming replaces the job under that name, pending or already run. The same arming
again, with the same command id, changes nothing (`:2611-2613`). Pourover gives
each name one triggering event, so a redelivered policy repeats the same arming;
`reapply` is the one other caller, and arms under a fresh id (`AGENTS.md`,
"Durable onboarding workflows", "Expire an abandoned workflow").

### backfill

How a view or projection added after its sources recorded events, or rebuilt,
receives their history (`@alchemy.run/domain/src/Backfill.ts:10-12`). A deploy
starts it through the Cloudflare Workflow `<Model>.DomainBackfill`
(`@alchemy.run/domain/src/Cloudflare/index.ts:482-484`). It finds the sources in
the model's directory, the `<Model>.DomainDirectory` objects. An instance's row
there is its **listing**, which upstream beta.88 writes through a job stored in
the instance's first accepted commit (`listAfterCommit`,
`@alchemy.run/domain/src/DurableObjects.ts:1344-1349`); each policy object lists
itself too, under its source stream. An erase for a deletion removes those
listings and marks each object **unlisted**, so nothing lists it again
(`markUnlisted`, `:1253-1257`). The limits are in
[Domain patch, section 5](guides/domain-jurisdiction-patch.md#5-queue-and-erasure-hunks).

### tombstone

The View's state for a client that an erase keeps after it deletes the View's
input rows. Its checkpoint makes a late delivery of an erased seq change nothing
([account case retention, section 3](guides/account-case-retention.md#3-the-erase)).

## The stack

### stage

1. **Deploy stage.** The name Alchemy deploys a stack under, given with
   `--stage`. The `Pourover` stack (`apps/infra/alchemy.run.ts:38`) takes only
   `prod` or `dev` (`apps/infra/src/StageSettings.ts:10`), each with its own row
   of settings (`:25-28`). Other stacks use other stages;
   `apps/infra/src/ownedStacks.ts` lists each stack deployed to a cloud account
   with its stages. Under the local gate, `test:local` runs on a stage made for
   the run
   ([local gate, section 2](guides/local-gate.md#2-run-the-long-suites)).
2. **Reminder stage.** Which reminder is due: `12h`, `1w` or `1m`
   (`packages/onboarding/src/Client/RemindClient.command.ts:8`).
3. **Account case stage.** Which alert a case raises: `review`, `final-notice`
   or `expired`
   (`packages/onboarding/src/Client/AccountCaseAlert.external.ts:7`), also its
   alert's `stage` log field.
4. **A failed step.** `stage=` in an auth Worker failure's log line names the
   step that failed, such as `links` (`apps/backend/src/auth/Session.ts:264`).

### test stack

An Alchemy stack that a deployed test suite deploys for its run and destroys
after it, unless `NO_DESTROY` is set. The two that `composeTestStack` builds,
`PvAuthTest` and `PvOnboardTest`, run on stage `dev` with the recording Worker
entries, which write their mail to KV instead of sending it, and short reminder
and case timings (`apps/infra/test/composeTestStack.ts:25-49`). Others deploy
only what they test: `PvAuthRoleTest` and `PvGrantsProbe` check database
permissions and deploy no Worker
([database, section 3](guides/database.md#3-deploy-and-prove-it)).

### workerd

Cloudflare's Workers runtime. "Local workerd" means a Worker run on this machine
by Alchemy's dev mode, as `test:local` does. It does not implement
jurisdictions: there every name addresses the unrestricted namespace
(`@alchemy.run/cloudflare/src/Workers/DurableObject.ts:91-93`), so a local run
cannot show where an object lives.

### gateway

The public API Worker (`apps/backend/src/api/worker.ts:15`). It answers
`/api/health` and `/api/me` itself and hands the auth and onboarding paths, as
they came, to private Workers through service bindings
(`apps/backend/src/api/GatewayRoutes.ts:13-19`). It also answers some of those
requests itself, such as 429 for an auth request over its rate limit
(`apps/backend/src/api/AuthRateLimit.ts:146`) and 503 when a private Worker
cannot be reached (`apps/backend/src/api/Forward.ts:61`)
([authentication, section 2](guides/authentication.md#2-follow-a-request)). The
browser reaches it through the web app's own Worker, which passes every `/api`
path on (`apps/www-app/src/worker.ts:12`). BackofficeGateway, in
`apps/backend/src/backoffice`, is a second, private gateway.

### entry

1. **Worker entry.** The module a deployed Worker runs. One Worker class can
   have two: `SendingAuthWorker` (`apps/backend/src/auth/worker.ts:153`) sends
   mail through Cloudflare Email, and `RecordingAuthWorker`
   (`apps/backend/src/auth/recording/worker.ts:6`) records its links for the
   test stacks. Lint keeps every recording entry out of the stages (`AGENTS.md`,
   "Backend entrypoint naming").
2. **Web app entry.** A web app's `src/entry.ts`, which mounts its root
   component and starts it in the browser (`apps/www-app/src/entry.ts:11-17`).
   It is not a Worker; the app's Worker is `src/worker.ts`.

### binding

A name in a Worker's environment for a resource or another Worker, such as the
web app's `GATEWAY` (`apps/www-app/src/worker.ts:5`). A service binding lets one
Worker call another, even one with no public URL, as the auth and Onboarding
Workers are. A plain-text binding, such as `ACCOUNT_RESOLUTION`, carries one
value.

A `binding.ts` file holds the Alchemy declaration of a Worker, a Durable Object
or a Website without its runtime code, so a caller can bind it without importing
what it runs: a class, as `AuthWorker` (`apps/backend/src/auth/binding.ts:8`),
or for a Website a function, as `WwwApp` (`apps/www-app/binding.ts:10`).

### composition

A function that wires the layers of one part from parsed values and leaves the
adapters it needs for its caller to provide, such as `composeOnboarding`
(`apps/backend/src/onboarding/composeOnboarding.ts:10`). `composeAuth`
(`apps/infra/src/composeAuth.ts:93-95`) is named a composition too, but it
composes the stack's Alchemy resources and takes the Worker entries' layers as
arguments; `AGENTS.md` lists it with the Worker entry constructors, the
exception to that rule ("Effect endpoint composition").

### jurisdiction

A Cloudflare Durable Object setting that creates and stores an object only
inside one region. The same name in the `eu` jurisdiction addresses a different
object than in the unrestricted namespace
(`@alchemy.run/cloudflare/src/Workers/DurableObject.ts:86-89`), and an object
never moves, so adding it later orphans every existing object (`AGENTS.md`,
"Durable onboarding workflows", "Address every hand-written Durable Object
namespace"). Both deployable Onboarding entries put Domain's objects in `eu`
(`apps/backend/src/onboarding/worker.ts:62`), and the erasure ledger is reached
through `eu` (`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:64`).
Local workerd ignores it, and most local fixtures leave it out.

### workflow

1. **Onboarding workflow.** One client's onboarding: the `ClientOnboarding`
   instance named by their user id, with its reminders and timers. This is the
   usual meaning.
2. **Cloudflare Workflow.** A durable Cloudflare job. The only one the app
   deploys is Domain's `Onboarding.DomainBackfill`, which a deploy runs for a
   backfill (`@alchemy.run/domain/src/Cloudflare/index.ts:479-484`).
3. **GitHub Actions workflow.** A file under `.github/workflows/`, such as
   `ci.yml`.

### Block

One declaration of a Domain model in its own kind-suffixed file: an aggregate,
command, event, policy, View, External System, middleware, rejection or Api,
such as `Submit.command.ts` (`AGENTS.md`, "Implementation and domain
boundaries"). Since beta.88 each aggregate, policy and View is a route of the
model's one Durable Object class, `<Model>.Domain`, and its objects are named
`<Model>.<Block><Kind>/<key>` (`AGENTS.md`, "Backend entrypoint naming"); on
beta.85 to beta.87 each had a class of its own.

### component

An Effect UI unit of a web app with its own Model, Messages, events, `update`
and `view`, declared with `Html.component`, such as the onboarding page
(`apps/www-app/src/pages/onboarding/OnboardingPage.ts:23-54`). A parent writes a
child into its view; a child it binds in `children` on its definition keeps its
Model, Commands and Subscriptions while it is not shown
(`repos/effect/ai-docs/src/90_ui/02_composition/50_bound-children.ts:16-27`).

### Scene

An Effect UI `<Component>.scene.test.ts` beside a web app's code that drives a
component's rendered view as a user does and, like a Story, does not run its
Commands (`repos/effect/ai-docs/src/90_ui/10_testing/30_scene.ts:11-16`), such
as `apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts`.

### Play

An Effect UI test that mounts a component tree on `TestHost` and runs its
Commands, Subscriptions and Router against the Layers the test provides
(`repos/effect/ai-docs/src/90_ui/10_testing/60_play.ts:1-20`), such as
`apps/www-app/src/App.play.test.ts`, which runs the whole app over the real
onboarding model on `Domain.InMemory`.

## Pourover's own words

### owner

The person who owns the repository and its Cloudflare account. Steps marked
**Owner** in a guide are theirs alone, such as a census, a deploy or a change to
a stage's row
([account case retention, section 12](guides/account-case-retention.md#12-switch-a-stage-on)).
An **owner decision** is one of their numbered choices, written D1, D2 and so
on, named where it applies.
[Personal data, section 5](guides/personal-data.md#5-open-owner-decisions) lists
the ones that record depends on; no file lists them all.

### actor

The signed-in user a request acts for: their user id, role, account status and,
for a session from a sign-in, when it started; an impersonated session has no
start (`packages/auth/src/Identity.ts:15-21`). The onboarding `Session`
middleware finds it from the cookie and provides it as `CurrentActor`
(`apps/backend/src/onboarding/Session.ts:37`), so no field a client sends can
set it.

### account write key

A random secret that `composeAuth` mints and binds to the auth and Onboarding
Workers only, never to the gateway (`apps/infra/src/composeAuth.ts:87-90`).
Every call of `MarkOnboarded`, `GetContact`, `DeleteAuthUser` and
`DescribeAuthUser` carries it (`packages/auth/src/AuthRpcs.ts:45-46`, `:64-65`,
`:79-80`, `:111-112`), and the auth Worker refuses a wrong one. The service
binding reaches every operation, so the key, not the binding, keeps them to the
Onboarding Worker
([authentication, section 6](guides/authentication.md#6-rotate-the-secret-or-add-a-custom-domain)).

### maintenance ingress

The `ClientMaintenance` Worker that `pnpm client-maintenance` calls. It forwards
only the maintenance paths to the private Onboarding Worker, which checks the
owner's credential. `prod` and `dev` leave it off today
(`apps/infra/src/StageSettings.ts:26-27`), so `reapply` and the owner's deletion
run on neither
([client maintenance, section 1](guides/client-maintenance.md#1-opting-in)).

### generation

The seq of the event that began the client's latest stretch of activity:
`OnboardingStarted`, `ProfileSaved`, `TermsAccepted` or `OnboardingResumed`
(`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:465`, `:477-480`,
`:492`, `:695`). `NeedsProfile`, `NeedsTerms` and `ReadyToSubmit` hold one, and
so does a `Churned` state's `resume`. Reminder and churn timers name the
generation that armed them, and one for an older generation records nothing. A
state stored before generations reads as 0
(`packages/onboarding/src/Client/Generation.ts:13`).

### churn

A workflow in `NeedsProfile`, `NeedsTerms` or `ReadyToSubmit` becomes `Churned`
one day after its last reminder falls due, unless a later step started a new
generation (`packages/onboarding/src/Client/Reminders.policy.ts:36`,
`packages/onboarding/src/Client/ReminderOffsets.ts:34-35`). No other state
churns. It keeps the state it left
(`packages/onboarding/src/Client/ClientOnboardingState.ts:62`), and the client's
next step resumes it
(`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:97-104`). 59 days
after a churn that the client did not resume, the workflow expires and its
history is erased (`ReminderOffsets.ts:36`). Only a churn handled by a release
with that period gets the expiry; for an earlier one, `reapply` arms it
(`AGENTS.md`, "Durable onboarding workflows").

### attempt

One try at marking the client's account onboarded, numbered from 1
(`packages/onboarding/src/Client/AccountWriteOutcome.ts:6-14`). A retry starts
the next one, and a result for an earlier attempt records nothing.

### case

1. **Account case.** An account write that failed for good, kept open from its
   first permanent failure
   (`packages/onboarding/src/Client/AccountCase.ts:20-21`). A retry or a later
   failure keeps the same case. It is reviewed at 7 days, gets a final notice at
   28 and expires at 30 (`:42-46`). At expiry the client's history through the
   expiry is erased either way
   (`packages/onboarding/src/Client/CaseErasure.policy.ts:33-36`). A case never
   resolved also loses its profile, the display name and country the client
   saved, and the workflow returns to `NotStarted`; a case resolved by a retry
   that completed keeps the profile as account data
   (`packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:648-670`). A
   case opens only when the Onboarding Worker's `ACCOUNT_RESOLUTION` is
   `record`, and neither `prod` nor `dev` sets that today
   (`apps/infra/src/StageSettings.ts:26-27`).
2. **A union case.** One tagged member of a union, such as a new
   `ClientOnboardingState` case (`AGENTS.md`, "Contract evolution").

### erase

Pourover's addition to Domain, through the patch, that deletes an aggregate
instance's events, receipts with their retention index rows and undelivered
outbox rows through a seq, cancels scheduled jobs, and keeps the state and
version. A case's erase cancels the case's three timers, or every job when the
case is unresolved and the instance is `Expired`; a deletion's cancels every job
when the instance is `Deleted`; a churn expiry's cancels none
(`apps/backend/src/onboarding/CaseStore.ts:63-81`). Pourover then purges the
same client's rows from the other policies' inboxes and erases the View's input
rows
([Domain patch, section 5](guides/domain-jurisdiction-patch.md#5-queue-and-erasure-hunks);
[account case retention, section 3](guides/account-case-retention.md#3-the-erase)).
A case's expiry, a workflow's expiry and an account deletion each run one, and
`reapply` can run them again.

### erasure ledger

`CaseErasureLedger`, one Durable Object per client in the `eu` jurisdiction
(`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:59-68`). Each erase
writes a row before it deletes anything. A row names the erase and holds no
profile, and it lives 37 days after it was last written, past Cloudflare's 30
days of point-in-time recovery
(`apps/backend/src/onboarding/ledger/durable.ts:17-21`). Only `reapply` reads
it.

### reapply

The owner's repair after a point-in-time restore of a client's aggregate,
`pnpm client-maintenance reapply`
(`apps/backend/src/onboarding/CaseStore.ts:554`). It reads the erasure ledger,
raises the version to the highest seq a policy, the View or a ledger row has
seen, and repeats each erase and deletion whose ledger row remains
([client maintenance, section 7](guides/client-maintenance.md#7-reapply-after-a-restore)).
Its limits: it runs only through the maintenance ingress, off on `prod` and
`dev` today (`apps/infra/src/StageSettings.ts:26-27`); a row lives 37 days
(`apps/backend/src/onboarding/ledger/durable.ts:21`); and a ledger restored to
before an erase has lost that row, so `reapply` leaves that erase undone
(`AGENTS.md`, "Keep an aggregate's seqs monotonic across a restore").

### reader release

A release that teaches the Workers and clients to read a new stored form, such
as a state, an event or a ledger row, and writes none of it. A release can also
ship its reader and writer together with the writer switched off per stage, as
the account write outcomes do with `ACCOUNT_RESOLUTION` (`AGENTS.md`, "Contract
evolution" and "Durable onboarding workflows").

### writer release

The later release that starts writing a form a reader release taught the code to
read. It deploys only after the reader release has run on that stage
(`AGENTS.md`, "Contract evolution", "Readers deploy before writers").

### rollback floor

The oldest release a stage can go back to once a newer one has run there. Below
it, the running code cannot decode what the newer release stored, skips a
scheduled job the newer one stored, or the deploy deletes a Durable Object class
with its data (the last two inferred from source)
([account case retention, section 11](guides/account-case-retention.md#11-release-and-rollback);
`AGENTS.md`, "Contract evolution").

### gate

1. **The local gate.** `pnpm proof run local` and the pre-push hook that asks
   for its receipt ([local gate](guides/local-gate.md)).
2. **A command's gate.** A middleware a command declares so that its `decide`
   refuses unless the sender provides the authority it names, such as
   `AccountResolutionGate` on `RequireAccountResolution`, which also needs that
   authority to be `record`
   (`packages/onboarding/src/Client/RequireAccountResolution.command.ts:28`).
3. **A deploy gate.** A check that must pass before a stage deploys something,
   such as the placement gate
   ([Domain patch, section 7](guides/domain-jurisdiction-patch.md#7-before-a-stage-runs-the-eu-entries)).
4. **A Subscription gate.** The condition under which a component writes a
   Subscription: its stream starts when the Subscription appears and ends when
   it goes, such as the onboarding watch's route gate
   (`apps/www-app/src/pages/onboarding/OnboardingPage.ts:51-53`).

### key

1. **A View key.** Which state of a View a read names; `ClientProgress` has one
   per user id (see View).
2. **A delivery key.** `<stream>:<seq>` of a `ReminderDue`
   (`packages/onboarding/src/Client/ReminderMail.external.ts:13`), logged with
   the provider's message id (`apps/backend/src/onboarding/ReminderMail.ts:81`).
   The mail does not carry it.
3. **The receipt key.** A hash of a commit's files, without `docs/` and
   Markdown, that names its local gate receipt
   ([local gate, section 3](guides/local-gate.md#3-the-receipt)).

The account write key and the owner's maintenance key are secrets; the first has
its own entry, and the second is in
[client maintenance, section 1](guides/client-maintenance.md#1-opting-in).

### census

A read-only inventory of what this repository's stacks hold in the Cloudflare
and PlanetScale accounts, by stage. `pnpm teardown census` takes it; with
`--stage` it checks one stage, which must hold nothing
(`tools/teardown/src/Cli.ts:47-54`;
[database, section 4](guides/database.md#4-tear-it-down)). The census the owner
takes before a stage first runs the `eu` entries covers more, such as objects,
alarms and queued work
([Domain patch, section 7](guides/domain-jurisdiction-patch.md#7-before-a-stage-runs-the-eu-entries)).

### cut

The removal of an optional piece of the starter, such as pull request media. The
README lists what to delete and edit for each, as written steps that no test
checks, and asks for `pnpm check` afterwards
([the README, "Keep or cut"](../README.md#keep-or-cut)).

## How a claim is labelled

### measured

Someone ran it and saw the result. `AGENTS.md` usually says only "measured",
with a date, a place such as local workerd, or the test that showed it; a report
written under the `proving-loop` skill also gives the command and what it
printed (`.agents/skills/proving-loop/SKILL.md:58`). It holds for the run named:
a measurement on local workerd says nothing about Cloudflare.

### traced

Someone followed the code without running it, citing each step
(`.agents/skills/proving-loop/SKILL.md:59`). `AGENTS.md` writes it "traced, not
measured", "traced, not tested", "traced from source" or "read from source".

### inferred

Nobody observed it: it follows from what was measured or traced
(`.agents/skills/proving-loop/SKILL.md:61`). `AGENTS.md` writes it "inferred",
"inferred from source" or "inferred, not measured". Check it before relying on
it.
