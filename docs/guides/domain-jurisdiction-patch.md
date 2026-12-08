# Domain patch

Pourover runs `@alchemy.run/domain@2.0.0-beta.88` with one pnpm patch,
`patches/@alchemy.run__domain@2.0.0-beta.88.patch`. It carries two independent
changes: the queue's lease ownership checks (`AGENTS.md`, "Patched
dependencies") and the Domain erasure service, which also unlists an erased
object from its model's backfill directory (section 5). Two changes the beta.87
patch carried retired with beta.88, because upstream now does what they did: the
backfill registration fix and the read validation of `events` reads (section 6).
A Domain Foldkit adapter retired earlier, when the web apps left Foldkit. The
patch changes `@alchemy.run/domain/src/DurableObjects.ts`, the host shared by
the Cloudflare, Rivet and Effect Cluster adapters, and
`@alchemy.run/domain/src/Cloudflare/index.ts`, which re-exports the erasure
service. The guide keeps the file name a beta.84 jurisdiction backport gave it,
because other documents cite its sections.

The Onboarding Worker uses the upstream jurisdiction factory. Both deployable
entries, `SendingOnboardingWorker` and `RecordingOnboardingWorker`, call it with
`{ jurisdiction: "eu" }` (`apps/backend/src/onboarding/worker.ts:62`), so every
Domain object they create selects the `eu` jurisdiction. Local workerd ignores
the option. Section 7 gives the gates before a stage runs that release.

## 1. What upstream provides

Durable Object jurisdictions are upstream since beta.85, and the patch carries
none of them. At beta.88, in `repos/alchemy`:

| Part                                                                                 | beta.88                                                                                                                                              |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `layerDurableObjects({ jurisdiction? })` and `DurableObjectsOptions`                 | `packages/domain/src/Cloudflare/index.ts:689`, `:821`. It also takes `locationHint`, `backfillTimeout` and, new in beta.88, `retention` (section 5). |
| Every declaration restricts its namespace before any store uses it                   | `placed` (`packages/domain/src/Cloudflare/index.ts:89`), which is `placeObjects` (`packages/cloudflare/src/Workers/ObjectHost.ts:146-155`).          |
| One Layer per set of options                                                         | Memoized by jurisdiction, location hint, backfill timeout and the three retention windows (`packages/domain/src/Cloudflare/index.ts:704-706`).       |
| `Cloudflare.Workflows.layerDurableObjectEngine({ jurisdiction? })`, one per region   | `packages/cloudflare/src/Workflows/DurableObjectEngine.ts:86`.                                                                                       |
| `jurisdiction()` falls back only on local workerd's unimplemented-jurisdiction error | `restrictToJurisdiction` (`packages/cloudflare/src/Workers/DurableObject.ts:249-259`).                                                               |

beta.88 keeps every object of a model in one Durable Object class,
`<Model>.Domain`, and names each object `<Model>.<Route>/<key>`, such as
`Onboarding.ClientOnboardingAggregate/<userId>`
(`packages/domain/src/Cloudflare/Version.ts:3-12` in `repos/alchemy`). Each
route is placed on its own, so a model with twelve routes asks the class for its
jurisdiction twelve times, and once more for the deploy's migration, which
reaches every object through the class (`layout`,
`packages/domain/src/Cloudflare/index.ts:410-419` in `repos/alchemy`).

One upstream difference matters to Pourover. `fromBinding`
(`packages/domain/src/Cloudflare/index.ts:333-334` in `repos/alchemy`) places a
raw binding through `namespaceFromBinding`, which calls the binding's own
`jurisdiction()` without the local fallback. It wraps a class that the backfill
protocol or a lookup reaches by binding name when the isolate did not declare
it. On Cloudflare `jurisdiction()` is implemented, so only local workerd can
fail here. A local fixture that selects `eu` and declares a view, such as
`domain-jurisdiction/eu/worker.ts` or `domain-erasure/eu/worker.ts`, could reach
it in an isolate that did not build the model (inferred from source, not
measured); both suites pass on beta.88, which shows no failure, not that the
path ran. If `domain-jurisdiction.test.ts` ever fails with
`Jurisdiction restrictions are not implemented`, add the smallest hunk that
routes `fromBinding` through the same fallback.

