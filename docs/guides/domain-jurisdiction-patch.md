# Domain patch

Pourover runs `@alchemy.run/domain@2.0.0-beta.87` with one pnpm patch,
`patches/@alchemy.run__domain@2.0.0-beta.87.patch`. It carries five independent
changes: the Domain queue repair (`AGENTS.md`, "Patched dependencies"), the
Domain erasure service with its View erasure, the backfill registration fix, the
read validation of `events` reads and the Domain Foldkit adapter on the pinned
Foldkit canary (section 5). beta.86 moved the Durable Object host out of
`@alchemy.run/cloudflare/src/Domain/index.ts` into
`@alchemy.run/domain/src/DurableObjects.ts`, shared by the Cloudflare, Rivet and
Effect Cluster adapters, with the Cloudflare adapter in
`@alchemy.run/domain/src/Cloudflare/index.ts`, imported as
`@alchemy.run/domain/Cloudflare`. The patch moved with it, and
`@alchemy.run/cloudflare` is no longer patched. Under beta.84 the patch also
carried a Durable Object jurisdiction backport and a `DurableObjects` bridge;
beta.85 shipped the jurisdiction factories itself (sections 1 and 4). The guide
keeps the file name the backport gave it, because other documents cite its
sections.

The Onboarding Worker uses the upstream factory. Both deployable entries,
`SendingOnboardingWorker` and `RecordingOnboardingWorker`, call it with
`{ jurisdiction: "eu" }` (`apps/backend/src/onboarding/worker.ts:62`), so every
Domain object they create selects the `eu` jurisdiction. Local workerd ignores
the option. Section 7 gives the gates before a stage runs that release.

## 1. What upstream now provides

The beta.84 patch backported alchemy-run/alchemy#2601, merge commit
`5959edd308c9d2320e25d72dad1d0e136e68c5c5`. beta.85 contains it, and beta.86
keeps it in the moved adapter. beta.87 leaves every file below as beta.86 had
it. Each part of the backport, against the vendored beta.87 source
(`repos/alchemy`, tag `v2.0.0-beta.87`):

| Backported part                                                                      | beta.87                                                                                                                                 |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------- |
| `layerDurableObjects({ jurisdiction? })` and `DurableObjectsOptions`                 | Upstream, `packages/domain/src/Cloudflare/index.ts:505-544` and `:597`. It adds `locationHint` and `backfillTimeout` options.           |
| Every declaration restricts its namespace before any store uses it                   | Upstream, `placed` at `packages/domain/src/Cloudflare/index.ts:108-114`, applied to every declared namespace in `declare` (`:272-280`). |
| One Layer per jurisdiction                                                           | Upstream, memoized by jurisdiction, location hint and backfill timeout (`packages/domain/src/Cloudflare/index.ts:518-520`).             |
| `Cloudflare.Workflows.layerDurableObjectEngine({ jurisdiction? })`, one per region   | Upstream, `packages/cloudflare/src/Workflows/DurableObjectEngine.ts:84-91`.                                                             |
| `jurisdiction()` falls back only on local workerd's unimplemented-jurisdiction error | Upstream, `restrictToJurisdiction` at `packages/cloudflare/src/Workers/DurableObject.ts:247-257`, used at `:1547`.                      |
| `DomainCloudflare.DurableObjects`, the bridge                                        | Not upstream; no release exports it. Dropped (section 4).                                                                               |

One upstream difference matters to Pourover. `fromBinding`
(`packages/domain/src/Cloudflare/index.ts:248-254`) calls a raw binding's
`jurisdiction()` through `placed`, without the local fallback. It wraps a
namespace that the backfill protocol reaches by binding name when the isolate
did not declare it (`lookup`, `:281`). Only views and projections are
backfilled, and the Onboarding model now declares a View, `ClientProgress`, so
its backfill can reach this path. On Cloudflare `jurisdiction()` is implemented,
so only local workerd can fail here, and the local fixtures that host the
onboarding model pass no option. A local fixture that selects `eu` and declares
a view, such as `domain-jurisdiction/eu/worker.ts` or
`domain-erasure/eu/worker.ts`, could reach it in an isolate that did not build
the model (inferred from source, not measured); both suites pass on beta.86,
which shows no failure, not that the path ran. If `domain-jurisdiction.test.ts`
ever fails with `Jurisdiction restrictions are not implemented`, add the
smallest hunk that routes `fromBinding` through the same fallback.

## 2. Provenance

| Item                                                  | Value                                                                                  |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------- |
| beta.87 patch (all five changes), SHA-256             | `c18af8368788b1d04cee313ff1984e0ae74ca4ac296dce2427e950a01c4832b2`                     |
| Published `src/DurableObjects.ts`, beta.87            | `60ef0d6b…7f37`, byte-equal to `repos/alchemy/packages/domain/src/DurableObjects.ts`   |
| Published `lib/DurableObjects.js`, beta.87            | `a898ec1e…a17b`                                                                        |
| Published `lib/DurableObjects.d.ts`, beta.87          | `5724073a…275a`                                                                        |
| Published `src/Cloudflare/index.ts`, beta.87          | `a5a8c399…638e`, byte-equal to `repos/alchemy/packages/domain/src/Cloudflare/index.ts` |
| Published `lib/Cloudflare/index.js`, beta.87          | `332bbfda…70ab`                                                                        |
| Published `lib/Cloudflare/index.d.ts`, beta.87        | `4638be78…1411`                                                                        |
| Published `src/Api.ts`, beta.87                       | `e2b19281…c7e5`, byte-equal to `repos/alchemy/packages/domain/src/Api.ts`              |
| Published `src/Watch.ts`, beta.87                     | `f6f4a1af…3bf7`, byte-equal to `repos/alchemy/packages/domain/src/Watch.ts`            |
| Published `src/Foldkit.ts`, beta.87                   | `90a61e19…0104`, byte-equal to `repos/alchemy/packages/domain/src/Foldkit.ts`          |
| beta.86 patch, retired                                | `45136cf211f1cb16fffa22ae4e0fb46fc2235b7b7bbbc921461d8c95e8fa291d`                     |
| beta.85 Cloudflare patch, retired                     | `82b78b15b75362f7503b568382d87f16aeb6eace85ba1d3bfb4a44705061860f`                     |
| beta.85 Cloudflare patch before backfill unlisting    | `eaa0091bbea3baeafcc1522169154dcbee8a1db4bbfd21c1e93c6177ca6c5d0c`                     |
| beta.84 base patch (queue repair only)                | `c1dcab99adfdbbd6b4607ca72143e046a6c8cfd928da86d4901dbd23c6ac356e`                     |
| beta.84 combined patch (queue and jurisdiction)       | `be570648629e3f080880d4949e6339bcc43c041ee52e4155dfbba70425bcd8c9`                     |
| beta.84 combined patch (queue, jurisdiction, erasure) | `6f65fa355644e067825b80b09c77832d32d23361a844abae2ae8eefa95369685`                     |
| beta.84 Domain internal-export patch, retired         | `cc10e3f86264d79fc5992f485c2854af943294200d6d52b9c42344a818b1cd4a`                     |

