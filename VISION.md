# Vision

Pourover is a starter for the C.A.F.E. stack: Cloudflare, Alchemy, Foldkit and
Effect. Foldkit joined Effect, and the web apps use its successor, Effect UI. It
ships one working product slice, email sign-in and a durable client onboarding
(`README.md`). The repository has no `LICENSE` file, and the owner has not yet
said which licence its code takes; `package.json` names MIT.

It runs on PlanetScale Postgres through Hyperdrive (`tmp/ARCHITECTURE_PLAN.md`,
"Database decision"). The Postgres database runs in Frankfurt, and the
Onboarding Worker's Durable Objects are created in the `eu` jurisdiction
(`README.md`). Not every service's region is known:
`docs/guides/personal-data.md` section 4 lists each processor and its region.
Every `www-*` app is built on Effect UI (`AGENTS.md`, "Effect UI web apps"). The
account-case retention values are engineering defaults agreed with the owner on
2026-11-05, not legal deadlines (`docs/guides/account-case-retention.md`).

## Who it is for

- The users of a template. The owner calls Pourover "a template repo" (the
  owner, 2026-10-21).
- Whoever changes it, a person or an agent. `AGENTS.md` holds the rules every
  change follows, and `.agents/skills/` gives the steps for common tasks.

On 2026-11-17 the owner set what "aligned with rat-stack" means for Pourover:
the same method (schema contracts, adapters outside the domain, a fence that
refuses, proof a reader can find), the same rule that durable state lives in an
Alchemy Domain model, and the same front door (a README with day-one steps, a
vision, a licence and a short rules file). Effect UI stays his choice. Today
there is no `LICENSE` file, `AGENTS.md` is not short, and users and sessions
live in Postgres through Better Auth. He decided the same day that `AGENTS.md`
is to be split into four files whose size may only fall.

## What it will not do

- Keep its application stages running. In this repository they are deployed to
  prove end to end that everything works, then torn down (the owner,
  2026-10-21). The stack that stays deployed is `PouroverGithub`, which holds
  the pull-request media bucket (`AGENTS.md`, "Pull requests"). On `prod`, the
  database is protected from deletion (`apps/infra/src/Database.ts`), and
  `docs/guides/account-case-retention.md` section 12 says never to destroy
  `prod` to roll back. This is how this repository is run, not a rule for a
  project started from it.
- Deploy on a schedule (the owner, 2026-11-17).
- Run tests in CI. CI runs format, lint and the type check, and every test suite
  runs on the developer's machine (`docs/guides/local-gate.md`, the owner's
  decision of 2026-11-16).

## What needs the owner's sign-off

These are among the rules that keep an action for the owner. Each holds only in
the scope its section gives, and the sections may hold others.

- A deploy, a destroy or a deployed test suite, only on the owner's word in the
  current conversation (`.agents/skills/proving-loop/SKILL.md` step 3;
  `docs/guides/local-gate.md` section 1).
- In the procedure that turns a stage's writers on, every census, every deploy
  and every change to the stage's `stageSettings` row
  (`docs/guides/account-case-retention.md` section 12).
- A change to a period of the auth retention sweep, in its own reviewed change
  (`AGENTS.md`, "Authentication, database, and access control";
  `docs/guides/authentication.md` section 8).
- A limit on the account being guessed at sign-in, which is not built
  (`AGENTS.md`, "Authentication, database, and access control").
- Releasing unattributed database grants with `releaseUnattributed`
  (`docs/guides/database.md` section 3).
- The three `pnpm client-maintenance` operations, which are the owner's runbook,
  and a point-in-time restore of a client's onboarding, which is the owner's own
  operation (`docs/guides/client-maintenance.md`, its opening and section 7).
- The decisions still open for the owner: D6, D11 and whether traces keep the
  client IP and user agent (`docs/guides/personal-data.md` section 5), the rule
  for a dormant verified account (section 3 there), and D13, how the owner
  verifies who asked for a deletion (`AGENTS.md`, "Durable onboarding
  workflows").
- A change to a departure from the Effect design skill, which binds until the
  owner changes it (`AGENTS.md`, "Effect design skill and anti-slop rules").

Other rules an agent keeps:

- An edit under `repos/` is a subtree update, unless explicitly asked
  (`AGENTS.md`, "Vendored Repositories").
- The Workers' compatibility date moves only on purpose, in its own change
  (`AGENTS.md`, the `compatibility` bullet under "Effect UI web apps").
- Never bypass a git hook, with `--no-verify` or `LEFTHOOK=0` (`AGENTS.md`,
  "Linting and formatting").
- Never ask the owner for a token in chat (`AGENTS.md`, "Pull requests").
- Never edit the vendored lint plugins or the Effect design skill in place
  (`AGENTS.md`, "Effect design skill and anti-slop rules").
- Never loosen, skip or reorder a test or a wait to get a pass
  (`.agents/skills/proving-loop/SKILL.md` step 3).
