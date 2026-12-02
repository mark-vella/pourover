# Pourover architecture plan

**Status:** reconciled on 2026-11-01 against source HEAD
`1c1f4b0196803febec596660d5e127d5cb1e66a2`. The original proposal below was
based on `ee6ffcea48`. Its target diagram and proposed filenames are historical,
not a description of today's runtime. See the reconciliation at the end and
[the remaining-work design document](architecture-review/dist/tech-spec-r7.html).
Source and test presence do not establish current deployment health. This audit
did not run the application suites or inspect live resources.

**Deployed proof, 2026-11-17:** `main` at `cab8c2d80d`, which merged pull
request #105 on 2026-11-15, has not been seen working on Cloudflare. No deployed
suite has run since #105. The last deployed runs were on 2026-11-13, on the
beta.86 branch at `8ca6b4b91b` and `6cf4f3d562`: the placement gate and the
retention drill passed, the onboarding suite 11 of 11, the auth suite 10 of 10,
and the client-maintenance drill 7 of 8. #105 then changed all ten deployed
suites
(`git diff --name-only 6cf4f3d562 cab8c2d80d -- ':(glob)apps/infra/test/*.test.ts'`).
At `cab8c2d80d` only local proof is current: `pnpm check`, and the full
`test:local`, `test:postgres` and `test:grants-local` suites in the
`local-tests` workflow (run 43735808827). The owner decided on 2026-11-17 to run
the deployed suites again in the cloud session of the Alchemy upgrade.

**Database decision:** PlanetScale Postgres + Hyperdrive. D1 is not part of this
plan.

## 1. Architecture commitments

1. **One shared application Postgres database on PlanetScale.** Better Auth
   introduces its first tables; subsequent application domains use the same
   database.
2. **Hyperdrive for Worker database access.** Start with query caching disabled
   for correctness-sensitive access.
3. **Durable Objects for persistent stateful workflows.** Onboarding is the
   starter's example; auctions remain future application-specific work.
4. **Alchemy drives all infrastructure.** No manually provisioned resources or
   parallel Wrangler configuration.
5. **Domain separation does not imply a deployment per module.** Use the private
   auth and onboarding Workers envisioned here, without automatically creating
   more Workers for mail, database access, or every future feature.
6. **Optimize for one to three developers.** Prefer small interfaces, localized
   implementation knowledge, and recoverable operations over a generalized
   microservices framework.

## 2. Target system

Amber represents work to build. Blue represents existing source that needs
extension. The database declaration exists, but its schema and runtime
integration still need implementation. Existing source is not evidence of
deployed infrastructure.

```mermaid
flowchart TD
    Client["Web / native client"]
    Staff["Backoffice client"]
    Access["Cloudflare Access<br/>UI perimeter"]

    Gateway["Public API Worker<br/>health exists; protected routes to add"]
    StaffValidation["Staff API protection<br/>Access JWT + application authorization"]

    Auth["Private Auth Worker<br/>Better Auth + session lookup"]
    Onboarding["Private Onboarding Worker<br/>authorization + workflow routing"]

    AuthDrive["Auth Hyperdrive<br/>cache disabled"]
    DomainDrive["Domain Hyperdrive<br/>only where DB access is needed"]

    Postgres[("Shared PlanetScale Postgres<br/>declaration exists; schema to add")]

    Workflow["Onboarding Durable Object<br/>one per audience + user"]
    Storage[("DO storage<br/>progress, schedule, pending deliveries")]
    Mail["Shared mail interface<br/>Cloudflare runtime adapter"]

    Client -->|"HTTP requests"| Gateway
    Staff -->|"staff UI access"| Access
    Access -->|"serves protected UI"| Staff
    Staff -->|"protected API requests"| StaffValidation
    StaffValidation -->|"validated staff request"| Gateway

    Gateway -->|"auth HTTP forwarding / session lookup"| Auth
    Gateway -->|"trusted actor + audience + operation"| Onboarding

    Auth -->|"identity and session queries"| AuthDrive
    AuthDrive -->|"pooled origin connection"| Postgres

    Onboarding -.->|"when relational data is required"| DomainDrive
    DomainDrive -.->|"domain queries"| Postgres

    Onboarding -->|"selects audience:user workflow"| Workflow
    Workflow -->|"persists transitions and schedules alarms"| Storage

    Auth -->|"verification / sign-in messages"| Mail
    Workflow -->|"retry-safe reminders"| Mail

    classDef planned fill:#fff3d6,stroke:#a16b12,color:#513607,stroke-dasharray:5 4;
    classDef extended fill:#e4edf9,stroke:#426a9b,color:#203b60;

    class Client,Staff,Access,StaffValidation,Auth,Onboarding,AuthDrive,DomainDrive,Workflow,Storage,Mail planned;
    class Gateway,Postgres extended;
```