The patch changes five modules in `src` (the `bun` export condition) and `lib`
JavaScript (the `default` condition, which Node and Vitest use), and three of
them in `lib` declarations (the `types` condition): `DurableObjects`, `Foldkit`
and `Cloudflare/index`. The `Api` and `Watch` hunks change no declared type, and
their emitted declarations equal the published ones (measured), so they patch no
`.d.ts`. It patches no source map. `DurableObjects` holds the queue,
registration and erasure hunks, `Api` and `Watch` the read validation, and
`Foldkit` the adapter. `Cloudflare/index` gains one re-export, so
`DomainErasure`, `layerErasure` and their result types still come from
`@alchemy.run/domain/Cloudflare`, where every Pourover caller imports them.
Unlike `@alchemy.run/cloudflare`, the Domain package has no `worker` export
condition. The Worker bundle loads `lib`: a mutation of the installed
`lib/DurableObjects.js` alone turned the View erasure cases of
`domain-erasure.test.ts` red, and the same mutation of `src` alone left them
green (measured on 2026-11-12).

The hunks are written by hand in `src` only. The `lib` files are tsrs's emit of
the patched `src`, not hand edits. Compiling the unpatched beta.86 `src` the
same way reproduced the published `lib` JavaScript and declarations of all five
modules byte for byte, apart from the trailing `sourceMappingURL` line the emit
lacks (measured on 2026-11-12 with tsrs `0.20.1-ts7.1.0-beta`; upstream built
beta.86 with `0.21.0-ts7.1.0-beta`). The unpatched beta.87 `src` does too
(measured on 2026-12-01 with tsrs `7.1.0-beta.tsrs2`; upstream's catalog pins
`0.21.0-ts7.1.0-beta`). beta.87 changed only `Watch.ts` of the five, so the
beta.87 patch is the beta.86 one with its `Watch.ts` hunks five lines lower, and
every other patched file, `lib` included, is byte-equal to its beta.86 form
(measured). To regenerate the patch:

1. Run `pnpm patch @alchemy.run/domain@2.0.0-beta.87 --edit-dir <dir>`. The edit
   directory starts from the current patch. Edit the module in `<dir>/src` that
   holds the hunk: `DurableObjects.ts`, `Api.ts`, `Watch.ts`, `Foldkit.ts`, or
   `Cloudflare/index.ts` for the re-export. After a version bump, drop the old
   `patchedDependencies` entry first, so the edit directory starts from the
   published package, and apply the old patch's `src` hunks to it with
   `patch -p1`.
2. Copy `<dir>/src` to a scratch `<build>/pkg/src`. Link
   `<build>/pkg/node_modules` to the installed package's sibling `node_modules`
   (`node_modules/.pnpm/@alchemy.run+domain@2.0.0-beta.87_…/node_modules`, which
   holds `@alchemy.run/cloudflare` and `foldkit` as its resolved optional
   peers), and `<build>/node_modules` to `node_modules/.pnpm/node_modules`, so
   imports and `@cloudflare/workers-types` resolve as they do in place.
3. Run `pnpm exec tsrs -p <build>/tsconfig.json`, with `files` set to the edited
   modules under `pkg/src`, `rootDir` `pkg/src`, an `outDir`, and the package's
   own options: `module` `Preserve`, `moduleResolution` `Bundler`, `target`
   `ESNext`, `lib` `["DOM", "DOM.Iterable", "ES2023"]`, `jsx` `react-jsx`,
   `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`,
   `verbatimModuleSyntax`, `strict`, `skipLibCheck`, `declaration` and
   `types: []`. It must report no error on the patched `src`. It reported none
   on beta.86, with or without the patch. On beta.87 the patched `src` reports
   none, and the unpatched one reports four TS2769 errors in `Foldkit.ts`,
   against the pinned Foldkit canary, which the adapter hunks remove (measured
   on 2026-12-01); the emit still matches the published `lib`.
4. Copy the emitted JavaScript of each edited module, and its declarations when
   they differ from the published ones, to `<dir>/lib/`, appending each
   published file's trailing `sourceMappingURL` line, with no newline after it,
   then run `pnpm patch-commit <dir>`. Update the hash in the table above and in
   section 7.

Never edit the hash-pinned patch file directly. `WRITE_OWNER_LEASES` stays
`false`.

## 3. Callers and what is verified

`rg -n 'layerDurableObjects\(' apps -g '!node_modules'` lists the callers of the
upstream factory. One deployable module passes `{ jurisdiction: "eu" }`:
`apps/backend/src/onboarding/worker.ts`, which builds both Onboarding entries.
Five test fixtures pass it: `domain-jurisdiction/eu/worker.ts`,
`domain-jurisdiction/faulty/worker.ts` and `domain-erasure/eu/worker.ts` under
`apps/infra/test/local/`, and the deployed fixtures
`apps/infra/test/domain-placement/eu/worker.ts` and
`apps/infra/test/account-case-retention/worker.ts`. Fourteen fixtures call it
with no option. Eleven run on local workerd, which cannot restrict a namespace:
the `worker.ts` of `www-app/onboarding`, `redelivery`, `redelivery/view`,
`account-deletion`, `queue-faults`, `churn-expiry`, `case-erasure-ledger`,
`domain-erasure/default` and `domain-jurisdiction/default`, and
`client-maintenance/telemetry.ts`, all under `apps/infra/test/local/`, and the
full scenarios' `apps/infra/test/scenarios/case-retention/scenarioWorker.ts`.
One is the browser stack's `apps/infra/test/browser/onboarding/worker.ts`. Two
are the deployed placement fixtures `domain-placement/unrestricted/worker.ts`
and `ignored/worker.ts`, which the placement gate deploys without the option on
purpose. `domain-jurisdiction.test.ts` also calls it to compare Layers.

