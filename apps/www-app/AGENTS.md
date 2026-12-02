# www-app agent notes

This is an Effect UI app. Read [`EFFECT_UI.md`](../../EFFECT_UI.md) at the
repository root, Effect UI's own guide at the pinned snapshot, before writing
any code here. The departures `apps/www-backoffice/AGENTS.md` lists bind this
app too: namespace imports by subpath, no `#alias` imports, `restore: false` on
every component, no kit popup and no inline style, and `BrowserRuntime.runMain`
in `src/entry.ts` with only platform and Service Layers provided there. The
sections below add what this app needs on top of them.

## Where things live

- **Root.** `src/App.ts` is the root component. Its Model is the session,
  `LoggedOut | LoggedIn`, each holding the route its shell shows, the address
  the Router held when the root last took a route from it, and the notice or the
  actor. `appProps` reads the Router's address and the session once at start
  through `AuthSession.current`; a failed check starts signed out. `head` gives
  the document title from the shown route.
- **Shells.** `src/LoggedOut.ts` holds the home page, the login page and the
  404; `src/LoggedIn.ts` holds the navigation with sign-out, the onboarding and
  account pages and the 404. Each page is written inside `h.keepAlive` (below).
- **Routes and landings.** `src/routes.ts` holds `ApplicationRoute` and the
  helpers that read its search fields. `src/Landing.ts` decides, for each
  address, the route a shell shows and the address it replaces it with.
  `src/router.ts` builds the browser Router the entry provides.
- **Pages.** `src/pages/<route>/<Page>.ts`, one folder per route with the page's
  role files and tests beside it, and `src/pages/HomePage.ts`, a view function.
  `src/components/` holds view functions both shells use, such as the 404.
- **Services.** `src/service/` has two: `AuthSession` (Better Auth's
  `/api/auth/*` and `GET /api/me`) and `Onboarding` (the `ClientOnboardingApi`
  commands, with a 20-second deadline). `Onboarding.layerAt` also provides the
  `ClientOnboardingApi.Client` the progress watch reads, so both share one
  socket protocol. The account page reads the signed-in email through
  `AuthSession.signedInEmail`, Better Auth's `get-session` without a refresh,
  because `/api/me`'s `Actor` carries no email.
- **Tests.** `src/App.play.test.ts` drives the whole app on Effect UI's test
  host over the real onboarding model (`src/testing/hostedOnboarding.ts`);
  `src/App.browser.test.ts` mounts it on the browser host in happy-dom for the
  progress watch and the reset token; `src/golden.test.ts` compares every screen
  state's markup and title with the files under `src/testing/golden/`.

## What this app adds to the backoffice's departures

- **The root keeps the address its landing replaced.** A landing that carries
  state in the search, the reminder stop, the expired sign-in link or the reset
  token, replaces the address without it. The Router delivers that replacement
  to the root before the shell's pages render it, so the root leaves its Model
  as it is when the delivered address is its own redirect (`src/App.ts`,
  `ChangedRoute`). A page first placed after the replacement still starts from
  the address that carried the state.
- **Each page is kept alive.** The login page is one instance for `/login` and
  `/reset-password`, kept while the visitor is on another signed-out page, so a
  sign-in in flight still finishes and the reset page's notice survives the move
  to `/login`. The onboarding and account pages are kept while the client is on
  the other, so a draft, a step in flight and an unconfirmed command id survive.
  Every Command run ends with the instance that issued it
  (`repos/effect-ui/packages/ui/src/Command.ts:1376-1378`). A kept page hears
  later routes through its own `Router.subscription`.
- **Every signed-in landing starts the workflow.** `LoggedIn`'s `init` sends
  `StartOnboarding` when it lands anywhere but the onboarding page, which sends
  its own the first time it is placed. A repeated start records nothing. Only a
  lost session is told; the shell then signs the client out to the login page.
  Every other failure of the shell's start is logged as
  `Onboarding start failed` with `userId` and `error`, at ERROR for
  `OnboardingForbidden` and at WARN for an outage, and dropped
  (`src/App.play.test.ts`, "a signed-in visit to /account whose start fails with
  $failure._tag logs it and stays").
- **The address is made readable before the Router reads it.** The Router dies
  on an address whose path does not decode, and its message holds the whole
  address, a reset token included. `src/router.ts` escapes such a path as it is
  written first, so it opens the 404. The Router leaves a link it cannot read to
  a full page load, which comes through the entry again.
- **The Router neither scrolls, announces nor moves focus.**
  `BrowserRouter.layer` runs with `scroll`, `announce` and `focus` off: the
  announcer writes an inline `style` the policy refuses, and the pages move
  focus to their own headings and fields.
- **DevTools on port 4774.** `vite.config.ts` gives `DevToolsVite.plugin` the
  default MCP port; the backoffice takes 4775. The root `.mcp.json` points at
  this app's server.
- **The Router decides some addresses.** These are accepted, each pinned by a
  test in `src/routes.test.ts` unless another file is named:
  - A trailing slash is dropped: `/login/` reads as `/login`, and the Router
    writes the address back without it.
  - A search with broken percent-encoding, such as `/login?stop-reminders=%zz`,
    and a path that starts with `//` open the 404 page.
  - The 404 names its path decoded and without a trailing slash.
  - An empty token prints back with its key: `/reset-password?token=` stays as
    written, where the Foldkit routes printed `/reset-password`.
  - A path that does not decode, such as `/%zz`, shows in the address bar as
    written escaped, `/%25zz`, because `src/router.ts` makes it readable first;
    the 404 still names `/%zz` (`src/App.play.test.ts`). A broken reset path
    keeps its search, the token included, in the address, because `readableHref`
    escapes only the path; the Foldkit app kept it too, because only a
    `ResetPassword` route cleared it (`src/App.play.test.ts`, "a reset link
    whose path does not decode opens the 404 and keeps its token in the
    address").
- **Navigation differs from the Foldkit app in three ways.** Each is accepted.
  - A start that failed while the client landed off the onboarding route is
    retried by the onboarding page's own start when the page is first placed, so
    the client sees the working screen, not the failed one; the Foldkit app sent
    one start and showed its failure on the onboarding page
    (`src/App.play.test.ts`, "a start that failed on the account page is retried
    when onboarding first opens, which shows the profile form").
  - An in-app link to a path the routes cannot read is a full page load, so the
    gateway sees a new document request and `GET /api/me`, and a draft is lost
    (`repos/effect-ui/packages/ui/src/Router.ts:2231-2232`;
    `src/App.play.test.ts`, "a link the routes cannot read is left to a full
    page load, which the app's Router makes readable"). None of the app's own
    links is such a path.
  - A click on a link to the page already shown adds no history entry, as the
    browser treats a link to the address it shows; the Foldkit app pushed a
    second entry (`repos/effect-ui/packages/ui/src/Router.ts:2236-2241`;
    `src/App.browser.test.ts`, "a click on the link to the page already shown
    adds no history entry").
- **A hot reload restarts the pages.** In development a hot reload saves state
  through the same restore as history, which skips a `restore: false` component
  (`repos/effect-ui/packages/ui/src/internal/stateRestore.ts:180-183`,
  `repos/effect-ui/packages/ui/src/html/internal/hotOn.ts:388`), so each page,
  the login page among them, starts again from `init` and its address. This is
  traced and no test pins it: a hot reload needs Vite's dev server.
- **Pull requests.** A PR that changes a screen here shows it in its
  description: each changed screen at 390 and 1440 px wide, and a video for an
  interaction, uploaded with `pnpm pr-media` (root `AGENTS.md`, "Pull
  requests").
