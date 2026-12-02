# Browser tests

The www-app's Stories and Scenes run under happy-dom. They check what `update`
decides and what `view` renders, but they cannot show where focus lands, what
axe finds in a styled page, how real history behaves, or when a browser closes a
WebSocket. One Chromium suite covers those, against a local workerd stack: the
real Website, the real gateway, the real onboarding model in the browser stack's
own Onboarding Worker, and the stub auth Worker that
`apps/infra/test/local/www-app.test.ts` also uses.

## 1 Run it

```sh
pnpm --filter @pourover/infra exec playwright install --only-shell chromium
pnpm --filter @pourover/infra test:browser
```

The first command downloads only Chromium's headless shell. `test:browser` is
not part of `pnpm check`. It needs no Cloudflare credentials, because the stack
runs on local workerd. A failed case keeps its trace under
`apps/infra/test/browser/test-results/`; open it with
`pnpm --filter @pourover/infra exec playwright show-trace <trace.zip>`.

## 2 How the stack starts

`apps/infra/test/browser/www-app.test.ts` is a Vitest file. It deploys the
`PouroverBrowser` stack, declared in `BrowserStack.ts`, in `beforeAll` with
`Test.make({ dev: true })`, runs `playwright test` as a child process with the
app's URL in `POUROVER_BROWSER_APP_URL`, and expects exit code 0. It asks
`browserStack` for the client build below (`builtApp: true`); `dev:local` and
`pnpm shots` deploy the same stack without it. `afterAll` destroys the stack,
and `Test.make`'s own fallback hook closes the dev sidecar even when
`NO_DESTROY` keeps the stack
(`repos/alchemy/packages/alchemy-test/src/Vitest.ts:205-224`).

The file first makes a fresh folder under the OS temp folder its working
directory, so everything Alchemy writes for the stack lands there: state,
bundles, logs and workerd's Durable Object storage, which Alchemy keeps in
`.alchemy/local` under the working directory
(`repos/alchemy/packages/cloudflare/src/LocalRuntime.ts:73-77`). Closing the
stack's scope, after the destroy, moves back and removes the folder, so a stack
that `NO_DESTROY` keeps loses its state with it, and Alchemy does not read
`apps/infra/.env`, which it looks for in the working directory
(`repos/alchemy/packages/alchemy/src/Util/ConfigProvider.ts:134-136`). The first
hook builds its runtime before the move, and that runtime makes the `.alchemy`
folder in the working directory
(`repos/alchemy/packages/alchemy/src/AlchemyContext.ts:43-44`), so each run
leaves an empty `apps/infra/.alchemy`.

Ctrl+C stops the run at once and runs no clean-up (measured on 2026-12-02). Its
folder, `pourover-browser-` and six random characters under the OS temp folder,
stays, and so do the stack's four workerd processes, whose working directory it
is, the Vite dev server's child with its own workerd, and Playwright's report
folder, `pourover-browser-report-` and six characters. The processes were left
the same way before the stack moved there. On Linux, `fuser -v <folder>` lists
the stack's workerd, and `fuser -k -TERM <folder>; rm -rf <folder>` stops them
and removes the folder. The Vite child works in `apps/www-app` and leads a
process group with its workerd: `pgrep -af ViteChildRunner` shows it with its
checkout's path, and `kill -TERM -- -<pid>` stops the group. A run from another
checkout has a folder and a Vite child of its own, and a `dev:local` or
`pnpm shots` run has a Vite child too, so check what is still running before you
stop or remove anything.