Measured on 2026-11-11 with the beta.85 patch applied, against
`@alchemy.run/cloudflare/Domain`, the entry beta.86 removed:

- `node -e "import('@alchemy.run/cloudflare/Domain')"` in `apps/backend` loaded
  the `default` entry, which exported `DomainErasure`, `layerDurableObjects` and
  `layerErasure`. Bun loaded the `src` entry with the same three exports.
- `layerDurableObjects() === layerDurableObjects({})`; two
  `{ jurisdiction: "eu" }` calls return the same Layer, which differs from the
  no-option Layer.
- `Cloudflare.Workflows.layerDurableObjectEngine` is a function, and
  `DomainCloudflare.DurableObjects` does not exist.

`apps/infra/test/local/domain-jurisdiction.test.ts` passed on beta.85 on local
workerd, 4 of 4 (measured on 2026-11-11, alone and in the full `test:local`
run). Its model (`domain-jurisdiction/model.ts`) declares every kind the factory
restricts: three aggregates, a view, two policies, a saga, a projection and a
stream. beta.85 hosts them as nine `Counters.<Class>` classes and also declares
a run class for each backfilled consumer and the model's `DomainDirectory`,
twelve in all (`declaredClasses`, `domain-jurisdiction/model.ts:196-216`). The
test shows that nothing asks for a jurisdiction with no option, that with
`{ jurisdiction: "eu" }` each of the twelve asks for `eu` exactly once and falls
back on local workerd, and that any other error from `jurisdiction()` stops the
Worker from starting (500). The `eu` run did not fail with the `fromBinding`
error of section 1.

On beta.86 with this patch, the file passes alone, 4 of 4 (measured on
2026-11-13). beta.86 moved the provider of the `Cloudflare.Domain.Backfill`
resource, which a model with a view or projection declares, to
`DomainCloudflare.providers()`, so the file's stack now merges both providers
(`cloudflareDomainProviders`, `domain-jurisdiction.test.ts:30`, `:37`), and its
path cases read the model's `CounterTotal` View instead of the Api aggregate
read beta.86 removed. The twelve classes keep their beta.85 names
(`domain-jurisdiction/model.ts:196-216`).

Local workerd does not implement jurisdictions. These tests show which namespace
the platform asks for and that the fallback is narrow. They cannot show where an
object runs, that an EU object is distinct from an unrestricted one, or any
regional, legal or retention property.

## 4. The `DurableObjects` bridge

`DomainCloudflare.DurableObjects` was a Pourover alias for
`layerDurableObjects()` under beta.84. beta.85 has no such export, and the
beta.85 patch does not add one. Only the jurisdiction fixture's bridge checks
named it, and the beta.85 fixture migration removed those checks: the default
fixture calls `layerDurableObjects()`
(`apps/infra/test/local/domain-jurisdiction/default/worker.ts:12`), and the
Layer test compares the `eu` Layer with it
(`domain-jurisdiction.test.ts:183-205`).
`rg -n 'DomainCloudflare\.DurableObjects\b' apps packages tools` finds nothing,
`pnpm check` passes, and `domain-jurisdiction.test.ts` passes when it runs alone
(measured on 2026-11-11), so the bridge is retired.

## 5. Erasure, registration, read-validation and adapter hunks

The erasure hunks are Pourover's own, not a backport. Upstream beta.87 has no
way to delete a Domain object's stored history. They patch `DurableObjects` in
the forms of section 2, and `Cloudflare/index` re-exports them. A bare line
number below is in the patched `@alchemy.run/domain/src/DurableObjects.ts` when
no other file is named before it in its list item or paragraph, and otherwise in
the file named closest before it.

- `DomainErasure` is a service with seven calls
  (`@alchemy.run/domain/src/DurableObjects.ts:2950-2978`).
  `eraseHistory(ref, request)` deletes one aggregate instance's events, receipts
  and undelivered outbox rows through a seq, in one storage transaction, and
  keeps its state and version (`:1092-1145`). It answers `Behind` and changes
  nothing when the version is below that seq. It cancels the scheduled commands
  whose names the request lists exactly, or every one when the stored state has
  the request's tag (`cancelScheduled`, `:1071-1091`, below). When the stored
  state has the tag `unlistInState` names, it also takes the instance out of its
  model's backfill directory: inside the transaction it deletes the aggregate's
  `bf:id` and sets `registered` and the id-free `bf:unlisted` mark
  (`:1124-1130`), so the instance is not listed again (below), and after the
  transaction it deletes the instance's directory row, walking from its leaf
  down each split node (`unlistIn`, `:2984-2995`, over the directory's `unlist`,
  `:783-791`). A failed walk dies, and a repeat converges. Without
  `unlistInState` nothing is unlisted. `purgeInbox(policy, ref, through)`
  deletes an unkeyed policy's undelivered inbox rows for one source and keeps
  its `seen` markers (`:1582-1596`).
- A point-in-time restore rewinds an aggregate instance's version, but each
  policy keeps its `seen:<source>:<seq>` markers, so it drops the restored
  instance's new events at reused seqs as already seen. `seenThrough(ref)`
  answers the highest seq that any policy of the aggregate's model reading that
  aggregate has accepted for the instance, whether its `from` is the aggregate
  or an array that lists it. It reads those markers in each such policy's object
  (`@alchemy.run/domain/src/DurableObjects.ts:1597-1609`), and dies for a keyed
  policy, whose object no source names. It also reads the checkpoint of every
  View of the model that reads the aggregate and is keyed by it (`checkpoint`,
  `:1502-1503`), and dies for a View that reads it but is keyed otherwise
  (`:3092-3128`). Projections and streams keep their own checkpoints, which it
  does not read. `advanceVersion(ref, to)` raises the version to `to` in one
  storage transaction and keeps the state (`:1146-1169`). It never lowers it and
  touches no event, receipt, outbox or scheduled row, so the next event is
  `to + 1`. Pourover's `reapply` (`apps/backend/src/onboarding/CaseStore.ts`)
  calls both first, then `seedView`.
