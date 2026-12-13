# Docs

Every file under `docs/`, by kind. `AGENTS.md` at the root holds the rules every
change follows; these files explain how each system behaves.
`tools/citations/test/docs.test.ts` fails when a file under `docs/` is missing
here.

- **Guide**: how a system behaves and how to run, prove or change it. Read the
  one for the system you are about to change.
- **Record**: what is true of the code now, kept for a decision or a duty
  outside the code. Each change it describes updates it.
- **Reference**: looked up, not read through.

## Guides

- [Account case retention](guides/account-case-retention.md): what happens to a
  client whose account write failed for good, how long their data stays, what
  the erase removes, and what to do after a restore. Read it before changing
  retention, erasure or the erasure ledger.
- [Authentication](guides/authentication.md): Better Auth on the private auth
  Worker, the path of a request through the gateway, deploy inputs, the deployed
  test, the retention sweep and the backoffice. Read it before changing sign-in,
  sessions, the auth Worker or the backoffice.
- [Browser tests](guides/browser-tests.md): the Chromium suite against a local
  stack, what it checks that Stories and Scenes cannot, and how to run it. Read
  it before changing focus, history or a socket in the web app.
- [Client maintenance](guides/client-maintenance.md): the owner's runbook for
  `pnpm client-maintenance`: resolving a stuck account write, `reapply` after a
  restore, and deleting an account on request. Read it before running the CLI or
  changing its receiver.
- [The shared database](guides/database.md): the PlanetScale database, its
  credentials, deploying and proving it, tearing it down, its cost, and schema
  changes. Read it before a deploy or a migration.
- [Domain patch](guides/domain-jurisdiction-patch.md): what the
  `@alchemy.run/domain` patch changes, where each part came from, what tests it,
  when each part retires, and the gates before a stage runs the `eu` entries.
  Read it before an Alchemy upgrade or a change to the patch.
- [RPC stub patch](guides/rpc-stub-patch.md): why a call between Durable Objects
  is retried on a new stub after any failure, what that changes in deployed
  Workers, and when the `@alchemy.run/cloudflare` patch retires. Read it before
  an Alchemy upgrade.
- [Workerd start patch](guides/workerd-start-patch.md): why local workerd
  Workers that start together can fail on Alchemy beta.88, the one-line
  `@alchemy.run/cloudflare-runtime` patch that restores Alchemy's own retry, and
  when it retires. Read it when a local Worker reports ready but never answers.
- [Local test gate](guides/local-gate.md): where each check runs, how to run the
  long suites, the receipt the pre-push hook asks for, what nothing checks, and
  the shared scenarios' full mode on a tag push. Read it before your first push.
- [Client onboarding](guides/onboarding.md): the onboarding workflow, its
  states, commands, reminders, churn and live progress, recovery from a failed
  account write, and a Submit followed through the code. Read it before changing
  onboarding.
- [Screenshots and videos in pull requests](guides/pr-media.md): `pnpm pr-media`
  and the public bucket it uploads to. Read it before opening a pull request
  with a visible change.

## Records

- [Personal data](guides/personal-data.md): every place personal data is stored,
  sent, logged or cached, with its retention, region and erase path, and the
  owner's open decisions. A change that touches personal data updates its row.

## Reference

- [Glossary](GLOSSARY.md): the repository's own words, such as backstop, View,
  Story, stage and rollback floor, each with where it is defined. Read it when a
  word in `AGENTS.md` or a guide is new to you.
- [Proof plan](proof/plan.md): the promises the proof plan names, client
  onboarding's so far, and for each test level the tests that prove each one
  there, or why none does. Generated from `tools/proof/src/ProofPlan.ts` by
  `pnpm proof plan write`; do not edit it by hand.
- [Local run at `a9402f68bb`](proof/runs/2026-12-01-a9402f68bb-check-postgres-grants-local.json):
  the run record `pnpm proof run local --record` wrote for `pnpm check`,
  `test:postgres`, `test:grants-local` and `test:local` on 2026-12-01, with each
  Vitest file's hook timings. The runner writes and removes run records; do not
  edit one by hand.