## 2. Provenance

| Item                                                  | Value                                                              |
| ----------------------------------------------------- | ------------------------------------------------------------------ |
| beta.88 patch (queue and erasure), SHA-256            | `251255746298d9b3ed68201ba6ae91958c4bef1248f42fe18feddeb9692557aa` |
| beta.87 patch (all four changes), retired             | `4a45363cd6e0534b326cc21d87803cb18faf6224d9c703428251deb810689566` |
| beta.87 patch with the Foldkit adapter, retired       | `c18af8368788b1d04cee313ff1984e0ae74ca4ac296dce2427e950a01c4832b2` |
| beta.86 patch, retired                                | `45136cf211f1cb16fffa22ae4e0fb46fc2235b7b7bbbc921461d8c95e8fa291d` |
| beta.85 Cloudflare patch, retired                     | `82b78b15b75362f7503b568382d87f16aeb6eace85ba1d3bfb4a44705061860f` |
| beta.85 Cloudflare patch before backfill unlisting    | `eaa0091bbea3baeafcc1522169154dcbee8a1db4bbfd21c1e93c6177ca6c5d0c` |
| beta.84 base patch (queue repair only)                | `c1dcab99adfdbbd6b4607ca72143e046a6c8cfd928da86d4901dbd23c6ac356e` |
| beta.84 combined patch (queue and jurisdiction)       | `be570648629e3f080880d4949e6339bcc43c041ee52e4155dfbba70425bcd8c9` |
| beta.84 combined patch (queue, jurisdiction, erasure) | `6f65fa355644e067825b80b09c77832d32d23361a844abae2ae8eefa95369685` |
| beta.84 Domain internal-export patch, retired         | `cc10e3f86264d79fc5992f485c2854af943294200d6d52b9c42344a818b1cd4a` |

The published beta.88 `src` of the patched modules is byte-equal to
`repos/alchemy/packages/domain/src` (`VendoredRepos.test.ts` holds the copy at
the pinned version).

The patch changes two modules in `src` (the `bun` export condition), and in
`lib` both their JavaScript (the `default` condition, which Node and Vitest use)
and their declarations (the `types` condition): `DurableObjects` and
`Cloudflare/index`. It patches no source map. `DurableObjects` holds the queue
and erasure hunks. `Cloudflare/index` gains one re-export, so `DomainErasure`,
`layerErasure` and their result types still come from
`@alchemy.run/domain/Cloudflare`, where every Pourover caller imports them. The
Domain package has no `worker` export condition, so the Worker bundle loads
`lib`: a mutation of the installed `lib/DurableObjects.js` alone turns the cases
of `domain-erasure.test.ts` red (measured on 2026-12-08, section 6).

The hunks are written by hand in `src` only. The `lib` files are tsrs's emit of
the patched `src`, not hand edits. Compiling the unpatched beta.88 `src` the way
below reproduces the published `lib` JavaScript and declarations of both modules
byte for byte, apart from the trailing `sourceMappingURL` line the emit lacks
(measured on 2026-12-08 with tsrs `7.1.0-beta.tsrs2`; upstream built beta.88
with `7.1.0-beta.tsrs3`). To regenerate the patch:

1. Run `pnpm patch @alchemy.run/domain@2.0.0-beta.88 --edit-dir <dir>`. The edit
   directory starts from the current patch. Edit `<dir>/src/DurableObjects.ts`,
   or `<dir>/src/Cloudflare/index.ts` for the re-export. After a version bump,
   drop the old `patchedDependencies` entry first, so the edit directory starts
   from the published package, then port the old patch's `src` hunks by hand:
   beta.88 rewrote the host, so `patch -p1` applies none of beta.87's.