- A View that mirrors one aggregate keeps every delivery in its input log
  (`in:<n>`) for good upstream, the profile of each `ProfileSaved` included.
  `eraseView(view, ref, request)`
  (`@alchemy.run/domain/src/DurableObjects.ts:3147-3172`) reaches the View key
  named by the instance's id and runs its `eraseInputs` (`:1413-1454`): in one
  storage transaction it deletes the key's `in:` rows of that aggregate's stream
  through `request.through`, in batches of at most 128 keys, and keeps the
  snapshot, whose checkpoint drops a late redelivery of an erased seq. It
  answers `Behind { checkpoint }` and changes nothing while the key has not
  applied that seq. In the state `unlistInState` names, it also deletes the
  key's `bf:id`, sets `registered` and `bf:unlisted` (`:1435-1440`), closes its
  open sockets, and after the transaction walks the key's row out of the
  directory with `unlistIn`. It dies for a View that reads anything but that
  aggregate, is keyed otherwise (`mirroredAggregate`, `:2997-3006`) or emits
  events, since an emitted entry would hold a copy the erase does not reach.
  `seedView(view, ref)` (`:3173-3196`) reads the instance's current state and
  version and runs the key's `seed` (`:1455-1488`): it resets the snapshot to
  that state, sets the stream's checkpoint to that version and raises the key's
  own version, so open sockets accept the push. It answers `Ahead`, and
  `seedView` reads the instance again, while the key has applied a later seq, up
  to five times (`SEED_ATTEMPTS`, `:2878`), and dies after that; it also dies
  for a View whose state schema is not the aggregate's own. `reapply` calls it
  after `advanceVersion`, so the View's checkpoint equals the raised version and
  the next event reaches it.
- After a restore, the history at a ledger row's seq can belong to another
  timeline, so the version alone cannot say whether the row's erase still holds.
  `lastEventThrough(ref, through)` reads one row
  (`@alchemy.run/domain/src/DurableObjects.ts:896-906`): the stored event with
  the highest seq at or below `through`, still encoded, or `None`. An erase
  removes every event through its seq, and an advance leaves seqs with no event,
  so an answer below `through` means nothing was ever stored there. `reapply`
  treats a row as held only on `None` or on that case's own expiry at `through`,
  with the row's `openedSeq` and outcome. Before the rows, it completes an
  `Expired` state whose own expiry is still stored at `erasedThrough`: it
  records and erases through that seq, under the stored expiry's case, confirms,
  then raises the `expired` alert. CaseErasure raises it before confirming, so a
  failure between the two raises it again there; in `reapply` it leaves the
  alert unraised. That covers an expiry CaseErasure dropped as seen after a
  restore, whatever the ledger holds for that seq. An `Expired` state with
  nothing stored at or below `erasedThrough` and no row for it was erased but
  never confirmed; `reapply` confirms it and answers that seq as `confirmed`.
  Any other history at that seq, or a resolved expiry under `Expired`, is a
  defect.
- `layerErasure` (`@alchemy.run/domain/src/DurableObjects.ts:3031`) builds the
  service over the platform `makePlatform` builds, which
  `DomainCloudflare.layerDurableObjects` uses, so it reaches the same
  namespaces, and so the same jurisdiction, the platform routes with. The
  platform carries a record of each hosted model's aggregate, view, policy and
  directory namespaces under an own enumerable symbol key (`Hosted`,
  `:1982-2011`, filled at `:2066`, `:2215`, `:2257`, `:2333` and `:2547`,
  attached at `:2574`), so a `Platform.of({ ...platform })` wrapper keeps it. A
  platform without it, such as `Domain.InMemory`, fails at layer build. A call
  names an aggregate, policy or view, and reaches the one hosted model that
  declares it (`hostedOnce`, `:3040`). A name that two hosted models declare
  dies: each model has its own classes, and the call cannot tell them apart.
- Two Pourover services call it, both in
  `apps/backend/src/onboarding/CaseStore.ts`: `CaseStoreLive`, for
  `CaseErasure`'s erase (`eraseHistory`, `purgeInbox`), and `CaseReapply`, the
  owner's `reapply`, which calls all seven; `CaseStoreLive` also runs
  `eraseView` for every view of `Onboarding.views`, after `purgeInbox`
  (`apps/backend/src/onboarding/CaseStore.ts:101-120`). Only a deletion's
  request names `unlistInState: "Deleted"`
  (`apps/backend/src/onboarding/CaseStore.ts:72-77`, `:81-84`); a case's erase
  and a workflow expiry keep the listing, because the workflow lives on.
- The erasure code imports nothing Cloudflare-specific. It reads storage through
  `ObjectState` and cancels through the instance's own callback API, so it runs
  on any host `makePlatform` serves (inferred; only the Cloudflare host is
  tested).

The registration hunk is Pourover's own too. Upstream beta.87's `send` and
scheduled-job callback list an aggregate instance in its model's directory
before they decide (`ensureRegistered` at
`repos/alchemy/packages/domain/src/DurableObjects.ts:857` and `:885`), so a
command `decide` rejects, such as a signed-in client's command naming another
client's id, stores `registered`, `bf:id` and the directory row for that id.
Measured on beta.85 on local workerd with the call moved back before decide, as
upstream has it (2026-11-11): the rejected-command case in
`apps/infra/test/local/account-deletion.test.ts` found the commanded id in
`Onboarding.ClientOnboardingAggregate` and `Onboarding.DomainDirectory`, and the
refused read's id in no class. beta.86 lists the same way (read from source).

The hunk lists only after an accepted commit, and outside the exclusive section.
`commit` reports `accepted` only when it committed a new decision
(`@alchemy.run/domain/src/DurableObjects.ts:941-994`). `send` and the job
callback then list the instance after `exclusively` returns and before the
outbox kick (`listAfterCommit`, `:1001-1020`, called at `:1024` and `:1061`).
The directory is another Durable Object. Its call goes through `unwrapDefects`,
which retries a call that fails in transit for about a minute (`:246-268`), and
Cloudflare resets an object whose `blockConcurrencyWhile` callback runs past 30
seconds (https://developers.cloudflare.com/durable-objects/api/state/, read on
2026-11-11). Upstream never calls another object inside `exclusively`: it stages
backfill messages in the commit and sends them after it, and lists a view key in
the key's own job so that its sources' messages do not wait on the directory. So
other events on the instance, such as a read or another command, do not wait for
the listing. The reply does, as upstream's did, so it arrives after the instance
is listed. The kick follows the listing too, so the commit's deliveries reach
policies after it unless the 10-second backstop fires first. A failure, a defect
or an interruption is logged at ERROR
(`<aggregate>: listing failed; the next accepted commit retries`, `:1018`) and
changes neither the commit nor its reply. `registered` stays unset, so the next
accepted command or fired job lists the instance.