The staff API validation is logically part of the gateway's request handling,
not another deployed Worker. The optional domain Hyperdrive path is **not** a
resource to create until an operation actually needs it.

## 3. Ownership: infra versus backend

### `apps/infra` owns shared deployment choices

- Shared database and branch.
- Region, cluster size, availability configuration, and stage topology.
- Shared sending-domain configuration.
- Backoffice Access resources.
- Stack composition and outputs.

Keep the current Frankfurt/`PS_5` declaration as the baseline. Review capacity,
availability, and cost explicitly before production rather than silently
changing it during auth implementation.

### `apps/backend` owns app-specific resources and runtime implementations

For auth:

- Private Worker.
- Runtime database role and access policy application.
- Hyperdrive resource.
- Better Auth assembly and database adapter.
- Email callback integration.

For onboarding:

- Private Worker.
- Durable Object registration and implementation.
- Storage, alarms, and delivery adapters.

**Infra supplies shared handles to backend resource modules. Backend never
imports infra.**

### `packages` owns reusable behavior and definitions

- `api`: browser-safe HTTP contracts.
- `auth`: identity, roles, authorization rules, reusable auth configuration.
- `db`: application schema, migrations, and reusable database integration.
- `onboarding`: states, transitions, timing policy, contracts, and workflows.
- `mail`: a small sending interface shared by auth and onboarding.

## 4. Database access and migrations

### Shared schema, coordinated migrations

`packages/db` owns one migration history for the application database. Better
Auth's generated schema is one part of it.

- Generate and inspect schema changes.
- Apply migrations through a **direct origin connection**.
- Keep migration credentials out of Workers.
- Use an explicit Alchemy-managed deployment step.
- Make migrations compatible with the deployment sequence; do not assume schema
  and Worker changes become live atomically.

### Restricted runtime credentials

Auth gets its own runtime role and Hyperdrive resource:

- No inherited administrative role.
- Explicit access to required auth tables.
- No runtime migration privileges.
- Hyperdrive query caching disabled.

Future domains receive credentials according to their access requirements, not
automatically one credential per file or package.

### Grants must reconcile

Do not restore the previous grants action unchanged.

The implementation must define:

- How privileges are added **and removed**.
- How new migrations trigger privilege updates.
- How runtime credential rotation affects grants.
- Which existing privileges it owns and may revoke.
- How temporary administrative credentials are cleaned up.
- How repeated deployment behaves safely.

Use an existing Alchemy capability if sufficient; otherwise implement the
smallest focused Alchemy-managed mechanism. Test against real Postgres,
including revocation, not just generated SQL strings.

## 5. Authentication

The first auth milestone should establish one complete path:

- Public registration.
- Server-assigned `client` role.
- Email verification.
- Sign-in, sign-out, and session lookup.
- Trusted actor resolution for protected requests.
- No client-supplied actor or role escalation.

Choose the initial sign-in method explicitly before schema generation. Magic
links and passkeys can be subsequent increments rather than prerequisites for
the foundation.

The gateway forwards Better Auth requests while preserving cookies, redirects,
bodies, and cancellation. Protected endpoints resolve identity **per request**,
not in long-lived initialization layers.

Partner membership remains scoped and storage-backed. `superadmin` does not
implicitly bypass partner membership checks.

## 6. Durable onboarding

The starter implements a reusable workflow with separate identities:

```text
client:<userId>
backoffice:<userId>
```

The DO owns:

- Current workflow state.
- Timing anchors.
- Reminder schedule.
- Pending delivery records.
- Completion and churn transitions.

The domain policy explicitly defines the 12-hour, one-week, and one-month
follow-ups and the final churn transition. Completion cancels remaining
reminders.

Reliability requirements:

- Repeated commands do not duplicate transitions.
- Alarm retries do not create duplicate logical reminders.
- External mail delivery uses provider idempotency where available; otherwise
  document duplicate-delivery risk.
