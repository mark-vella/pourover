# RPC stub patch

Pourover runs `@alchemy.run/cloudflare@2.0.0-beta.88` with one pnpm patch,
`patches/@alchemy.run__cloudflare@2.0.0-beta.88.patch`. It changes one condition
in Alchemy's Durable Object stub wrapper so that a call that failed is retried
on a new stub instead of the broken one. Unlike the workerd start patch
(`workerd-start-patch.md`), this package is inside every deployed Worker bundle,
so the change runs in production, on failure paths only. Read it before an
Alchemy upgrade, or when a call between Durable Objects fails for about a minute
after one fault.

## 1. What upstream does

`makeRpcStub` wraps a Durable Object stub as Effect methods
(`packages/cloudflare/src/Workers/Rpc.ts:34-109` in `repos/alchemy`). Given a
`renew` function, it replaces its stub with a new one after a failed call, but
only when the failure is a placeholder reset, an object still starting on the
deploy's placeholder script (`:83-90`). Three callers pass `renew`, and each
renews the same name or id in the same namespace: a class's `getByName` and
`get(id)` (`packages/cloudflare/src/Workers/DurableObject.ts:1549-1561`), where
the namespace is already restricted to its jurisdiction, and a bound namespace's
`getByName` (`namespaceFromBinding`,
`packages/cloudflare/src/Workers/ObjectHost.ts:158-169`), which Domain's
Cloudflare host uses for every call between its objects. Its jurisdiction and
location hint are applied around that wrapper, so `renew` reuses the restricted
namespace and the same options (`hinted` and `placeObjects`, `:133-155`).

Domain calls another object through `unwrapDefects`, which retries the same call
for about a minute on any failure (`TRANSIT_RETRY`, 35 tries from 100 ms to 2 s,
`packages/alchemy/src/Workers/ObjectHost.ts:179-200`). The retry runs the same
method Effect again, so it uses whatever stub `makeRpcStub` holds.

## 2. What Cloudflare documents

Cloudflare's "Error handling" page for Durable Objects
(https://developers.cloudflare.com/durable-objects/best-practices/error-handling/,
fetched on 2026-12-08) says: "Many exceptions leave the DurableObjectStub in a
'broken' state, such that all attempts to send additional requests will just
fail immediately with the original exception. To avoid this, you should avoid
reusing a DurableObjectStub after it throws an exception. You should instead
create a new one for any subsequent requests." Its example creates a stub for
each attempt. The page also says to retry an error marked `.retryable` only when
the request is idempotent, and never one marked `.overloaded`.

## 3. The measurement

`apps/infra/test/local/redelivery.test.ts`, "aggregate outbox", plants a hang in
a policy's `receive` inside `blockConcurrencyWhile`. Workerd resets the policy
30 seconds later, and the aggregate's pending call fails with the reset's error.
Unpatched, every one of the 35 transit retries reused the broken stub and failed
at once with the same error, for about 63 seconds; the delivery landed only
after the aggregate's alarm callback failed and was retried on a new stub, about
95 seconds after the fault, where the test reads at about 90 (measured on local
workerd by the U3.6 worker, and again on 2026-12-08: the case failed with
`seen:ClientOnboarding/u-outbox-overlap:4` missing, 3 of 4 for the file). With
the patch, the first retry after the reset takes a new stub and reaches the
policy, and the file passes 4 of 4 in five runs in a row (section 5).

## 4. The change

When `renew` is given, `makeRpcStub` replaces its stub after every failed call,
not only after a placeholder reset. The placeholder retry inside `makeRpcStub`
is unchanged. The hunk changes the condition and the comment on `current` in
`src/Workers/Rpc.ts`, which Worker bundles take (the `worker` export condition),
and the same lines in `lib/Workers/Rpc.js`, which Node takes. The `lib` lines
were written by hand and equal tsrs's emit of the patched `src`. Compiled with
the options in section 2 of `domain-jurisdiction-patch.md`, the unpatched
`src/Workers/Rpc.ts` gives the published `lib` file, and the patched one gives
the patched `lib` file, byte for byte up to the `sourceMappingURL` line
(measured on 2026-12-08). The declarations do not change.

What it changes, and what it does not:

- **Which calls.** Only stubs built with `renew`: Durable Object stubs from a
  class's `getByName` or `get(id)` and from a bound namespace. Service bindings
  and Worker loaders pass no `renew`, and neither do Domain's migration stubs
  (`packages/domain/src/Cloudflare/Router.ts:68` and `Migration.ts` in
  `repos/alchemy`), so they keep upstream's behaviour.
- **Which object.** None changes. A new stub names the same name or id in the
  same namespace, with the same options, so the same jurisdiction and location
  hint (section 1).
- **Repeats.** A call that failed after it reached the object, a commit whose
  answer was lost, can now run again on the next transit retry. Upstream already
  did that for every failure that leaves a stub usable, since `unwrapDefects`
  retries any failure, and for a broken stub the caller's own redelivery ran it
  again on a new stub about a minute later. So the patch moves that repeat
  earlier; it adds none. `unwrapDefects` asks for idempotent methods, and
  Domain's are: a policy's `receive` drops a seen delivery, a command resent
  under its command id returns its receipt, and the erasure calls converge
  (`domain-jurisdiction-patch.md` section 5).
- **Output gates and ordering.** Taking a new stub is a local call with no
  storage or network work, so it holds no gate and reorders nothing. A call
  already in flight keeps the stub it started on.
- **Overloaded objects.** Cloudflare says not to retry an `.overloaded` error.
  `unwrapDefects` already retries every failure, overloaded included, at the
  same pace; the patch does not add a retry, so it is not narrowed to error
  classes.
- **Cost.** One `getByName` or `get` per failed call, which creates a stub
  object and sends nothing.

## 5. Evidence

On 2026-12-08, each file run alone under the shared lock:

- `redelivery.test.ts`: red at the base before the patch (3 of 4, the aggregate
  outbox case), then 4 of 4 in five runs in a row with it.
- With the patch, once each, the local workerd files that call between Domain
  objects most: `domain-erasure` 33 of 33, `account-deletion` 4 of 4,
  `case-erasure-ledger` 4 of 4, `client-maintenance` 9 of 9, `queue-faults` 1 of
  1, `www-app` 11 of 11, `onboarding-entry` 1 of 1.
- `pnpm --filter @pourover/infra test`, whose built-artifact tests bundle the
  patched package into every deployed Worker: 41 files, 442 tests passed.

Unverified on Cloudflare: that a stub broken by a production reset or overload
behaves as local workerd's does, and that renewing helps there. Cloudflare's
documentation says it does (section 2); no deployed suite has run it.

## 6. Guard and retirement

`tools/vendored-repos/test/rpc-stub-renew-patch.test.ts` reads the vendored
source. It fails when the version the patch is keyed to differs from the
vendored `package.json`, and when any line the patch was reviewed against
changes: the renew condition it replaces, the placeholder retry it leaves, the
three `renew` callers, and `unwrapDefects`'s retry of the same call. A self-test
with the condition already widened expects it to fail.

Retire the patch when upstream renews after any failed call, or when
`unwrapDefects` takes a new stub per try; then delete it and its
`patchedDependencies` entry, and keep it deleted only when the aggregate-outbox
case of `redelivery.test.ts` passes five runs in a row without it. pnpm refuses
an unused patch, so every `@alchemy.run/cloudflare` bump re-creates or deletes
it. To re-create it, use `pnpm patch` and `pnpm patch-commit` as for the Domain
patch, and change the single quotes pnpm writes in `patchedDependencies` to the
file's double quotes.

## 7. Upstream report (for the owner to file)

> **`makeRpcStub` reuses a Durable Object stub after a failed call, unless the
> failure is a placeholder reset.** `makeRpcStub`
> (`packages/cloudflare/src/Workers/Rpc.ts`) takes a new stub through `renew`
> only when `isPlaceholderReset(error.cause)`. Cloudflare documents that many
> exceptions leave a stub broken, failing every later call at once with the same
> error, and that a caller should create a new stub after any exception.
> Domain's `unwrapDefects` retries such a call under `TRANSIT_RETRY` for about a
> minute, all on the broken stub. Measured on local workerd (beta.88): a policy
> reset after a 30-second `blockConcurrencyWhile` made the caller's 35 retries
> fail with the reset's error for 63 seconds, and the delivery landed only after
> the caller's alarm callback failed and was retried, about 95 seconds after the
> fault. Renewing the stub after any failed call, when `renew` is given,
> delivered it on the first retry after the reset. The change: in the `tapError`
> after the call,
> `if (options?.renew !== undefined) current = options.renew();`.