An unlisting erase wins over every listing, including one it overlapped. A
listing reads `registered` before it calls the directory, so an erase can commit
while that call is in flight: the 10-second backstop can deliver a deletion
during a slow first listing, and the erase runs while the listing waits on the
directory, because the listing holds no gate. The erase therefore sets
`bf:unlisted` in its transaction, and the listing, once the directory answers,
checks the mark in a short exclusive section before it stores `registered` and
`bf:id` (`@alchemy.run/domain/src/DurableObjects.ts:1007-1013`). When the mark
is set it stores nothing and walks the row it wrote out of the directory, with
the erase's own `unlistIn`. An accepted commit on a marked instance lists
nothing and repeats that walk (`:1004`), so a failed walk is retried by the next
one, such as an owner's resent deletion. The exclusive sections hold only the
instance's own storage; every directory call stays outside them.

A rejected command, a resend answered from its receipt, a job cancelled after
its alarm claimed it and a read list nothing. The check is the `registered` flag
rather than the version, so an instance first committed before beta.85 is listed
by its first accepted command or job after the upgrade. Four gaps remain, all
inferred from source and none measured:

- An instance whose only accepted commit failed to list stays unlisted until its
  next accepted commit. Upstream failed that command instead.
- An instance first committed before beta.85 that receives no accepted command
  or job after the upgrade stays unlisted, as on upstream, where a rejected
  command would also list it. A workflow deleted before this patch carries no
  mark, so an owner's resent deletion would list its id again; `reapply` would
  not (traced, not measured).
- After an unlisting erase, the directory keeps the deleted id when the
  listing's take-back walk fails, or when the listing's directory call stored
  the row but kept failing in transit until `unwrapDefects` gave up. It stays
  until the instance's next accepted commit, or a `reapply` that erases it
  again, and nothing sends either by itself. `bf:id` never returns: only the
  exclusive check stores it, and only while the mark is unset.
- A directory leaf splits by copying a page of rows to its children and then
  deleting them from itself, outside one transaction, so an unlisting between
  the two is undone by the copy (below).

The first two matter only when a deploy runs a backfill over the directory,
which only a deploy that adds a view or projection to the model does. The
Onboarding model now declares `ClientProgress`, and each stage's first
Onboarding deploy carries it, so that backfill finds no instance (nothing is
deployed; inferred). Close both before any deploy that adds a view or projection
to a model whose aggregates already have instances, and before re-adding
`ClientProgress` after a rollback below it; a stack kept with `NO_DESTROY` from
before the View runs a real backfill on its next deploy. A View key is listed by
upstream's `ensureRegistered` on its first delivery
(`@alchemy.run/domain/src/DurableObjects.ts:870-876`, `:1492`), which registers
and then stores `bf:id` outside the exclusive section, so an unlisting View
erase that lands between the two leaves `bf:id` stored again; no later delivery
lists it again, because `registered` stays set (inferred; a deletion makes no
later View delivery in practice). The last two gaps keep a deleted user's id in
`Onboarding.DomainDirectory`, which is personal data whether or not anything
reads it, so `docs/guides/personal-data.md` row O11 records them with the
owner's recovery. On beta.85, with the hunk, the rejected-command case found
neither id in any class, and the read id's own first accepted command listed it
in both classes. With `listAfterCommit` disabled, that positive control failed
without the directory (measured on 2026-11-11, each red run with `-t`, 1 failed
and 3 skipped; with the hunk the file passed 4 of 4). On beta.86 with the hunk
the file passed 4 of 4 run alone (measured on 2026-11-13).

`domain-erasure.test.ts` measures the overlap on local workerd. Its fixture
holds one instance's directory `register` until the test releases it
(`apps/infra/test/local/domain-erasure/probe.ts`). The instance's first command,
`Close`, commits and starts its listing; the erase with
`unlistInState: "Closed"` commits while the listing waits; the test then
releases the call. Released to list, the instance and the directory hold the id
at `7ea3f72c62` and nothing with the mark; a later send lists nothing either.
Released as a directory defect, the failed listing leaves `registered` unset at
`7ea3f72c62`, so a later send lists the id; with the mark it does not
(`domain-erasure.test.ts:256-296`; measured on 2026-11-11, 2 failed and 15
passed before the mark, 17 of 17 with it, and 17 of 17 again on beta.86 on
2026-11-12, before the four View cases below were added).

beta.86 changed the stored layout the erasure reads in three places, and the
hunks follow it:

- **Scheduled commands are named.** beta.86 keys a job by its name, which
  Pourover's `schedule` calls set from their `commandId` option, so the names
  are still `case-review:<seq>` and the rest (`caseTimerIds` in
  `packages/onboarding/src/Client/AccountCase.ts:28-33`, which `historyOf` in
  `apps/backend/src/onboarding/CaseStore.ts:60-77` passes as
  `cancelScheduledIds`). `scheduled:<name>` holds the token of the job that may
  run, and a fired job commits only while its token is stored
  (`repos/alchemy/packages/domain/src/DurableObjects.ts:884-892`).
  `armed:<name>` holds the latest arming's command id and due time, and an
  arming with the same command id changes nothing (`:911-916`). The alarm table
  is reached only through the instance's callback API, so `cancelScheduled` no
  longer reads `alchemy_alarm_callbacks`. For each name, the named ones or, when
  it cancels all, every name under `scheduled:` or `armed:` (patched
  `@alchemy.run/domain/src/DurableObjects.ts:1071-1091`), it counts the job when
  `timers.getStatus` finds it pending and cancels it with `timers.cancel`, which
  joins the erase's storage transaction (read from source, not tested). It then
  deletes `scheduled:<name>` and `armed:<name>`. So a job an alarm pass had
  already claimed records nothing, because its token is gone. A job stored
  before tokens has neither key, so a cancel of every job misses it and it still
  runs (inferred from source; nothing is deployed, so no stage holds one).
  Deleting the token, rather than writing `cancelled` as upstream's `unschedule`
  does (`packages/domain/src/DurableObjects.ts:923-937` in `repos/alchemy`),
  leaves no key behind. Deleting `armed:` means a later arming under the name
  arms it again, even with the same command id, and that no arming command id,
  which names the source instance, outlives the erase. The `scheduled` count is
  the number of jobs that were pending.
