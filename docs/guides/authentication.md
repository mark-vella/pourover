# Authentication

Pourover signs users in with Better Auth: email and password, and magic links,
with the admin plugin's roles. Better Auth runs in a private auth Worker. The
public gateway Worker forwards Better Auth's routes to it and asks it who the
caller is for protected endpoints. The auth Worker also owns the account status
that onboarding sets. This guide covers what is deployed, how a request travels,
what each stage needs before it deploys, how mail and logging behave, how to run
the deployed test, and the behaviours that surprise people.

The shared database, its credentials, teardown and cost are in
[The shared database](database.md). The onboarding workflow that sets account
status is in [Client onboarding](onboarding.md). Run every command in this guide
from `apps/infra`.

## 1 Know what is deployed

```mermaid
flowchart LR
  Browser -->|"/api/* on the app origin"| App["www-app Worker (public)"]
  App -->|"/api/* over the GATEWAY binding"| Gateway["Api Worker (public)"]
  Browser -->|"/api/auth/* (original Request)"| Gateway
  Browser -->|"GET /api/me (cookie)"| Gateway
  Gateway -->|"service binding fetch"| Auth["Auth Worker (private)"]
  Gateway -->|"Effect RPC GetActor over native call"| Auth
  Onb["Onboarding Worker (private)"] -->|"Effect RPC GetActor, and MarkOnboarded + ACCOUNT_WRITE_KEY, over native call"| Auth
  Website["Backoffice Website (when configured)"] -->|"/api/backoffice/*, /api/auth/* over a binding"| BGW["BackofficeGateway (private)"]
  BGW -->|"Effect RPC GetBackofficeIdentity, CreateEmployeeAccount over native call"| Auth
  BGW -->|"/api/auth/* service binding fetch"| Auth
  Auth -->|"Better Auth + Drizzle"| HD["AuthHyperdrive (caching off)"]
  HD --> PG[("PlanetScale Postgres")]
  Auth -->|"prod, dev"| CFE["Cloudflare Email"]
  Auth -->|"test stack"| KV["MailRecords KV"]
```

Each stage of the `Pourover` stack deploys these auth resources beside the
database resources from the database guide:

