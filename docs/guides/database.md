# The shared database

Pourover deploys one PlanetScale Postgres database and the auth role that
reaches it through Cloudflare Hyperdrive. This guide covers what each stage
creates, the credentials Alchemy needs, how to prove the deployment, how to tear
it down, and what it costs to keep running. It also covers the Durable Object
SQLite migrations that `packages/db` owns beside the Postgres ones. The auth
Workers that use the database are in [Authentication](authentication.md), and
the onboarding Durable Objects are in [Client onboarding](onboarding.md).

Run every command in this guide from `apps/infra`. The Drizzle schema and
migration paths in the stack resolve against the working directory.

## 1 Know what each stage deploys

The `Pourover` stack has two stages. Each stage gets the same auth resources on
its own branch.

| Resource                     | `prod`                                                                                 | `dev`                              |
| ---------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------- |
| Database                     | Creates a PS-5 single-node database in `eu-central`, protected from deletion           | References `prod`'s database       |
| Branch                       | Uses the database's `main` branch                                                      | Creates a PS-DEV branch off `main` |
| Migrations                   | Applied to `main`                                                                      | Applied to the `dev` branch        |
| `AuthRuntimeRestricted` role | Inherits no role on `main`; `AuthRuntimeGrants` grants it CRUD on the four auth tables | The same, on the `dev` branch      |
| `AuthHyperdrive`             | Connects as `AuthRuntimeRestricted` once its grants verified, with caching disabled    | The same, for the `dev` branch     |

Each resource is declared beside its owner:

- `apps/infra/src/Database.ts` declares the database, the `dev` branch and the
  migrations, and chooses between them by stage.
- `apps/backend/src/auth/AuthHyperdrive.ts` declares the `AuthRuntimeRestricted`
  role, its `AuthRuntimeGrants` and the `AuthHyperdrive` connection, which takes
  both origins from the grants.
- `apps/infra/src/composeAuth.ts` (`composeAuth`) wires the database,
  `AuthHyperdrive` and the auth and gateway Workers.
- `apps/infra/alchemy.run.ts` calls `composeAuth` and exports the stack outputs.
- `packages/db/migrations/` holds the generated Postgres migrations. The second,
  `20261026074140_migration`, adds `user.status` as `text`, `NOT NULL`, default
  `created`, with the `CHECK` constraint `user_status_check` allowing `created`
  and `onboarded`. Existing rows get `created`.
- `packages/db/durable-migrations/` holds the Durable Object SQLite migrations.
  They are not Postgres migrations and never reach the database; section 6
  explains them.

Hyperdrive caching stays off so Better Auth always reads fresh sessions and
verification tokens.

## 2 Set up credentials

### Cloudflare

Alchemy's Cloudflare OAuth login must include the Hyperdrive scopes
`query-cache.read` and `query-cache.write`. A profile created before Hyperdrive
was in use may lack them. Re-pick the scopes with:

```sh
pnpm exec alchemy profile edit --profile default --reconfigure Cloudflare
```

`alchemy profile refresh` renews the token but keeps the scopes it already had,
so it does not fix a missing scope.

### PlanetScale

Alchemy's PlanetScale OAuth app cannot create databases. Use a service token
instead:

1. In PlanetScale, create a service token for your organization. A new token has
   no permissions.
2. Grant it organization access with `read_organization`, `read_databases`,
   `create_databases` and `delete_databases`. A token with `create_databases`
   gets access to the databases it creates.
3. Store it in the Alchemy profile and choose **Service Token** when prompted:

```sh
pnpm exec alchemy profile edit --profile default --reconfigure Planetscale
```

## 3 Deploy and prove it