- **Routed cursors.** beta.86 keeps `routed`, the version at which each view or
  projection was last live, and withholds a commit's deliveries from a consumer
  whose cursor is not the version before the commit (`CatchUp.ts` and
  `Backfill.ts` in `repos/alchemy/packages/domain/src`). `advanceVersion` moves
  every cursor equal to the old version to `to` (patched
  `@alchemy.run/domain/src/DurableObjects.ts:1157-1165`), so a live consumer
  stays live across the gap, and leaves a lagging one where it was. Without
  that, the first commit after an advance would hand every live view to the
  backfill. Policies are always live.
- **Hosted models.** The platform has one call, `model`, which returns a host
  per model. The record is per model (above), and `modelName` comes from the
  hosted model `hostFor` receives.

The events (`event:<seq>`), receipts (`receipt:<commandId>`), outbox and inbox
rows (`outbox:` and `inbox:`, each with `source` and `seq`), the `meta` record
and the `seen:<source>:<seq>` markers keep their beta.84 keys and shapes. A
scheduled command's receipt is now stored under its arming's command id, and the
erase deletes it by version like any other. The backfill keys on an aggregate
are `registered`, `bf:id` and the `bf:q:` control messages, and the patch adds
the id-free `bf:unlisted` mark. They carry no event payload, but `bf:id` and the
directory row `i:<source>:<id>` name the instance's id. Only a backfill run
reads them, and Domain lists an instance so that a consumer added later can
reach it, upstream before its first commit
(`repos/alchemy/packages/domain/src/DurableObjects.ts:743-749`) and as patched
after its first accepted one (above). An erase leaves them unless
`unlistInState` matches, and always leaves `bf:q:`, which only a model with
views or projections stages. A view or projection keeps its own copy of what it
read, which `eraseHistory` does not touch; `eraseView` erases a mirroring View's
copy, and no other kind is erased.

`apps/infra/test/local/domain-erasure.test.ts` runs on local workerd, under both
the EU and the unrestricted factory, with `layerErasure` behind a spreading
wrapper over the platform's `model`. It showed the erase and its repeat, newer
events and receipts kept, a repeat that cancels nothing scheduled after it,
cancel-all in the named state, `Behind`, a refused seq 0, 300 events past the
128-key delete limit, the inbox purge, the namespaces each call addresses, and
the in-memory refusal. It also showed the seen high-water read from the markers,
not the version, an advance and its repeat, one that would lower the version
changing nothing, a refused negative version, and, across the gap, a resend
answered from its receipt, the next event at `to + 1` and its policy run. It
showed the seen high-water of a policy whose `from` is an array, and the last
event at or below a seq: the event itself, an earlier one across an advance gap,
and `None` after an erase. It also shows the unlisting: in a state other than
the named one no directory call is made and both the directory and the aggregate
keep the id; in the named state one call reaches `Erasures.DomainDirectory@eu`
and no class holds the id; a repeat converges; and a later send commits at the
next version while only the aggregate holds the id, through its new event and
receipt (`domain-erasure.test.ts:213-254`). It also shows that an erase wins
over a listing it overlapped, and over one that failed (above). Four View cases
show an erase through a seq removing the history from every class while the View
keeps its state, a repeat erasing nothing, `Behind` at a seq the View has not
applied and on an untouched key, an emitting View refused, the unlisting of the
View's directory row in the named state only, `seenThrough` counting the View's
checkpoint, and `seedView` after an advance, whose next write reaches the View.
It passed 21 of 21 on beta.86 with this patch, the four View cases included, run
alone (measured on 2026-11-12), and 21 of 21 again on beta.87 with the
re-created patch, run alone (measured on 2026-12-01). On beta.85,
`case-erasure-ledger.test.ts` showed a watch across the gap and passed 17 of 17,
and `account-deletion.test.ts` showed a deleted account held only by
`CaseErasureLedger`, `Onboarding.CaseErasurePolicy` and
`Onboarding.RemindersPolicy` (measured on 2026-11-11). On beta.86,
`case-erasure-ledger.test.ts` passes 18 of 18, with a View watch across a
restore and `reapply`, and `account-deletion.test.ts` 4 of 4, where the user id
is held by `CaseErasureLedger`, `Onboarding.CaseErasurePolicy`,
`Onboarding.ClientProgressView` and `Onboarding.RemindersPolicy` and by neither
directory class (measured on 2026-11-12 and 2026-11-13, each file alone). Since
2026-11-22 the workerd ledger file keeps 4 of those 18 cases, and
`apps/backend/test/onboarding/case-erasure-ledger.test.ts` runs the other 14
through the same patched calls on the in-process host. On beta.87 the workerd
file passes 4 of 4 alone (measured on 2026-12-01). Local workerd does not
enforce the 128-key limit or jurisdictions, and no test runs an erase against a
live drain or alarm pass. The unlisting has a window it cannot close: a
directory leaf splits by copying a page of rows to its children and then
deleting them from itself, outside one transaction
(`repos/alchemy/packages/domain/src/Backfill.ts:1584-1593`), so an unlisting
between the two can be undone by the copy. A leaf splits only past 256 instances
(inferred from source, not measured).