The reason is the disk. workerd writes each Durable Object commit to SQLite and
syncs it to disk on the one thread that serves the Worker, and the Onboarding
Worker's objects take every onboarding command and live read. On a btrfs `/home`
that other processes were writing to, that thread waited in btrfs's fsync for up
to 18 seconds at a time, the Onboarding Worker answered nothing meanwhile, and
the cases of that moment failed, at the Foldkit base as on Effect UI (measured
on 2026-12-01 and 2026-12-02 by sampling the thread's state every 200 ms). On
tmpfs the wait is gone: under a planted fsync load on `/home`, 4 of 4 runs from
a temp folder passed and 6 of 6 from `apps/infra` failed. Where the OS temp
folder is on disk, the wait can still happen. One of 12 runs from a temp folder
still failed, with no fsync wait in any sample. In its 12 seconds of stall, at
most four of the five workerd processes waited on a page at once, and two were
idle in most samples. Memory read five minutes later showed 29 of 31 GB used and
28 GB of swap. That memory pressure caused it is inferred: a page wait does not
say whether the page came from swap or from a file.

The pages carry no Effect UI DevTools: `DevToolsVite.plugin` does not apply
while `VITEST` is set
(`repos/effect-ui/packages/ui-devtools/src/node/DevToolsVite.ts:337-339`), and
the Vite dev server inherits it from this file. `dev:local` and `pnpm shots` run
outside Vitest, so their pages carry the overlay.

Playwright's `webServer` does not fit. It waits on a `url` or `port` known
before the server starts (`TestConfigWebServer` in
`playwright/types/test.d.ts`). The app's local URL is only known after the
deploy: the Vite dev server takes port 0
(`@alchemy.run/cloudflare/src/Workers/Sources/Vite.ts:505`), and each Worker's
dev port starts at 1337 and moves to the next free one
(`@alchemy.run/cloudflare/src/Workers/Worker.ts:1067-1078`; the runs log
`Port 1337 is in use … serving on 1338`). `WwwApp` declares no dev port, and the
suite should not add one to the production Website.

A deploy can report done before the gateway and the Onboarding Worker have
registered in the local dev registry, and until then their service bindings
answer 503 (`apps/infra/test/local/www-app/awaitAppReady.ts` names the Alchemy
sources). So `beforeAll` runs `awaitAppReady(app)` after the deploy, before
Playwright starts. It reads the session signed out through the app origin, which
needs the app, the gateway and its `Auth` binding, and expects `Unauthorized`
from a signed-out onboarding call, which needs the Onboarding Worker and its own
`Auth` binding. It retries only while either answers unavailable, and fails
after 60 seconds. The login page alone proves none of this, because it renders
signed out when `/api/me` is unavailable.

The stack also serves the app's client build, built as a deploy builds it, with
`NODE_ENV=production`
(`@alchemy.run/cloudflare/src/Workers/ViteChild.ts:237-243`), through the
Website's own Worker and asset settings (`builtWebsite` in
`apps/infra/test/local/www-app/builtWebsite.ts`, which runs `vite build` into
`apps/infra/dist/`). Local workerd's asset layer applies that build's `_headers`
file, so its pages carry the Content-Security-Policy a deploy sends, which
Vite's dev server pages do not get. `beforeAll` waits for it with
`awaitAppReady` too. Its URL reaches Playwright as
`POUROVER_BROWSER_BUILT_APP_URL`. Only `www-app.test.ts` builds it, because the
build adds a `vite build` and a second Worker to every start.

`playwright.config.ts` reads the URLs and `CI` through Effect `Config`. A
`warm-up` project loads the login page once, so the other cases do not race a
cold Vite compile. The suite runs four workers, retries nothing and sets
`forbidOnly` in CI.

## 3 Sign-in without Better Auth