2. Copy `<dir>/src` to a scratch `<build>/pkg/src`. Link
   `<build>/pkg/node_modules` to the installed package's sibling `node_modules`
   (`node_modules/.pnpm/@alchemy.run+domain@2.0.0-beta.88_…/node_modules`, which
   holds `@alchemy.run/cloudflare` as its resolved optional peer), and
   `<build>/node_modules` to `node_modules/.pnpm/node_modules`, so imports and
   `@cloudflare/workers-types` resolve as they do in place.
3. Run `pnpm exec tsrs -p <build>/tsconfig.json`, with `files` set to the two
   patched modules under `pkg/src`, `rootDir` `pkg/src`, an `outDir`, and the
   package's own options: `module` `Preserve`, `moduleResolution` `Bundler`,
   `target` `ESNext`, `lib` `["DOM", "DOM.Iterable", "ES2023"]`, `jsx`
   `react-jsx`, `allowImportingTsExtensions`, `rewriteRelativeImportExtensions`,
   `verbatimModuleSyntax`, `strict`, `skipLibCheck`, `declaration` and
   `types: []`. It must report no error on the patched `src`, and reports none
   on beta.88 with or without the patch (measured on 2026-12-08).
4. Copy the emitted JavaScript and declarations of each module to `<dir>/lib/`,
   appending each published file's trailing `sourceMappingURL` line, with no
   newline after it, then run `pnpm patch-commit <dir>`. pnpm writes the new
   `patchedDependencies` entry in single quotes; change them to the file's
   double quotes. Update the hash in the table above and in section 7.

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
`apps/infra/test/account-case-retention/worker.ts`. The erasure fixture also
keeps receipts and seen markers for good,
`retention: { receipts: "forever", deliveries: "forever" }`, the setting section
5 asks of every host of the onboarding model. The other fixtures call the
factory with no option.

`apps/infra/test/local/domain-jurisdiction.test.ts` passes on beta.88 on local
workerd, 4 of 4 run alone (measured on 2026-12-08). Its model
(`domain-jurisdiction/model.ts`) declares every kind the factory restricts:
three aggregates, a view, two policies, a saga, a projection and a stream, plus
a run route per backfilled consumer and the model's directory, twelve routes of
`Counters.Domain` in all (`declaredClasses`). The test shows that nothing asks
for a jurisdiction with no option; that with `{ jurisdiction: "eu" }` the class
is asked for `eu` once per route and once for the migration, thirteen times,
falls back on local workerd and serves every path; and that any other error from
`jurisdiction()` stops the Worker from starting (500). Its probe records each
call at its route (`domain-jurisdiction/probe.ts`).

Local workerd does not implement jurisdictions. These tests show which namespace
the platform asks for and that the fallback is narrow. They cannot show where an
object runs, that an EU object is distinct from an unrestricted one, or any
regional, legal or retention property.

## 4. The `DurableObjects` bridge

`DomainCloudflare.DurableObjects` was a Pourover alias for
`layerDurableObjects()` under beta.84, retired in the beta.85 upgrade.
`rg -n 'DomainCloudflare\.DurableObjects\b' apps packages tools` finds nothing.

## 5. Queue and erasure hunks

Both hunk groups are Pourover's own, not backports. A bare line number below is
in the patched `@alchemy.run/domain/src/DurableObjects.ts` when no other file is
named before it in its list item or paragraph, and otherwise in the file named
closest before it.

**Queue.** beta.88 drains a queue only from its durable callback, reschedules a
drain that finds the lease busy at the lease's expiry, and hands on after a
five-second pass (`queue`, `packages/domain/src/DurableObjects.ts:571-640` in
`repos/alchemy`), which the beta.87 patch did itself. It still deletes a
processed row and the lease without asking whose lease it is (`:606` and `:609`
there). A row whose work outlives the 60-second lease lets another drain take
the lease and start the same row; the stale drain then deletes that drain's row
and lease. The patch keeps three checks:

- `takeLease` (`@alchemy.run/domain/src/DurableObjects.ts:603-618`) takes the
  lease as upstream's `acquireLease` does, and answers which lease this drain
  holds. A stored lease is read through `readLease` (`:568-578`): a number, the
  expiry, as upstream writes it, or a structured `{ owner, expiresAt }`
  (`StoredLease`, `:538-541`), which no code writes while `WRITE_OWNER_LEASES`
  (`:550`) is `false`. A lease that decodes as neither dies, so the queue stops
  with its callback, which retries. Upstream's own `acquireLease` stays for the
  projection drain, which the patch does not change.
- Before starting each row the drain checks that it still holds the lease, and
  stops when it does not (`@alchemy.run/domain/src/DurableObjects.ts:703`). It
  deletes a processed row only while it holds the lease (`acknowledge`,
  `:657-664`, `:705`), and lets go of the lease only when it is its own
  (`release`, `:666-671`, `:708`). A drain that lost its lease stops without
  scheduling anything: the drain that took the lease owns the rows.
- No check stops a row already started, so a row can run twice. Account writes
  and mail must still tolerate repeats.

**Erasure.** `DomainErasure` (`@alchemy.run/domain/src/DurableObjects.ts:4955`)
from `layerErasure` (`:5026`) has the seven calls of beta.87 with the same
signatures and answers. It reaches the objects the platform `makePlatform` built
declared, through the same namespaces and so the same jurisdiction: each hosted
model's aggregates, policies, views and directory walk are kept in a record
(`HostedNamespaces`, `:3990-4013`) under an own enumerable symbol key of the
platform (`:4761`), so a `Platform.of({ ...platform })` wrapper keeps it. A
platform without it, such as `Domain.InMemory`, fails at layer build. A call
names an aggregate, policy or view, and reaches the one hosted model that
declares it (`hostedOnce`, `:5035`); a name that two hosted models declare dies.

- `eraseHistory(ref, request)`
  (`@alchemy.run/domain/src/DurableObjects.ts:2443-2499`, called at `:5057`)
  runs in one storage transaction on the aggregate instance, through upstream's
  `whenFree` (`:2306`), so it waits, as a command does, while a decision's
  intent or a rewrite holds the instance. It answers `Behind` and changes
  nothing when the version is below `request.through`. Otherwise it deletes the
  events, receipts and undelivered outbox rows at or below that seq, and keeps
  the state and version. A receipt is either form upstream stores,
  `stored.version` or the older `receipt.version` (`receiptVersion`,
  `:924-929`). It deletes the retention index row of each receipt it deletes
  (`agedIndexRows`, `:914-922`): beta.88 writes
  `aged:receipts:<stamp>:receipt:<commandId>` beside every receipt whatever the
  retention, and a `ClientCommandId` starts with the user id. It cancels the
  scheduled commands whose names the request lists, or every one when the stored
  state has the tag `cancelAllScheduledInState` names (`cancelScheduled`,
  `:2417-2442`): each pending job through the instance's callback API, with its
  `scheduled:<name>` token, its `armed:<name>` arming, and the `aged-at:` and
  `aged:cancelled:` index rows of a cancelled name. Deleting `armed:` means a
  later arming under the name arms it again, even with the same command id.
  `decided:` receipts, which only a two-phase decision writes, are not erased;
  Pourover has no decision.