The read-validation hunks patch `Api.ts` and `Watch.ts`. Upstream judges an
`events` read only on the entries it emits: the View handler calls
`check("events")` per entry (`repos/alchemy/packages/domain/src/Api.ts:736`),
the Stream handler the same (`:671`), and `CaughtUp` goes out unjudged. A View
with `events: []`, such as `ClientProgress`, therefore let any signed-in client
follow another client's key, on both transports (measured red at the patch
before these hunks: a foreign `events` read yielded `CaughtUp`). Every other
read kind judges the state it reads, and `watch` judges its first frame. The
patched View handler checks the decoded snapshot state before it streams, and
the Stream handler the latest entry (`@alchemy.run/domain/src/Api.ts:662`,
`:727-735`). On the WebSocket, `markCaughtUp` takes the key's current state and
puts it first in the history push as a judged item that sends nothing
(`@alchemy.run/domain/src/Watch.ts:136-155`), and `viewPush` and `streamPush`
pass it (`:199`, `:246`). So a refused reader receives no history and no
`CaughtUp`. Since beta.87, `Domain.InMemory` serves a live read's WebSocket too,
through upstream's `serveSocket` (`Watch.ts:263-310`), which pushes with the
same `viewPush` and `streamPush`, so the judged item reaches that socket as well
(alchemy-run/alchemy#3294; traced from source, not tested). A `validate` that
allows past entries but refuses the current state now refuses the read at once,
as `list` already did; `ClientProgress`'s rule depends only on the key.
`packages/onboarding/test/ClientProgress.test.ts` refuses a foreign `events` and
`list` and an anonymous `events` over RPC, and
`apps/infra/test/local/case-erasure-ledger.test.ts` a foreign and an anonymous
live `events` over the real gateway. Stream live `events` is untested; no
Pourover model has a Stream.

The adapter hunks patch `Foldkit.ts`, Domain's Foldkit adapter, so it runs on
the pinned Foldkit canary. Upstream builds each Command with `execute`, and
`DomainFoldkit.make` throws at load on the canary
(`Command.define(...) no longer accepts execute`), and its watch is a raw
Subscription entry that a Block's registry does not accept (TS2769 at four
sites; measured on 2026-11-12). The patched `src/Foldkit.ts` types Command and
query definitions as `Command.LayeredCommandDefinitionWithArgs` with a `layer`
(`LayeredCommand`, `:120`), builds commands and queries with a `handler` that
yields the Api client once and reads `CommandHeaders` per call (`:212-255`,
`:288-325`), and closes the error channel with `Effect.orDie`, which only an
interruption reaches. `watch` takes
`{ name, messages, key, isEnabled?, toMessage, onFailure, onDefect }` and
returns a `WatchSubscription`, a layered entry that a Block's
`makeSubscriptions` hosts (`:380`, `:403-412`). `watchRead` builds it with the
top-level `Subscription.make`, with `{ key }` as its dependencies and
`isEnabled` as its `when`, captures the client once, and logs
`Domain watch defect` at ERROR with the Cause before `onDefect` maps a defect
(`:490-538`). `events` is unchanged, because nothing uses it. The emit of the
unpatched `src/Foldkit.ts` reproduces the published `lib` byte for byte, apart
from the map line (measured). No app imports the adapter: the www-app watches
the View with its own Subscription
(`apps/www-app/src/pages/onboarding/watchClientProgress.ts`).

## 6. Retirement conditions

Each part retires on its own evidence. A source sentinel only starts a review.

- **Queue hunks.** `tools/vendored-repos/test/queue-wake-patch.test.ts` fails
  when the vendored queue stops returning from a busy lease or stops deleting
  the lease blindly. It reads only the `queue` function, from
  `const queue = <Row>(` to the next section rule, because the projection drain
  has its own busy return. Both still hold at beta.87
  (`repos/alchemy/packages/domain/src/DurableObjects.ts:352` and `:359`). It
  names the regression files. Remove only the queue hunks, and only after every
  queue case passes without them.
- **Erasure hunks.** `tools/vendored-repos/test/domain-erasure-patch.test.ts`
  fails when the vendored host (`domain/src/DurableObjects.ts` and every file
  under `domain/src/Cloudflare`), the platform contract or the backfill
  (`domain/src/Backfill.ts`) matches any of `erase`, `purge`, `forget`,
  `compact`, `redact`, `prune`, `truncate`, `restore`, `rewind`,
  `advanceVersion`, `seenThrough`, `lastEventThrough`, `unlist` or `unregister`
  at a word start, in any case, plus `seed` in the host and `seedView` in the
  contract, whose `Platform.ts` already says `seed` for a Story's history
  (`domain-erasure-patch.test.ts:75-97`). None matches at beta.87. A second case
  pins the vendored backfill formats the unlisting restates: the directory key,
  the split forwarding, `childFor`, `leafOf`, `digitsOf`, `ID_KEY`, the
  `registered` early return and the leaf registration. A third pins the order
  the View erase relies on: each View's `subscribe` call before the policies'
  `subscribeConsumer`, `subscribe` appending, `fanOut` in subscriber order, and
  the host's `queue` staging and draining rows in key order
  (`domain-erasure-patch.test.ts:49-73`). A policy row that drained first would
  let `eraseHistory` delete the View's undelivered row, `eraseView` would answer
  `Behind` on every redelivery, and a deletion would never reach
  `DeleteAuthUser`. A fourth anchors, by the erase call that reads each key, the
  upstream lines that write `event:`, `receipt:`, `armed:`, `scheduled:`, the
  queue's `outbox:` and `inbox:`, `seen:` and a View key's `in:`
  (`storageKeyWrites`, `domain-erasure-patch.test.ts:109-128`); they lie outside
  every hunk, so a rename still applies the patch and the erase would find
  nothing. A fifth fails on any line of the host's files, `Platform.ts` or
  `Backfill.ts` that writes the backfill id beyond the six reviewed writers
  (`reviewedIdWriters`, `:150-157`), a line that also reads the id included,
  whether it names the key as `ID_KEY` or as `bf:id` in any quotes, because a
  writer that does not check `bf:unlisted` brings a deleted user's id back. Five
  self-tests run both on in-memory copies of those files, with `armed:` renamed,
  with an extra writer, with a writer on a line that also reads the id, with a
  writer in `Backfill.ts` whose key is a template literal and with a writer in
  `Cloudflare/index.ts`, and expect each to fail. Compare an upstream API with
  all seven `DomainErasure` calls, run `domain-erasure.test.ts`, both
  `case-erasure-ledger.test.ts` files (`apps/infra/test/local` and
  `apps/backend/test/onboarding`) and `account-deletion.test.ts` against it, and
  remove only the erasure hunks once it covers every case there. beta.86's
  `unschedule` (`DurableObjects.ts:924-938` upstream) cancels one command by
  name and erases nothing, so it is not such an API.
- **Registration hunk.**
  `tools/vendored-repos/test/domain-registration-patch.test.ts` fails when the
  vendored host's `send` or scheduled-job callback stops calling
  `ensureRegistered` right before its exclusive section, whatever the
  whitespace. Read the vendored code first: remove the hunk only if upstream
  lists only accepted decisions without calling the directory inside the section
  and never lists an instance an erase unlisted, and the rejected-command case
  in `account-deletion.test.ts` and the overlapped and failed listings in
  `domain-erasure.test.ts` then pass without it. The `bf:unlisted` mark spans
  this hunk and the erasure hunks, so it retires with the later of the two.