The account must be on Workers Paid. The stack reads `MAIL_FROM` while it is
declared, so set it for every `alchemy` command on `prod` and `dev`; see
[Authentication](authentication.md#3-meet-the-requirements-before-deploying).
Deploy `prod` first. `dev` references `prod`'s database, so it cannot deploy
until `prod` exists.

```sh
MAIL_FROM=<sender> pnpm exec alchemy deploy --stage prod
MAIL_FROM=<sender> pnpm exec alchemy deploy --stage dev
```

Two deployed tests cover the stack's serving path. Each deploys its own test
stack at stage `dev` and destroys it afterwards, so they need `prod`'s database.

| File                      | Stack           | Covers                                                                          |
| ------------------------- | --------------- | ------------------------------------------------------------------------------- |
| `test/auth.test.ts`       | `PvAuthTest`    | Sign-up through `GET /api/me` on deployed Workers; see the authentication guide |
| `test/onboarding.test.ts` | `PvOnboardTest` | Client onboarding and `user.status`; see the onboarding guide                   |

Every deployed test stack is named `Pv…`, short enough that Alchemy cuts no
generated name, even on a six-character stage, so each name keeps its stage
(`apps/infra/test/node/owned-names.test.ts`). They were renamed on 2026-11-17,
from `PouroverAuthTest`, `PouroverOnboardingTest`,
`PouroverClientMaintenanceDrill`, `PouroverG2Rotation`, `PouroverG2Serving`,
`PouroverAuthRuntimeGrants`, `PouroverE2Placement` and `PouroverU8Retention`,
while nothing was deployed, so the rename orphans nothing. A cloud name from
before the rename still starts with `pourover`, and the census lists it as
unattributed (section 4).

Each creates a temporary PS-DEV branch off `prod`'s database with its own
`AuthRuntimeRestricted` role, grants and `AuthHyperdrive`, plus the gateway,
auth and Onboarding Workers, the `www-app` Website and the `MailRecords` and
`ReminderRecords` KV namespaces. Creating the branch takes about two minutes.

The auth runtime login's grants are measured on PlanetScale through the
production code, `AuthRuntimeGrants` and `AuthHyperdrive`, by three more
deployed suites, each on its own database and stage: `auth-runtime-grants`
(`grantsg1`), `auth-hyperdrive-rotation` (`g2rot`) and `auth-restricted-serving`
(`g2serve`). They show the following on Postgres 18:

- A login's SQL principal, its `current_user` and `session_user`, is the API's
  `base_username`, and the connection `username` adds a branch suffix after a
  dot. A login with no inherited roles has no membership, cannot read
  `pg_authid` and holds only the 16 grants the policy makes, none grantable and
  each with the one table owner as grantor (`auth-runtime-grants.test.ts`, gate
  1).
- That login inserts, reads, updates and deletes on `user`, `session`, `account`
  and `verification`, and is refused `TRUNCATE`, `ALTER TABLE`, `DROP TABLE` and
  `CREATE TABLE` with `insufficient_privilege` (42501) (gate 2). Through the
  deployed `AuthHyperdrive` it logs in as the restricted principal and may not
  create or truncate (`auth-restricted-serving.test.ts`).
- The administrator that grants is a 600-second login that inherits `postgres`
  and can `SET LOCAL ROLE postgres`, and is gone after use; the grants outlive
  it (`auth-runtime-grants.test.ts`, gate 3). A later deploy's administrator
  repairs drift and revokes a removed grant through the same owner (gates 4 and
  5), and removing the grants leaves 42501 on all four tables (gate 8).
- A revoke refuses a held session's next protected read with 42501. After a
  login is deleted, the API no longer finds it, `pg_roles` no longer lists it
  and a new connection with its password fails with `28P01`
  (`auth-hyperdrive-rotation.test.ts`, gate 6).

Each of the three hands cleanup to `teardown`
(`test/auth-grants-probe/Teardown.ts`). It destroys the fixture from Alchemy
state even when setup failed before recording outputs, tries every temporary
login left in the ledger, and keeps going when one deletion or an observation
write fails. The hook then fails with `GrantsProbe.TeardownFailed`, which lists
each failed step with only its safe fields, such as an API tag or an observation
deadline. `NO_DESTROY` keeps the fixture and fails the run. The ledger lives in
the test process, so after a crash the next run's destroy and the temporary
logins' 600-second expiry reclaim what is left.

Run one file at a time, and start the next only after the previous run ends:

```sh
NO_DESTROY= pnpm run test:deployed test/auth.test.ts
NO_DESTROY= pnpm run test:deployed test/onboarding.test.ts
```

- Do not overlap the files. `pnpm run test:deployed` with no file runs every
  deployed file at once. On 2026-10-29, three runs that overlapped another file
  failed some scenarios on intermittent auth Worker database errors
  (`DrizzleQueryError` and Better Auth 500s, reaching clients as
  `AuthenticationUnavailable`); one overlapping auth run still passed. The three
  runs of one file alone passed (measured). The cause is not yet diagnosed: the
  redacting logger hides the Postgres error. The files have separate stacks and
  branches, so the overlap is a correlation, not a known mechanism.
- Never run the same file twice at once. Every run of a file shares one test
  stack state, so two concurrent runs race on the same branch.
- Set `NO_DESTROY=1` to keep a test stack for inspection. Its branch is billed
  until the next run destroys it. Each file reads the flag through Alchemy's
  configuration when it tears down. That reads the shell first and falls back to
  `apps/infra/.env`. Any non-empty value in either place keeps the stack.
- `NO_DESTROY=` clears a value left in the shell. It does not override
  `apps/infra/.env`, because an empty value counts as unset and Alchemy then
  reads the file. A run meant to clean up needs `NO_DESTROY` absent or empty in
  both the shell and `apps/infra/.env`.
- `pnpm test` and `pnpm check` skip these tests. They run only when you ask for
  them.

Alchemy prompts before applying changes. In a terminal without input, such as CI
or a script, pass `--yes` to `alchemy deploy` and `alchemy destroy`.

### Auth runtime grants on a local PostgreSQL

`AuthRuntimeGrants` (`apps/backend/src/auth/AuthRuntimeGrants.ts`) grants the
auth runtime login row CRUD on `user`, `session`, `account` and `verification`,
and nothing else. `AuthHyperdrive` declares it for `AuthRuntimeRestricted`, a
login that inherits no role, after the migrations of the database (`main`) or of
the branch (`dev`). Hyperdrive's `origin` and `dev` come from the grants'
outputs, which the resource emits only after the login's access verified and the
grant administrator is gone. The local engine tests retain the previous
persisted Hyperdrive settings while replacement grants are held or fail. They do
not prove continued live serving or the behavior of pooled connections.
`apps/infra/src/providers.ts` registers the provider with the PlanetScale
administrator (`GrantAdminConnection.planetscale`); a fixture with its own
grants provider builds on `platformProviders` instead, so the engine finds one
provider for the type. No stage has deployed this yet. A stage that already
serves through the earlier `AuthRuntime` login needs a fresh census and a staged
switch before it deploys: removing that declaration deletes the login, and
nothing here shows its pooled connections draining.

`apps/infra/test/grants-local` runs the real resource through Alchemy's engine
against a disposable PostgreSQL 18, with no cloud account. It also deploys
`AuthHyperdrive` itself, over stand-ins for the database, branch and role and
Alchemy's local Hyperdrive provider. The administrator there is the server's
superuser, so the suite does not prove PlanetScale's short-lived administrators.

The developer runs it through `pnpm proof run local`, which starts a PostgreSQL
18 in Docker for the run, through Alchemy's Docker resources, passes the suite
its `postgres` database and removes the server afterwards. Pre-push refuses a
commit with no passing run (`docs/guides/local-gate.md` section 2). To run it
alone on the same server, which the entry removes when the suite ends:

```sh
CI=1 node tools/proof/test/support/withPostgres.ts \
  pnpm --filter @pourover/infra test:grants-local
```

The suite drops and recreates the server's `public` schema. Point it only at a
disposable server. `test:deployed` excludes the folder.

### What the grant check observes

The deploy and `verifyGrants` observe the login's effective access, not only the
grants made to it. The policy covers the `public` schema: every relation there
is allowed or denied, and only allowed tables are granted or revoked. Sequences
count with their own privileges, so `USAGE`, which allows `nextval`, fails the
check whether the login or PUBLIC holds it. Every other application schema,
which is every schema but `information_schema` and the reserved `pg_` ones, is
outside the policy. Readable or writable relations there, `CREATE` on such a
schema and executable security-definer routines in any of them fail with
`OutsideScope:<schema>.<name>/<privilege>`, `OutsideScope:<schema>/CREATE` or
`SecurityDefiner:<schema>.<routine>(<arguments>)`. Names are quoted as SQL
identifiers, so `g1."user"` never reads as the allowed `user`. `USAGE` alone on
another schema reaches no data and is not a finding. The resource never revokes
outside its policy, and never revokes from PUBLIC: the owner of that access
removes it, and the next deploy verifies again.

### Release grants a refused deploy reports

A deploy fails with `AuthRuntimeGrants.Conflict` and
`Unattributed:<table>/<privilege>` when the runtime login holds a grant the
resource did not record. Every grant has the table owner as grantor, so
PostgreSQL cannot say who made it. The resource never adopts or revokes such a
grant itself. Outputs stay withheld, so nothing downstream moves. It happens
after a manual grant, or when Alchemy lost its state write after a committed
grant. After a lost first create, Alchemy refuses the resource earlier, with
`OwnedBySomeoneElse`; `verifyGrants` with no recorded grants lists them.

The owner releases exactly the reported grants with `releaseUnattributed` from
`@pourover/backend/auth/AuthRuntimeGrants`, then deploys again. It takes the
stage's branch target, the role ID, the policy, the grants the resource recorded
(`[]` after a lost first create) and the reported grants. It runs in one
transaction, as the table owner, and revokes only the listed grants. If any
listed grant is not currently unattributed for that principal, it fails with
`NotUnattributed:<grant>` and changes nothing. It never touches a grant it was
not given. `apps/infra/test/grants-local` exercises both the refusal and the
release.

## 4 Tear it down

Four commands tear down what a deploy brings up, prove what is left, and repair
the one guard a teardown lifts. They are proven on in-memory providers and state
only (`tools/teardown/test/Deleting.test.ts`,
`apps/infra/test/node/prod-protection.test.ts`). None of them has run against a
Cloudflare or PlanetScale account yet; the last part of this section lists what
the first real run must watch.

| Command                 | What it does                                                             | Whose word it needs                                                                                  |
| ----------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `pnpm teardown census`  | Only reads: what each stack holds, by stage, and `prod`'s database flag  | No one's: it changes nothing in the account                                                          |
| `pnpm teardown stage`   | Deletes one stage other than `prod`, then takes its census               | The owner's, for that stage                                                                          |
| `pnpm teardown prod`    | Deletes `prod` for good, database included, then takes its census        | The owner's, for that run                                                                            |
| `pnpm teardown protect` | Turns one database's PlanetScale deletion protection on; deletes nothing | No one's, so an agent may run it: it can only add protection (`DatabaseGuard` holds `protect` alone) |

Each command reads `MAIL_ZONE_ID` and `MAIL_FROM` from the shell, as the census
does (below), and takes `--profile <name>` for the Alchemy profile.

**Tear down a stage.**

```sh
pnpm teardown stage --stage dev --confirm dev
```

It destroys every catalogued stack that has state rows on the stage, through
Alchemy's own destroy: the same plan and apply `alchemy destroy` runs, which
never runs the stack's program. It plans every stack first, prints the stacks it
will destroy and their order, then shows each stack's plan and asks
`Destroy these resources?`, as `alchemy destroy` does
(`alchemy/src/Cli/LoggingCli.ts:229-247`; read, not yet run in a terminal).
`--yes` approves the plans without asking, as `alchemy destroy --yes` does.
Without `--yes`, in a terminal that cannot ask, such as an agent's or CI's, it
deletes nothing and says so. A stack declined at the prompt, Ctrl-C included,
ends the asking: the stacks after it are not asked about and not deleted. It
then takes the census of the stage and exits 0 only when every destroy finished
and the census is empty. Otherwise it exits 1 and names each object or row that
is left, and each destroy that did not finish. A census of one stage counts
everything of that stage as left over, so an object a deploy beside the teardown
created fails it too.

It cannot tell a deployed test suite running on the stage from a kept stack.
Every test stack deploys on `dev`, so `teardown stage dev` while a
`test:deployed` file runs destroys that suite's stack under it. Check that none
runs first. Run records come with the next unit.

It refuses, and deletes nothing, when:

- the stage is `prod`, which only `teardown prod` deletes;
- `--confirm` is not `--stage`, exactly as typed;
- no stack in `apps/infra/src/ownedStacks.ts` deploys on the stage, other than a
  run stage (`t` and five base36 characters);
- a stack holds a row of a type the teardown has no provider for, checked before
  any plan. `PouroverGithub`'s GitHub secret and variable on `live_mark`, and
  the runtime-grants test's `GrantsCloud.Consumer`, are such types, so this
  command does not tear those stacks down;
- a plan would delete an object that is not that stack's on that stage, read by
  the key the type's provider deletes it by (next paragraph);
- the census cannot open its account or read the state store, or the account
  cannot be listed.

**What a destroy may delete.** One place decides it, the `Destroyer`
(`tools/teardown/src/Destroyer.ts`), and both commands destroy only through it.
Each of its operations takes the `Deletion` the flags confirmed and reads the
stage from it, and only the production deletion can plan a destroy with `prod`'s
protection lifted or turn PlanetScale's protection off or on
(`tools/teardown/test/Deletion.test.ts` holds the other uses under
`@ts-expect-error`; `Destroyer.test.ts` shows a `dev` deletion leaves `prod`
whole). After it plans and before anything is asked or deleted, it reads every
row the plan would delete, an unfinished replacement's old generation included,
through `foreignTargets` (`tools/teardown/src/Ownership.ts`), by the key the
type's provider deletes by (`deleteKeys` in `AccountListing.ts`). A Worker, R2
bucket, PlanetScale database or branch is deleted by its name, which must parse
back to that stack and stage. A Hyperdrive, KV namespace, Access application or
PlanetScale role is deleted by an id, so the row's own name must parse, and the
object the account lists under that id must carry a name that parses; an id the
account does not list deletes nothing. A Workflow's script must be that stack's
Worker. A sending subdomain's id must be the subdomain its row names, and not
one `notOursSending` lists. A grants row is read by its role's id. A type the
teardown cannot read the owner of is refused, and `owned-names.test.ts` fails
when a deployed stack declares one. A row whose create never answered holds no
attributes and is deleted by the name Alchemy generates from it, so it passes.

A delete that acts on more than its key is checked on each key it acts on. Every
Cloudflare row is deleted in the account its `accountId` names, and every
PlanetScale row in the organization its `organization` names: each must be the
one the census's login lists (`otherAccount` in `Ownership.ts`), or the destroy
is refused. A Worker row naming `versionOf` or `previewOf` acts on that script
(`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:5935-6018`), which must
parse back too, and one naming a dispatch `namespace`, which no stack of ours
deploys, is refused. The Domain backfill's delete stops a run of its Workflow
(`@alchemy.run/domain/src/Cloudflare/Backfill.ts:388-403`), whose script the
account lists and which must be a Worker of ours.

The listing fails closed. An object of a type deleted by an id, listed without
that id, makes the census incomplete and refuses the destroy before any delete
(`AccountListing.test.ts` and `Destroyer.test.ts`, one case for each id-keyed
type). An id the account does not list still passes, because a rerun after a
partial teardown names rows whose objects are gone. Some objects of the login's
own account are left out of a provider's list, read from source: KV namespaces
in `instant` mode (`@alchemy.run/cloudflare/src/KV/Namespace.ts:235`), Access
applications missing a field the provider needs
(`@alchemy.run/cloudflare/src/Access/Application.ts:889`) and PlanetScale's
default roles (`@alchemy.run/planetscale/src/Postgres/PostgresRole.ts:415`). A
corrupt or hand-edited row naming one of those by its id would pass.

What it deletes is what the stage's state rows name, for good: the stage's
Workers with their Durable Object namespaces and stored data, its KV namespaces
and R2 buckets with their contents, its PlanetScale branches with their data,
and its roles and Hyperdrives. A secret kept only in state, such as
`BetterAuthSecret`, goes too; the next deploy mints a new one. An object no
state row names, such as one an interrupted deploy created, is not deleted. The
census names it as left over. No stack on one stage reads another stack on the
same stage; the only cross-stack read is `prod`'s database (`src/Database.ts`),
so the stacks go in catalogue order.

**When a stage teardown stops halfway.** Alchemy deletes every row it can and
keeps the rest, a row it began deleting marked `deleting`. The census after it
names each object and row that is left, and the closing message says which a
rerun can finish. Clear the cause, such as an outage, and run the same command
again. It plans only the rows that remain, and a delete of something already
gone succeeds. An object no state row names a rerun cannot delete: a destroy
that converges drops every row of its stage (`alchemy/src/Apply.ts:394-400`), so
a row a deploy beside the teardown wrote meanwhile goes too, and its object is
left with none. Remove such an object by hand; unit D1c's `--delete-orphans`
will do it.

**Tear down `prod`.**

```sh
pnpm teardown prod --confirm-delete <database name>
```

It refuses, and deletes nothing, while anything that needs `prod`'s database
stands, by the census's own reading of every stage: a state row or a standing
object of `Pourover` on `dev`, of a test stack on any stage, or of a stack the
catalogue does not list, and anything the census reports as left over or
unattributed outside `prod`. `PouroverGithub` on `live_mark` stays, because it
needs nothing of `prod`. Tear the others down first with `teardown stage`. It
also refuses when the census is incomplete.

It then prints what goes for good and what stays, read from the census and the
state rows: the database with every branch, table and row in it, each Durable
Object namespace with its stored data, each KV namespace and R2 bucket with its
contents, each Worker, Workflow and role, and each secret kept only in state,
such as `AccountWriteKey` and `BetterAuthSecret`. Postgres can be exported
first; Durable Object data has no export. What stays is the account's shared
Alchemy state store, each standing object of another stage, and each object of
`prod` no state row names.

`--confirm-delete` must be the database's name as its state row holds it, which
the command prints. Any other text refuses. Once the database's row is gone, as
after a teardown that deleted the database and then stopped, the destroy holds
no database, and the stage's name, `prod`, is the whole confirmation; the
command says so. The destroy is refused if the database it plans is not the one
confirmed.

It then lifts `prod`'s protection, in one place and for this one destroy:
Alchemy plans the destroy reading `prod`'s protected rows as unprotected, the
`Destroyer` checks it as above, asks for approval as `teardown stage` does,
turns off PlanetScale's own deletion protection on the database once the plan is
approved, then applies the plan. If PlanetScale does not lift its protection,
nothing is deleted.

On every ending after the confirmation that the process can act on, finished,
refused, failed, declined, Ctrl-C, `SIGTERM` or a closed terminal's `SIGHUP`, it
then turns PlanetScale's protection of the database back on, unless PlanetScale
no longer has it, and prints which. On standard output that is
`PlanetScale deletion protection of <name>: on`, or `: the database is deleted`.
When PlanetScale fails or refuses the call, or does not answer within 60
seconds, it prints on standard error
`PlanetScale deletion protection of <name>: not confirmed, it may be off: <why>`,
followed in the same line by the command that turns it on:

```sh
pnpm teardown protect --database <name> --organization <organization>
```

That line is written before the run ends, so no ending after it drops the
command while the terminal is still open to show it. After a closed terminal or
a dropped SSH session nothing the run writes can be read
(`tools/teardown/src/interruptOnHangup.ts:7-8`), so the command reaches nobody:
run the census as the paragraph on `SIGKILL` below says. A hang-up is read as
Ctrl-C is (`tools/teardown/src/interruptOnHangup.ts`, the gate's shape), and a
second signal while the protection is turned back on is held until it ends. `on`
means PlanetScale took the setting on a database it still held. When Alchemy's
destroy of the stack finished, PlanetScale had already accepted the database's
delete, because the provider's delete returns once PlanetScale accepts it
(`@alchemy.run/planetscale/src/Util.ts:45-68`), so the line says the flag does
not take that back. If the census after it still lists the database, its delete
may still be running (inferred, not measured): run `pnpm teardown census` again
later, and only if it still lists the database, turn its protection off in
PlanetScale and remove it by hand, as the line says. The closing message counts
it among the objects no state row names, which a rerun cannot delete, because a
finished destroy drops every row of its stage (`alchemy/src/Apply.ts:394-400`;
read from source). When the destroy ran, it then takes the census of `prod`,
which reads the flag back from PlanetScale's list. After `not confirmed` the run
exits non-zero: 130 when a signal stopped it, with no census, and 1 otherwise,
with a last line that names the command again, after the census when the destroy
ran.

`teardown protect` can only turn the protection on; it deletes and lifts
nothing, and a database PlanetScale does not have is an error, exit 1, so a
mistyped name never reads as a repair.

No process can act on a `SIGKILL` or a lost machine, and after a closed terminal
or a dropped SSH session nobody reads what the run prints. If `teardown prod`
ends in one of those ways between the lift and its last line, the flag may be
off. Run `pnpm teardown census`, without `--stage`, which prints
`deletion protection  prod  <name>  off` and fails while it is, and then the
`teardown protect` command it names.

`Deleting.test.ts` runs each ending on in-memory providers: a delete before the
database's fails, the database's own delete fails, a Ctrl-C and a hang-up while
Alchemy deletes, a second hang-up while the protection is turned back on, a
restore that never answers, a Ctrl-C with a restore that fails or never answers
and a hang-up with one that never answers, each naming the repair, a lift that
fails or crashes, a refused destroy, a protection that cannot be turned back on,
repaired with `teardown protect`, and the census of a `prod` left with the flag
off. `DatabaseProtection.test.ts` runs the settings call itself against a
recording HTTP client with a fake login, and providers that resolve no login or
die.

**Protection on `prod`.** `prod` carries two guards. `src/Database.ts` keeps
PlanetScale's `deletionProtection: true` on the database, which PlanetScale
checks on a delete. It also decorates the database with
`RemovalPolicy.protect()`, and `src/composeAuth.ts` decorates the Onboarding
Worker, its backfill Workflow, its backfill run and, since beta.88, its Domain
migration Workflow `AlchemyDomainMigrationEu` with it on `prod` only. A deploy
stores the policy on each row, and Alchemy refuses a whole plan that would
delete or replace a protected row, before anything is applied
(`alchemy/src/RemovalPolicy.ts:112-151`, `alchemy/src/Plan.ts:2705-2753`). So a
plain `alchemy destroy --stage prod` now stops before its first delete. Before
this guard, on 13 November, a plain destroy deleted 11 of 13 resources, the
Onboarding Worker and its Durable Objects included, before PlanetScale's flag
stopped it at the database. `prod-protection.test.ts` deploys `prod`'s program
in memory and shows both: refused with the policy, and 12 of its 14 rows deleted
without it on beta.88, which adds the migration Workflow's row
(`apps/infra/test/node/prod-protection.test.ts:176-182`, measured on
2026-12-08). A deploy that would replace one of the protected rows, or that no
longer declares one, is refused the same way. To replace or drop one on purpose,
deploy it without `protect()` first. The guard holds from the first `prod`
deploy that carries it; a row stored before it has no policy.

**When a `prod` teardown stops halfway.** Every row the destroy never reached
keeps its `protect` policy, so a plain destroy is still refused while one
remains. A row Alchemy began deleting is stored `deleting` with the policy the
lifted plan read, `destroy` (`alchemy/src/Apply.ts:2329-2340`). When that row is
the database's, a plain destroy plans its delete; PlanetScale's own protection,
which `teardown prod` turned back on on every ending it could act on, is then
what refuses it (`deleteUnprotectedDatabase`,
`@alchemy.run/planetscale/src/Util.ts:45-68`). Run `pnpm teardown prod` again
with the name it asks for: it lifts what is still protected, deletes what is
left, and takes the census.

A deploy of `prod` does not turn PlanetScale's flag on. It stores each row's
declared policy again (`alchemy/src/Apply.ts:734-766`), but the database
provider's `diff` answers `noop` when its props are unchanged
(`@alchemy.run/planetscale/src/Postgres/PostgresDatabase.ts:233-288`), and only
its `reconcile` sends the flag (`:388`). A row stored `deleting` is planned as a
create (`alchemy/src/Plan.ts:2187-2198`), whose `reconcile` does send it. That
is why `teardown prod` turns the flag on itself, and `teardown protect` is the
repair.

**What the commands do by hand.** Before them, tearing down `prod` took six
steps: destroy each test stack, destroy `dev`, set `deletionProtection: false`
in `src/Database.ts` and deploy `prod`, destroy `prod`, set it back, and check
the dashboards by hand. `teardown stage` is the first two, each with its census.
`teardown prod` is the next three, without a code edit or an extra deploy, and
the census is the last.

**What the first real run must watch.** None of this has run against an account.
The first time:

- whether Alchemy's Cloudflare state store answers the destroy and the census
  from the same login, and whether the census after a destroy sees the store as
  the destroy left it;
- whether `teardown stage` can hold every stack's plan open before its first
  apply. The Cloudflare store takes no lease (none in
  `@alchemy.run/cloudflare/src/StateStore`; the bucket stores take one per stack
  and stage, `alchemy/src/State/BucketState.ts:29-47`), so it should;
- whether the census's scan lists each object with the id its provider deletes
  it by (`deleteKeys` in `AccountListing.ts`), as the providers' list code
  reads; a listed object without it makes the census incomplete and refuses
  every destroy, so a first run that stops there names the provider whose list
  lacks the id;
- whether the census reads the Cloudflare account id and the PlanetScale
  organization from the same logins the destroy deletes through, and whether
  every row a deploy stores names that account and organization; a row naming
  another is refused;
- whether PlanetScale's list carries `deletion_protected`; the provider reads a
  missing one as off (`PostgresDatabase.ts:494` in
  `@alchemy.run/planetscale/src/Postgres`), so the census would then fail on
  `prod`'s database even with the flag on;
- whether the lifted plan deletes `prod`'s Onboarding Worker, its backfill
  Workflow and run, and the database, and whether PlanetScale's settings call
  (`updateDatabaseSettings` with `deletion_protected` false, then true) succeeds
  with the profile's PlanetScale login, and answers `NotFound` for a deleted
  database;
- whether the line after the destroy says the protection is on, or the database
  is deleted, and whether PlanetScale's settings call answers `on` or `NotFound`
  for a database whose delete it accepted moments before (inferred that it may
  answer `on`; the line then says the delete was accepted);
- whether a Ctrl-C, and a closed terminal, while Alchemy deletes still print it
  when the command runs through `pnpm`, which then stands between the terminal
  and Node (measured only on Node run directly), and whether 60 seconds is
  enough for PlanetScale's settings call, which distilled retries up to 8 times
  on a transient failure;
- the objects a provider's list leaves out, named above, which the ownership
  check cannot read by id;
- whether Cloudflare deletes the Onboarding Worker's Durable Object namespaces
  with the Worker, as the census after it should show (inferred);
- whether the census lists nothing of `prod` afterwards but the `_dmarc` record
  Cloudflare keeps for a sending subdomain, which no list call returns;
- whether a plain `alchemy destroy --stage prod` on a `prod` deployed with this
  release stops with `ProtectedResource` before its first delete;
- whether the next ordinary `prod` deploy after this release passes the
  `protect` check, as the source says it should: a Worker is replaced only on an
  account, namespace, version, preview or explicit-name change
  (`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:4848-4894`), and the
  backfill run's `diff` never answers `replace`
  (`@alchemy.run/domain/src/Cloudflare/Backfill.ts:241-247`).

**Census.** `pnpm teardown census` lists what this repository's stacks hold in
the account, by stage, and the PlanetScale deletion protection of every database
of ours on a stage that stands, `prod`'s, read from the scan
(`deletion protection  prod  <name>  on`). The flag is read for the stage the
census is asked about, and for every stage when `--stage` names none, so
`pnpm teardown census` and `pnpm teardown census --stage prod` fail while
`prod`'s flag is off, and `--stage dev` does not read it. The line names the
`teardown protect` command that turns it on, so the command a person runs after
any ending says whether the guard is on. Through Alchemy's own scan
(`Alchemist.Nuke.scan`) it asks for each type in `listedTypes`
(`tools/teardown/src/AccountListing.ts`): the types whose name Alchemy
generates, Workflows, and sending subdomains. It adds the Durable Object
namespaces no provider lists, and lists every stack in the Cloudflare state
store, reading the rows of each of ours.
`apps/infra/test/node/owned-names.test.ts` compiles every deployed test stack
and `Pourover`, with every optional setting that adds a resource set, and fails
when one declares a type the census does not list and the test does not name as
leaving nothing in the account. A new deploy entry that is not a deployed test
suite must be added to that test by hand, because the test finds only the
suites.

`src/github.ts` is not compiled by that test, because its program reads the
profile's Cloudflare login. Its three resource types are listed by hand in
`apps/infra/test/support/githubResources.ts`, which the test counts, and
`apps/infra/test/node/owned-names-github.test.ts` fails when the resource
constructors the file's text yields differ from that list. That text match
cannot see a resource declared through a helper.

The census claims a cloud name only when it parses back to a stack, logical id
and stage in `apps/infra/src/ownedStacks.ts`. A sending subdomain has no
generated name and carries no mark of its owner, so it is ours only when a state
row of ours names its zone and domain, and it then counts on that row's stage.
It exits 1 when anything is left over: an object of a test stack; an object of
`Pourover` on a stage other than `prod` or `dev`, or of `PouroverGithub` on one
other than `live_mark`; an object no state row accounts for; a state row on a
stage that must not stand, or of a stack of ours the catalogue does not list; a
name that starts like ours and does not parse back, such as a cut name or a name
of a stack nobody catalogued; or a sending subdomain no state row of ours names.
A name starts like ours when, lowercased, it starts with `pourover`, or with
`pv`, letters or digits, and a dash. A state stack whose name does not is
printed as another project's and is not read. `notOurs` in the same file lists
names and prefixes known to be another project's, each with its reason. The
census prints a listed object as `not ours` and does not fail on it. It reads
the list only for an object it could not attribute, and never for a name Alchemy
could have generated: one that ends in a dash and the 16-character instance
suffix, or one cut to its type's length limit that ends in the hash and that
suffix (`couldBeGenerated` in `tools/teardown/src/OwnedName.ts`). So no entry
can hide a cut name or a name of a stack the catalogue lacks. Such an object,
another project's or not, fails every census until it is removed or renamed, and
the census says so next to it when an entry names it. A Workflow or Durable
Object namespace is matched by its host Worker's name under the same rule, and
one whose host it cannot read is never listed. The owned-names test fails when
an entry matches a name the catalogue generates. `notOurs` is never read for a
sending subdomain. Another project's sending subdomain goes in `notOursSending`,
by its exact zone id and its domain, which the census compares without case and
without a trailing dot. With an entry there, the census needs `MAIL_ZONE_ID` and
`MAIL_FROM` exported in the shell as `prod` deploys with them; it reads the
shell, not `apps/infra/.env`. It refuses to run when an entry names that zone or
`MAIL_FROM`'s domain. So another project's sending subdomain on `MAIL_ZONE_ID`
can never be listed, and fails every census until it is removed or a deploy of
ours records it; the census says so next to it. It cannot tell a sending
subdomain an earlier `prod` made on another zone or under an earlier
`MAIL_FROM`, so list only a pair you know is another project's. `--stage <s>`
holds that one stage to empty, `prod` included, which is the check after a
teardown. It takes a stage a catalogued stack deploys on, as Alchemy names it or
as a name spells it (`live-mark` for `live_mark`), or a run stage, `t` and five
base36 characters, and refuses any other. A bare `pnpm teardown` exits 1 too.

The census exits 1 as incomplete whenever it could not look at everything: a
provider's list failed, a kind had no provider to ask, a listed object or a
state row cannot be read, or the state store did not open. It creates, changes
and deletes nothing in the account. Its own calls only list and read. Opening
Alchemy's state store runs each write as a task: deploying a missing store,
upgrading an outdated one, and logging in to it, which uploads a probe script to
the store's Worker to read its token
(`@alchemy.run/cloudflare/src/StateStore/State.ts:640-673`). The census refuses
every task (`tools/teardown/src/ReadOnly.ts`) and reports the store incomplete
instead. Alchemy prints its own "not found; deploying it." line just before that
refusal. Outside any task, Alchemy may still refresh the profile's expired
Cloudflare and PlanetScale logins and save them, and write its own lock and
cache files, under `~/.alchemy` (or `ALCHEMY_HOME`), as every Alchemy command
does.

Alchemy logs in to the store when this machine holds no usable cached store
login for the profile, and it caches that login only outside CI
(`@alchemy.run/cloudflare/src/StateStore/State.ts:686-696`). The census then
reports itself incomplete and names what clears it: run
`pnpm --filter @pourover/infra exec alchemy state ls --backend cloudflare` once
on that machine, outside CI, with the census's `--profile` if it has one, and
run the census again. That command logs in by uploading a short-lived probe
script to the account (`EdgeSession.ts:118-122` in `@alchemy.run/cloudflare`)
and caches the login. If the store is out of date, it then asks to upgrade it,
with yes as the default answer (`alchemy/src/State/Provisioning.ts:101-106`),
and yes upgrades the account's shared state store in place. A census in CI
cannot complete. A store that is missing or out of date names
`alchemy state bootstrap --backend cloudflare` the same way. It deploys the
account's shared state store when there is none, and upgrades it in place when
it is out of date (`StateStore/State.ts:250-277`). The census itself changes
nothing in the account. A failure to start, such as a wrong profile or an
expired login, is printed with its cause.

Some objects are dropped inside a provider's own list, where the census cannot
see them. R2 reads a `Forbidden` answer as no buckets (`R2/Bucket.ts:1318-1325`
in `@alchemy.run/cloudflare`). Access skips an incomplete application
(`Access/Application.ts:889`). The Worker list skips a script without an id
(`Workers/WorkerProvider.ts:4808-4809`). The sending subdomain list skips a zone
that answers `Forbidden` (`Email/SendingSubdomain.ts:167`). PlanetScale's branch
list reads a database's `NotFound` as no branches
(`@alchemy.run/planetscale/src/Branch.ts:259`), and its role list reads a branch
list's `NotFound` as the default branch alone
(`Postgres/PostgresRole.ts:397-399`). A Durable Object namespace whose host it
cannot read is listed as unattributed. `--profile <name>` picks the Alchemy
profile. It needs a Cloudflare and a PlanetScale login, and it has not yet run
against a real account.

`Cloudflare.state()` keeps Alchemy's state in a Worker and Secrets Store entries
on your Cloudflare account. Destroying the stages leaves them in place.
`alchemy state teardown --backend cloudflare` removes them, but it is
account-wide. Run it only if no other Alchemy project uses that Cloudflare
account.

## 5 Know what it costs

Expect about **$15 a month flat** while both stages exist:

- Workers Paid is $5 a month. Authentication requires it.
- `prod`'s PS-5 single-node database is $5 a month.
- `dev`'s PS-DEV branch is $5 a month.

Add roughly **$0.50 to $10 a month** for test branches, depending on how long
they run. PlanetScale bills development branches for the time they run, prorated
to the millisecond. $0.50 is about 73 branch-hours; $10 is two branches running
all month. A test branch left running, for example with `NO_DESTROY=1`, costs $5
a month until the next run destroys it.

The database figures are PlanetScale's list prices for AWS `us-east-1`. Prices
vary by region, and PlanetScale shows no `eu-central` figure, so Frankfurt may
differ. Check the current figures on
[PlanetScale's pricing page](https://planetscale.com/pricing). Workers Paid
includes 3,000 emails a month, then $0.35 per 1,000, and Hyperdrive queries are
unlimited on it. Workers usage beyond the plan's included allowances is not
included; see
[Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).
The onboarding Durable Objects add no fixed fee. At low template traffic their
use is expected to fit the included allowances (an estimate, not measured); the
onboarding guide's cost section has them.

## 6 Change a schema

**Postgres.** Edit `packages/db/src/schema/*.ts`. The stack's `Drizzle.Schema`
(`apps/infra/src/Database.ts`) generates the next migration into
`packages/db/migrations/` and applies it on deploy. Commit the generated
directory. Run `pnpm --filter @pourover/db auth:check` after a Better Auth field
change; `pnpm check` runs it too.

Before it generates, the provider upgrades a scratch copy of the folder with
`drizzle-kit up`, in an absolute temporary folder
(`@alchemy.run/drizzle/src/Schema.ts:530-537`, as patched). drizzle-kit's `up`
reads each snapshot at `./${path}`
(`repos/drizzle-orm/drizzle-kit/src/utils/utils-node.ts:324`), so a plan of a
stack with existing migrations fails with `DrizzleKitFailed` and an ENOENT on
`.//tmp/alchemy-drizzle-…/snapshot.json` (measured on unpatched beta.86 for
`Pourover` `prod` on 2026-11-13; beta.85 takes the same path, inferred from
source; beta.88 carries the same code).
`patches/@alchemy.run__drizzle@2.0.0-beta.88.patch` hands `up` the folder
relative to the working directory (`Schema.ts:428-430`, as patched).
`AGENTS.md`, "Patched dependencies", gives its guard and retirement condition.
`pnpm --filter @pourover/infra run plan --stage prod`, with `MAIL_FROM` set,
shows whether a database stage plans, without deploying.

**Durable Object SQLite.** No Durable Object uses SQLite migrations today.
Client onboarding moved to Alchemy Domain on 2026-10-27. Domain's objects keep
their state through the Durable Object storage API, and its alarm callbacks keep
a table of their own, so neither has a schema here. The `client_onboarding`
table and its migrations were removed with the old Durable Object. The steps,
guards and reasons below are for the next hand-written Durable Object that needs
SQLite.

Worked example, for a hypothetical `rate-limits` Durable Object. None of these
files exist yet. Onboarding reminders are not a candidate: they are Domain
scheduled commands, kept in Domain's own storage.

1. Write the schema in `packages/db/src/schema/rate-limits.ts`, apart from the
   Postgres entry `schema/relationships.ts`, and export it from
   `packages/db/package.json` as `"./rate-limits"`.
2. Add a generate script to `packages/db/package.json`:

   ```json
   "rate-limits:generate": "drizzle-kit generate --dialect sqlite --schema ./src/schema/rate-limits.ts --out ./durable-migrations/rate-limits"
   ```

3. Run `pnpm --filter @pourover/db rate-limits:generate` and commit
   `packages/db/durable-migrations/rate-limits/`.
4. Add the schema to `durableObjectMigrations` in
   `packages/db/test/DurableMigrations.ts`. `generation` is private to that
   module, so the entry goes there:

   ```ts
   export const durableObjectMigrations: ReadonlyArray<DurableObjectMigrations> =
     [
       {
         name: "rate-limits",
         loadSchema: generation(
           "importSchema",
           () => import("../src/schema/rate-limits.ts"),
         ),
         directory: new URL(
           "../durable-migrations/rate-limits/",
           import.meta.url,
         ),
       },
     ];
   ```

5. Read the migrations in the Durable Object's init, with a literal path
   relative to `apps/infra`, and open the database per instance:

   ```ts
   // init (Cloudflare is @alchemy.run/cloudflare)
   Effect.gen(function* () {
     const migrations = yield* Cloudflare.SqlMigrations(
       "../../packages/db/durable-migrations/rate-limits",
     );

     // per instance (Drizzle is @alchemy.run/drizzle/Cloudflare)
     return Effect.gen(function* () {
       const db = yield* Drizzle.DurableObject({ migrations, relations });
       // …
     });
   });
   ```

6. Run `pnpm check`.

Each Durable Object instance applies the committed migrations when it first
starts after a deploy. Alchemy uses the literal path as the bundle's lookup key.
A migration that fails kills the instance on start.

Two tests in `pnpm check` guard every Durable Object schema listed in
`durableObjectMigrations` (`packages/db/test/DurableMigrations.ts`):

- **Drift.** `packages/db/test/migration-drift.test.ts` builds the schema's
  snapshot in memory and fails, listing the missing statements, while the
  committed migrations do not match it. Run the generate script and commit. A
  rename that drizzle-kit cannot resolve without a prompt fails with
  `MigrationGenerationFailed`.
- **Rebuild guard.** `packages/db/test/migration-guard.test.ts` fails when a
  generated migration rebuilds a table (`__new_<table>`) that another table
  references. drizzle-kit rebuilds a SQLite table for column changes and for
  constrained additions such as a unique column, a `CHECK` or a foreign key. In
  Durable Object SQLite the rebuild's `PRAGMA foreign_keys=OFF` has no effect,
  so dropping the old parent deletes cascading children or fails the migration
  (measured on local workerd in the 2026-10-24 Durable Object storage research).
  Keep Durable Object schemas free of foreign keys where you can.

Why the Durable Object migrations differ from Postgres:

- **Not through `Drizzle.Schema`.** `SqlMigrations` reads its directory when the
  stack is constructed, before `Drizzle.Schema` would write new files. A schema
  change would deploy the previous migrations, and a missing directory fails the
  deploy. A probe on 2026-10-26 saw
  `table client_onboarding has no column named termsAcceptedAt` this way.
- **Not under `packages/db/migrations/`.** Alchemy hashes every `.sql` file
  under the Postgres directory, recursively
  (`@alchemy.run/sql/src/SqlFile.ts:16-19`). An edited Durable Object migration
  there would count as rewritten Postgres history, which replaces the `dev`
  branch and fails `prod` with `RewrittenMigrationHistoryError`
  (`@alchemy.run/planetscale/src/Branch.ts:323-340`).

Every hand-written Durable Object with SQLite gets its own
`durable-migrations/<name>/` directory and generate script, and an entry in
`durableObjectMigrations`, as in the worked example above.

## References

- [PlanetScale pricing](https://planetscale.com/pricing)
- [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare Email pricing](https://developers.cloudflare.com/email-service/platform/pricing/)
- [PlanetScale plans and development branch billing](https://planetscale.com/docs/planetscale-plans)
- [PlanetScale Postgres pricing](https://planetscale.com/docs/postgres/pricing)
- [Alchemy PlanetScale credentials](https://alchemy.run/planetscale/data/credentials/)
- [Alchemy PlanetScale database and deletion protection](../../repos/alchemy/packages/planetscale/src/Database.ts)
- [Alchemy Cloudflare state store](../../repos/alchemy/packages/cloudflare/src/StateStore/State.ts)