- When the stored state has the tag `unlistInState` names, the erase also takes
  the instance out of its model's backfill directory. In its transaction it
  deletes `bf:id` and sets `registered` and the id-free `bf:unlisted` mark
  (`markUnlisted`, `@alchemy.run/domain/src/DurableObjects.ts:1224-1228`). After
  the transaction it walks the instance's row out of the directory, from its
  leaf down each split node (`unlist` on the network, `:4142-4148`, over the
  directory node's `unlist`, `:1123-1131`). beta.88 also lists each policy
  object under its delivery key, `<Name>Policy` with the source stream,
  `ClientOnboarding/<userId>`, for an unkeyed policy (`registryName`,
  `packages/domain/src/DurableObjects.ts:1129-1130`, and the policy's `receive`,
  `:2858-2862`, in `repos/alchemy`; the kernel's unkeyed route,
  `packages/domain/src/Kernel.ts:836-840` there). So the erase then marks each
  unkeyed policy of the model that reads the aggregate (`unlist`,
  `@alchemy.run/domain/src/DurableObjects.ts:3324`) and walks its row out too
  (`:5070-5078`). Keyed policies are not reached: no source names their objects.
  A failed walk dies, and a repeat converges.
- An unlisted object is never listed again. Upstream lists an instance after its
  first accepted commit through a job stored in that commit (`listAfterCommit`
  and `registerJob`, `packages/domain/src/DurableObjects.ts:1078-1099` in
  `repos/alchemy`), and every listing first checks `registered`, which the erase
  sets. A listing already past that check when the erase commits, its directory
  call in flight, checks the mark in one transaction with its own write once the
  directory answers, stores nothing when it is set, and takes back the row it
  wrote (`ensureRegistered`, `:1248-1262`). Every other write of `bf:id`, the
  commit's `listAfterCommit` (`:1274-1279`) and a view key's delivery and
  backfill writes (`:3067`, `:3155`, `:3220`, `:3228`, `:3235`), goes through
  `keepId` (`:1235-1239`), which writes nothing once the mark is set.
- `purgeInbox(policy, ref, through)`
  (`@alchemy.run/domain/src/DurableObjects.ts:3295-3309`) deletes an unkeyed
  policy's undelivered inbox rows for one source through a seq, and keeps its
  `seen` markers.
- `seenThrough(ref)` (`@alchemy.run/domain/src/DurableObjects.ts:5097`) answers
  the highest seq that any policy of the model reading that aggregate has
  accepted for the instance, from its `seen` markers (`:3310-3322`), or any View
  keyed by it has applied, from its checkpoint (`:3178`). It dies for a keyed
  policy or a View that reads the aggregate but is keyed otherwise.
- `advanceVersion(ref, to)`
  (`@alchemy.run/domain/src/DurableObjects.ts:2500-2525`) raises the version in
  one transaction, through `whenFree`, never lowers it, keeps the state, and
  moves every `routed` cursor equal to the old version to `to`, so a live view
  or projection stays live across the gap.
- `lastEventThrough(ref, through)`
  (`@alchemy.run/domain/src/DurableObjects.ts:2394-2409`) reads the stored event
  with the highest seq at or below `through`, or `None`.
- `eraseView(view, ref, request)`
  (`@alchemy.run/domain/src/DurableObjects.ts:5152`, on the View object's
  `eraseInputs`, `:3081-3115`) deletes a View key's input rows from one
  aggregate's stream through a seq in one transaction. Each `in:` row is
  upstream's `ViewInput`, `{ delivery, … }`, or an older bare delivery. It keeps
  the snapshot as a tombstone, answers `Behind` while the key has not applied
  that seq, and, in the state `unlistInState` names, marks and unlists the key
  as above and closes its open sockets. It dies for a View that reads anything
  but that aggregate, is keyed otherwise or emits events.
- `seedView(view, ref)` (`@alchemy.run/domain/src/DurableObjects.ts:5178`, on
  the View object's `seed`, `:3122-3149`) sets a View key's state to the
  instance's current state, its checkpoint and its `last` position to the
  instance's version, and raises the key's version so open sockets take the
  push. It reads the instance again while the key is ahead, up to five times
  (`SEED_ATTEMPTS`, `:4874`), and dies for a View whose state schema is not the
  aggregate's own.

**Retention.** beta.88 prunes dedupe rows by default: receipts after 30 days and
policies' `seen:` markers after 7 days
(`packages/domain/src/DurableObjects.ts:337-373` in `repos/alchemy`). The erase
is correct under any retention: it deletes the rows it erases with their index
rows, and pruning deletes only rows past their window. What Pourover's restore
story needs is `retention: { receipts: "forever", deliveries: "forever" }` on
every `layerDurableObjects` that hosts the onboarding model; "forever" still
writes the index rows (`stamp`, `:448-454` there) but never deletes one
(measured: the EU erasure fixture runs under it). Under the default pruning:

- `seenThrough` reads only the `seen:` markers younger than a week, so after a
  restore it under-reports the high-water, `advanceVersion` raises the version
  too little, and a policy runs a restored instance's new event at a reused seq
  a second time instead of dropping it, once the marker for that seq has been
  pruned (inferred from source). The View's checkpoint, which never prunes,
  still bounds it from below.
- `AGENTS.md`'s "the six policies' `seen:` markers for good" stops being true:
  each marker, which names the user's stream, goes after a week (inferred).
- A command resent under its command id more than 30 days later is decided
  again, its receipt pruned (upstream's documented behaviour).

Nothing in Pourover sets `retention` yet;
`apps/backend/src/onboarding/worker.ts` is the place.

What an erase leaves, by object, after a deletion's unlisting erase (measured in
`domain-erasure.test.ts`, "an unlisting erase also takes back the directory row
each unkeyed policy that read the instance listed itself under"): the policy
objects' `seen:` markers, which name the stream, and nothing in the aggregate or
the directory. A View key keeps its snapshot, whose `checkpoints` key and
`last.stream` name the stream and whose `emitted` record keeps the last command
id that reached it from each source (`StoredViewSnapshot`,
`packages/domain/src/Platform.ts:850-888` in `repos/alchemy`), and the object
names of the aggregate, its policies and its View hold the id (inferred from
source). A directory leaf that splits copies its rows to its children before it
deletes them, outside one transaction, so an unlisting between the two is undone
by the copy (`split`, `packages/domain/src/Backfill.ts:1575-1585` in
`repos/alchemy`; a leaf splits only past 256 instances; inferred, not tested).
An instance older than beta.88 whose retention index scan had stopped mid-way
keeps the last key it stamped under `aged-scan:receipts`, possibly a receipt key
(inferred; nothing is deployed, so no instance predates stamps).

`apps/infra/test/local/domain-erasure.test.ts` runs on local workerd, under the
EU and the unrestricted factory, with `layerErasure` behind a spreading wrapper
over the platform's `model`. Since beta.88 every object of a model lives in one
class, so the test reads which object holds a text from each object's SQLite
file, which the fixture names by route (`objectsHolding` in
`domain-erasure/objectsHolding.ts`, the `objects` route in
`domain-erasure/model.ts`), and its probe records each call at its route and
key. Its 21 beta.87 cases pass on beta.88 with this patch, each with its own
counterpart: the erase and its repeat, newer events and receipts kept, named and
cancel-all cancels, `Behind`, a refused seq 0, 300 events past the 128-key
delete limit, the inbox purge, the namespaces each call addresses, the in-memory
refusal, the seen high-water, an advance and its repeat, the last event at or
below a seq, the unlisting in the named state only, an erase that wins over a
listing it overlapped and over one that failed, and the four View cases. An
unlisting erase now walks four rows for the fixture's `Ledger`, its own and one
for each unkeyed policy that reads it. Five cases are new: a deletion takes back
each policy's directory row; a policy delivery still listing when the erase
commits takes its row back, and a later delivery lists nothing; an erase deletes
its receipts' retention index rows; a drain whose lease another drain took
neither acknowledges its row nor releases that lease; and a rejected command
stores nothing (section 6). The file passes 26 of 26 run alone (measured on
2026-12-08). Local workerd does not enforce the 128-key limit or jurisdictions,
and no test runs an erase against a live drain or alarm pass.

## 6. Retirement conditions

Each part retires on its own evidence. A source sentinel only starts a review.
Each kept group's test went red with that group's code reverted in the installed
`lib/DurableObjects.js` and green with it in place (measured on 2026-12-08, each
red run with `-t`):

- **Queue hunks.** `tools/vendored-repos/test/queue-wake-patch.test.ts` fails
  when the vendored `queue` stops deleting a processed row right after
  `process`, or stops deleting its lease in an unconditional `ensuring`. It
  reads only the `queue` function, from
  `const queue = Effect.fn(function* <Row>(` to the next section rule. With the
  drain reverted to upstream's, the `domain-erasure.test.ts` case "a drain whose
  lease another drain took neither acknowledges its row nor releases that
  drain's lease" sees the row acknowledged and the next row run at once. Remove
  the queue hunks only after that case, the queue cases of
  `apps/backend/test/support/InProcessCloudflare.test.ts` (slow, overlap,
  takeover, stale owner, stored leases, cleanup Cause) and of
  `apps/infra/test/local/redelivery.test.ts` and `queue-faults.test.ts` pass
  without them.
- **Erasure hunks.** `tools/vendored-repos/test/domain-erasure-patch.test.ts`
  counts, in each of the vendored host's files (`domain/src/DurableObjects.ts`
  and every file under `domain/src/Cloudflare`), the platform contract and the
  backfill (`domain/src/Backfill.ts`), each word that starts with `erase`,
  `rewrite`, `purge`, `forget`, `compact`, `redact`, `prune`, `truncate`,
  `restore`, `rewind`, `advanceVersion`, `seenThrough`, `lastEventThrough`,
  `unlist` or `unregister`, in any case, plus `seed` in the host and `seedView`
  in the contract, and fails when any count differs from `reviewedMentions`.
  beta.88 already says `rewrite`, `compact`, `prune` and `seed` in the host and
  contract, and `restore` in `Cloudflare/D1KeyStore.ts`; the list says why none
  of them is an erasure through a seq that keeps the state: `Domain.Rewrite`,
  even with `delete`, returns the instance to `initial`, `Domain.Compaction`
  archives a roll-up, retention prunes by age, `seed` is an import, and the D1
  key store's restore is D1 Time Travel. A second case pins the vendored
  backfill formats the unlisting restates, the host's registration lines, the
  policy registry name under its delivery key, and the kernel's unkeyed policy
  route. A third pins the order the View erase relies on: each View's
  `subscribe` call before the policies' `subscribeConsumer`, `subscribe`
  appending, `fanOut` in subscriber order, and the host's `queue` staging rows
  in order and draining them in key order. A fourth anchors, by the erase call
  that reads each key, the upstream lines that write `event:`, `receipt:`, the
  `aged:` and `aged-at:` index rows, `armed:` and `scheduled:`, the queue's
  `outbox:` and `inbox:`, `seen:` and a View key's `in:`; they lie outside every
  hunk, so a rename still applies the patch and the erase would find nothing. A
  fifth fails on any line of those files that writes the backfill id beyond the
  seven reviewed writers, a line that also reads the id included, whether it
  names the key as `ID_KEY` or as `bf:id` in any quotes. Five self-tests run the
  checks on in-memory copies of those files and expect each to fail. With the
  policy walk removed from the installed patch, the two policy cases of
  `domain-erasure.test.ts` go red; without the index row delete, the retention
  index case; without the mark check in `ensureRegistered`, the overlapped
  listing and the late policy delivery. Compare an upstream API with all seven
  `DomainErasure` calls, run `domain-erasure.test.ts`, both
  `case-erasure-ledger.test.ts` files (`apps/infra/test/local` and
  `apps/backend/test/onboarding`) and `account-deletion.test.ts` against it, and
  remove only the erasure hunks once it covers every case there.
- **Registration hunk, retired in beta.88.** beta.87 listed an instance before
  deciding, so a command `decide` rejected stored the commanded id. beta.88
  stores the listing in the commit's own transaction (`listAfterCommit`,
  `packages/domain/src/DurableObjects.ts:1078-1083` in `repos/alchemy`) and
  returns a rejection before any transaction (`commitOnce`, `:1361-1363` there).
  `domain-erasure.test.ts`, "a rejected command stores nothing, so upstream
  lists only an instance that committed", finds no object holding the id after a
  rejection, and the id listed after a commit, on unpatched registration code
  (measured on 2026-12-08). Its guard, `domain-registration-patch.test.ts`,
  retired with it. The `bf:unlisted` mark it carried moved into the erasure
  hunks.
- **Read-validation hunks, retired in beta.88.** beta.87 judged an `events` read
  only on the entries it sent, so a View that emits none let any reader follow
  any key. beta.88 judges the key's current state when the history sends nothing
  (`withCaughtUp`, `packages/domain/src/Api.ts:661-701`, and `markCaughtUp`,
  `packages/domain/src/Watch.ts:152-170`, in `repos/alchemy`).
  `tools/vendored-repos/test/domain-read-validation-patch.test.ts` hosts a small
  `Notes` model with a non-emitting View and a Stream with no entry for the key
  on `Domain.InMemory`, whose `validate` refuses one key; both `events` reads
  and both `list` reads fail, on the unpatched package. With the judgement of an
  empty history removed from the installed `lib/Api.js` it goes red (measured on
  2026-12-08). It covers the RPC path; no test of `tools/vendored-repos` drives
  the live path's `markCaughtUp`. For a key with a history, upstream still
  judges each sent entry's own state rather than the current state first; a
  `validate` that allows past entries and refuses the current state streams the
  history. Pourover's `ClientProgress` judges only the key, so it loses nothing.
- Every snippet guard refuses an anchor that occurs more than once in the
  vendored source (`tools/vendored-repos/test/support/ambiguousAnchors.ts`).
- Each guard was checked against the patched source, which stands in for an
  upstream that ships what it guards: with the patched `DurableObjects.ts` in
  `repos/alchemy`, the queue guard, the word count and the backfill id writers
  fail, and the key-write anchors, outside every hunk, still pass (measured on
  2026-12-08).
- **Foldkit adapter hunks.** Retired when the web apps moved to Effect UI.
- **Jurisdiction hunks.** Retired in the beta.85 upgrade (section 1).
- **Domain internal-export patch.** Retired in the beta.85 upgrade.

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
  original receipt after the switch back. A missing observation fails it.
  `apps/infra/test/domain-placement.test.ts` last passed on 2026-11-13, at
  `8ca6b4b91b`, under the beta.86 patch `45136cf2…`. beta.88 moves every object
  into one class per model, so its pins and its observations of each class must
  move to routes of that class before it runs again, and the patch is now
  `25125574…`, so the gate is due. It does not check `CaseErasureLedger`, the
  hand-written EU class
  (`apps/backend/src/onboarding/ledger/CaseErasureLedger.ts:64`). The retention
  drill (`apps/infra/test/account-case-retention.test.ts`) read
  `jurisdiction: "eu"` inside it on 2026-11-06. Rerun both when the patch hash
  changes, so before any stage deploys beta.88.
- **Cutover gate.** A fresh census of the target stage's account, Workers,
  classes, objects, alarms and queued work. Unknown data is protected. Old
  alarms and producers are quiesced before the switch. A beta.88 deploy over
  per-block classes moves each object into the model's one class and then
  deletes the old classes (`packages/domain/src/Cloudflare/Version.ts:3-12` in
  `repos/alchemy`); how that meets a jurisdiction is unmeasured.
- **Rollback.** Before EU writes, the earlier release with the no-option entry
  is the way back. After EU writes, a rollback keeps the EU namespace; serving
  the stale unrestricted objects again is not a recovery. If that is not
  possible, stop and fix forward. The retention release has its own floor
  (`AGENTS.md`, "Retention ships dormant and has a floor").

Retention, erasure and legal review are separate gates. The erasure hunks in
section 5 supply a mechanism and satisfy none of them.