- Downstream outages cannot silently strand pending work after automatic alarm
  retries are exhausted.
- Workflow creation is recoverable or safely lazy; signup must not depend on an
  unprotected Postgres-plus-DO dual write.

Postgres projections of onboarding progress are deferred until reporting or
querying requires them.

## 7. Intended module layout

This is the core target; web/native apps and shared UI are added when
implemented. Proposed filenames are organizational guidance, not a requirement
to split small implementations prematurely.

```text
apps/
├── infra/
│   ├── alchemy.run.ts
│   └── src/
│       ├── database.ts
│       ├── mail.ts
│       ├── access.ts
│       └── github.ts
└── backend/
    └── src/
        ├── health.ts
        ├── api/
        │   ├── worker.ts
        │   ├── health.ts
        │   ├── auth.ts
        │   ├── authentication.ts
        │   ├── staff-access.ts
        │   ├── onboarding.ts
        │   └── onboarding-client.ts
        ├── auth/
        │   ├── worker.ts
        │   ├── resources.ts
        │   ├── service.ts
        │   └── database.ts
        ├── onboarding/
        │   ├── worker.ts
        │   ├── durable.ts
        │   ├── resources.ts
        │   ├── storage.ts
        │   └── reminders.ts
        └── mail/
            └── cloudflare.ts

packages/
├── api/src/                 # Public contracts and group composition
├── auth/src/                # Existing foundations + auth policy
├── db/
│   ├── src/schema/
│   ├── src/client.ts
│   └── migrations/
├── onboarding/src/
│   ├── contracts.ts
│   ├── policy.ts
│   ├── transitions.ts
│   └── workflow.ts
└── mail/src/Mailer.ts
```

Tests live in each workspace's `test/` directory, mirroring the module they
test, since 2026-11-15; `apps/www-*` keep theirs beside the code (root
`AGENTS.md`, "File naming"). Cross-runtime scenarios belong in backend
integration tests; infrastructure lifecycle tests belong with infra. Avoid
making `apps/infra/test` the home for all application behavior.

## 8. Implementation sequence and acceptance criteria

### Phase 1 — Database foundation

Build ,application schema/migrations, direct migration execution, auth runtime
credentials, reconciled grants, and uncached Hyperdrive.

**Done when:** migrations work locally; the runtime role can access allowed
tables and cannot access a test table outside its policy; removing a managed
grant removes access.

### ~~Phase 2 — Auth vertical slice~~ — implemented in source

Build the private auth Worker, gateway forwarding, mail integration, and
session-to-actor resolution.

**Done when:** registration through verified sign-in works end to end; cookies
and redirects survive forwarding; role injection is rejected; session revocation
is observed.

### ~~Phase 3 — Protected client onboarding~~ — implemented in source

Build contracts, domain transitions, private Worker, DO storage, and resume
behavior.

**Done when:** the same client workflow resumes across callers, unauthorized
access is rejected, and repeated commands remain safe.

### Phase 4 — Scheduled delivery and staff onboarding

Add reminders, recovery behavior, Access protection, and independent staff
workflows.

**Done when:** outage/retry tests demonstrate recoverability, completion cancels
future reminders, and staff onboarding cannot be reached through public
registration.

### Phase 5 — Operational readiness

Add Alchemy-driven local development, deployed smoke tests, structured
diagnostics, and a production cost/availability review.

**Done when:** one developer can diagnose a failed auth request or stranded
reminder without inspecting secrets or manually modifying infrastructure.

## Outcome

The resulting platform is a shared relational core with explicit domain modules
and selected durable workflows. It supports the future auction application
without embedding auction concepts in Pourover, and preserves the intended
infra/backend ownership model rather than rewriting that model to fit the
implementation.

## 9. Reconciliation — 2026-11-01

This section supersedes implementation status implied by the historical
proposal. The companion design document contains the proposed end state, risks,
decisions and acceptance criteria. File pointers below are relative to the
repository root.