| Resource           | What it is                                                                                                                                            |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Api`              | The public gateway Worker on its `workers.dev` URL. Binds `Auth` and `Onboarding` once                                                                |
| `Auth`             | The auth Worker. `workersDev: false` and no routes, so it has no public URL. An hourly Cron Trigger at minute 17 runs the retention sweep (section 8) |
| `AuthHyperdrive`   | The uncached Hyperdrive connection, as the `AuthRuntimeRestricted` role once its table grants verified                                                |
| `BetterAuthSecret` | A random signing secret that Alchemy keeps in the stage's state                                                                                       |
| `AccountWriteKey`  | A random key that Alchemy keeps in the stage's state. The `ACCOUNT_WRITE_KEY` secret on `Auth` and `Onboarding`, never on `Api`                       |
| `Mail`             | The auth Worker's `send_email` binding, allowed to send only from `MAIL_FROM`                                                                         |
| `MailSending`      | A Cloudflare Email sending subdomain for `MAIL_FROM`'s domain, only on `prod` and only when `MAIL_ZONE_ID` is set                                     |
| `WwwApp`           | The `www-app` Website, a Worker with assets and a public URL. Binds `Api` as `GATEWAY` and hands it `/api/*` unchanged                                |

The stack outputs `appUrl`, `apiUrl`, `authWorkerName`, `onboardingWorkerName`,
`databaseId`, `branchName`, `authHyperdriveId` and `mailSendingEnabled`. The
onboarding guide covers the Onboarding Worker.

Each part lives beside its owner:

| Path                                        | Owns                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/auth/src/AuthOptions.ts`          | `makeAuthOptions`, with Better Auth options, the `status` field and the admin `status` hook                                                                                                                                                                                                                                                                         |
| `packages/auth/src/Identity.ts`             | `Actor` and `AccountStatus`, the one list of status values                                                                                                                                                                                                                                                                                                          |
| `packages/auth/src/AuthLogger.ts`           | `makeRedactingAuthLogger`, the credential-safe Better Auth logger                                                                                                                                                                                                                                                                                                   |
| `packages/auth/src/AuthEmails.ts`           | The verification and magic-link email templates                                                                                                                                                                                                                                                                                                                     |
| `packages/auth/src/AuthRpcs.ts`             | `AuthRpcs` (`GetActor`), the Onboarding Worker's `AccountWriteRpcs` (`MarkOnboarded`, `GetContact`, `DeleteAuthUser`, `DescribeAuthUser`), their merge with `BackofficeRpcs` as `AuthWorkerRpcs`, and their errors                                                                                                                                                  |
| `packages/auth/src/BackofficeRpcs.ts`       | `BackofficeRpcs` (`GetBackofficeIdentity`, `CreateEmployeeAccount`), `EmployeeAccount`, `NormalizedEmail` and their errors                                                                                                                                                                                                                                          |
| `packages/api/src/Me.ts`                    | `GET /api/me`, the `Authentication` middleware, `CurrentActor`                                                                                                                                                                                                                                                                                                      |
| `packages/mail/src/`                        | The `Mailer` service, `MailRejected`, `MailUnavailable` and `mailFrom`                                                                                                                                                                                                                                                                                              |
| `apps/backend/src/auth/binding.ts`          | The `AuthWorker` class, safe for the gateway to import                                                                                                                                                                                                                                                                                                              |
| `apps/backend/src/auth/worker.ts`           | `SendingAuthWorker`, the `prod` and `dev` entry                                                                                                                                                                                                                                                                                                                     |
| `apps/backend/src/auth/recording/worker.ts` | `RecordingAuthWorker`, the deployed test stack's entry                                                                                                                                                                                                                                                                                                              |
| `apps/backend/src/auth/Session.ts`          | `loadActor`, the account write key check, `MarkOnboarded`, `GetContact`, `DeleteAuthUser`, `DescribeAuthUser` and the `AuthWorkerRpcs` server, `serveAuthRpcs`                                                                                                                                                                                                      |
| `apps/backend/src/auth/authBaseUrl.ts`      | `authBaseUrl`, Better Auth's `baseURL` over the app, gateway and optional backoffice hosts                                                                                                                                                                                                                                                                          |
| `packages/auth/src/BackofficeApi.ts`        | `BackofficeApi`, the backoffice website's browser-safe `HttpApi` on BackofficeGateway                                                                                                                                                                                                                                                                               |
| `apps/backend/src/backoffice/`              | BackofficeGateway: `binding.ts`, `worker.ts`, `Backoffice.ts` (the endpoint service), `BackofficeAuth.ts` (its auth RPC client), `BackofficeCallDeadline.ts` (that client's deadline), `BackofficeRoutes.ts` and `BackofficeCredentials.ts`, the credentials type both Workers share                                                                                |
| `apps/backend/src/backoffice/auth/`         | The code the auth Worker runs for the backoffice: `admittedBackofficeHandlers`, the `BackofficeHandlers` set that `serveAuthRpcs` serves, `admitBackofficeOwner` in `BackofficeAdmission.ts`, the owner admission every backoffice RPC repeats, and `createEmployeeAccount` in `EmployeeAccounts.ts` with its failure classification. The gateway may not import it |
| `apps/backend/src/auth/AccountWriteKey.ts`  | `ACCOUNT_WRITE_KEY`, its read at init and the constant-time key comparison                                                                                                                                                                                                                                                                                          |
| `apps/backend/src/rpc/`                     | The native RPC transport: `makeCloudflareNativeRpcHandler` and `makeCloudflareNativeRpcClient`                                                                                                                                                                                                                                                                      |
| `apps/backend/src/auth/ActorLookup.ts`      | `ActorLookup`, the one `GetActor` client, shared by the gateway and the Onboarding Worker                                                                                                                                                                                                                                                                           |
| `apps/backend/src/api/Forward.ts`           | `makeForward`, the raw forward over a service binding, and `AuthForward`                                                                                                                                                                                                                                                                                            |
| `apps/backend/src/api/AuthRoutes.ts`        | `AuthRoutes`, the `/api/auth/*` forward                                                                                                                                                                                                                                                                                                                             |
| `apps/backend/src/api/Authentication.ts`    | `AuthenticationLive`, which answers 401 or 503 from `ActorLookup`'s result                                                                                                                                                                                                                                                                                          |
| `apps/infra/src/composeAuth.ts`             | `composeAuth`, which wires the database, `AuthHyperdrive` and the auth, Onboarding and gateway Workers once                                                                                                                                                                                                                                                         |
| `apps/www-app/binding.ts`                   | `WwwApp(gateway, compatibility)`, the Website, which binds the gateway as `GATEWAY` and takes the shared compatibility date                                                                                                                                                                                                                                         |
| `apps/www-app/src/worker.ts`                | The Website's Worker, which hands `/api/*` to `GATEWAY` and serves the rest from its assets                                                                                                                                                                                                                                                                         |
| `apps/www-app/src/service/AuthSession.ts`   | `AuthSession`, the app's sign-up, sign-in, magic-link and sign-out calls and its `GET /api/me`                                                                                                                                                                                                                                                                      |
| `apps/infra/src/MailSendingSubdomain.ts`    | `MailSendingSubdomain`                                                                                                                                                                                                                                                                                                                                              |
| `apps/infra/test/auth.test.ts`              | The deployed end-to-end test                                                                                                                                                                                                                                                                                                                                        |
| `apps/infra/test/Scenario.ts`               | Browser, recorder and teardown helpers shared with the onboarding test                                                                                                                                                                                                                                                                                              |

`composeAuth` is the only place the auth graph is wired. `alchemy.run.ts` passes
it `SendingAuthWorker`, and both deployed tests pass it `RecordingAuthWorker`,
so the tested wiring is the deployed wiring. `apps/infra/.oxlintrc.json` makes
importing the recording entry a lint error anywhere in `apps/infra` outside
`test/`.

## 2 Follow a request

**Sign-up.** `POST /api/auth/sign-up/email` reaches the gateway's `AuthRoutes`.
The route hands the incoming `Request` to the `Auth` binding's `fetch` and
returns the auth Worker's `Response` unchanged. Better Auth hashes the password,
inserts the user through `AuthHyperdrive` and mails a verification link. The
response is 200 with no session cookie.

**Verify.** The link opens `{apiUrl}/api/auth/verify-email?token=…`, which takes
the same forward. A link carries the host the sign-up came through, so a sign-up
through the app gets an app link (section 3, "Deploy inputs"). Better Auth
answers 302 with the session cookie, so the click signs the user in. The gateway
passes the redirect and every `Set-Cookie` through as they are. It does not use
Alchemy's fetch client for this. At beta.88, as at beta.84 to beta.87, that
client forwards the incoming request, but it rebuilds the response and
re-serialises every `Set-Cookie`, and its `HttpClientRequest` path rebuilds the
request too (inferred from source; `AGENTS.md` cites the lines).

**Protected call.** `GET /api/me` with the cookie runs the `Authentication`
middleware. It asks `ActorLookup`, which sends `GetActor({ cookie })` over the
`Auth` binding's native `call`. The auth Worker reads the session from Postgres
and returns an `Actor` or `null`. The middleware then answers:

| Auth Worker result                      | `GET /api/me`                                                                           |
| --------------------------------------- | --------------------------------------------------------------------------------------- |
| An `Actor`                              | 200 `{ "userId": "…", "role": "client", "status": "created", "sessionStartedAt": "…" }` |
| `null`, no cookie, or a revoked session | 401 `{ "_tag": "Unauthorized" }`                                                        |
| `SessionLookupFailed`                   | 503 `{ "_tag": "AuthenticationUnavailable" }`                                           |
| The binding is missing or rejects       | 503 `{ "_tag": "AuthenticationUnavailable" }`                                           |
| No answer within 4 seconds              | 503 `{ "_tag": "AuthenticationUnavailable" }`                                           |

`sessionStartedAt` is the session row's `createdAt` as an ISO string. Better
Auth sets it when a sign-in creates the session
(`better-auth/dist/db/internal-adapter.mjs:273-289` at 1.7.10). A refresh and
`/update-session` never rewrite it (`api/routes/session.mjs:199-202`,
`api/routes/update-session.mjs:35-40`), and the lookup reads the stored row with
the cookie cache off. Only an `overrideAll` caller could replace it
(`internal-adapter.mjs:289`), and the one in production, impersonation, passes
no `createdAt` (`plugins/admin/routes.mjs:596-599`). An impersonated session,
one whose `impersonatedBy` is set, has no `sessionStartedAt`. The onboarding
model's `DeleteAccount` reads it as the session's sign-in time and refuses a
deletion more than 10 minutes after it. The browser already sees the same value
in `/api/auth/get-session`.

A session whose `status` is missing or not `created` or `onboarded` is a
`SessionLookupFailed`, not a default, and so is a `createdAt` that is not a
valid date. An outage is never reported as signed out. The gateway binds the
auth Worker once per isolate, builds one RPC client per request and resolves the
binding's stub on every call; the auth Worker builds one RPC server per `call`.
workerd ties fibers and timers to the request that created them, so neither side
shares RPC machinery across requests. The protocol is described in `AGENTS.md`
under "Private Worker and Durable Object calls".

The Onboarding Worker's `Session` middleware asks the same `ActorLookup`, over
its own `Auth` binding. It answers with tags instead of statuses: `null` is
`Unauthorized`, and a failed lookup is `AuthenticationUnavailable`. The
onboarding guide, section 3, lists its answers.

**Revocation.** `POST /api/auth/revoke-sessions`, `revoke-other-sessions` and
`sign-out` delete session rows. The next `GET /api/me` for those cookies is 401.
Nothing caches sessions on the way: Hyperdrive caching is off, and the actor
lookup calls `getSession` with `disableCookieCache` and `disableRefresh`. Cookie
refresh happens only on `/api/auth/*`. Changing or resetting a password also
deletes every session row of the user (section 13).

**Magic link.** `POST /api/auth/sign-in/magic-link` mails a link to
`/api/auth/magic-link/verify`. Opening it creates the user if needed and answers
302 with the session cookie.

**Account status.** `MarkOnboarded({ userId, accountWriteKey })` on the auth
Worker's native `call` is a conditional transition. One Better Auth adapter
`update` sets `user.status` to `onboarded` where the id matches and the status
is `created` or `onboarded`. On Postgres that is one
`update … where id = $1 and status in ($2, $3) returning …` statement (measured
once on a local Postgres 17). The Onboarding Worker's `AccountWrite` policy
calls it after a Submit commits, and again on every redelivery. A second call
succeeds and keeps the value. When no row matches, the auth Worker reads the
user once to name the refusal, and writes nothing.

The gateway's `Auth` binding reaches the same `call`, so the key enforces who
may write. `composeAuth` binds the `ACCOUNT_WRITE_KEY` secret to the auth and
Onboarding Workers only. The gateway's `AuthRpcs` group has no `MarkOnboarded`,
and the gateway holds no key to send. The Onboarding Worker verifies the session
cookie itself, so the gateway cannot drive another user's workflow, or reach
`MarkOnboarded` through Submit, without that user's cookie. The gateway still
carries each user's cookie in transit, so gateway code can act as any user who
sends it a request.

Both Workers read the key through `Config` at init, decoded by the contract's
`AccountWriteKey` schema. A missing key leaves a Worker with no usable key. A
bound value the schema rejects does the same and logs
`Account write key invalid`, rather than failing init. That includes an empty
key. Alchemy's Worker config provider passes an empty env value through as `""`
(`runtimeConfigProvider` in `alchemy/src/Runtime.ts:57-75`, which beta.88
renamed from `reifyBoundConfigProvider`), so the schema read is what keeps it
from reaching the call, where it would fail to encode. The auth Worker compares
the presented key in constant time: it hashes both with SHA-256 and folds the
digests byte by byte.

| Request                                | Answer                                                   | Write |
| -------------------------------------- | -------------------------------------------------------- | ----- |
| The right key                          | Success, or `AccountUpdateFailed` when the write fails   | Yes   |
| The right key, no such user            | `AccountNotOnboardable { reason: "missing-user" }`       | No    |
| The right key, another status          | `AccountNotOnboardable { reason: "disallowed-status" }`  | No    |
| A wrong key                            | `AccountWriteRefused`, logged with `reason=mismatch`     | No    |
| No key in the payload                  | A decode failure                                         | No    |
| Any key, auth Worker has no usable key | `AccountWriteRefused`, logged with `reason=unconfigured` | No    |

A failed write or read is `AccountUpdateFailed`, logged as
`Account update failed` with `stage=context`, `write`, `read` or `result` and
the cause redacted. A key refusal is logged as `Account write refused`, and a
status refusal as `Account not onboardable`, each with `operation=MarkOnboarded`
and the reason only. The Postgres `CHECK` on `user.status` allows only `created`
and `onboarded`, so `disallowed-status` cannot occur there today. The Onboarding
Worker maps `AccountWriteRefused` to `AccountWriteConfigurationFailed`, which
the policy redelivers. It maps `AccountNotOnboardable` to `AccountNotWritable`,
which the workflow records as `ResolutionRequired`, only when its
`ACCOUNT_RESOLUTION` binding is `record`. Without it, the default on every stage
today, it maps it to `AccountUpdateFailed`, so an account that can never be
onboarded, such as a deleted user, retries hourly with no end (the onboarding
guide, section 6).

The gateway answers 404 outside `/api/auth/*`, `/api/health`, `/api/me` and
`/api/onboarding/client`. That last path takes `POST`, and a `GET` that answers
an empty 426 without `Upgrade: websocket`. A failed forward answers 503 with an
empty body and logs `Forward failed` with the binding and the error tag.

**Account deletion.** `DeleteAuthUser({ userId, accountWriteKey })` on the same
`call` deletes a client's auth rows. Its one caller is the Onboarding Worker's
`AccountStatus.deleteAuthUser`, after a deletion's erase. It checks the key
exactly as `MarkOnboarded` does, then reads the user. No user answers
`AccountDeleted`; a role other than `client` answers `AccountNotDeletable`.

It then deletes the address's pending magic links. A link's `verification` row
is keyed `magic-link:<token>`, with the address in its JSON value and no user
key, and Better Auth's verify creates a new account for an address with no user,
because `makeAuthOptions` sets no `disableSignUp`
(`better-auth/dist/plugins/magic-link/index.mjs:91-99`, `:173-195` at 1.7.10).
The adapter's `findMany` lists the `magic-link:` rows whose value contains the
address in any case. The Drizzle adapter's `relations-v2` entry, which
`authDatabase` uses, escapes `\`, `%` and `_` before its `ILIKE`
(`@better-auth/drizzle-adapter/dist/relations-v2/index.mjs:8-11`, `:57`), so the
list holds only values that contain the address; that can still be another
address around it, such as `xada@example.com`. One `deleteMany` by identifier
then removes only the rows whose stored `email` equals the user's in lowercase,
the comparison verify makes (`db/internal-adapter.mjs:583-589`). The search
reads pages of 1000 rows in identifier order, each from past the rows already
kept, until a page comes back short. So rows that other requests stored with the
address in their `name` cannot push the user's own link out of reach.

Last, one adapter `deleteMany` on `user` where the id matches and `role` is
`client`. The `ON DELETE CASCADE` on `session.userId` and `account.userId`
removes their rows in the same statement, so that delete is all or nothing.
Better Auth's own `internalAdapter.deleteUser` is not used: it deletes sessions,
accounts and the user in three statements, so a failure between them would leave
a user without sessions. When no row matches, the auth Worker reads the user
again to tell a race from a refusal. A failed link step keeps the user, so a
retry can still read its address. A link requested between the link delete and
the user delete, or verified just before them, can still create a new account.

| Request                                | Answer                                                     | Delete |
| -------------------------------------- | ---------------------------------------------------------- | ------ |
| The right key, a client                | `AccountDeleted`, logged as `Account deleted`              | Yes    |
| The right key, no such user            | `AccountDeleted`, so a repeat converges                    | No     |
| The right key, not a client            | `AccountNotDeletable`, logged as `Account not deletable`   | No     |
| The right key, the store fails         | `AccountUpdateFailed`, logged as `Account deletion failed` | No¹    |
| The right key, the link step fails     | `AccountUpdateFailed`, logged with `stage=links`           | No     |
| A wrong key                            | `AccountWriteRefused`, logged with `reason=mismatch`       | No     |
| Any key, auth Worker has no usable key | `AccountWriteRefused`, logged with `reason=unconfigured`   | No     |

¹ A failed statement deletes nothing. A reply lost after the commit also answers
`AccountUpdateFailed`, though the rows are gone, and a repeat then answers
`AccountDeleted`. So the caller reads `AccountUpdateFailed` as "retry", never as
"the user still exists".

Every line carries `operation=DeleteAuthUser` and no id or email. A superadmin
is never deleted this way.

**Account lookup for a deletion.**
`DescribeAuthUser({ target, accountWriteKey })` on the same `call` tells the
owner's deletion preview who a target names (`describeAuthUser` in
`apps/backend/src/auth/Session.ts`). Its one caller is the Onboarding Worker's
`AuthUserDirectory`
(`apps/backend/src/onboarding/maintenance/AuthUserDirectory.ts`), which the
maintenance receiver uses for `pnpm client-maintenance delete`
(`docs/guides/client-maintenance.md` section 10). It is on `AccountWriteRpcs`,
never on the gateway's `AuthRpcs`. The target is `UserId { userId }` or
`Email { email }`, the address a `Schema.Redacted` `EmailAddress`. It checks the
key first, exactly as `MarkOnboarded` does, and reads nothing on a refusal. A
user id goes to `internalAdapter.findUserById`, an address to
`internalAdapter.findUserByEmail`, which compares it in lowercase
(`better-auth/dist/db/internal-adapter.mjs:583-598` at 1.7.10). It answers
`{ userId, kind }`, where `kind` is `client` when the role is `client` and
`not-client` otherwise, the same line `DeleteAuthUser` draws.

| Request                                | Answer                                                      |
| -------------------------------------- | ----------------------------------------------------------- |
| The right key, a client                | `{ userId, kind: "client" }`, no log line                   |
| The right key, any other role          | `{ userId, kind: "not-client" }`, no log line               |
| The right key, no such id or address   | `AuthUserMissing`, no log line                              |
| The right key, the store fails         | `AuthUserLookupFailed`, logged as `Auth user lookup failed` |
| A wrong key                            | `AccountWriteRefused`, logged with `reason=mismatch`        |
| Any key, auth Worker has no usable key | `AccountWriteRefused`, logged with `reason=unconfigured`    |

No line carries the id or the address; a failure's cause is redacted. Proven on
Better Auth's memory adapter (`Session.test.ts`, "DescribeAuthUser") and on
Postgres through the Drizzle adapter (`Session.postgres.test.ts`).

## 3 Meet the requirements before deploying

### Workers Paid

Better Auth hashes passwords with scrypt on every sign-up and every password
sign-in. That took a median of 71 ms on a laptop. Workers Free allows 10 ms of
CPU per request, and a Worker over the limit fails with error 1102. Workers Paid
allows 30 seconds by default. **The account must be on Workers Paid**; on Free,
sign-up fails. Workers Paid is also what lets Cloudflare Email send to arbitrary
recipients (section 4).

### Credentials

Use the Alchemy profile from the database guide: the Cloudflare OAuth login and
the PlanetScale service token. The auth stacks also create a `send_email`
binding, a KV namespace on the test stack, and the test reads that namespace
with the same profile. If a deploy fails for a missing Cloudflare scope, re-pick
the scopes as the database guide shows, including `workers-kv-storage.read` and
`workers-kv-storage.write`:

```sh
pnpm exec alchemy profile edit --profile default --reconfigure Cloudflare
```

### Deploy inputs

| Variable       | Stages        | Meaning                                                                                                                                                                     |
| -------------- | ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MAIL_FROM`    | `prod`, `dev` | **Required.** The sender address. The `Mail` binding allows only this sender. Without it, `plan` and `deploy` fail with a `ConfigError`                                     |
| `MAIL_ZONE_ID` | `prod`        | Optional. A Cloudflare zone ID. When set, the stack creates the `MailSending` sending subdomain for `MAIL_FROM`'s domain, with message previews off. Other stages ignore it |

The auth Worker reads `MAIL_FROM` while its declaration runs, so even `plan`
needs it. Pass both in the environment:

```sh
MAIL_FROM=noreply@mail.example.com MAIL_ZONE_ID=<zone id> pnpm exec alchemy deploy --stage prod
MAIL_FROM=noreply@mail.example.com pnpm exec alchemy deploy --stage dev
```

Deploy `prod` before `dev`, as the database guide explains. The deployed test
stack does not read `MAIL_FROM`, because its auth Worker records mail instead of
sending it.

Only `prod` owns the sending subdomain. `dev` ignores `MAIL_ZONE_ID`. With the
same `MAIL_FROM`, it sends from the subdomain `prod` onboarded, through the same
Cloudflare Email account, and shares that account's limits and monthly
allowance. Sending subdomains carry no ownership marker, so a second stage
declaring the same one would fail its deploy, or take it over with `--adopt`,
and destroying that stage would then delete `prod`'s subdomain.

`PUBLIC_API_URL` and `PUBLIC_APP_URL` are not inputs. `composeAuth` binds them
on the auth Worker from the gateway's and the app's `url`. Better Auth's
`baseURL` is `authBaseUrl` over both (`apps/backend/src/auth/authBaseUrl.ts`).
It builds links, callbacks and trusted origins on the allowed host a request
came through, and falls back to the app origin for direct calls whose headers
carry no host, such as the actor lookup's `getSession`. With valid backoffice
setup, `composeAuth` also binds the Website's generated `PUBLIC_BACKOFFICE_URL`,
which adds that host to `authBaseUrl`; otherwise it leaves the optional host out
(section 12). The gateway binds the auth Worker, the app binds the gateway, and
the auth Worker reads both URLs, so they form a cycle. Alchemy accepts it
because each Worker publishes its URL before it is created (section 7 lists the
sources; the Website is a Worker,
`@alchemy.run/cloudflare/src/Website/Vite.ts:308`).

## 4 Know how mail behaves

On `prod` and `dev`, `SendingAuthWorker` renders the templates in
`packages/auth/src/AuthEmails.ts` and sends them through Cloudflare Email with
the `Mail` binding.

- **Before a sending domain is onboarded,** Cloudflare Email delivers only to
  destination addresses verified on the account. After it is onboarded, mail can
  go to any recipient. Set `MAIL_ZONE_ID` on `prod` to have the stack onboard
  `MAIL_FROM`'s domain as a sending subdomain.
- **The sender domain must be one Cloudflare accepts.** Sending from a domain
  that is neither onboarded nor verified fails with
  `E_SENDER_DOMAIN_NOT_AVAILABLE` or `E_SENDER_NOT_VERIFIED`.
- **Wait a few minutes after the first `prod` deploy.** The deploy creates the
  sending subdomain and its DNS records, but Cloudflare takes a short while to
  verify them. On 2026-10-24, a sign-up about 30 seconds after the subdomain was
  created failed to send with `MailRejected`, and the same send five minutes
  later went through. Sign-up still answers 200 when its email fails (see
  Failures), so check the logs for `mailCode` or resend with
  `POST /api/auth/send-verification-email`.
- **Previews stay off.** `MailSendingSubdomain` sets `previewEnabled: false`.
  Cloudflare would otherwise keep a preview of each message, including its
  sign-in link, in the activity log for about seven days.
- **Failures.** The `Mailer` classifies a send failure as `MailRejected`
  (resending cannot succeed) or `MailUnavailable` (it may succeed later). Better
  Auth logs and swallows that failure on sign-up and sign-in, and fails the
  request for a magic link. A password-reset mail is sent in the background, so
  its failure is logged as `Failed to run background task:` and the request
  still answers as it does for an unknown address (section 13).
- **Price.** Workers Paid includes 3,000 emails a month, then $0.35 per 1,000.
  Sends to verified destination addresses are free.

On the deployed test stack, `RecordingAuthWorker` writes each link to the
`MailRecords` KV namespace as `{ kind, to, url }` under the recipient's address,
instead of sending it. The `RecordedLink` schema in
`apps/backend/src/auth/MailRecorder.ts` defines that record.

## 5 Keep credentials out of logs

Better Auth 1.7.10 logs SQL parameters, emails and password hashes in some error
paths. The auth Worker closes them as follows:

- `makeAuthOptions` routes Better Auth's logger to `makeRedactingAuthLogger`.
  Only `warn` and `error` lines reach it. It keeps a message visible only when
  it is a known Better Auth literal from
  `packages/auth/src/BetterAuthMessages.ts`, or the literal prefix of a known
  message that carries a value. Every argument, every value inside a message,
  and every unknown message renders as `<redacted>`. A safe summary stays: the
  error's tag or name, its SQLSTATE, and a mail provider's `E_…` failure code.
  For example:

  ```text
  level=ERROR message="Failed to create user" message=<redacted> error=DrizzleQueryError sqlState=23505
  level=ERROR message="Failed to run background task:" message=<redacted> error=MailRejected mailCode=E_SENDER_NOT_VERIFIED
  level=ERROR message="Invalid callbackURL" message=<redacted>
  ```

- `onAPIError: { throw: true }` skips Better Auth's own logging of 500s, and
  `advanced.database.joins: true` avoids a fallback path that prints errors with
  `console.error`.
- Both Workers set `redactQueryString: true`, so verification and magic-link
  tokens are removed from request URLs in Workers Logs and traces. The `WwwApp`
  and `WwwBackoffice` Websites keep logs and invocation logs with
  `redactQueryString: true` and collect no traces, because a verification or
  magic link lands on the origin it was requested through, with its `?token=`
  intact.
- Every backend Worker that serves HTTP, the gateway, auth, BackofficeGateway,
  Onboarding and the maintenance ingress, provides `RedactedQueryNames`
  (`apps/backend/src/RedactedQueryNames.ts`). Effect's HTTP server span records
  `url.full` and `url.query`, and redacts only Effect's default names, such as
  `sig`. `RedactedQueryNames` adds `token`, so the span records `token=REDACTED`
  (`RedactedQueryNames.test.ts`). It is a registered telemetry Layer because
  Alchemy builds a request's context only from those
  (`alchemy/src/Telemetry.ts:95-101`).
- Neither mechanism touches a path: Effect records `url.path` as it is
  (`effect/src/http/internal/tracing.ts:27`), unless the route declares
  `redactedParams` (`effect/src/http/HttpMiddleware.ts:361`), and no Pourover
  route does. So no token may sit in a path. Better Auth's own reset link
  carries its token as a path segment
  (`better-auth/dist/api/routes/password.mjs:81` at 1.7.10), so the mail names
  the www-app's page instead, with the token in its query, and Better Auth's
  `GET /api/auth/reset-password/:token` stays closed (section 13). Effect's
  server span records no request header unless a `TracerHeaderFilter` asks for
  one (`effect/src/http/HttpMiddleware.ts:196-201`), and no Worker sets one, so
  neither a `Referer` nor a body reaches a span. `RedactedQueryNames.test.ts`
  serves the reset page's address, the reset `POST` with the token in its body
  and a `Referer` that names the token, and finds the token in no attribute.
- A defect on the auth Worker's `fetch` answers an empty 500 and logs a redacted
  `INTERNAL_SERVER_ERROR` line.
- The account write key is a `Schema.Redacted` field, so the decoded payload
  prints as `<redacted>`. Effect RPC spans carry only `rpc.system.name` and
  `rpc.method` (`effect/src/rpc/internal/tracing.ts:31-40`), never the payload.
  The encoded request does hold the key as a string, carried by structured
  clone. Our transport does not log it, and a protocol defect on the client
  (`apps/backend/src/rpc/CloudflareNativeRpcClient.ts`, `protocolDefect`) keeps
  only the request's id and tag as its cause, never its payload or headers.

After a Better Auth upgrade, a reworded message renders as `<redacted>`. That
loses the diagnostic, not the secret. Refresh `BetterAuthMessages.ts` from the
new version's source, and keep `packages/auth/test/AuthLogger.test.ts` green.

## 6 Rotate the secret or add a custom domain

**Secret.** Better Auth signs session cookies and email-verification tokens with
`BetterAuthSecret`. It is stable for each stage. Replacing it signs every user
out and voids every verification link already sent.

It does not void magic links. A magic link's token is random, and Better Auth
stores it in the `verification` table under the identifier `magic-link:<token>`.
Opening the link looks that row up and deletes it, with no use of the secret. A
magic link already sent stays usable until it is opened or it expires, five
minutes after it was sent. To void one sooner, delete its `verification` row;
deleting every row whose identifier starts with `magic-link:` voids all of them.

**Account write key.** To rotate `AccountWriteKey`, replace the `Random`
resource and redeploy: give `Alchemy.Random("AccountWriteKey")` in `composeAuth`
a new id. Alchemy mints a new key and deletes the old resource. The auth and
Onboarding Workers do not switch to the new key at the same moment. Until both
hold it, `MarkOnboarded` is refused with `AccountWriteRefused`. Submit is not
affected: it has already replied `finishing`. The `AccountWrite` policy dies and
Domain redelivers it on its retry schedule, so the workflow stays `Finishing`
until a redelivery after the switch completes it. If that delivery is stranded
(the gap in the onboarding guide, section 6), the recheck 2 minutes after the
submit redelivers it, and the client's next Submit rescues it sooner.

**Cookies.** On the https gateway, the session cookie is
`__Secure-better-auth.session_token`. It has no `Domain`, so it belongs to the
host the browser signed in through: the gateway's, or the app's for a sign-in
through the app (section 7, scenario 7).

**Custom domain.** Give the gateway a `domain` in
`apps/backend/src/api/worker.ts`. Its `https://<domain>` URL then becomes the
gateway's `url`, and the next deploy rebinds `PUBLIC_API_URL`, and so the
gateway's allowed host, to it with no auth change. A custom domain on the app
moves `PUBLIC_APP_URL` and the fallback the same way. Two side effects follow.
Links already mailed keep the `workers.dev` host, so they work only while the
gateway keeps its `workers.dev` URL. Signed-in users sign in again, because
their cookies belong to the old host.

## 7 Run the deployed test

`apps/infra/test/auth.test.ts` deploys its own `PvAuthTest` stack through
`composeTestStack` (`apps/infra/test/composeTestStack.ts`), which calls
`composeAuth` with the recording entries and binds the onboarding guide's short
`REMINDER_OFFSETS`. The stack holds a PS-DEV branch off `prod`'s database, its
own `AuthRuntimeRestricted` role and `AuthHyperdrive`, the gateway, auth and
Onboarding Workers, the `www-app` Website and the `MailRecords` and
`ReminderRecords` namespaces. The same stack declares an Alchemy `Action`,
`AuthScenarios`, which acts like a browser. Scenarios 1 to 6 send to the
gateway's URL, and 7 to 10 to the app's URL, through the `www-app` Worker's
`/api/*` forward. Vitest then checks what the Action observed and destroys the
stack. The scenarios each use a fresh email:

1. Password sign-up, the recorded link, a 302 that sets the session cookie, then
   `GET /api/me` as `client` with `status: "created"`.
2. Password sign-in before verification: 403 `EMAIL_NOT_VERIFIED`, and a fresh
   link is recorded that signs the user in.
3. Sign-up and `update-user` with `role: "superadmin"`: 400 `FIELD_NOT_ALLOWED`.
   The user stays `client` and `created`.
4. Two sessions: `revoke-other-sessions` makes the other one 401, and `sign-out`
   makes the replayed cookie 401.
5. A magic link for a new email signs that user in as `client` with
   `status: "created"`.
6. `GET /api/me` without a cookie is 401. `/unknown`, `/api/authx` and `/rpc`
   are 404. The auth Worker has no URL.
7. Through the app: a password sign-up with `callbackURL: "/onboarding"` records
   a verification link on the app's origin. Opening it answers 302 to
   `/onboarding` and sets `__Secure-better-auth.session_token` with no `Domain`,
   path `/`, `HttpOnly`, `Secure` and `SameSite=Lax`, so the cookie belongs to
   the app host alone. `GET /onboarding` serves the page titled `Pourover`, and
   `GET /api/me` answers the client. A signed-in sign-out with
   `Origin: https://attacker.example` answers 403 `INVALID_ORIGIN` and leaves
   the session alive. The same sign-out with the app's `Origin` answers
   `{ success: true }`, and `GET /api/me` is then 401. Better Auth checks
   `Origin` only on a POST that carries a cookie
   (`better-auth/src/api/middlewares/origin-check.ts:221-251`), so the refused
   foreign sign-out shows the check ran on the accepted one.
8. Through the app: a wrong password answers 401 `INVALID_EMAIL_OR_PASSWORD`,
   and the right password before verification answers 403 `EMAIL_NOT_VERIFIED`.
   Neither sets a cookie. Better Auth checks the password first
   (`better-auth/src/api/routes/sign-in.ts:544-577`).
9. Through the app: a magic link with `callbackURL: "/onboarding"` opens on the
   app's origin, answers 302 to `<app origin>/onboarding` with the session
   cookie, and `GET /api/me` answers the new client.
10. Through the app: the `www-app` `Onboarding` service sends the commands, and
    the Api client's `ClientProgress` watch, over its WebSocket to
    `/api/onboarding/client`, follows the workflow while it starts, saves a
    profile, accepts the terms and submits (`withProgressWatch` in
    `Scenario.ts`). Commands carry the browser's session cookie and the app's
    `Origin`; the watch's upgrade carries the same. `watchProgress` in
    `Scenario.ts` counts equal frames in a row once, because a `ReminderDue`
    raises the View's version with the same progress
    (`@alchemy.run/domain/src/Watch.ts:191-212`). It waits for each step's state
    and then for `completed`. The watch moves through `not-started`, three
    `in-progress` states, `finishing` and `completed`, in that order; the raw
    frames go in the failure message. `completed` comes from the real
    `MarkOnboarded` on the auth Worker, and `GET /api/me` then shows
    `onboarded`. This is the live read through the app origin.

The browser, recorder and scenario helpers live in
`apps/infra/test/Scenario.ts`, which the onboarding test shares. Every
`GET /api/me` body these tests compare carries `status`.

**What runs where.** The scenarios run in the test process during `beforeAll`,
as one step of the deploy. The Action reads the recorder through Cloudflare's KV
API with Alchemy's `ReadNamespaceLocal`, which uses the deploying profile's
credentials. It mints no token and binds nothing to a Worker. It waits up to 90
seconds for each recorded link. The ten tests then assert on the Action's
output; they send no requests themselves.

**When the Action starts.** An Alchemy `Action` waits until every resource its
input references has finished deploying, whichever attribute the input reads.
The gateway and the auth Worker bind each other, so each deploys against the
other's placeholder script, and one being deployed says nothing about the other.
`AuthScenarios` takes `api.url`, `app.url`, `auth.url` and `deployedWorkers`,
the `workerName` of the gateway, auth and Onboarding Workers, so it starts only
after all three Workers and the app are deployed. An Action's input must
reference every Worker its scenarios exercise. These are the sources in the
installed Alchemy packages:

- `node_modules/alchemy/src/Apply.ts:1636-1643`. The Action waits for the
  upstream resources of its input.
- `node_modules/alchemy/src/Output.ts:912-931`. A property read resolves to its
  resource, not to the attribute.
- `node_modules/alchemy/src/Apply.ts:484-488` and `:494-517`. Outside a
  dependency cycle, a downstream waits for the upstream's final deploy. Inside
  one, it waits only for the placeholder.
- `@alchemy.run/cloudflare/src/Workers/WorkerProvider.ts:5365-5401`. A Worker's
  placeholder step uploads a stub script and already returns its name and URL.

**Timing.** The scenarios run concurrently. A link that never arrives holds the
deploy for its full wait before the tests start.

**When a scenario fails.** A failed step is recorded as that scenario's outcome,
not as an Action failure, so the deploy completes and the other scenarios still
run. In the deploy output, `AuthScenarios` completes normally. The vitest case
for that scenario fails with the step it stopped at, the HTTP status if there
was one, and what to check next. A wrong status, redirect or body fails the
assertion that expected it. A problem outside the scenarios fails the Action,
and so the deploy: a gateway with no URL, a recorder reader that cannot start,
or any defect in the Action's body. Alchemy prints the reason.

**What state keeps.** Alchemy stores the Action's input and output in the stack
state. The input holds the gateway URL, the auth Worker URL and the run id. The
output holds statuses, cookie names, error codes, emails, user ids, and links
reduced to their origin, path and `callbackURL`. It holds no session cookie,
verification or magic-link token, or URL with its query values.

**Each run uses a fresh run id.** The stack generates it on every deploy and
puts it in every scenario's email. A new run id is a new Action input, so the
scenarios run on every `test:deployed`, including against a stack kept with
`NO_DESTROY=1`. Each such rerun creates new users and leaves the earlier ones in
the kept branch until the stack is destroyed.

Before the first run:

- The account is on Workers Paid (section 3).
- `prod` is deployed, so `prod`'s `Database` exists in Alchemy's state. The test
  stage is `dev`, and `dev` branches from that database.

Then run one file:

```sh
NO_DESTROY= pnpm run test:deployed test/auth.test.ts
```

The expected result is `10 passed`. Each scenario has 240 seconds. The app's
onboarding watch allows 30 seconds per step and 60 for the account write.

- `NO_DESTROY=` sets the flag empty in the shell. The test tears down with
  `afterAll(destroyUnlessKept(destroy(Stack)))` from `test/Scenario.ts`, which
  reads `NO_DESTROY` through Alchemy's configuration when the hook runs. That
  reads the shell first, then `apps/infra/.env`. Any non-empty value in either
  place keeps the stack. An empty shell value counts as unset, so it does not
  override the file. The stack is destroyed only when `NO_DESTROY` is absent or
  empty in both.
- Run the deployed files one at a time. `pnpm run test:deployed` with no file
  runs this test, the onboarding guide's `onboarding.test.ts` and the database
  guide's grant suites at once. Runs that overlapped another file saw
  intermittent auth Worker database errors, and runs of one file alone passed
  (measured on 2026-10-29). The cause is not yet diagnosed; the database guide,
  section 3, has the evidence.
- Never run the same file twice at once. Both runs share one stack state and
  race on the same branch.
- Set `NO_DESTROY=1` to keep the stack for inspection. Its branch is billed
  until a run with the flag absent or empty in both places destroys it. The
  database guide's teardown covers a kept stack.
- `pnpm test` and `pnpm check` skip deployed tests.

## 8 Expect these behaviours

- **A magic link removes an unverified password account's credentials.** When a
  magic link signs in a user whose email is not verified yet, Better Auth
  deletes that user's accounts, including the password credential, and their
  sessions, then marks the email verified. The owner of the mailbox inherits
  nothing set up before they proved it. To keep a password, verify the email
  first.
- **A password sign-in before verification mails a new link.** It answers 403
  `EMAIL_NOT_VERIFIED` and sends a fresh verification link, so a user who lost
  the first email can try to sign in.
- **Verifying signs the user in.** The verification redirect sets the session
  cookie.
- **Clients cannot choose a role.** Any `role` in sign-up or `update-user` is
  refused with 400 `FIELD_NOT_ALLOWED`. Public registration always gets
  `client`.
- **Nobody sets `status` through Better Auth.** A `status` in the sign-up body
  is ignored, and `update-user` with `status` is 400 `FIELD_NOT_ALLOWED`,
  because the field is `input: false`. No admin route is reachable over HTTP:
  the auth Worker answers an empty 404 to anything outside
  `apps/backend/src/auth/PublicAuthRoutes.ts`. A server call to the admin
  `update-user` or `create-user` API with `data.status` is 400
  `FIELD_NOT_ALLOWED` too. The `hooks.before` in
  `packages/auth/src/AuthOptions.ts` rejects it, so a `superadmin` cannot mark
  an account onboarded. Only `MarkOnboarded`, with the account write key, writes
  it.
- **Auth queries have no server-side timeout yet.** The `AuthRuntimeRestricted`
  role sets no `statement_timeout`. The Onboarding adapter's 4-second deadline
  stops only its own wait; the auth Worker's query is not cancelled, so it may
  keep running in Postgres after that deadline. A role default
  (`ALTER ROLE … SET statement_timeout`) is the candidate: it applies at login,
  and surviving Hyperdrive's pooling, which resets session `SET`s between uses,
  is inferred and needs verifying on a deployed stack. It is blocked:
  `Planetscale.PostgresRole` has no settings prop
  (`repos/alchemy/packages/planetscale/src/Postgres/PostgresRole.ts:57-99`), a
  static migration cannot name the role PlanetScale assigns per stage, and
  Hyperdrive does not document connection startup parameters. The candidate fix
  is a role-settings option upstream, or a small Alchemy resource keyed to the
  role's `id` that runs `ALTER ROLE … SET statement_timeout`, below the
  Onboarding adapter's 4-second deadline.

### Retention sweep

Better Auth deletes an expired session only when its cookie comes back, and an
expired verification row only on a later magic-link verify. An email sign-up
writes a user and a password hash before the link is clicked. So the auth Worker
sweeps at minute 17 of every hour (`Cloudflare.Workers.cron("17 * * * *")` in
`apps/backend/src/auth/worker.ts`, through `runAuthRetention` in
`AuthRetention.ts`). It deletes only under a period the owner has set in
`RetentionPeriods.layer` (`apps/backend/src/auth/RetentionPeriods.ts`). The
owner set both on 2026-11-10, as decisions D4 and D2, and every stage sweeps
under them once it deploys, the test stacks' recording entry included:
`expiredRowGrace` is `Duration.zero` and `unverifiedSignUp` is 7 days. An
employee invite's expiry is not decided, and the sweep does not select invites
(below). Changing a period is the owner's decision, in its own reviewed change.

- `expiredRowGrace`: `session` and `verification` rows whose `expiresAt` is
  older than `now` minus the grace, through Better Auth's `adapter.deleteMany`.
  That includes an unused password-reset row, `reset-password:<token>`, which
  only a reset, a password change or this sweep deletes (section 13). With no
  grace a row goes at the first run after it expires, and a row that expires
  exactly at `now` stays, as Better Auth still honours it
  (`expiresAt < new Date()` in `better-auth` 1.7.10,
  `better-auth/dist/api/routes/session.mjs:155`). `now` is the fire's
  `controller.scheduledTime` on the Worker's clock
  (`apps/backend/src/auth/worker.ts:80`), sent as a bound parameter, so the
  Postgres clock is never read and the sweep trails Better Auth's own check by
  the dispatch delay. So a session's IP address and user agent stay for the
  session's life and at most an hour past it while runs succeed; a failed run
  waits for the next hourly fire.
- `unverifiedSignUp`: users with `emailVerified = false`, a `createdAt` older
  than the period and a `credential` account. The sweep reads them a page of 100
  at a time, then deletes each page with one `adapter.deleteMany` on
  `id in <page>`, `emailVerified = false` and the same `createdAt` cutoff.
  Postgres deletes their `session` and `account` rows in that statement, through
  the `ON DELETE CASCADE` foreign keys
  (`packages/db/migrations/20261022071851_migration/migration.sql:62-64`). So a
  user who verifies after the page is read is kept with the new session, and a
  failed delete leaves the user whole for the next run. It skips
  `internalAdapter.deleteUser`, whose database hooks and secondary-storage
  cleanup Pourover does not configure (`makeAuthOptions`).
- An employee account from `CreateEmployeeAccount` has no credential account, so
  the sweep never selects it. An invite to an address an old unverified sign-up
  holds answers `EmployeeAlreadyExists` with that sign-up's id, and the sweep
  later deletes the holder. Invite the employee again after it does.
- `unverifiedSignUp` must be longer than a verification link lives, one hour
  (`emailVerificationLinkLifetime`, which `makeAuthOptions` passes as
  `emailVerification.expiresIn`). `RetentionPeriods.layerOf` refuses a shorter
  or equal period with a `ConfigError`. It also refuses a negative or infinite
  `expiredRowGrace` and an infinite `unverifiedSignUp`: a negative grace would
  put the cutoff in the future and delete live sessions and links, and an
  infinite period gives no valid cutoff. Alchemy runs the Worker's init while it
  deploys, because `Cloudflare.Workers.cron` binds the schedule then
  (`repos/alchemy/packages/cloudflare/src/Workers/CronEventSource.ts:226-236`),
  so a refused period fails the deploy, before a Worker that could delete
  anything ships. Measured on local workerd: a one-hour `unverifiedSignUp` in
  the backoffice fixture failed the stack's deploy in about 2 seconds, and every
  test was skipped. A link sent later on sign-in (`sendOnSignIn`) is not covered
  by that bound.

The Worker reads `RetentionPeriods` once at init and passes the value to each
run. A cron handler sees only the services Alchemy provides per event, so a
service yielded inside it is missing and the fire does nothing. Measured on
local workerd: a review probe built like the auth Worker died with
`Service not found`, and the real auth Worker, changed to yield the periods in
its handler, deleted no session. Each run logs `Auth retention swept` with three
counts, `sessions`, `verification` and `unverified`, and no email or id. A
failed run logs `Auth retention failed` at ERROR with a redacted cause and its
`stage`, one of the sweep's steps or `defect` for any other failure, and ends
there. An interruption, such as an isolate cancelled mid-sweep, is not a
failure: it is re-raised and not logged. Alchemy's cron ignores a failed handler
(`repos/alchemy/packages/cloudflare/src/Workers/CronEventSource.ts:246`), so the
next hourly run is the retry. A second run finds nothing more to delete.
`AuthRetention.postgres.test.ts` covers each delete and each kept row on real
Postgres, the no-grace boundary (a row expired one second ago goes, one expiring
now or a second later stays), a magic-link claim, a verify between the read and
the delete, and a failed delete. `AuthRetention.test.ts` covers a failure on an
unreachable database and a defect, and `RetentionPeriods.test.ts` the period
bounds and the shipped periods. `backoffice.test.ts` fires the real auth
Worker's scheduled handler on local workerd through Miniflare's
`/cdn-cgi/handler/scheduled` route, with a one-day grace, and checks which
sessions remain. It sets the expiries 25 and 23 hours before the clock's current
time and fires at that time, so a real minute-17 fire the local runtime may
start during the test sorts every session the same way. No deployed run has
measured how long a large first sweep takes.

## 9 Read the gateway's composition

`AGENTS.md` shows the health contract, its service and its handler. The excerpts
below show the rest of that path. `GatewayRoutes.ts` serves every HTTP group and
the `/api/auth/*` and `/api/onboarding/client` forwards. `worker.ts` provides
the forwards and the per-request authentication. The `www-app` Website puts the
gateway behind the app origin, and the auth Worker builds its `baseURL` from
both URLs. `alchemy.run.ts` composes the stack through `composeAuth`. Imports
are abbreviated. Read this before changing how the gateway or the stack is
wired.

```ts
// apps/backend/src/api/GatewayRoutes.ts (imports Api, ../Health.ts,
// ./AuthRoutes.ts, ./HealthApi.ts, ./HttpApiPlatform.ts, ./Me.ts and ./OnboardingRoutes.ts)
const ApiLive = HttpApiBuilder.layer(Api).pipe(
  Layer.provide(Layer.mergeAll(HealthApiLive, MeApiLive)),
  Layer.provide(Layer.mergeAll(Health.layer, Me.layer)),
  Layer.provide(HttpApiPlatform),
);
export const GatewayRoutes = Layer.mergeAll(
  AuthRoutes,
  OnboardingRoutes,
  ApiLive,
);

// apps/backend/src/api/HttpApiPlatform.ts
export const HttpApiPlatform = Layer.mergeAll(
  Etag.layer,
  HttpPlatform.layer.pipe(Layer.provide(FileSystem.layerNoop({}))),
  FileSystem.layerNoop({}),
  Path.layer,
);

// apps/backend/src/api/worker.ts (imports ../auth/ActorLookup.ts,
// ../compatibility.ts, ../RedactedQueryNames.ts, ./Authentication.ts,
// ./Forward.ts and ./GatewayRoutes.ts)
export default class ApiWorker extends Cloudflare.Worker<ApiWorker>()(
  "Api",
  {
    main: import.meta.url,
    compatibility,
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      traces: { enabled: true },
      redactQueryString: true,
    },
  },
  Effect.gen(function* () {
    const fetch = yield* GatewayRoutes.pipe(
      Layer.provide(
        Layer.mergeAll(
          AuthForward.layer,
          OnboardingForward.layer,
          AuthenticationLive.pipe(Layer.provide(ActorLookup.layer)),
        ),
      ),
      HttpRouter.toHttpEffect,
    );

    return { fetch };
  }).pipe(Effect.provide([Cloudflare.Telemetry(), RedactedQueryNames])),
) {}

// apps/www-app/binding.ts (the Website; composeAuth passes it the gateway and
// the shared compatibility date)
export const wwwAppSite = {
  rootDir: import.meta.dirname,
  main: "src/worker.ts",
  assets: {
    notFoundHandling: "single-page-application",
    runWorkerFirst: ["/api", "/api/*"],
  },
} satisfies {/* … */};

