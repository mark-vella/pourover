# Workerd start patch

Pourover runs `@alchemy.run/cloudflare-runtime@2.0.0-beta.88` with one pnpm
patch, `patches/@alchemy.run__cloudflare-runtime@2.0.0-beta.88.patch`. It
changes one line of Alchemy's local workerd launcher so that a workerd process
that dies while it starts is started again, as Alchemy means it to be. It
changes nothing that deploys. Read it when a local workerd file fails with a
Worker that reports ready but never answers, and before an Alchemy upgrade.

## 1. The failure it fixes

A local stack runs one workerd process per Worker. Every Worker of a stack keeps
its Workflows engine state in one folder, `.alchemy/local/workflows`, the
`workflows` folder under the shared storage path
(`packages/cloudflare-runtime/src/core/bindings/workflows/Workflows.ts:50` in
`repos/alchemy`). When two Workers that host a Domain model start together, one
workerd can die within half a second with
`workerd/util/sqlite.c++: … database is locked: SQLITE_BUSY` (measured on
2026-12-08, with workerd's stderr teed to a file: `domain-erasure.test.ts` lost
its unrestricted Worker this way).

Alchemy retries a start that fails with a `SystemError`, three times from 50 ms
(`serve`, `packages/cloudflare-runtime/src/core/workerd/Workerd.ts:263-267` in
`repos/alchemy`). It decides which error it got with `classifyWorkerdError`
(`:631-686`), which takes the first stderr line of the form `service <name>:`
for a fatal error in the user's configuration and returns a `ConfigError`, which
is not retried (`:647-657`). On beta.88 every workerd prints such a line first,
whether or not it then fails: Alchemy's default compatibility date is
`2026-11-17` (`packages/cloudflare-runtime/src/core/internal/constants.ts:9`),
and Alchemy itself adds `new_module_registry` to every Worker (`:39`) and
`enable_request_signal` to its internal `plugin:entry` service
(`packages/cloudflare-runtime/src/core/globals/Globals.ts:178`), so workerd
notes
`service user-worker: The compatibility flag new_module_registry became the default as of 2026-11-17 so does not need to be specified anymore.`
That notice is not an error: the process goes on serving. A start that then dies
with `SQLITE_BUSY` is classified by the notice, logged as
`ConfigError: The compatibility flag new_module_registry became the default …`,
and never retried. The dev server still reports the Worker ready, every request
to it fails, and every test case that calls it fails. Pourover's own Workers set
no compatibility flag, so nothing in Pourover's configuration causes the notice.

## 2. The patch

One line, in `src/core/workerd/Workerd.ts` and in the published
`dist/core/node/workerd/Workerd.mjs`: the classifier skips a `service <name>:`
line that ends
`became the default as of <date> so does not need to be specified anymore.`. The
`dist` line is written by hand with the same regular expression as `src`, as the
Drizzle patch's `lib` line is (`docs/guides/database.md` section 6); the module
is plain JavaScript there, and the package ships no other copy of the classifier
(`rg classifyWorkerdError` over the installed `dist` finds only that file). A
start that dies after the notice is now classified by its real failure, a
`SystemError`, and retried.

The patched module never reaches a deployed Worker. The launcher imports
`node:child_process` and runs only in the Node process that drives local
workerd. A census of every Worker and Website the `prod` stack builds, with
every switch on, through `builtWorkers`
(`apps/infra/test/build/BuiltWorkers.ts`) found no module of
`@alchemy.run/cloudflare-runtime` in any of the seven bundles (Auth, Onboarding,
BackofficeGateway, Api, ClientMaintenance, WwwApp, WwwBackoffice; measured on
2026-12-08 with a scratch test that was not kept).

To change it: `pnpm patch @alchemy.run/cloudflare-runtime@<version> --edit-dir
<dir>`, edit both files, `pnpm patch-commit <dir>`, and change the single quotes
pnpm writes in `patchedDependencies` to the file's double quotes. pnpm refuses an
unused patch, so every `@alchemy.run/cloudflare-runtime` bump re-creates or
deletes it. That package moves with `@alchemy.run/cloudflare`, which pins it
exactly.

## 3. Evidence

On 2026-12-08, each file run alone, one at a time, under the shared lock, with
workerd's stderr teed to a file per process:

- Without the patch, `domain-erasure.test.ts` failed 1 of 33: its unrestricted
  Worker's workerd died with `SQLITE_BUSY` 0.5 seconds after it started, and the
  run logged the notice as a `ConfigError`. A recheck of the same files had
  measured 3 of 3 erasure runs and 1 of 5 jurisdiction runs failing this way.
- With the patch, `domain-erasure.test.ts` passed 33 of 33 five times in a row,
  and in three of those runs a workerd died with `SQLITE_BUSY` and was started
  again 0.13 seconds later. `domain-jurisdiction.test.ts` passed 4 of 4 five
  times in a row; none of its starts died in those runs, so they show no
  regression, not the retry.

## 4. Guard and retirement

`tools/vendored-repos/test/workerd-notice-patch.test.ts` reads the vendored
source. It fails when the version the patch is keyed to differs from the
vendored `package.json`; when the classifier no longer takes the first
`service <name>:` line or `serve` no longer retries only a `SystemError`, so the
hunk no longer applies as reviewed; and when the classifier mentions the notice,
Alchemy stops adding `new_module_registry`, or its default date moves before
`2026-11-17`, the signal that upstream fixed or stopped causing the failure.
Against the patched source in place of the vendored one, its second and third
cases fail (measured).

Retire the patch when the third case fails, and only after
`domain-erasure.test.ts` and `domain-jurisdiction.test.ts` pass five runs in a
row each without it.

## 5. Upstream report

Text prepared for the owner to file upstream against Alchemy:

> **Local workerd: a start that dies after a "compatibility flag became the
> default" notice is classified as a config error and never retried.** Since
> `2.0.0-beta.88`, the default compatibility date is `2026-11-17`, and Alchemy
> still adds `new_module_registry` to every bundled Worker and
> `enable_request_signal` to its internal `plugin:entry` service. Workerd
> therefore prints
> `service user-worker: The compatibility flag new_module_registry became the default as of 2026-11-17 so does not need to be specified anymore.`
> (and the same for `plugin:entry`) on every start. That notice is non-fatal,
> but `classifyWorkerdError` in
> `packages/cloudflare-runtime/src/core/workerd/Workerd.ts` treats the first
> `service <name>:` line on stderr as a fatal `ConfigError`, and `serve` retries
> only `SystemError`. When several Workers of one local stack start together
> over the shared Workflows storage folder (`<storage>/workflows`), one workerd
> can die within half a second with `SQLITE_BUSY`; the notice wins
> classification, the retry never runs, the dev server still reports the Worker
> ready, and every request fails. Fix: skip lines matching
> `/ became the default as of .+ so does not need to be specified anymore\.$/`
> when finding `serviceLine` in `classifyWorkerdError`.