| Original work                                                                 | Current assessment             | Evidence / remaining work                                                                                                                                                                                                                                                         |
| ----------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ~~Shared Postgres, migrations, uncached Hyperdrive~~                          | Implemented                    | `apps/infra/src/Database.ts`, `packages/db/migrations/`, `apps/backend/src/auth/AuthHyperdrive.ts`                                                                                                                                                                                |
| Restricted runtime tables and reconciled grants                               | **OPEN — priority 1**          | Auth inherits `pg_read_all_data` and `pg_write_all_data`. DDL-refusal tests in `apps/infra/test/auth-role.test.ts` do not prove unrelated-table denial, privilege removal or credential rotation.                                                                                 |
| ~~Private auth, registration, verification, sessions and actor resolution~~   | Implemented                    | `packages/auth/src/AuthOptions.ts`, `apps/backend/src/auth/worker.ts`, `apps/infra/test/auth.test.ts`. Password sign-in and magic links are configured.                                                                                                                           |
| ~~Client onboarding, resume, ownership and command deduplication~~            | Implemented                    | `packages/onboarding/src/Client/`, backend onboarding composition and `apps/infra/test/onboarding.test.ts`. Now Alchemy Domain, not the proposed hand-written DO schema.                                                                                                          |
| ~~Client reminders, churn, stop preference and completion suppression~~       | Implemented                    | `Reminders.policy.ts`, `ReminderDelivery.policy.ts`, reminder story tests, the reminder case of `apps/backend/test/support/InProcessCloudflare.test.ts`. Stale timers can wake without recording events.                                                                          |
| Guaranteed unattended recovery                                                | **OPEN — priority 2**          | Existing retries and rechecks cover tested cases. `docs/guides/onboarding.md` §6 documents an inferred residual recheck/drain overlap followed by failure. Reproduce and fix before treating recovery as unconditional. Define resolution for permanent missing-account failures. |
| Backoffice Access and API authorization                                       | **OPEN — next vertical slice** | Build www-backoffice with its own private gateway, bound to auth only. The superadmin provisions employee accounts through it or via direct SQL. Initial admission stays owner-only. Check privileged identity/account writes inside auth; no client-onboarding binding.          |
| EU placement and enforceable retention                                        | **OPEN — before real data**    | Upstream #2601 merged on 2026-10-29; adopt and verify a compatible release. The local pin lacks the option. Prove erasure across stored copies and late deliveries. Default unresolved-case retention is 30 days, subject to pre-operation legal review.                          |
| ~~Alchemy local dev, deployed smoke suites, safe diagnostics and cost guide~~ | Implemented foundation         | infra scripts/tests, Worker observability and `packages/auth/src/AuthLogger.ts`. SQLSTATE/error-class/mail-code logging already exists.                                                                                                                                           |
| Operational readiness                                                         | **PARTIAL**                    | Diagnose reported overlapping deployed-suite auth errors; establish supported recovery/alerts and a release gate, run serial cloud and browser checks, and review availability/cost. `.github/workflows/ci.yml` runs checks and local tests only.                                 |
| ~~Foldkit client beyond the original plan~~                                   | Implemented                    | `apps/www-app`: auth, live reads, optimistic onboarding, intent receipts, reminder opt-out, browser/accessibility tests.                                                                                                                                                          |

### Retain decisions and avoid unnecessary work

- Rare duplicate mail after send-then-crash is accepted (2026-10-28); the
  provider has no idempotency key. Logical command/delivery deduplication
  exists.
- Live progress watches authenticate when opened; revocation takes effect on
  reconnect. Revisit this accepted client-read limit before sensitive staff
  reads.
- Persist partner membership when a feature needs it. Existing types and guards
  do not constitute a storage-backed membership feature.
- Reporting projections, auctions, native/marketing apps, passkeys, automatic
  lost-reply retries and offline queues remain optional future scope.
- The database guide's prices and prior deployment measurements are historical
  evidence, not reverified by this reconciliation.

### Recommended order

1. Restricted auth-table grants with real Postgres lifecycle tests.
2. Residual recovery reproduction/fix and an operator recovery drill.
3. Owner-superadmin Access protection, a private BackofficeGateway and
   www-backoffice, with no employee onboarding.
4. EU adoption and erasure/retention proof before real personal data. Upstream
   jurisdiction PR #2601 is merged; adopting it changes object identity.
5. Release checkpoint: serial deployed smokes, browser coverage, legal review,
   restore/cost verification and publication of the Pourover launchpad.
6. Start the first consumer project from the published launchpad; add the third
   frontend and its own PartnerGateway there, with person/business onboarding
   and business handover.

The investigated
[revision-2 technical specification](architecture-review/dist/tech-spec-r2.html)
supersedes the earlier report where they differ. Its arena record is
`architecture-review/arena/`; it gives grant probes/cutover, queue
regression/repair, typed permanent-failure outcomes, staff admission, and 12
implementation slices. All runtime acceptance gates remain open.