export const WwwApp = (
  gateway: Cloudflare.Worker,
  compatibility: { readonly date: string },
) =>
  Cloudflare.Website.Vite("WwwApp", {
    ...wwwAppSite,
    compatibility,
    observability: {
      enabled: true,
      logs: { enabled: true, invocationLogs: true },
      redactQueryString: true,
    },
    env: { GATEWAY: gateway },
  });

// apps/www-app/src/worker.ts (the Website's Worker)
export default {
  fetch: (request: Request, env: Env) =>
    isApi(new URL(request.url).pathname)
      ? env.GATEWAY.fetch(request)
      : env.ASSETS.fetch(request),
};

// apps/backend/src/auth/worker.ts (the auth Worker's baseURL)
const baseUrl = Effect.gen(function* () {
  // …returns undefined while ALCHEMY_PHASE is "plan", before the URLs exist.
  const app = yield* Config.URL("PUBLIC_APP_URL");
  const api = yield* Config.URL("PUBLIC_API_URL");

  const backoffice = yield* readBackofficeUrl;

  return authBaseUrl({ app, api, backoffice });
});

// apps/backend/src/auth/authBaseUrl.ts
export const authBaseUrl = ({ app, api, backoffice }: AuthOrigins) =>
  ({
    allowedHosts: [
      app.host,
      api.host,
      ...Option.toArray(Option.map(backoffice, ({ host }) => host)),
    ],
    fallback: app.origin,
    protocol: app.protocol === "http:" ? "http" : "https",
  }) satisfies BetterAuthOptions["baseURL"];

