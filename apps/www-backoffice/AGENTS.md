# www-backoffice agent notes

This is a Foldkit app. Read [`FOLDKIT.md`](../../FOLDKIT.md) at the repository
root and [`apps/www-app/AGENTS.md`](../www-app/AGENTS.md) before writing any
code here. That file's overrides of `FOLDKIT.md` bind every `apps/www-*` app,
this one included.

## This app

- **Purpose.** The owner's backoffice: it shows the signed-in owner and creates
  employee accounts through `BackofficeApi` on the private BackofficeGateway.
  `docs/guides/authentication.md` section 12 has the whole path.
- **Service.** `src/service/BackofficeSession.ts` owns every request: the
  `BackofficeApi` client, the magic link and sign-out on `/api/auth/*`. The root
  Block owns interaction state only. The browser never reads or stores the
  Access assertion or a session token; the browser's own cookies travel with
  each `fetch`.
- **One Block.** The app has one screen, so the root Block owns the session,
  login and employee form state. Split a child Block out when a second screen
  arrives.
- **Pull requests.** A PR that changes a screen here shows it in its description
  at 390 and 1440 px, with a video for an interaction (root `AGENTS.md`, "Pull
  requests").
