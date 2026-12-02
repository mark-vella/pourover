# www-backoffice agent notes

This is an Effect UI app. Read [`EFFECT_UI.md`](../../EFFECT_UI.md) at the
repository root, Effect UI's own guide at the pinned snapshot, before writing
any code here. Its departures from `EFFECT_UI.md` below, all but the DevTools
port, bind every `www-*` app; the www-app's `AGENTS.md` adds its own on top of
them and does not bind this app.

## This app

- **Purpose.** The owner's backoffice: it shows the signed-in owner and creates
  employee accounts through `BackofficeApi` on the private BackofficeGateway.
  `docs/guides/authentication.md` section 12 has the whole path.
- **Service.** `src/service/BackofficeSession.ts` owns every request: the
  `BackofficeApi` client, the magic link and sign-out on `/api/auth/*`. The root
  component owns interaction state only. The browser never reads or stores the
  Access assertion or a session token; the browser's own cookies travel with
  each `fetch`.
- **One component.** The app has one screen, so `src/App.ts` owns the session,
  login and employee form state, with its role files beside it: `model.ts`,
  `message.ts`, `command.ts`, `update.ts`, `view.ts` and `form.ts`. It has no
  links and no routes, so it mounts without a Router. Split a child component
  out when a second screen arrives.
- **Shared controls.** Fields, buttons and inputs come from `@pourover/ui-www`
  (`packages/ui/www`), which keeps the stored-field validation and the button
  and input attributes the apps had before Effect UI. Effect UI's kit writes
  other attributes and ids.
- **Pull requests.** A PR that changes a screen here shows it in its description
  at 390 and 1440 px, with a video for an interaction (root `AGENTS.md`, "Pull
  requests").

## Where Pourover departs from `EFFECT_UI.md`

- **Namespace imports by subpath.** Import Effect UI modules as namespaces of
  their own subpath, `import * as Html from "@effect/ui/html/Html"`, never from
  a barrel. The root lint rules want namespace imports of `@effect/*`, and the
  app's `allowed-packages` list names each browser module, so a test harness
  under `@effect/ui/testing` cannot reach browser code.
- **No `#alias` imports.** The guide's `#domain/*` subpath imports read as
  package names to `pourover-import-boundaries/allowed-packages`, which refuses
  them. Import app modules by relative path.
- **`restore: false` on every component.** History restore would start a
  reloaded page from a saved Model instead of from `init`.
- **No kit popup and no inline style.** `public/_headers` allows no `style`
  attribute, and Effect UI's popup kit parts and the Router's announcer write
  one. A view writes no `style`, and the app mounts no kit popup while that
  policy holds.
- **`BrowserRuntime.runMain` in `src/entry.ts`.** The entry launches the mount
  Layer with `@effect/platform-browser`'s runner, because `Effect.runFork` there
  would be a new run site that `pourover-effect-runtime/sanctioned-run-sites`
  refuses, and `runMain` logs a start-up failure's Cause
  (`effect/src/Runtime.ts:293-297`). It provides only the platform and the app's
  Service Layer; the component provides its own Command Layers with
  `Component.provide`.
- **DevTools on port 4775.** `vite.config.ts` gives `DevToolsVite.plugin` its
  own port, so the www-app's MCP server can run beside this one.
