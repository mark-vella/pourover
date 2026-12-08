# www-app agent notes

This is an Effect UI app, built on the `effect/ui` modules of `effect`. Read
Effect UI's own guide, the section "Building user interfaces with `effect/ui`"
of [`repos/effect/LLMS.md`](../../repos/effect/LLMS.md) and the topic guides it
links, before writing any code here. The departures
`apps/www-backoffice/AGENTS.md` lists bind this app too: namespace imports by
subpath, no `#alias` imports, `restore: false` on every component, no kit popup
and no inline style, and `BrowserRuntime.runMain` in `src/entry.ts` with only
platform and Service Layers provided there. The sections below add what this app
needs on top of them.

## Where things live

- **Root.** `src/App.ts` is the root component. Its Model is the session,
  `LoggedOut | LoggedIn`, each holding the route its shell shows, the address
  the Router held when the root last took a route from it, and the notice or the
  actor. `appProps` reads the Router's address and the session once at start
  through `AuthSession.current`; a failed check starts signed out. `head` gives
  the document title from the shown route.
- **Shells.** `src/LoggedOut.ts` holds the home page, the login page and the
  404; `src/LoggedIn.ts` holds the navigation with sign-out, the onboarding and
  account pages and the 404. Each page is a bound child of its shell (below).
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
  progress watch and the reset token.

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
  (`repos/effect/packages/effect/src/ui/Command.ts:1356-1359`). A kept page
  hears later routes through its own `Router.subscription`. Each page is a bound
  child (`children` on the shell's definition, placed with
  `h.children.<name>()`;
  `repos/effect/ai-docs/src/90_ui/02_composition/50_bound-children.ts:16-27`). A
  bound child starts with its parent, so the shell binds a page only once its
  route has been shown: its Model holds the address each page was first shown
  at, set in `init` or from `onPropsChange`, which `update` sees before the
  shell renders the new route
  (`repos/effect/packages/effect/src/ui/Component.ts:2846-2849`). The page's
  props are that address and never change, so it starts as it did when the shell
  wrote it inside the snapshot's `h.keepAlive`. While another page shows, the
  kept page's nodes are removed, so only what its Model holds survives: every
  field the pages draw takes its value from the Model (`src/App.play.test.ts`,
  "a sign-in in flight still lands on onboarding when the visitor opens the home
  page meanwhile"; `src/App.browser.test.ts`, "the progress watch").
- **Every signed-in landing starts the workflow.** `LoggedIn`'s `init` sends
  `StartOnboarding` when it lands anywhere but the onboarding page, which sends
  its own the first time it is placed. A repeated start records nothing. Only a
  lost session is told; the shell then signs the client out to the login page.
  Every other failure of the shell's start is logged as
  `Onboarding start failed` with `userId` and `error`, at ERROR for
  `OnboardingForbidden` and at WARN for an outage, and dropped
  (`src/App.play.test.ts`, "a signed-in visit to /account whose start fails with
  $failure._tag logs it and stays").
- **The address is made readable before the Router reads it.** The snapshot's
  Router died on an address whose path does not decode, and its message held the
  whole address, a reset token included, so `src/router.ts` escapes such a path
  as it is written first, and it opens the 404. `effect/ui`'s routes read such a
  path as the 404 themselves (`src/routes.test.ts`, "addresses whose path does
  not decode"), and a memory Router started at `/%zz` shows the 404 without the
  rewrite (measured once on 2026-12-08, not in a test), so the rewrite may now
  be dead code; whether the browser Router needs it is not measured, and it
  stays until a test shows it can go.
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
  - A search value with broken percent-encoding is left out of the route, and
    the Router writes the address back without its key:
    `/reset-password?token=%zz` opens the reset page that asks for a new link,
    at `/reset-password`. A key with broken percent-encoding, such as
    `/login?%zz=1`, is ignored. A path that starts with `//` reads as the path
    after it: `//login` opens the login page at `/login`. The routes before
    Effect UI read both so, and the snapshot of Effect UI opened the 404 for
    both (`src/App.play.test.ts`, "a reset link whose token does not decode asks
    for a new link, and the address drops the token" and "a doubled leading
    slash opens the page after it, and the address drops the extra slash").
  - An in-app link to a path that does not decode opens the 404 in the app, with
    no page load; the snapshot of Effect UI left it to a full page load
    (`src/App.play.test.ts`, "a link to a path that does not decode opens the
    404 in the app, with no page load"). None of the app's own links is such a
    path.
  - The 404 names its path decoded and without a trailing slash.
  - An empty token prints back with its key: `/reset-password?token=` stays as
    written, where the routes before Effect UI printed `/reset-password`.
  - A path that does not decode, such as `/%zz`, shows in the address bar as
    written escaped, `/%25zz`, because `src/router.ts` makes it readable first;
    the 404 still names `/%zz` (`src/App.play.test.ts`). A broken reset path
    keeps its search, the token included, in the address, because `readableHref`
    escapes only the path; the app before Effect UI kept it too, because only a
    `ResetPassword` route cleared it (`src/App.play.test.ts`, "a reset link
    whose path does not decode opens the 404 and keeps its token in the
    address").
- **Navigation differs from the app before Effect UI in two ways.** Each is
  accepted.
  - A start that failed while the client landed off the onboarding route is
    retried by the onboarding page's own start when the page is first placed, so
    the client sees the working screen, not the failed one; the app before
    Effect UI sent one start and showed its failure on the onboarding page
    (`src/App.play.test.ts`, "a start that failed on the account page is retried
    when onboarding first opens, which shows the profile form").
  - A click on a link to the page already shown adds no history entry, as the
    browser treats a link to the address it shows; the app before Effect UI
    pushed a second entry
    (`repos/effect/packages/effect/src/ui/Router.ts:2467-2472`;
    `src/App.browser.test.ts`, "a click on the link to the page already shown
    adds no history entry").
- **A hot reload restarts the pages.** In development a hot reload saves state
  through the same restore as history, which skips a `restore: false` component
  (`repos/effect/packages/effect/src/ui/internal/stateRestore.ts:179-181`,
  `repos/effect/packages/effect/src/ui/html/internal/hotOn.ts:420`), so each
  page, the login page among them, starts again from `init` and its address.
  This is traced and no test pins it: a hot reload needs Vite's dev server.
- **Pull requests.** A PR that changes a screen here shows it in its
  description: each changed screen at 390 and 1440 px wide, and a video for an
  interaction, uploaded with `pnpm pr-media` (root `AGENTS.md`, "Pull
  requests").