// apps/infra/src/providers.ts (shared by the stack and the deployed tests)
// @effect-diagnostics-next-line layerMergeAllWithDependencies:off -- Alchemy supplies HttpClient to every provider; PlanetScale's exported client is not an inter-provider dependency.
export const platformProviders = Layer.mergeAll(
  Cloudflare.providers(),
  Drizzle.providers(),
  Planetscale.providers(),
);

// AuthHyperdrive declares AuthRuntimeGrants; its administrator uses the
// PlanetScale credentials and HTTP client that Planetscale.providers() exposes.
export const providers = AuthRuntimeGrantsProvider.pipe(
  Layer.provide(GrantAdminConnection.planetscale),
  Layer.provideMerge(platformProviders),
);

// apps/infra/alchemy.run.ts (composeAuth from ./src/composeAuth.ts declares the
// database, AuthHyperdrive, the auth Worker, the Onboarding Worker with the
// Durable Objects its Domain model declares, the ApiWorker gateway and WwwApp,
// and binds PUBLIC_APP_URL and PUBLIC_API_URL; the stage's row of stageSettings
// in ./src/StageSettings.ts switches ACCOUNT_RESOLUTION and the maintenance
// ingress; the database, Hyperdrive and mail outputs are elided here)
export const composePourover = Effect.fn("composePourover")(function* (
  settings: StageSettings,
) {
  const { auth, onboarding, api, app, backoffice, maintenance } =
    yield* composeAuth(
      SendingAuthWorker,
      SendingOnboardingWorker,
      undefined,
      settings,
    );
  return {
    appUrl: app.url,
    apiUrl: api.url,
    // Alchemy resolves an Output only inside plain objects and arrays, so an
    // optional URL is a string or null, never an Option.
    backofficeUrl: Option.getOrNull(
      Option.map(backoffice, ({ website }) => website.url),
    ),
    maintenanceUrl: Option.getOrNull(
      Option.map(maintenance, (ingress) => ingress.url),
    ),
    authWorkerName: auth.workerName,
    onboardingWorkerName: onboarding.workerName,
  };
});