`apps/infra/test/local/www-app/auth/worker.ts` answers
`POST /api/auth/sign-in/email` when the body carries credentials. The password
`BROWSER_PASSWORD` (`BrowserUsers.ts`) succeeds with 200 and sets
`session=u-<local part>` on the app origin; any other password gets 401
`INVALID_EMAIL_OR_PASSWORD`. `POST /api/auth/sign-out` clears the cookie.
`GET /api/auth/get-session` answers the cookie's user with the email it was
signed in as (`browserEmailOf`), or `null` without one.
`POST /api/auth/sign-in/magic-link` answers 200 and sends nothing.
`POST /api/auth/request-password-reset` answers Better Auth's 200 for every
address and sends nothing. `POST /api/auth/reset-password` answers 200 for the
token `BROWSER_RESET_TOKEN` and 400 `INVALID_TOKEN` for any other, as a spent
link does. `POST /api/auth/change-password` answers 401 without a session, 200
when `currentPassword` is `BROWSER_PASSWORD` and 400 `INVALID_PASSWORD`
otherwise; it keeps the session it was sent, where the real change issues a new
one. Any other request keeps the generic 302 that `www-app.test.ts` checks.
`getSession` reads the same cookie, so `/api/me`, the onboarding `Session` and
the live read all see the signed-in user. Its session started now, except for a
user whose email starts with `stale-` (`staleBrowserEmail`), whose session
started an hour ago (`STALE_SESSION_AGE`), so `DeleteAccount` answers
`ReauthenticationRequired`. Signing in again with the password while signed in
as the same user also sets `session-renewed=1`, and from then on that session
started now.

## 4 The browser stack's Onboarding Worker

`apps/infra/test/browser/onboarding/worker.ts` is the stack's Onboarding Worker.
It runs `composeOnboarding` with the real `HostedCaseStore` and
`AccountCaseAlertLive`, `accountResolution` set to `record`, and its own case
timings: review after 10 seconds, final notice after 20 and expiry after 30,
counted from the first permanent failure (`browserCaseTimings`, lines 20-24).
Its auth delete succeeds without deleting anything, so a deletion converges; the
stub auth Worker's sign-out is what ends the session. The local
`www-app.test.ts` stack keeps its own stub,
`apps/infra/test/local/www-app/onboarding/worker.ts`.

Each case signs in as a new random user. An email that starts with `slow-` holds
the account write for 3 seconds (`SLOW_ACCOUNT_WRITE` in
`apps/infra/test/local/www-app/BrowserUsers.ts`), so the finishing screen stays
up long enough to check. An email that starts with `unwritable-` fails the
account write with `AccountNotWritable`, and the Worker records it, because it
runs with `record`. The real model then shows the resolution notice and opens an
account case. 30 seconds later the case expires. The page shows the expired
notice, the Worker erases the case and confirms the erase, and the workflow
starts again at `NotStarted`. No stage binds `record`. No path reaches the
abandoned notice, because abandoning needs the opt-in maintenance entry, which
this stack does not compose, so the Scene tests in
`apps/www-app/src/pages/onboarding/OnboardingPage.scene.test.ts` cover it.

`holdOnboarding(page, { after })` (`fixtures.ts:176-228`) holds the live read.
It routes the WebSocket through Playwright, connects it to the real gateway and
keeps frames the server sends until `release()`. Without `after`, it holds from
the first frame, so Loading stays on screen until the case lets the first
progress through. With `after`, it passes frames through until one matches, then
holds every later frame. `openExpiredCase` (`fixtures.ts:243-254`) holds after
the first frame that carries `"_tag":"Expired"`, so the expired notice stays on
screen while the Worker erases the case, and `release()` then lets the erased
workflow's frames through. It waits up to `CASE_EXPIRY_TIMEOUT`, 60 seconds, for
the expired heading, and the expired cases double their test timeout.
`failStarts()` answers the start command (`POST /api/onboarding/client/`, with
the trailing slash the RPC client adds) with an empty 503, which the app shows
as Failed, and `passStarts()` removes that route again.

## 5 What the suite checks