[Revision 3](architecture-review/dist/tech-spec-r3.html) redraws the backoffice
request path and rewrites the explanation in plain language. It recommends the
existing shared gateway with staff checks on every backoffice API request.

[Revision 4](architecture-review/dist/tech-spec-r4.html) supersedes the
shared-gateway recommendation. The backoffice gets its own private gateway and
separate staff Worker with no staff binding on the public gateway. Its reference
section distinguishes demonstrated source patterns from the proposed
permission-lifecycle extension.

### Reference review, revision 5

[Revised technical specification](architecture-review/dist/tech-spec-r5.html)
corrects the Rat-stack reference and adds the named Alchemy examples, their
declared versions and specific lessons. The proposed private backoffice gateway
remains. Database grant reconciliation still needs a focused PlanetScale probe;
application source is unchanged.

### Product scope and defaults, revision 6

[Revision 6](architecture-review/dist/tech-spec-r6.html) supersedes prior
staff-onboarding proposals. There are three frontend boundaries, each with its
own gateway: client, partner and backoffice. Pourover builds only the missing
backoffice now, with no employee onboarding or StaffOnboarding Worker. Partner
person/business onboarding, scoped membership and ownership handover are
deferred to the first consumer project after mark-vella/pourover is published as
the C.A.F.E. launchpad.

The provisional unresolved-case retention window is 30 days from first permanent
failure. Recovery targets are at most 24 hours of lost data and restoration
within 8 hours, subject to verification. Review law and all data categories
before real operations. These are engineering defaults, not legal deadlines. EU
jurisdiction PR alchemy-run/alchemy#2601 merged on 2026-10-29; the current pin
still lacks it. Adopt and verify a compatible release before real data, and
prove a supported erasure path separately.

### Auth-only backoffice boundary, revision 7

[Revision 7](architecture-review/dist/tech-spec-r7.html) removes the proposed
backoffice-to-ClientOnboarding link. The backoffice’s first capability is
superadmin-managed employee account creation, through www-backoffice →
BackofficeGateway → private auth → Postgres. Direct SQL is an accepted
owner-operated provisioning alternative, including bootstrap. Account creation
alone does not grant access or promote an employee to superadmin. No client
workflow or client status write is involved. Client recovery remains separate
maintenance work owned by the client domain; its operational entry and authority
must be specified and tested independently.

## 10. Open after the r7 stack lands — 2026-11-05

The owner approved landing the r7 stack on 2026-11-05: #63, #62, #71 (which
holds #44 → #60 and #47 → #55), R1 (#45 → #64 → … → #70), then #46 → #53 → #58.
Each PR merges today's `main` with a merge commit and carries its own fixes. A
local preview of all 23 on `main` `a0366b7891` passed `pnpm check` 15/15,
`test:local` 362/362, `test:grants-local` 19/19 and `test:postgres` 6/6.

This section lists what is still open once they land. It is the hand-off list:
point an agent here, and give it the row it owns. The work package for each row
is `tmp/architecture-implementation/` (briefs, reports, `ledger.tsv`), which is
local to the owner's machine and not committed.