export default Alchemy.Stack(
  "Pourover",
  { providers, state: Cloudflare.state() },
  Effect.gen(function* () {
    const stage = yield* deployStage;
    return yield* composePourover(stageSettings[stage]);
  }),
);
```

`HttpApiBuilder` needs file services even though no endpoint takes a file, so
`HttpApiPlatform` supplies the shared no-op file services. The gateway provides
`AuthForward.layer`, `OnboardingForward.layer` and `ActorLookup.layer` inside
its init Effect, because `bindWorker` yields Alchemy's host Worker there
(`@alchemy.run/cloudflare/src/Workers/WorkerBinding.ts:287-290`).
`OnboardingForward.layer` is the only place the gateway declares its
`Onboarding` binding. Its `Auth` binding is declared by both `AuthForward.layer`
and `ActorLookup.layer` (`apps/backend/src/auth/ActorLookup.ts:73`). Each
forward derives the binding and the environment key it forwards to from one
Worker class (`makeForward` in `Forward.ts`), and each route yields its forward,
so a gateway that omits a forward layer fails its typecheck.

## 10 Create an employee account

`CreateEmployeeAccount` is a native RPC on the auth Worker, in `BackofficeRpcs`
(`packages/auth/src/BackofficeRpcs.ts`). It creates the identity an employee
signs in with. It does not grant backoffice access, which stays owner-only, and
it starts no onboarding.

**Contract.** The payload is the owner's Access assertion and session cookie,
both `Schema.Redacted`, plus `name` and `email`. The name is trimmed, nonempty
and at most 64 code points. The employee email is trimmed, lowercased and
checked as an address, then limited to 254 characters. `EmployeeEmail` extends
`NormalizedEmail` for this input; shared owner-email validation is unchanged.
The RPC decodes with `onExcessProperty: "error"`, so a hand-built message
carrying `role`, `status`, `password`, `data`, `emailVerified` or any other
extra key fails decode before admission runs. Success is `EmployeeAccount`
`{ userId, name, email, role: "client", emailVerified: false, status: "created" }`,
with `email` decoded by `NormalizedEmail` too. The auth Worker answers a defect
rather than a success whose email is not an address.

**Order.** `createEmployeeAccount`
(`apps/backend/src/backoffice/auth/EmployeeAccounts.ts`) runs
`admitBackofficeOwner` first, the same admission as `GetBackofficeIdentity`, on
every call. A demoted, revoked, banned, unverified or impersonated owner, a
forged or missing assertion, another account's credentials and missing
configuration are refused before the target email is looked up or written. Then
it calls Better Auth's `auth.api.createUser` with the body `{ name, email }` and
the owner's cookie, so the endpoint repeats its own `user:create` permission
check. The row it writes is `role` `client`, `emailVerified` false, `status`
`created`, `banned` false, with no password, credential account, session,
verification row or mail.

**Duplicates and lost replies.** An email any account already holds, whether a
public signup or an earlier creation, is `EmployeeAlreadyExists { userId }` with
that account's id, and the row is unchanged. Two creations racing past Better
Auth's existence check meet `user.email`'s unique constraint (`user_email_key`),
and the loser gets the same answer. There is no receipt: a caller whose reply
was lost retries with the same email and gets `EmployeeAlreadyExists` with the
id the first call created. It never gets a second success.

**Errors.** The adapter owns the translation of Better Auth and Postgres
failures.

| Cause                                                                                                                                                                            | Answer                                                                     |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| Admission refusals                                                                                                                                                               | `BackofficeUnauthorized`, `BackofficeForbidden` or `BackofficeUnavailable` |
| Better Auth 401 or 403 after admission                                                                                                                                           | `BackofficeUnauthorized` or `BackofficeForbidden`                          |
| Better Auth 400 `INVALID_EMAIL`                                                                                                                                                  | `EmployeeInputInvalid`                                                     |
| Better Auth 400 `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`, or the `user_email_key` violation                                                                                       | `EmployeeAlreadyExists`                                                    |
| Connection refused (`ECONNREFUSED`), SQLSTATE class 08, 53, 57 or 40, or 42501, on creation or on the duplicate lookup; other Better Auth statuses; a taken email with no holder | `EmployeeCreationUnavailable`                                              |
| Any other 400, constraint, SQLSTATE or thrown value, and a malformed created or looked-up row                                                                                    | Defect `EmployeeCreationDefect`, with no message                           |

Operational creation and lookup failures and unexpected defects log once as
`Employee account creation failed`, with stage `create`, `lookup` or `defect`
and a redacted cause. Admission refusals use `Backoffice admission refused`.
Duplicates, input refusals, later Better Auth authorization refusals and payload
decode failures do not emit the adapter's creation-error log. The adapter's
failure replies and logs omit cookies, assertions, SQL, parameters and supplied
input values.

**Known ambiguity.** Better Auth reads the owner's session a second time inside
`createUser` (`getAuthoritativeSessionFromCtx`). Its `getSessionFromCtx` catches
a store failure and returns no session, and `createUser` answers 401 for that
(`better-auth/dist/api/routes/session.mjs:246-266`,
`better-auth/dist/plugins/admin/routes.mjs:153-154`). So a store that fails
between admission and that read gives `BackofficeUnauthorized`, the same answer
as a session revoked in that window. Nothing is written in either case. An
outage during admission itself is `BackofficeUnavailable`.
`EmployeeAccounts.postgres.test.ts` measures both on real Postgres. Telling the
two apart needs Better Auth to surface the store failure.

**Tests.**

- `pnpm --filter @pourover/backend test` runs the native-transport tests in
  `EmployeeAccounts.test.ts`, with no database.
- `pnpm --filter @pourover/backend test:postgres` runs
  `EmployeeAccounts.postgres.test.ts`, `Session.postgres.test.ts` (account
  deletion) and `AuthRetention.postgres.test.ts`, one file at a time, against
  `POUROVER_TEST_POSTGRES_URL`, a throwaway database each migrates and
  truncates. The developer runs it through `pnpm proof run local`, which starts
  a `postgres:18` server with trust authentication in Docker for the run and
  gives the suite its own `backend_test` database, and pre-push refuses a commit
  with no passing run (`docs/guides/local-gate.md` section 2). Alone, on the
  same server, which the entry removes when the suite ends:

  ```sh
  node tools/proof/test/support/withPostgres.ts \
    pnpm --filter @pourover/backend test:postgres
  ```

- `pnpm --filter @pourover/infra test:local` runs
  `apps/infra/test/local/backoffice.test.ts` on local workerd. It creates
  accounts through the real auth binding, with the real Access verifier and an
  in-memory store, drops one reply at the probe Worker and retries it, and
  checks that `/api/auth/admin/create-user` stays an empty 404.

## 11 Reach the backoffice through BackofficeGateway

BackofficeGateway (`apps/backend/src/backoffice`) is the backoffice website's
only application caller of auth. It binds `Auth` and nothing else: no client
gateway, Onboarding Worker, Domain storage or Hyperdrive. It sets
`workersDev: false`, which turns off both the `workers.dev` URL and preview URLs
(`@alchemy.run/cloudflare/src/Workers/Worker.ts:2244-2271`), and declares no
routes or domain. The client gateway has no binding to it and serves no
`/api/backoffice/*` path. With valid backoffice setup, `composeAuth` declares it
beside `www-backoffice` and the Access application; otherwise none of these
backoffice resources is declared. The Website binds only this gateway. Section
12 describes the setup and the remaining deployed-verification gates.

**Configuration.** Pourover is a template with no custom domain. The website's
URL is the one Alchemy generates for it, bound as `PUBLIC_BACKOFFICE_URL`. The
consumer supplies `BACKOFFICE_OWNER_EMAIL` and `BACKOFFICE_ACCESS_ISSUER`. The
declared Access application's `aud` supplies `BACKOFFICE_ACCESS_AUDIENCE`
(section 12). Tests fill all four runtime bindings with synthetic values. The
gateway reads all four at init. The website URL must use HTTP or HTTPS with a
nonempty host and a nonopaque origin. Local HTTP and generated HTTPS URLs are
accepted. If any setting is missing or invalid, every gateway path answers 503,
the login path included, so a missing Access configuration never falls back to
an unprotected path. Auth reads `PUBLIC_BACKOFFICE_URL` as an optional value and
adds its host to `authBaseUrl`'s `allowedHosts`, so Better Auth trusts that
origin and builds links on it. A missing or invalid value only leaves it out:
sign-up, password and magic-link sign-in, sessions, revocation and `GetActor`
keep working, and `fallback` stays the app origin.

**Contract.** `BackofficeApi` (`packages/auth/src/BackofficeApi.ts`) shares
`BackofficeIdentity`, `EmployeeAccount`, the name and email schemas and the
error classes with `BackofficeRpcs`. Each error class carries its HTTP status.
Both credentials come only from the request's `cookie` and
`Cf-Access-Jwt-Assertion` headers. The gateway never reads
`Cf-Access-Authenticated-User-Email` or any other identity header.

| Request                                                                     | Answer                                                                                                                       |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/backoffice/me`                                                    | 200 `{ userId, email }`                                                                                                      |
| `POST /api/backoffice/employees` with `{ name, email }`                     | 201 `EmployeeAccount`                                                                                                        |
| A body with any other key, malformed JSON, or a name or email out of bounds | Empty 400, before any verification or native call                                                                            |
| An email Better Auth refuses                                                | 400 `{"_tag":"EmployeeInputInvalid"}`                                                                                        |
| No valid assertion, or no current session                                   | 401 `{"_tag":"BackofficeUnauthorized"}`                                                                                      |
| Another identity, a foreign or missing `Origin` on the `POST`               | 403 `{"_tag":"BackofficeForbidden"}`                                                                                         |
| An email any account holds                                                  | 409 `{"_tag":"EmployeeAlreadyExists","userId":…}`                                                                            |
| Unconfigured, keys or session store unavailable, auth unreachable           | 503 `{"_tag":"BackofficeUnavailable"}`                                                                                       |
| Creation unavailable, or its reply lost or past the deadline                | 503 `{"_tag":"EmployeeCreationUnavailable"}`; the account may exist, and a retry with the same email answers 409 with its id |
| An unexpected defect                                                        | Empty 500, logged as `Backoffice request failed` with the operation only                                                     |
| Any other method or path                                                    | Empty 404                                                                                                                    |

The body rejects extra keys because the API sets `HttpApi.PayloadParseOptions`
to `onExcessProperty: "error"`; a decode failure is an empty 400
(`effect/src/http-api/HttpApiError.ts`, `HttpApiSchemaError`). The name is at
most 64 code points and already trimmed; the email is trimmed, lowercased,
checked as an address and at most 254 characters, as for the RPC.

**Order.** For each request the gateway checks its configuration, then the
`Origin` of any method but `GET` and `HEAD` against `PUBLIC_BACKOFFICE_URL`'s
origin, then verifies the assertion with the shared `AccessAssertion` verifier,
which fetches the keys for this request only. The signed email must equal the
owner's. Only then does it call `GetBackofficeIdentity`, where auth admits both
credentials afresh, and it checks that the identity's email is the owner's too.
Creation then calls `CreateEmployeeAccount`, and auth admits the owner again
before it writes. So a session revoked or a role removed between the two calls
refuses the creation. Each call builds its own RPC client inside its scope and
has a 10-second deadline, `BackofficeCallDeadline`
(`apps/backend/src/backoffice/BackofficeCallDeadline.ts`). Every stage keeps it:
only the local test fixture `apps/infra/test/local/backoffice/gateway/worker.ts`
provides a shorter one, 2 seconds, and
`apps/backend/test/backoffice/BackofficeAuth.test.ts` holds the 10 seconds by
behaviour, on the test clock over an auth Worker that never answers, and
`apps/infra/test/node/backoffice/call-deadline.test.ts` fails when the default
changes or another source a stage builds from names it. The deadline stops the
gateway waiting; it does not cancel a write auth accepted. Both credentials are
bearer credentials: anyone holding a valid owner cookie and assertion is
admitted, wherever they send them from. Host-only cookies limit what a browser
sends, not what a holder replays.

**Login.** `/api/auth/*` on the gateway, any method, needs the configuration,
the website's `Origin` on mutations and an assertion signed for the owner, but
no app session. The gateway then hands the request unchanged to auth's raw
`fetch` through `AuthForward`, so redirects and every `Set-Cookie` survive.
Auth's public route allowlist still decides what is served there, and
`/api/auth/admin/*` stays an empty 404. Its refusals are empty 503, 403 and 401.

**Logs.** Refusals log `Backoffice gateway refused` with `operation` and
`reason` (`unconfigured`, `origin`, `assertion`, `keys` or `owner`). Transport
failures and deadlines log `Backoffice call failed` with `operation` and
`failure`. Unknown defects on identity, creation and login forwarding are
replaced before the HTTP fallback logs them. The gateway logs
`Backoffice request failed` with the operation and omits the original private
details. Successful auth forwarding still preserves cookies, and successful
account responses intentionally include the name and email.

**Tests.** `pnpm --filter @pourover/infra test:local` runs
`apps/infra/test/local/backoffice-gateway.test.ts`. Its stack is the real
gateway implementation with the key fixture in place of a team domain, the real
auth implementation on an in-memory store, and a front proxy that stands in for
the website and binds only the gateway. It checks login, identity, creation,
duplicates, strict bodies, every refusal, revocation and demotion between the
two native calls, a lost creation reply, binding, key and store outages, a
defect, overlapping and interrupted requests, and the client gateway's 404s. It
reads the resolved bindings from the stack's local state
(`.alchemy/state/<stack>/<stage>/<Worker>.json`) and checks that no onboarding
Durable Object was created. `backoffice-unconfigured.test.ts` checks the 503s
beside working client auth.

Still open: Access delivering the assertion header through the deployed website,
the deployed absence of unprotected public and preview URLs, browser cookie
behaviour across the two hosts, and the resolved deployed binding graph from
`composeAuth`.

## 12 Deploy and use the backoffice Website

`apps/www-backoffice` is the owner's Effect UI app. It binds only
BackofficeGateway, as `GATEWAY`, and its Worker (`src/worker.ts`) hands `/api`
and `/api/*` to that binding unchanged.
`WwwBackoffice(gateway, compatibility, access)` in
`apps/www-backoffice/binding.ts` requires `access`; there is no unprotected
form.

### Setup inputs

`composeAuth` reads two deploy-time values through `Config`
(`apps/infra/src/Backoffice.ts`):

| Variable                   | Value                                                          |
| -------------------------- | -------------------------------------------------------------- |
| `BACKOFFICE_OWNER_EMAIL`   | The owner's email, the only one Access and auth admit.         |
| `BACKOFFICE_ACCESS_ISSUER` | The Access team domain, `https://<team>.cloudflareaccess.com`. |

With both set and valid, `composeBackoffice` declares one
`Cloudflare.Access.Application` whose only policy allows that email, the Website
enrolled in it, and BackofficeGateway. The application's `aud`, the issuer, the
owner and the Website's generated `url` are bound to auth and the gateway as
`BACKOFFICE_ACCESS_AUDIENCE`, `BACKOFFICE_ACCESS_ISSUER`,
`BACKOFFICE_OWNER_EMAIL` and `PUBLIC_BACKOFFICE_URL`. The stack outputs that URL
as `backofficeUrl`, or `null` without a backoffice
(`apps/infra/test/node/composeAuth.test.ts`). With either value missing or
invalid, the deploy logs `Backoffice not deployed` and declares none of them;
the client app and auth are unchanged. There is no custom domain: the Website's
generated URL is the backoffice origin. Outside local mode, Alchemy declares
Access destinations of type `worker` and `preview_worker`
(`@alchemy.run/cloudflare/src/Workers/WorkerAsyncBindings.ts:109-146`). The
source does not establish whether the stable `workers.dev` URL is protected;
that still needs a deployed check.

Not yet measured on a deployment: that Access delivers `Cf-Access-Jwt-Assertion`
through the enrolled Website to the gateway, that the Website has no unprotected
hostname, and that cookies stay apart on the two generated hosts in a real
browser.

### Call path

Sign-in is a magic link only. The page posts `/api/auth/sign-in/magic-link` with
`callbackURL` set to its own origin. The gateway admits the signed owner
assertion and forwards the request raw to auth. A 200 confirms a successful
endpoint response; it does not prove email delivery. The link points at the
backoffice host; opening it there answers 302 to the backoffice origin with a
host-only `session_token` cookie. The browser sends that cookie with each
`fetch`; the app never reads it or the Access assertion.

The page then asks `GET /api/backoffice/me` through `BackofficeSession`
(`apps/www-backoffice/src/service/BackofficeSession.ts`) on every load. A
creation is `POST /api/backoffice/employees` with `{ name, email }`, after the
browser trims the name and checks both against `EmployeeName` and
`EmployeeEmail`. The page shows:

| Answer           | Screen                                                                                                |
| ---------------- | ----------------------------------------------------------------------------------------------------- |
| 201              | The new account's name, email and user ID. No email was sent.                                         |
| 409              | The existing account's user ID. Nothing changed.                                                      |
| 400              | Check the name and email.                                                                             |
| 401              | Signed out, with "Your session ended".                                                                |
| 403              | No backoffice access.                                                                                 |
| 503, 5xx, others | Uncertain: the name and email stay, and a retry with the same email answers the new account or a 409. |

One creation runs at a time. A reply that arrives after sign-out, a refusal or a
new identity check is ignored.

### Test it

`pnpm --filter @pourover/www-backoffice test` runs the Service against a
controlled `HttpClient` and the Story tests of the update.
`apps/infra/test/local/backoffice-website.test.ts` deploys the real Website, the
real gateway implementation and the real auth implementation on local workerd,
with fixture Access keys. The test sends the assertion header itself, so it does
not prove that Access adds it.

`backoffice-website-unconfigured.test.ts` binds every Access input but no
`PUBLIC_BACKOFFICE_URL`: the Website's API paths answer 503 and client sign-up
still works. `apps/infra/test/node/backoffice-setup.test.ts` checks which setups
deploy the backoffice.

For screenshots and recordings, run the capture harness,
`apps/infra/scripts/backofficeCapture.ts`. It is not a test, and no test run
picks it up: its own Vitest config, `scripts/backofficeCapture.config.ts`, is
the only one that includes it. It puts `AccessEdgeFixture`
(`apps/infra/test/local/backoffice/edge/worker.ts`) in front of the Website. The
edge signs a synthetic assertion server-side, so a plain browser can use the
app, and the harness seeds `owner@example.test` as a verified superadmin:

```sh
BACKOFFICE_CAPTURE_FILE=/tmp/backoffice.json pnpm --filter @pourover/infra run backoffice:capture
```

It writes the stack's URLs to that file and holds the stack up, for
`BACKOFFICE_CAPTURE_MINUTES` (default 30), until the file is deleted. Open the
`edge` URL, request a link, and open the newest `magic-link` URL from the
probe's `/__control/mail` (header `x-auth-target`). `/__edge/as?email=…` signs
the next assertions for another email, and the auth fixture's
`/__control/native` modes `lose-create-reply` and `outage` produce the uncertain
and unavailable screens. The edge is a fixture, not Access, and local ports
share cookies across hosts.

## 13 Change or reset a password

Password sign-in is on, so a leaked password must be replaceable. The owner
decided on 2026-11-17 to open change and reset, with the other sessions signed
out, once the gateway's rate limit on auth writes existed (`AGENTS.md`,
"Authentication, database, and access control"). Three routes are open in
`apps/backend/src/auth/PublicAuthRoutes.ts`, and
`apps/backend/test/auth/PublicAuthRoutes.test.ts` classifies them as public;
nothing else opened.

| Route                                   | What it does                                                                                                |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `POST /api/auth/change-password`        | Needs a session and `currentPassword`. Ends every session of the user and starts a new one for this request |
| `POST /api/auth/request-password-reset` | Mails a reset link to an address whose account has a password. Answers the same for every address           |
| `POST /api/auth/reset-password`         | Takes `token` and `newPassword` in its body. Sets the password and ends every session                       |

Better Auth's own link, `GET /api/auth/reset-password/:token`, stays closed in
every spelling. It carries the token in its path, which no redaction cleans
(section 5).

**Sessions end, whatever the client asks.** The `hooks.before` in
`packages/auth/src/AuthOptions.ts` sets `revokeOtherSessions: true` on every
`change-password` body, so a client cannot keep its other sessions. Better Auth
then deletes every session of the user, writes the password and creates a new
session for the request (`better-auth/dist/api/routes/update-user.mjs:173-180`),
and sets its cookie (`:183`). A reset ends every session because
`makeAuthOptions` sets `revokeSessionsOnPasswordReset`: Better Auth spends the
token, deletes the sessions, then writes the password
(`better-auth/dist/utils/password.mjs:31-45`). A reset starts no session: the
client signs in with the new password.

**Each group of those steps is one transaction.** Better Auth wraps each group
in `runWithTransaction`, which calls the adapter's `transaction` and keeps the
transactional adapter in AsyncLocalStorage, so every internal call inside it
finds it (`@better-auth/core/dist/context/transaction.mjs:65-84` at 1.7.10).
Alchemy's `Drizzle` layer passes the Drizzle adapter no `transaction` option
(`@alchemy.run/better-auth/src/Drizzle.ts:82-87`), and the adapter's default is
none (`@better-auth/drizzle-adapter/dist/relations-v2/index.mjs:544-555`), so
the auth Worker builds its own `Database` with `transaction: true`
(`authDatabase` in `apps/backend/src/auth/authDatabase.ts`). node-postgres then
runs `begin`, the group and `commit` or `rollback` on one client of the
request's one-connection pool
(`repos/drizzle-orm/drizzle-orm/src/node-postgres/session.ts:103-144`). A reset
spends the token, deletes the sessions and writes the password in one
transaction; a change deletes the sessions, writes the password and creates the
new session in one; a sign-up's user and `credential` account rows are one
(`better-auth/dist/api/routes/sign-up.mjs:144`). A failure in any step undoes
every step of its group. A reset whose password write fails leaves the presented
link live, every session as it was and the old password working, so a retry with
the same link resets the password; a sign-up whose account write fails leaves no
user, so a retried sign-up creates one and mails its link; a change whose new
session fails leaves the old password and the laptop's session
(`password.postgres.test.ts`, the three "rolls back whole" cases, measured on
local Postgres through node-postgres on a one-connection pool; the memory
adapter, whose transaction is a clone merged only on success,
`@better-auth/memory-adapter/dist/index.mjs:122-128`, gives the same literal in
`password.test.ts`). Through Hyperdrive it is inferred, not measured. Alchemy's
own Hyperdrive layer hands Better Auth the same per-request pool
(`@alchemy.run/better-auth/src/CloudflareHyperdrive.ts:88-116`), whose Kysely
adapter then opens its transactions on it
(`@better-auth/kysely-adapter/dist/index.mjs:76-78`, `:698`). If
AsyncLocalStorage fails to load on workerd, `runWithTransaction` runs the group
with no transaction at all (`transaction.mjs:111-113`), and every route still
succeeds, so a passing sign-up, reset or change through the Website shows
nothing about it. Better Auth does print
`[better-auth] Warning: AsyncLocalStorage is not available in this environment`
with `console.warn` first, once per isolate
(`@better-auth/core/dist/async_hooks/index.mjs:33-38`). The owner's cloud
session runs the checks below, each of which fails in that case.

The pool has one connection (`@alchemy.run/sql/src/PostgresDriver.ts:57`), so a
query that skipped the transactional adapter inside a group would wait for the
client the transaction holds; none is known in Better Auth 1.7.10. The auth
Worker's pool gives up on a connection after 5 seconds
(`connectionTimeoutMillis` in `apps/backend/src/auth/worker.ts`), where pg-pool
would otherwise wait with no deadline, so such a query fails the request. The
test pool has `max: 1` and a 2-second timeout, so it fails the case instead of
hanging (measured: a planted read through the base adapter inside the reset
failed with `timeout exceeded when trying to connect` after 2001 ms). The auth
Worker's line for such a failure names the timeout: the redacting logger adds
`poolTimeout=checkout` for a wait on a busy client and `poolTimeout=connect` for
a new connection that did not open in time, read from the error and its causes
(`packages/auth/src/AuthLogger.ts`; `packages/auth/test/AuthLogger.test.ts`,
"names a pool timeout"). Nothing yet bounds a transaction a cancelled request
leaves open on the origin; the cloud session measures whether one happens.

The owner's cloud session, on the deployed `auth-restricted-serving` stack
(`g2serve`), checks the deployed path:

- `auth-restricted-serving.test.ts`, "a Better Auth grouped write that fails
  after its first insert rolls back through the AuthHyperdrive connection". The
  stack's probe Worker runs Better Auth's `createOAuthUser`, whose user and
  account inserts share one `runWithTransaction`
  (`better-auth/dist/db/internal-adapter.mjs:121-139`), through the auth
  Worker's `authDatabase` on the restricted `AuthHyperdrive` login, with an
  account hook that rejects after the user insert
  (`apps/infra/test/auth-restricted-serving/GroupedWrite.ts`). The route mints
  its own `g2serve-grouped-<uuid>@example.com` address and takes no parameter.
  It counts that address's user rows, then deletes them on every ending, a
  failed probe included, so a red case normally leaves no row behind. The delete
  has its own 5-second wait for the pool's one connection; if it fails, such as
  after an interrupt while a slow insert still holds that connection, the probe
  logs the failure and keeps its result, and the row stays until the fixture
  database goes (measured in the round 3 review). A failure reports only its
  step, SQLSTATE and error class, as the stack's SQL probes do. The case expects
  the planted rejection and no user row. A group run with no transaction,
  because AsyncLocalStorage did not load or because `BEGIN` and `COMMIT` do not
  pass Hyperdrive, leaves the user and fails it. The probe Worker has the auth
  Worker's compatibility date but is not the auth Worker, so the Workers Logs
  check below covers the auth Worker itself. The case is written and
  type-checked and has run on no stack. Its function was run twice in a row in
  Node against local Postgres: no user row with `transaction: true`, and one
  with `transaction: false` planted in `authDatabase`, removed after each call
  (measured, 2026-11-19).
- After a sign-up, a reset and a change through the Website, the auth Worker's
  Workers Logs hold no line
  `[better-auth] Warning: AsyncLocalStorage is not available`. That line is the
  auth Worker's own sign that its groups ran with no transaction.
- How long the first connect through Hyperdrive takes, against the pool's
  5-second `connectionTimeoutMillis`, which bounds a new connection as well as a
  wait for a busy one (`pg-pool/index.js:221-224`, `:250-262` at 3.14.0); a slow
  first connect would fail a request that used to wait (not measured).
- Whether a cancelled request leaves a backend `idle in transaction` on the
  origin. No probe opens and abandons a transaction; this is a manual check in
  that session. Cancel a sign-up through the Website while it runs, then, 30
  seconds and 2 minutes later, run
  `select pid, state, xact_start from pg_stat_activity where usename = '<restricted role>'`
  as a login that holds `pg_read_all_stats` or is a superuser. Postgres shows
  `state` as null to a login that may not read another role's activity, so a
  filter on `state` would return nothing and read as "nothing left open"
  (measured with a plain login). Any row whose `state` is `idle in transaction`
  is a transaction the cancel left open.

What stays outside a transaction:

- `guardAuthWrites` deletes a reset's other links and a change's links before
  the endpoint runs (`better-auth/dist/api/dispatch.mjs:209-210`), so its delete
  commits on its own. A reset that rolls back afterwards leaves those links
  deleted and the presented one live; a change that rolls back leaves the user's
  links deleted (`password.postgres.test.ts`, measured).
- A sign-up starts its verification mail inside its transaction
  (`better-auth/dist/api/routes/sign-up.mjs:240-249`), so a `COMMIT` that fails
  after it mails a link for a user who does not exist, which then opens to no
  user (inferred; Better Auth would need a change to send it after the commit).
- A magic-link verify is atomic only in spending its token
  (`better-auth/dist/db/internal-adapter.mjs:830-855`); finding or creating the
  user, `revokeUnprovenAccountAccess` and the new session each commit as they
  run (`better-auth/dist/plugins/magic-link/index.mjs:167-195`,
  `better-auth/dist/db/revoke-unproven-account-access.mjs:33-56`). The email
  verify has no transaction
  (`better-auth/dist/api/routes/email-verification.mjs`). Better Auth's
  `deleteUser` issues three deletes outside one, and is unused: `DeleteAuthUser`
  runs one statement (section 2, "Account deletion").

**A change counts as a fresh sign-in for deletion.** The session
`change-password` creates has its own `createdAt`, which `loadActor` reports as
`sessionStartedAt`, so `DeleteAccount`'s 10-minute freshness check accepts it.
The request proved the current password, as a password sign-in does, so that is
the same proof. A reset creates no session, so it opens no window.

**The reset mail.** `sendResetPassword` mails `passwordResetEmail`
(`packages/auth/src/AuthEmails.ts`) through the same `Mailer` as the other auth
mail, and the recording entry records it as kind `password-reset`. Better Auth
hands it the user, its own link and the bare `token`
(`better-auth/dist/api/routes/password.mjs:81-86` at 1.7.10). Its link would be
`<baseURL>/reset-password/<token>?callbackURL=…`, with `baseURL` the request's
origin plus `/api/auth`. The mail does not use it. It names
`<origin>/reset-password?token=<token>`, the www-app's page on the origin of
Better Auth's link, so a reset asked for through the app origin links to the app
origin (`mailResetPage` in `AuthOptions.ts`). A URL with no origin fails the
send with `ResetLinkWithoutOrigin`, as a failed mail does, rather than mail a
link that opens nothing. A link works for 30 minutes
(`passwordResetLinkLifetime` in `packages/auth/src/LinkLifetimes.ts`), and once.

**Where the token goes.** It sits in Postgres (`verification`, personal-data row
P8), in the mail, in the page's address until the page reads it, in the
browser's history of visited addresses, and in the reset `POST`'s body. The
Website runs its Worker first only for `/api` and `/api/*`
(`apps/www-app/binding.ts:7`), so a navigation to the page is served from its
assets; that Cloudflare invokes no Worker for it is inferred, and a deploy must
show it. A request that does reach the www-app Worker meets only Cloudflare's
`redactQueryString` (`binding.ts:19`): that Worker is a plain module with no
Effect tracer (`apps/www-app/src/worker.ts`), so `RedactedQueryNames` does not
apply to it. The page keeps the token in its Model as a `Redacted` value, so the
reset Command's span shows `<redacted:reset token>`. The root's first Command
replaces its address with `/reset-password` (`Router.replace` with the
`redirect` that `signedOutLanding` in `apps/www-app/src/Landing.ts` gives, from
the root's `init` in `apps/www-app/src/App.ts`), so the tab's address, its
history entry, a reload and a copied address lack it. The browser's history of
visited addresses keeps the full link, on that device and in any history sync it
has, until the person clears it. No page script removes a visited address, and a
token in a fragment would be kept there too (inferred, not measured). Measured
in Chromium 1243 in new headless mode: after `history.replaceState` the tab
showed `/reset-password`, and the profile's `History` database held
`/reset-password?token=…` beside it. That copy resets the password until the
link is used, another of the user's live links is presented for a reset, a
change request carries the right current password, or 30 minutes pass. The
stylesheet, the script and the session check at start (`appProps` in
`apps/www-app/src/App.ts`) are fetched before that Command runs, so the page's
`Referrer-Policy`, `strict-origin` (`apps/www-app/index.html`), is what keeps
the token out of their `Referer`: every request the page sends names only its
origin. It loads nothing from another origin. Under Vite's dev server, its
injected client and the DevTools overlay's module script, which the plugin puts
at the head's start
(`repos/effect/packages/ui/devtools/src/node/DevToolsVite.ts:443-449`), come
before the meta and send the full address to that local server; a built page has
the meta first. The `POST` passes the www-app Worker, the gateway and the auth
Worker with the token in its body, which no span or log line records. The auth
Worker logs only Better Auth's known messages, with every value redacted, and no
reset message carries the token. `apps/backend/test/auth/password.test.ts` ("no
log line holds a reset token") captures every line of a request, a refused short
password, a reset and a reuse. Cloudflare's own invocation logs of the three
Workers are not measured: a deployed run must show they hold no body and the
Website none for the page.

**Old links stop working.** A reset through a live link and a change that proves
the current password each end every reset link the user still holds, through
Better Auth's adapter, one `deleteMany` on `verification` for the user's
`reset-password:` rows, as `DeleteAuthUser` deletes magic links. Both deletes
run in the `hooks.before`, which Better Auth runs before the endpoint and its
session middleware (`better-auth/dist/api/dispatch.mjs:210-234`). A reset
deletes the others once it has found the presented link live, then Better Auth
spends the presented one. A token that names no live link deletes nothing, so an
expired link cannot end a newer one. Because the delete runs before Better Auth
checks the new password, a reset refused for a too-short password, or one whose
writes then roll back ("What stays outside a transaction" above), has still
ended the other links; the presented one stays valid. A change reads the session
as the endpoint's own middleware does (`getAuthoritativeSessionFromCtx`,
`better-auth/dist/api/routes/session.mjs:284-288`). With none, the hook answers
401 `UNAUTHORIZED` itself, as that middleware would (`:303-309`): the read turns
a failed lookup into no session (`:248-266`), and without the hook's own refusal
the middleware's second read could then run the change with the links still live
(`password.test.ts`, "a change whose session read fails is refused"). The hook
then deletes that user's links only when the body carries the right current
password, checked with the account read and the `password.verify` Better Auth's
endpoint makes (`update-user.mjs:166-172`), so a stolen session cookie alone
ends none. That holds for an empty or malformed body and a wrong password, and
the owner's link still resets the password and signs that session out
(`password.test.ts`, "a session without the password ends no reset link"). The
hook never answers for those: each refusal is the endpoint's own, the same
status and body as without the hook, so the hook adds no oracle about the
password. An account with no password has no credential account to verify
against, so the hook deletes nothing and Better Auth answers
`CREDENTIAL_ACCOUNT_NOT_FOUND`. The check costs one more password hash per
change request, beside the two the endpoint already makes
(`update-user.mjs:168-172`), so about one sign-in's worth of CPU (estimated).
The delete runs before Better Auth checks the new password or writes anything
(`:163-180`). So a failed delete refuses the change whole: the answer is 500,
the page says "We could not change your password", and the password, every
session and the links are as they were (`password.test.ts`, "a change whose link
delete fails changes nothing"). A change with the right current password that
Better Auth then refuses, for a new password of the wrong length, has still
ended the links. That is accepted: only someone who knows the password can cause
it, and it costs them a reset request they do not need (`password.test.ts`, "a
changed password ends the user's reset links"). Another user's links are never
touched: every delete names the user id from the stored row or the session,
never from the request (`password.test.ts`, the two cases with a second user). A
second request does not end the first: both links stay valid for their 30
minutes until one of them is used, which ends the other. These rows are found by
their plain identifier, which Better Auth's default `storeIdentifier` keeps.

**A reset request reveals nothing in its answer.** An address with a password,
an address with no account and an account without a password answer the same 200
and the same JSON body, and set no cookie. With the mail sent, none of them logs
a line. Better Auth logs `Reset Password: User not found` for an unknown address
(`better-auth/dist/api/routes/password.mjs:67`), so the redacting logger drops
that one message (`silencedMessages` in `packages/auth/src/AuthLogger.ts`). The
mail goes in the background (`runInBackgroundOrAwait`,
`better-auth/dist/context/create-context.mjs:215-221`, with Alchemy's
`backgroundTasks` handler), so a slow or failed send does not change the answer.
The logs, unlike the answer, can differ: a failed send logs
`Failed to run background task:` with no address, and only a held address has a
send that can fail. Timing is not measured. A held address writes the token row
after two lookups; an unknown one reads a dummy token after two lookups
(`password.mjs:60-79`); a passwordless account reads the same dummy token after
one lookup before it answers.

**A passwordless account cannot get a password.** An employee account from
`CreateEmployeeAccount` and a magic-link sign-up have no `credential` account.
Better Auth's reset would create one for them
(`better-auth/dist/utils/password.mjs:35-42`), so a reset would give a password
to an account the owner made passwordless on purpose (section 10). The hook
answers such a request with Better Auth's own reply and mails nothing. Whether
those accounts should be able to set a password is the owner's open decision.

**An unverified sign-up stays unverified.** A reset does not touch
`emailVerified` (`better-auth/dist/api/routes/password.mjs:148-165`), so a
password sign-in after it still answers 403 `EMAIL_NOT_VERIFIED` and mails a new
verification link, and the 7-day sweep of unverified sign-ups still applies
(section 8).

**A deleted account.** `DeleteAuthUser` deletes the user, and with it every
session and the `credential` account. A reset row names the user id, not the
address, so it stays. Its link still opens the page, and the reset answers 400
`USER_NOT_FOUND` and writes nothing
(`better-auth/dist/api/routes/password.mjs:158-159`), so no account returns. The
row goes when it expires and the sweep runs. A deletion that is requested but
not yet carried out leaves the auth user in place, so a reset in that window
works as a sign-in does, until `DeleteAuthUser` removes the user and the new
sessions.

**Rate limit.** The three routes are auth writes, so the gateway's limit covers
them. `apps/backend/test/api/AuthRoutes.test.ts` refuses a client's eleventh
reset request with 429, and its reset and change writes after it. `AGENTS.md`,
"Authentication, database, and access control", describes the limit.

**The www-app.** The sign-in form has a "Forgot your password?" link to a
request form, and `/reset-password` is the page a link opens, with a
new-password form; both are modes of the login page
(`apps/www-app/src/pages/login/`). The page cannot tell a spent or expired link
until the reset answers; then it shows the request form with the reason. The
page without a token, as after a reload, shows the request form. After a reset
the page replaces its address with `/login` and asks the client to sign in. A
signed-in client who opens a reset link lands on `/account` instead
(`Landing.ts`), because a reset would end that session too, and the link is left
unspent. `/account` has a change-password form, current and new, above the
delete form. Each form shows a wrong current password, a spent link, a
passwordless account, the 429 ("Wait a minute") and an unreachable auth Worker.
`AuthSession` gains `requestPasswordReset`, `resetPassword` and
`changePassword`, each within the 20-second deadline its other calls have, and
logs `Auth call unavailable` with the operation and the reason, never an
address, token or password, before it reports one as unavailable.

**An open onboarding page.** A change or reset ends the other sessions, but an
onboarding page already open on a signed-out device keeps receiving progress
until its socket reconnects, because `Session` runs once when the socket opens.
`AGENTS.md` accepts that for progress reads ("Current example: client onboarding
behind the gateway", "A session revoked after that keeps receiving pushes until
the socket reconnects").

**Through the backoffice host.** BackofficeGateway forwards `/api/auth/*` to the
same auth Worker, so the three routes are reachable there by the owner, behind
Access. A reset asked for there links to the backoffice host, which has no
`/reset-password` page (inferred; not tested).

**Tests.**

- `apps/backend/test/auth/password.test.ts` runs the scenarios in
  `apps/backend/test/support/passwordScenarios.ts` through
  `onlyPublicAuthRoutes` on the memory adapter, and `password.postgres.test.ts`
  runs the same ones on Postgres through `authDatabase` on a one-connection pool
  (`test:postgres`). Their harness gives Better Auth a cheap test hasher through
  `emailAndPassword.password`, as Better Auth's own test instance does, so no
  scenario runs scrypt; the hook's current-password check still calls it through
  `ctx.context.password.verify`. Each scenario signs in twice, changes or resets
  the password, and checks that the other sessions resolve to no actor, the old
  password is refused and the new one works. Others cover a wrong current
  password, a used or expired link, a completed reset and a change ending older
  links while another user's link still resets, a session without the password
  ending no link, a change whose link delete or session read fails changing
  nothing, a passwordless account, a reset whose password write fails, a sign-up
  whose account write fails and a change whose new session fails rolling back
  whole on each adapter, with one literal for both, the equal answers and log
  lines, no log line holding the token, an unverified sign-up and a link mailed
  before `DeleteAuthUser`. `Session.postgres.test.ts` and
  `AuthRetention.postgres.test.ts` use `authDatabase` on a one-connection pool
  too; `EmployeeAccounts.postgres.test.ts` still builds Alchemy's `Drizzle`
  adapter, with no transaction, until it moves to `authDatabase`.
- `packages/auth/test/AuthOptions.test.ts` checks the mailed link's shape, and
  that a link with no origin fails the send with `ResetLinkWithoutOrigin`, which
  the redacting logger names, and mails nothing.
- `apps/backend/test/RedactedQueryNames.test.ts` finds the token in no span
  attribute (section 5).
- `apps/infra/test/local/backoffice-gateway.test.ts` resets a password on local
  workerd through the real gateway, from the link the auth fixture recorded, and
  finds Better Auth's own link closed.
- `apps/infra/test/browser/password.spec.ts` lands on a reset link in Chromium,
  checks the tab's address loses the token and no request names it in its
  `Referer`.

## References

- [Workers limits](https://developers.cloudflare.com/workers/platform/limits/)
- [Service bindings and RPC](https://developers.cloudflare.com/workers/runtime-apis/bindings/service-bindings/)
- [Cloudflare Email limits](https://developers.cloudflare.com/email-service/platform/limits/)
- [Cloudflare Email pricing](https://developers.cloudflare.com/email-service/platform/pricing/)
- [Cloudflare Email Workers API and error codes](https://developers.cloudflare.com/email-service/api/send-emails/workers-api/)
- [Better Auth with Hyperdrive](https://alchemy.run/better-auth/databases/cloudflare-hyperdrive/)
- [Better Auth roles and permissions](https://better-auth.com/docs/plugins/admin)