| File                    | Cases                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `onboarding.spec.ts`    | Sign-in and every onboarding step by keyboard alone, with focus on each new screen's heading; the persistent status region; the resolution notice, which keeps one live read open and survives a reload; the expired notice, which offers no step, then an empty profile form once the case is erased; a refused sign-in                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `account.spec.ts`       | At 390 and 1440 px: the account page from its nav link, deletion closed until the client's own email address is typed, a lost reply (committed, answered 503), then the session cleared as the auth delete clears it, a retry under the same `commandId` that `Session` refuses, then the deleted notice on the signed-out home page and `/account` back at the login; a `stale-` client's deletion refused for an old sign-in, "Confirm it's you" with focus on the password, a sign-in link sent and "Send again" disabled, a wrong password that returns focus to the password field, then the password, which resends under the refused `commandId` and lands on the deleted notice; a password sign-in whose renewal cookie the case clears, so the resend is refused again and the page says it took longer than 10 minutes, then "Cancel" back to an empty delete form; `/account?error=INVALID_TOKEN` naming the expired link and clearing the query; an onboarding tab open while another tab deletes the account, which leaves for the same notice; axe and a screenshot of each screen |
| `password.spec.ts`      | At 390 and 1440 px: "Forgot your password?" from the sign-in form, the request and its notice, the new-password form a reset link lands on, its address cleared of the token and no request naming the token in its `Referer`, the sign-in it leaves for, a spent link and a refused (429) request; the change-password form on `/account` with a wrong current password, a change and an unreachable auth Worker. axe on each new screen and a screenshot of each                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `navigation.spec.ts`    | A reload of a deep link; back and forward, with the live read closing on back and a new one on forward; sign-out closing the live read                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `accessibility.spec.ts` | axe on login, a refused login, loading, profile, terms, submit, finishing, completed, the resolution notice, the expired notice and failed, at 390 and 1440 px, failing on any serious or critical violation; a screenshot of each screen; a failed start focuses its heading, and retry returns through loading to the profile step                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

The `chromium` project runs every file against the dev server. The `built`
project runs `onboarding.spec.ts` again against the client build, so sign-in,
every onboarding step, the resolution and expired notices and the live read run
under the Content-Security-Policy a deploy sends. The resolution-notice case
counts one open live read, so the WebSocket opens under `connect-src 'self'`. In
both projects, the automatic `policyViolations` fixture (`fixtures.ts`) records
every `securitypolicyviolation` event on every page of the case. After the case
it lets each open page run its queued tasks and waits until every report the
page dispatched has reached the test, then fails the case unless there are none.
`playwright.config.ts` defines the `built` project only when
`POUROVER_BROWSER_BUILT_APP_URL` is set, so `www-app.test.ts` also reads
Playwright's JSON report and fails when the `built` project ran no test.

Focus follows one rule. When the onboarding page's shown screen changes, and the
new one has a heading, `FocusScreenHeading` focuses that heading
(`#onboarding-screen-heading`, `tabindex="-1"`). Loading has no heading, so it
moves nothing. On the login page, a submission that settles and leaves the form
on screen focuses its first field, because the fields are disabled while it runs
and the browser drops their focus.

The status region is one `role="status"` node, `#onboarding-announcer`, first in
the onboarding page and never replaced. It announces loading, finishing,
completion, the resolution notice and the expired notice, and is empty again on
the profile step after an erase. The steps in between announce nothing, because
focus moves to their headings. Failures stay `role="alert"`. The browser case
holds Loading, keeps a handle on the node while it reads the loading text, and
checks that the same node is empty on the profile step and carries the finishing
and completion texts.

## 6 What stays manual

The suite checks roles, focus and node identity. It does not listen. Whether a
screen reader speaks each status, and in what order beside the focused heading,
needs a manual pass with VoiceOver or NVDA.

Two browser behaviours shape the cases. Playwright does not report a socket of a
previous document as closed after a full `page.goto` (observed), so the
back-and-forward case counts only sockets the current document opened. axe can
sample a button mid-way through its colour `transition`, so each scan first
waits until the page has no running animations. It polls rather than awaiting
each animation's `finished`, which rejects with `AbortError` when a transition
is cancelled.

## 7 CI

No workflow runs the suite, and none will: CI runs format, lint and the type
check only (`docs/guides/local-gate.md`). The suite is not yet part of
`pnpm proof run local`, so run it by hand before a push that changes what it
covers.