- **Read-validation hunks.**
  `tools/vendored-repos/test/domain-read-validation-patch.test.ts` hosts a small
  `Notes` model with a non-emitting View and a Stream with no entry for the key
  on `Domain.InMemory`, whose `validate` refuses one key; both `events` reads
  and both `list` reads must fail. That is why `tools/vendored-repos` has
  `@alchemy.run/domain` as a devDependency, the same installed instance the
  other workspaces use. A second case fails when the vendored `Api.ts` `events`
  handlers or the `Watch.ts` `markCaughtUp` signature and call change. Remove
  the hunks only if upstream judges the key before any history and the first
  case passes without them.
- **Adapter hunks.** `tools/vendored-repos/test/domain-foldkit-patch.test.ts`
  fails when the vendored `Foldkit.ts` stops building Commands with `execute` or
  its watch as a raw entry, so upstream may target the Foldkit release that
  Blocks and Effect Layers (foldkit#1655) land in. Remove the hunks only if
  upstream builds Commands with a `handler` and returns a watch entry a Block's
  `makeSubscriptions` hosts, and `pnpm --filter @pourover/www-app test` and the
  local `www-app.test.ts` pass without them; otherwise re-derive them from the
  new source.
- Every snippet guard refuses an anchor that occurs more than once in the
  vendored source (`tools/vendored-repos/test/support/ambiguousAnchors.ts`),
  because a presence or order check on a duplicated anchor can read a copy that
  is not the code it guards.
- Each guard was checked against the patched source, which stands in for an
  upstream that ships what it guards: the queue guard finds neither string in
  the patched `queue`, the erasure guard matches the patched host, and the
  registration guard matches neither patched call (measured on 2026-11-12). The
  order case went red with `list.push` changed to `list.unshift` in the vendored
  `Kernel.ts`, the read-validation case with the vendored `markCaughtUp`
  signature changed, and the adapter guard with one anchor of the vendored
  `Foldkit.ts` changed, each restored after (measured on 2026-11-12).
- **Jurisdiction hunks.** Retired in the beta.85 upgrade (section 1), with their
  guard, `domain-jurisdiction-patch.test.ts`.
- **Domain internal-export patch.** Retired in the beta.85 upgrade, with its
  guard, `domain-internal-patch.test.ts`. The manifest still blocks
  `@alchemy.run/domain/internal` (`packages/domain/package.json`), and the host
  now lives inside the Domain package and imports its neighbours by relative
  path, so nothing needs it.

The whole patch and its `patchedDependencies` entry go only when no hunk
remains. The patch is keyed by the exact version, and pnpm refuses an unused
patch, so every `@alchemy.run/domain` bump regenerates it (section 2) or deletes
it.

## 7. Before a stage runs the `eu` entries

The entries select `eu` since the retention release. A stage that ran the
unrestricted entries and then deploys them addresses new, empty objects, so
these gates come first.

- **Placement gate.** A separately authorized synthetic stack switches one
  Worker EU, unrestricted, EU on the same Worker and classes. It records, from
  inside each object, its jurisdiction and id, and shows distinct state and the
  original receipt after the switch back. It covers every kind in section 3 and
  a watch's connect, push and reconnect. A missing observation fails it.
  `apps/infra/test/domain-placement.test.ts` passed on 2026-11-02 under the
  beta.84 queue-and-jurisdiction patch (`be570648…`, section 2). After the
  erasure hunks changed the patch, it passed again on 2026-11-06, at commit
  `7d112d939f`, under the beta.84 patch `6f65fa35…`. On beta.86, where the
  factory is upstream and the patch is `45136cf2…`, now on
  `@alchemy.run/domain`, it passed again on 2026-11-13, at `8ca6b4b91b`, run
  alone. Pull request #105 then rewrote the test and its helpers without
  changing the patch, and the gate has not run since. beta.87 re-created the
  patch as `c18af836…` with the same hunks, so the gate is due again. Its pins
  now name the beta.85 classes, `<Model>.<Class>`, and it observes only the
  hosted classes (`apps/infra/test/local/domain-jurisdiction/model.ts:197-207`,
  `apps/infra/test/domain-placement.test.ts:155`). They include one View class,
  `Counters.CounterTotalView` (`domain-jurisdiction/model.ts:201`), so the gate
  checks a View's placement through the same placed path. It does not check the
  backfill's `DomainDirectory` or run classes, or
  `Onboarding.ClientProgressView` itself (inferred from the fixture, not run).
  It does not check `CaseErasureLedger`, the hand-written EU class
  (`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:64`). The retention
  drill at the same commit (`apps/infra/test/account-case-retention.test.ts`)
  read `jurisdiction: "eu"` inside it. Rerun both when the patch hash changes,
  so before any stage deploys beta.87.
- **Cutover gate.** A fresh census of the target stage's account, Workers,
  classes, objects, alarms and queued work. Unknown data is protected. Old
  alarms and producers are quiesced before the switch. On beta.85 the census
  also covers the Domain version 0 rename: the first beta.85 deploy of a Worker
  without an `alchemy:domain:v<N>` tag renames each hosted class after its model
  (`packages/cloudflare/src/Domain/Version.ts:5-25`, `:108-145` at beta.85).
  beta.86 drops that migration: each class declares `renamedFrom` its bare name
  instead (`repos/alchemy/packages/domain/src/Cloudflare/index.ts:227-232`), and
  `refuseDowngrade` is gone (`rg refuseDowngrade` finds nothing in
  `packages/cloudflare/src` or `packages/domain/src`). How either meets a
  jurisdiction is unmeasured.
- **Rollback.** Before EU writes, the earlier release with the no-option entry
  is the way back. After EU writes, a rollback keeps the EU namespace; serving
  the stale unrestricted objects again is not a recovery. If that is not
  possible, stop and fix forward. beta.85 refused to deploy over a Worker that a
  newer Domain version deployed (`refuseDowngrade`,
  `packages/cloudflare/src/Domain/Version.ts:80-89` at beta.85), but beta.84 has
  no such check, and beta.86 removed it. A beta.84 deploy after a beta.85 one
  would declare the old class names and drop the renamed ones (inferred from
  source, not measured). The retention release has its own floor (`AGENTS.md`,
  "Retention ships dormant and has a floor").

Retention, erasure and legal review are separate gates. The erasure hunks in
section 5 supply a mechanism and satisfy none of them.