Updated 2026-11-08: rows 1 and 2 record the retention stack (#75 to #84) and its
deployed proof; rows 10 to 15 add the switch that turns retention on and the
GDPR gaps it leaves.

| #   | Open item                                                                                     | Severity                   | What is known                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Next step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --- | --------------------------------------------------------------------------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Retention and erasure are built, verified and open for review**                             | High, release blocker      | Built from `main` `ee1ae70d03` on the judged design `arena/retention/judge-v1.md` and the owner's decisions of 2026-11-05: an expired user restarts only after the erase is confirmed, a write in flight at expiry may still onboard the account, the EU erasure ledger and `reapply` ship now, and alerts are log lines with the user id, stage and expiry only (`apps/backend/src/onboarding/AccountCaseAlert.ts`). An unresolved account case is reviewed at 7 days, warned at 28 and erased at 30 from its first permanent failure; the auth account stays (`docs/guides/account-case-retention.md`, `docs/guides/client-maintenance.md` section 7). Open as the draft stack #85, PRs #75 to #84, from integration head `933219bcda`. `pnpm check` passes 15/15 at every layer tip, `test:local` passed 407/407, and the deployed drill (`apps/infra/test/account-case-retention.test.ts`) passed twice on disposable Cloudflare stacks on 2026-11-06, in 172 s and 178 s, torn down after. Known limits: a Cloudflare restore has never run, only an emulated one (`apps/infra/test/local/case-erasure-ledger.test.ts` on local workerd, and since 2026-11-22 most of its cases in `apps/backend/test/onboarding/case-erasure-ledger.test.ts` on the in-process host), and three double-restore cases are traced, not measured. Every writer stays dormant until row 10. The work package is `~/.swe-mode/work/pourover-retention-eu/`, local to the owner's machine.                                                                                                                                                                                                                                | The owner merges the stack whole, with merge commits (`gh stack merge 84 --yes --merge`). Then row 10, stage by stage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2   | **Domain objects select the EU namespace; proven on Cloudflare**                              | High, release blocker      | Both Onboarding entries call `layerDurableObjects({ jurisdiction: "eu" })` (`apps/backend/src/onboarding/worker.ts`). `apps/infra/test/domain-placement.test.ts` passed under the beta.84 patch on 2026-11-06, and the retention drill read `jurisdiction: "eu"` inside all eight Onboarding Worker classes, the ledger included. A read-only census the same day found no Pourover Worker, Durable Object namespace or KV namespace on the account, so the switch orphans nothing today. The gate passed again under the beta.86 patch `45136cf2…` on 2026-11-13; the beta.87 patch `c18af836…` makes it due again. An object never moves, so a stage that ran the unrestricted entry would start on new, empty objects.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Ships with row 1. Before each stage's first deploy, redo the census and run the cutover gate (`docs/guides/domain-jurisdiction-patch.md` section 7).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 3   | **Api gateway and both Websites keep `workers.dev` previews on**                              | Medium                     | `ApiWorker` (`apps/backend/src/api/worker.ts`), `WwwApp` (`apps/www-app/binding.ts`) and `WwwBackoffice` (`apps/www-backoffice/binding.ts`) leave `workersDev` unset. Alchemy's default is `{ enabled: true, previewsEnabled: true }` (`@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:471-480`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Small follow-up PR: set `previewsEnabled: false` on all three and keep `workers.dev` only where a stage needs it.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4   | **One unexplained rotation failure**                                                          | Medium, measured once      | The parent commit's cloud rotation run v9 failed 4 of 6 tests and 5 of 7 gates. Its actor decoder error was opaque. Diagnostics were added, and v10 passed 6/6 and 7/7 with cleanup verified. The v9 cause is still unknown (`reports/G2a-cloud-followup-v9.md`, `-v10.md`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Read the new diagnostics if it recurs. No action until then.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5   | **Racy backoffice test** (fixed)                                                              | Done                       | `apps/infra/test/local/backoffice-website-unconfigured.test.ts` failed in 3 of 4 CI runs while landing the stack: the request reached the backoffice gateway before local dev registered it ("Worker … not found"). #55 now waits on that path, retrying only that exact answer, at most 30 times.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | None.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 6   | **A killed local test run breaks the next one**                                               | Low, measured              | A `test:local` run killed mid-way, for example by the OOM killer, leaves stacks and Durable Object storage behind, and the next run fails 8 to 11 tests (measured twice). Each failing file passes alone, and a second full run passes. `--maxWorkers=2` avoided the OOM.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Make the suite tolerate or clean its own leftovers through lifecycle. Never delete under `.alchemy` by hand.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 7   | **Consumer setup gates not proven here**                                                      | Medium                     | Real Cloudflare Access enrolment, cross-host cookies between the app and gateway hosts, owner bootstrap of the first superadmin, and real mail delivery. No run in this stack proves them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Each is a setup step for a consumer project, proven on its own stage.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8   | **Analytics and observability service**                                                       | Later                      | The owner wants a PostHog-like service, self-hosted on Cloudflare rather than paid. Until then, operational alerts are log lines.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | A separate design unit. Not part of retention.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 9   | **Deferred review nits**                                                                      | Low                        | From the RET0 review in `redelivery.test.ts`: a span-based stale-owner check, the read order in the inbox helpers, and the onboarding-guide excerpts of the maintenance Worker. Also a comment on the `@alchemy.run/cloudflare` patch alias.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Fold into the retention PRs that touch these files.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 10  | **`ACCOUNT_RESOLUTION=record` can be switched per stage; every stage is off**                 | High, after row 1          | It is the one switch for retention. Without it, the adapter answers a not-onboardable account as a failed update, so the account write is retried forever, hourly after the backoff (`apps/backend/src/onboarding/AccountStatus.ts:78-88`), and `decide` refuses every resolution, retry and abandonment (`writesResolutions`, `packages/onboarding/src/Client/ClientOnboarding.aggregate.ts:226-231`). #88 adds `apps/infra/src/StageSettings.ts`, one typed row per stage with `accountResolution` and `clientMaintenance`, every row `retry` with no maintenance ingress, and the per-stage switch-on runbook in `docs/guides/account-case-retention.md` section 12. The deletion writers on the GDPR stack (`t3/gdpr-s1-readers` to `t3/gdpr-s8-docs`) do not need `record`, but the owner's `pnpm client-maintenance delete` needs the maintenance ingress, which no stage deploys yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Owner decision D10 (switch shape, soak, order, key lifetime), then per stage, once the bundle runs there: rerun the maintenance drill on a disposable stage (D12), deploy the ingress with a usable key, then flip the stage's row to `record` in its own change.                                                                                                                                                                                                                                                                                                                                                                      |
| 11  | **Account deletion on request is built; two stranded cases stay open**                        | Low, rare edges            | Built on the GDPR stack, not deployed. A client deletes their own account on the www-app's account screen (`DeleteAccount`, `apps/www-app/src/page/loggedIn/page/account/command.ts`), and the owner deletes one on request with `pnpm client-maintenance delete` (`DeleteClientAccount`, `docs/guides/client-maintenance.md` section 10), admitted without `record`. Either records `AccountDeletionRequested`; `CaseErasure` records a `Deletion` ledger row, erases the onboarding history with every job and every other policy's inbox rows, then calls the auth Worker's `DeleteAuthUser`, which removes the address's pending magic links and then deletes only a `client` user (`docs/guides/account-case-retention.md` section 3, "Erase kinds"). After a restore, `reapply` repeats every `Deletion` row: it erases a `Deleted` workflow's rows again, deletes a restored workflow again with `DeleteRestoredAccount`, records a row for a `Deleted` workflow whose history is still held without one, and calls `DeleteAuthUser` for its user (`docs/guides/client-maintenance.md` section 7, `apps/infra/test/local/account-deletion.test.ts`). Better Auth's own self-service deletion stays off (`packages/auth/src/AuthOptions.ts` sets no `user.deleteUser`). The owner decided D5 on 2026-11-10: `DeleteAccount` needs a sign-in within the last 10 minutes, and the screen sends it once the client types their own email address (`AGENTS.md`, "Delete an account on request"). Coordinator default, reversible: D7 no deletion mail.                                                                                                                                                  | A rollback to the readers keeps a pending deletion delivery, which the roll forward completes. Still open: no command lists every client a restore stranded, and logs name only some failing deliveries, so the planned repair also lists them; a `Deleted` workflow whose history is gone and whose row has expired gets no auth delete. Owner decisions D6 (the pseudonymous id in `seen:` markers), D7 and D13 (verifying an emailed request). The severity was relabelled from High during the U10 fix; the owner accepted it on 2026-11-10.                                                                                       |
| 12  | **Abandoned onboarding expires 59 days after its churn**                                      | High until D1 is set (met) | Built on the GDPR stack, not deployed. `Churned { churnedAt, resume }` keeps the state it left, profile included (`packages/onboarding/src/Client/ClientOnboardingState.ts:62`). When a workflow churns, `Reminders` schedules `ExpireWorkflow` at the churn plus `ReminderOffsets.expireAfterChurn`; it records `WorkflowExpired`, the workflow returns to `NotStarted`, and `CaseErasure` records a `Churn` ledger row and erases the history (`AGENTS.md`, "Expire an abandoned workflow 59 days after its churn"; `apps/infra/test/local/churn-expiry.test.ts`). The period is set: 59 days after the churn, about 90 days after the client's last recorded step, the owner's decision D1 of 2026-11-10, in `ReminderOffsets.defaults`. An activity arms no expiry, so every workflow that churns gets one job. Severity: the owner accepted "High until D1 is set"; D1 was set on 2026-11-10, so that condition is met, and the label is kept as he accepted it. A workflow already churned on a stage before this release gets no job. A churn needs about 31 idle days after the last step, and churning reached `main` on 2026-10-28 (`f2cdfcf6e7`). Per this plan nothing is deployed, so no stage holds one; that rests on the plan, not on measured deploy history. So this release must run on a stage before any workflow there churns, in practice before it has run onboarding for 31 days; otherwise the one-off arm below is required first. After a point-in-time restore, `reapply` arms a `Churned` workflow's expiry itself, because a churn alarm that fires before it is dropped by `Reminders` as seen. A completed workflow still keeps the profiles it replaced in its history. | D1 is decided and set. Owner decision D8 (compacting a completed workflow's replaced profiles), then a separate change. On any stage that ran onboarding for 31 days or more before this release, run `pnpm client-maintenance reapply` for each churned client first: it arms that workflow's missing expiry. None does today, per this plan.                                                                                                                                                                                                                                                                                         |
| 13  | **Unverified sign-ups are swept after 7 days; dormant accounts have no limit**                | Medium                     | The `user` table keeps `name`, `email` and the login (`packages/db/src/schema/auth.ts`). #89 adds `AuthRetention`, an hourly `Cloudflare.Workers.cron` on the auth Worker that deletes unverified users with a `credential` account older than `RetentionPeriods.unverifiedSignUp`, one conditional statement per page. The owner set that period to 7 days on 2026-11-10 (D2), in `RetentionPeriods.layer`. Employee invites have no credential account and are never selected; their expiry is not decided. Nothing deletes a verified account that never finished onboarding or went inactive.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Owner decisions D3 (the dormant-account rule, which needs a `user.lastActiveAt` column or a warning mail first), D9 (keep email and password sign-up; default keep) and the employee-invite expiry.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 14  | **Expired auth rows are swept with no grace; IPs and user agents stay in sessions and spans** | Low                        | Better Auth deletes an expired `session` only when its cookie comes back, on sign-out or on a revoke, and expired `verification` rows only on a later lookup (`better-auth` 1.7.10, `better-auth/src/api/routes/session.ts:290-303`, `internal-adapter.ts:1368-1381`; no other sweep found, inferred), so a session whose browser never returns kept its `ipAddress` and `userAgent`. #89's sweep deletes expired `session` and `verification` rows past `RetentionPeriods.expiredRowGrace`, which the owner set to `Duration.zero` on 2026-11-10 (D4): a row goes at the first hourly run after it expires, and the IP and user agent stay for the session's life. `AuthRetention.postgres.test.ts` pins the boundary on Postgres (authentication guide section 8, "Retention sweep"). #86 keeps `?token=` out of the Websites' logs and every backend Worker's spans (`RedactedQueryNames`), and leaves the Websites without traces. Backend spans still record `client.address` and `user_agent.original`. Better Auth's rate limiter is likely off on every Worker, because it turns on only under `NODE_ENV=production` (inferred from source).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Owner decision D14 (turn the rate limiter on), and whether spans keep, coarsen or drop the IP; D4 settled it for sessions. Changing the grace is the owner's call, in its own change. Whether the Websites get traces is now owned by the native telemetry work. Follow-up: a structural guard so every new backend Worker provides `RedactedQueryNames`, such as bundling it into a shared telemetry layer.                                                                                                                                                                                                                           |
| 15  | **Privacy paperwork**                                                                         | Medium, owner              | The retention values are engineering defaults, not legal deadlines (`docs/guides/account-case-retention.md`). #87 adds the engineering inventory, `docs/guides/personal-data.md`: every personal-data field with its store, retention, region, processor and erase path, the gaps rows 11 to 14 leave, and each unknown with its cheapest check. There is no privacy notice stating retention periods, no record of processing (GDPR Art. 30), and no record of processor agreements with Cloudflare or PlanetScale. EU placement (row 2) does not replace them.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Owner, with legal review, before real users sign up (D11; D12 for a deployed drill). The inventory states account deletion and its erase, churn expiry, the auth sweep (#89), #86's redaction, the ledger's `Deletion` and `Churn` kinds and the owner's deletion log line. Follow-up: inventory rows for the account screen reading the signed-in email from `get-session` and for the address the owner passes to `pnpm client-maintenance delete`. Also add a lint rule that names the one module allowed to provide each authority context (`AccountResolutionAuthority`, `CaseReapplyAuthority`, `MaintenanceDeletionAuthority`). |