## 8 Look at the app

```sh
pnpm --filter @pourover/infra dev:local
```

`apps/infra/test/browser/devLocal.ts` deploys the same `PouroverBrowser` stack,
from `BrowserStack.ts`, on local workerd under the stage `browser-dev`. It waits
until the app answers through the gateway (`awaitAppReady`), then prints the
app's URL and how to sign in: any address at `example.test` with the password
`BROWSER_PASSWORD`, which the stub auth Worker accepts (section 3). The prefixes
of section 4 work here too. Like `test:browser`, it needs no Cloudflare account,
secret or Docker, and no browser of its own.

It stays up until Ctrl+C, `SIGTERM` or a closed terminal (`SIGHUP`), then
destroys the stack and closes the dev sidecar, which stops its workerd. Ctrl+C
during the deploy or the readiness wait stops at once and destroys what was
already deployed. Section 10 says what each way of ending leaves.

## 9 Screenshots for a pull request

```sh
pnpm --filter @pourover/infra exec playwright install --only-shell chromium
pnpm shots
```

`pnpm shots` runs `apps/infra/test/browser/shots.ts`. It checks Playwright's
runner and launches Chromium first, and without either fails at once, before any
deploy, with the command that installs it. It deploys the stack under the stage
`browser-shots`, runs Playwright with `POUROVER_BROWSER_SHOTS_DIR` set to the
repository's `shots/` folder, and then destroys the stack. With that variable
set, `playwright.config.ts` runs only the cases tagged `@shot` (`SHOT` in
`fixtures.ts`), and the `shoot` fixture writes each screenshot there, full page
and without Effect UI's DevTools overlay, which `fixtures.ts` hides from every
screenshot and leaves out of every axe scan, as `<width>-<screen>.png`, the
names `pnpm pr-media` and `AGENTS.md` "Pull requests" expect. `shotName.ts`
refuses any width but 390 and 1440 px and any screen name that is not
kebab-case. The command first deletes the `.png` files of that shape already in
`shots/`. On success it prints each file it wrote. When a case fails, none was
written, or the run is stopped, it deletes the files of that shape again and
says how many, so `shots/` never holds a partial set that reads as this
commit's. `shots/` is ignored by git. The screenshots come from Vite's dev
server, not the client build `test:browser` also serves: the screens are the
same code, and the build would add a `vite build` and a second Worker to every
run, so `pnpm shots` sets no `POUROVER_BROWSER_BUILT_APP_URL` and runs no
`built` project. A screen that needs a signed-in user or onboarding progress
gets it from the case's own fixtures.

`apps/infra/test/browser/shot-cases.test.ts` runs in `pnpm check`. It parses
every spec file and fails when a screenshot is taken outside a case tagged
`@shot`, or with `page.screenshot` instead of `shoot`, or when two cases name
the same screen, so a new screenshot cannot be left out of `pnpm shots`, or
overwrite another, unseen. It also checks the file-name rule. It reads direct
calls in `*.spec.ts` files only: a computed member such as `page["screenshot"]`,
an alias of `shoot`, a screenshot taken in a helper module, a tag set on
`test.describe` and a screen name that is not a string literal pass it unseen.

## 10 What the commands need and leave

`dev:local` needs Node and this checkout's `pnpm install`. `pnpm shots` also
needs Chromium's headless shell (section 9). Neither needs Docker, an account or
a secret. A first `pnpm` command in a new `HOME` verifies pnpm itself against
the npm registry, so that one call needs the network.

Each command holds its stage, `browser-dev` or `browser-shots`, with a lock
file, `apps/infra/.alchemy/<stage>.lock`, and keeps everything Alchemy writes
for it in its own folder, `apps/infra/.alchemy/<stage>/`: state, logs, bundles
and workerd's local storage. The lock records the command's process, its command
line and the process groups below it, each with its leader's start time:
Alchemy's dev sidecar, which holds workerd, and for `pnpm shots` Playwright's
runner. The `ps` it reads them with runs in the command's own group, so it is
never recorded. That group is the terminal's, so a Ctrl+C can cut a reading
short; a reading counts only when `ps` exited 0 and listed the command's own
process, and any other reading fails the step. It copies the shape of the proof
tool's heavy-run lock (`tools/proof/src/HeavyRunLock.ts`), takeover included:
two runs that find the same ended lock both move it aside and compare it with
what they judged, so one holds the stage and the other is refused with
`StageInUse`. `browser:clean` moves the lock aside and compares it the same way
before it clears anything, so it leaves a run that took the stage over in the
meantime alone.

- **A second run of the same command** is refused before it deploys, with
  `StageInUse` and the first run's process, start time and URL.
- **`pnpm shots` while `dev:local` is up**, or the reverse, runs beside it: the
  two use different stages, folders and workerd processes, and each Worker takes
  the next free port. **`test:browser`** uses its own stage, `test_$USER`, in a
  folder of its own under the OS temp folder (section 2), which neither command
  touches, so it can run beside either (read from the code, not run side by
  side). `dev:local` and `pnpm shots` keep their storage under
  `apps/infra/.alchemy`, so a disk busy with other writes can still stall them.
- **Ctrl+C, `SIGTERM` or a closed terminal**, at any point, destroys the stack,
  stops the stack's workerd and Playwright, and removes the stage's folder and
  lock, and `apps/infra/.alchemy` itself when nothing else is in it. A closed
  terminal is handled by `interruptOnHangup`, the proof tool's own
  (`tools/proof/src/interruptOnHangup.ts`).
- **A failed deploy, readiness wait or case** ends the same way, and exits 1
  with the cause.
- **`SIGKILL`** runs no clean-up. The sidecar's workerd keeps running, the
  folder and lock stay, and so do the screenshots a killed `pnpm shots` had
  written to `shots/`; Playwright's runner and Chromium end by themselves. Each
  command prints at start the one command that clears them,
  `pnpm --filter @pourover/infra browser:clean`. The next run of the same
  command clears them too: it finds the lock's process gone and stops each
  recorded process group that still has a member and whose id no live process
  holds with another start time than the one recorded. A live leader is then the
  run's own. A group whose leader has gone is stopped only when every member's
  command line names this checkout: Linux gives no new process the id of a group
  that has a member (fork(2)), but an emptied group's id can come round to a
  later program's group, whose leader has also gone. Each such group goes with
  everything below its leader, whatever its group, Chromium below Playwright's
  runner included. It then removes the folder and, for `browser-shots`, the
  `<width>-<screen>.png` files in `shots/`, and nothing else there, and says
  what it found, with one line for each group it left running and why, so you
  can check it with `ps -o pid,pgid,lstart,args -g <group>`. A lock written
  before groups carried a start time names bare ids, which it does not signal:
  it prints them on one line for you to check. The process table is read before
  the lock is touched, so a reading that Ctrl+C cuts short, or that fails,
  leaves the lock and folder for the next run; while the lock's holder cannot be
  read, the stage counts as in use, never as ended. Once the clean-up has the
  table it runs to the end uninterruptibly; each group takes at most 5 seconds.

Alchemy's deploy and destroy send usage data to `https://otel.alchemy.run`
unless one of `ALCHEMY_TELEMETRY_DISABLED`, `DO_NOT_TRACK` or `NO_TRACK` is set,
or `telemetry-disabled` under `ALCHEMY_HOME` (default `~/.alchemy`) holds `true`
(`repos/alchemy/packages/alchemy/src/Telemetry/Attributes.ts:122-134`). It sends
spans and metrics with a user id it writes to `id` under `ALCHEMY_HOME`, the
repository's root commit, hashes of the origin URL and the branch name, and the
host's OS, architecture, CPU count and memory (`Attributes.ts:149-175`). These
commands set none of the variables, as `test:browser` sets none; set one in your
shell to opt out.
