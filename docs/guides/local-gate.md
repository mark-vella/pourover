# Local test gate

CI runs format, lint and the type check, and no tests. Every test suite runs on
the developer's machine. The owner decided this on 2026-11-16 and settled how on
2026-11-17: one command runs `pnpm check` and the long suites on a clean commit
and writes a receipt. The pre-push hook runs three jobs: it refuses a pushed ref
whose commit has no passing receipt, then runs `pnpm check` on the working tree,
then, when the push carries a tag, runs the shared scenarios' full mode (section
7).

## 1 Where each check runs

| Check                                                                                   | Where                                     |
| --------------------------------------------------------------------------------------- | ----------------------------------------- |
| `pnpm lint:write` and `pnpm fmt:write` on staged files, fixes restaged                  | pre-commit                                |
| A passing local run for each pushed ref (`pnpm proof verify --pushed --remote <name>`)  | pre-push, first                           |
| `pnpm check` on the working tree                                                        | pre-push, second                          |
| The shared scenarios' full mode (`pnpm test:scenarios:full`), when the push has a tag   | pre-push, third (section 7)               |
| `pnpm check`, then `test:postgres`, `test:grants-local` and `test:local`, on the commit | `pnpm proof run local`, by the developer  |
| `pnpm fmt`, `pnpm lint` and `pnpm typecheck`                                            | CI (`.github/workflows/ci.yml`)           |
| `test:browser`                                                                          | by hand (section 2 of `browser-tests.md`) |
| The deployed suites (`test:deployed`)                                                   | by hand, on the owner's word              |

`pnpm check` is format, lint, Knip, the type check, `auth:check`, the proof
plan's check and every package's `test` (`package.json`). The receipt says it
passed on the pushed commit. The hook runs it again on the working tree because
a commit that changes only Markdown keeps its parent's receipt, and that
Markdown's format still needs checking. The pre-push jobs run in order and stop
at the first failure (`piped: true` in `lefthook.yml`), so a missing receipt
fails in about a second.

## 2 Run the long suites

The run starts its own PostgreSQL 18 for the two Postgres suites, through
Alchemy's Docker resources (`tools/proof/src/ProofPostgres.ts`), so it needs
Docker running and nothing else:

```sh
pnpm proof run local
```

Run the command on each commit you will push as the tip of a ref, after its last
commit, or, for a stack you push whole, on its top (section 3). It took 43m 0s
on 2026-11-17, on Oxlint 1.88.0 with `oxlint-tsgolint` 7.0.2004, nearly all of
it `test:local`. `pnpm check --force`, the first suite, took 1m 8s of it at a
load average of 10 to 13, where it took 12 seconds before the run forced it,
with Turbo's cache warm. An agent starts the run in the background and pushes
when it ends.

The server is the stack of Alchemy's `examples/docker-postgres` example
(`repos/alchemy/examples/docker-postgres/alchemy.run.ts:24-56`): a
`Docker.RemoteImage` of `postgres:18` and one `Docker.Container`, with trust
authentication and a `pg_isready` health check, deployed and destroyed through
Alchemy with in-memory state. The container is named `pourover-proof-<stage>`,
after the run's stage, so two worktrees never share one. It publishes port 5432
on `127.0.0.1` only, at a port Docker picks, and keeps its data in a tmpfs, so
nothing outlives it. The image creates `backend_test` for the backend suite,
whose URL the run passes as `POUROVER_TEST_POSTGRES_URL`; the grants suite gets
`postgres`, whose `public` schema it drops, as `AUTH_GRANTS_LOCAL_ADMIN_URL`.
The run prints the container, its port and the id of the image it runs, and
removes the container when it ends: passed, failed or interrupted with Ctrl-C,
SIGTERM or SIGHUP (`tools/proof/test/LocalRun.test.ts`, "runLocal with
Postgres", and `ProofPostgres.docker.test.ts`). On a machine without
`postgres:18` it says so and pulls it first, with a line every 30 seconds while
the pull runs; Ctrl-C stops the pull. While Docker makes the container, an
interrupt waits for it, and the run says so, then removes it. Each Docker step
has a deadline (`dockerDeadlines` in `ProofPostgres.ts`): 10 seconds for Docker
to answer or list containers, 10 minutes for the pull, 2 minutes to make the
container and 1 minute to remove it or a leftover. A step past its deadline
fails the run, except a leftover's removal, so a Docker that never answers
cannot make it ignore Ctrl-C (`tools/proof/test/ProofPostgres.test.ts`, over a
stand-in Docker). Alchemy's runtime folder for the stack is a temporary folder,
so the run leaves no `.alchemy` folder behind.

A variable you set yourself wins. For each of the two that the shell sets, the
run uses your value and says so (`proof: ... as set in your environment`); it
starts a server only for the ones left unset, and none when both are set. So a
Postgres of your own works as before, on any port and name.

Without Docker the run stops before the lock and any suite, writes no receipt,
and says how to go on: start Docker, or set the two variables. That is the same
outcome as a missing Postgres before. A run killed with SIGKILL leaves its
container. Each container carries its runner's process id
(`pourover.proof.runner`) and the world that id belongs to
(`pourover.proof.world`). On Linux the world is the kernel's boot id and the
runner's process-id namespace, both read from `/proc` without privilege; on
macOS it is the boot session (`sysctl kern.bootsessionuuid`), because macOS has
no process-id namespaces and Docker Desktop's daemon serves the host's
processes. Before it starts its own, the next run looks only at containers that
carry both that label and Alchemy's `alchemy::stack=PouroverProofPostgres`. It
removes one only when the world matches its own and the runner no longer exists,
as the heavy-run lock judges its holder (section 4), and names each one it
removes. One Docker daemon serves every namespace and machine that reaches its
socket: a dev container or toolbox on the host's socket, two WSL distributions
on one Docker Desktop, or a remote `DOCKER_HOST`. A container from another
world, or with no world, may belong to a run that is still going, so the run
keeps it and prints the `docker rm -f <id>` that removes it. Where neither world
can be read, it removes nothing. A runner label that is not a process id is kept
and named the same way. A container whose runner is still running is kept and
named without the command, because it may be a live run's, though its id may
also have passed to an unrelated process. A leftover the run cannot remove never
fails it: when two runs start over one leftover, Docker answers the second that
its removal "is already in progress", and that run names the container with its
`docker rm -f <id>` and goes on (`tools/proof/test/ProofPostgres.test.ts`, over
a stand-in Docker).

To run one Postgres suite alone on the same server the run starts, use the run's
start-up entry. It starts the server, runs one command with both variables set,
and removes the server when the command ends or on Ctrl-C. Each start makes a
stage of its own, as a run does, so two at once in two terminals get two
containers:

```sh
node tools/proof/test/support/withPostgres.ts \
  pnpm --filter @pourover/backend test:postgres
```

The grants suite runs the same way, with `CI=1`, which the run sets for every
suite:

```sh
CI=1 node tools/proof/test/support/withPostgres.ts \
  pnpm --filter @pourover/infra test:grants-local
```

Or set the variable to a disposable server of your own and run the suite
directly.

`tools/proof`'s Docker cases need a daemon, so its `test` script, and with it
`pnpm check`, leaves them out. Run them with
`pnpm --filter @pourover/proof test:docker`.

What the run does, in order (`tools/proof/src/LocalRun.ts`):

1. It reads `HEAD`'s reflog for step 6, and refuses to start where `HEAD` keeps
   none (section 6). It refuses a tree that git reports as different from
   `HEAD`, and names each path, because the receipt describes one commit. It
   reads two things.
   `git status --porcelain --untracked-files=all --ignore-submodules=none` runs
   with `core.fsmonitor=false`, so `status.showUntrackedFiles`, an fsmonitor and
   a submodule's `ignore` setting do not hide a change from it.
   `git ls-files -v` lists the entries marked assume-unchanged or skip-worktree,
   whose edits `git status` does not compare. A sparse checkout marks each file
   it leaves out skip-worktree, so it is refused until
   `git sparse-checkout disable`. `LocalRun.test.ts` has a case for each of
   these. Section 6 lists what git does not report.
2. It refuses to start when a suite's configuration is missing and the run
   cannot supply it, and names it. No suite is skipped. When it must start
   Postgres, it checks that Docker answers and stops here if not.
3. It takes the machine's heavy-run lock (section 4), then starts Postgres for
   the variables left unset, as above.
4. It runs the suites one after another, `pnpm check` first, then the two
   Postgres suites, which take seconds, then `test:local` with `--maxWorkers=2`,
   two files at a time (`localWorkers` in `tools/proof/src/LocalRun.ts`, section
   4). Every suite gets one stage made for the run,
   `ALCHEMY_TEST_STAGE=test_<user>_<8 hex>`, with `CI=1` and `NO_DESTROY`
   cleared; `test:grants-local` names its own stage, `grantslocal`, and keeps
   it. It stops at the first suite that fails.
5. It runs `pnpm check --force`, so Turbo runs every task again instead of
   replaying a pass from this worktree's `.turbo/cache`: a test can read a file
   its task does not hash, such as the root `.oxlintrc.json`, which
   `import-boundaries-lint.test.ts` copies, so a replayed pass could cover a
   failing test. It passes when it exits 0. For the three Vitest suites it reads
   each JSON report. Such a suite passes only when it exits 0, reports at least
   one file, and every file and every test passed. A skipped or `todo` test
   fails the run.
6. It checks that `HEAD` is the commit it started on, that the reflog
   `git log -g HEAD` prints gained no entry since step 1 and still holds the
   entry that was newest then, and makes step 1's tree check again, then writes
   the receipt and prints the wall time and the five slowest files. A switch to
   another branch and back, or a `git stash`, during the run or the wait for the
   lock adds a reflog entry though `HEAD` and the tree end as they began, so the
   run refuses and prints the entries (`LocalRun.test.ts`). So does a
   `git checkout` of the branch already checked out, which git also records. A
   `git gc`, `git maintenance run` or `git reflog expire` in any worktree of the
   clone prunes old entries, and the run still passes. When pruning takes the
   newest entry too, the run cannot see what came after it, so it refuses and
   names that entry. An expiry of `HEAD`'s reflog alone can hide a switch away
   and back (section 6).

A failed or interrupted run writes nothing. The runner is the only writer of a
receipt (`writeReceipt` in `LocalRun.ts` is not exported).

Ctrl-C, SIGTERM and SIGHUP, which a closed terminal or SSH session sends, all
interrupt the run (`interruptOnHangup.ts` adds SIGHUP to the two that
`NodeRuntime.runMain` handles). The runner then reads the process table, sends
SIGTERM to every process below the running suite and to the suite's process
group, and SIGKILL to what is left after 30 seconds (`stopTree` in
`processes.ts`). It reads the table because a suite's group does not hold all it
started: Alchemy's local sidecar runs workerd in a group of its own
(`repos/alchemy/packages/alchemy/src/Local/RpcSpawner.ts:160-166`). When the
table cannot be read, it says so and stops the suite's group only. Then it
prints its stage and the command that removes the stage's Alchemy local state
(below), removes its temporary folder and releases the lock. A SIGHUP while it
stops, after a first SIGHUP, SIGINT or SIGTERM, changes nothing: a listener that
ignores SIGHUP is added when the runner starts, where Node's default would end
the runner and leave the suite running (`killed-run.test.ts`, "hangs up while it
stops after", one case for each first signal). Measured on 2026-11-17: a real
run hung up, and another stopped with Ctrl-C, while `test:local` had workerd
running, each exited in about a second, and 5 seconds later no process carried
its stage. SIGKILL cannot be caught. A run killed that way leaves its suite
running until the suite ends, and the lock stays live while it runs (section 4).

An interrupted run, like a killed one, leaves the Alchemy local state of its
stage under `apps/infra/.alchemy/state/<stack>/<stage>`, because no suite tore
its stacks down. A later run does not read it: each local test reads only the
stage it deployed to (`Test.defaultStage()` in `client-maintenance.test.ts` and
`resolvedWorkers.ts`). Before that, one half-deployed leftover failed a later
run of `client-maintenance.test.ts` (measured on 2026-11-17). Remove the stage's
folders after an interrupted run, so they do not pile up:
`rm -rf apps/infra/.alchemy/state/*/<stage> apps/infra/.alchemy/bundles/*-<stage>-*`.
An interrupted run prints that command with its own stage. A killed run prints
nothing; its stage is the one in its last `proof: <suite> (stage <stage>)` line.

## 3 The receipt

A receipt is `<key>.json` under `pourover-proof/local/` in the git directory
every worktree of the clone shares (`git rev-parse --git-common-dir`), outside
every working tree. The key is a SHA-256 of the commit's tree listing, each path
with its mode and blob id, leaving out `docs/` and every `*.md` path
(`tools/proof/src/ReceiptKey.ts`). Every git command the tool runs sets
`GIT_NO_REPLACE_OBJECTS=1` (`tools/proof/src/Git.ts`), so a `refs/replace` ref
cannot put another commit's tree in place of the one git pushes
(`LocalVerify.test.ts`). A commit that changes only Markdown keeps its parent's
receipt, and a change to any other file needs a new run. Some tests do read
Markdown, such as `tools/citations/test/docs.test.ts`; the pre-push hook still
runs them, in its `pnpm check` on the working tree (section 1). Two commits with
the same tree outside Markdown share one receipt, whichever worktree ran it.

`pnpm proof verify --pushed --remote <name>` reads git's pre-push lines on stdin
and the name or URL of the remote, which lefthook passes as `{1}`
(`lefthook.yml`). Each line names a ref the push updates. A deleted ref needs
nothing. Every other ref needs a passing receipt for the commit it points at,
unless that commit is already the tip of a ref on the destination: the commit
one of the destination's remote-tracking refs points at, when the destination is
a configured remote, or the commit git reports a pushed ref has on the
destination now (`tools/proof/src/LocalVerify.ts`). A commit below such a tip is
checked, and so is a commit that only another remote holds. For each commit
left, verify recomputes the key. The commit passes when a passing receipt has
its own key, or when it is covered: another ref of the same push points at a
commit that has it as an ancestor (`git merge-base --is-ancestor`) and has a
passing receipt with that commit's own key. The owner decided on 2026-11-19 that
one run at the top covers a stack he merges whole. So a stack pushed in one push
needs one run, on its top. Covering is bounded:

- Only a commit pushed in the same push covers. A tip the destination already
  has, and that the push does not name, covers nothing below it, because its
  remote-tracking ref can be stale, such as a merged top branch deleted on the
  destination and not pruned here. One the push names again covers with its own
  receipt, as any pushed commit does. So a lower layer pushed after its upper
  layer went, a ref split off at an earlier commit, and a ref forced back below
  its tip each need a run on their own commit.
- The covering commit needs a receipt of its own. A descendant covered only by a
  commit above it covers nothing, so the receipt is always for the top's own
  tree.
- A commit that is not an ancestor, such as one on a side branch pushed in the
  same push, covers nothing.
- A lower layer is covered only if its top lands in the same push. git decides
  which refs it updates after the pre-push hook passes, and a push that is not
  atomic, such as `gh stack push`, can land a lower branch while git or the
  server refuses its covering top, for example because the destination's top
  holds a commit this clone lacks. The lower branch then sits on the remote,
  covered by a run on a top the remote never received. So push a stack with
  `git push --atomic`, which lands every ref or none (git refused both refs when
  the top was refused, measured on git 2.56.1). The hook is not told whether a
  push is atomic, so when a descendant covers any pushed commit its pass output
  ends with a line saying so.
- A receipt whose key no longer matches its commit, because a non-Markdown file
  changed since the run, covers nothing, and a run on a tree with changes that
  are not committed writes no receipt at all (section 2).

What a covered layer has not proven: the run tested the top's files, never the
layer's own. A test that a later layer fixes, a file a later layer adds that the
run needed, or a file the layer adds and a later layer deletes, which no run
ever saw, passes the gate in the lower layer. A covered layer is proven only as
part of the stack above it, and merging it alone, or first, merges code no run
tested. That is what the owner accepted by merging stacks whole; split a stack
or merge one layer alone only after a run on that layer's commit. When no
receipt covers a commit, verify refuses the push and names the pushed
descendants it checked:

```text
proof: no passing local run for <sha> (receipt <key>.json, looked for at
<git dir>/pourover-proof/local/<key>.json). No commit pushed with it has it as
an ancestor and a receipt of its own. Run: pnpm proof run local on that
commit, or on a descendant of it that you push in the same push, then push
again.
```

When it passes, it prints one line for each pushed commit it checked, with the
refs that name it, naming its own receipt or the descendant whose receipt covers
it, and that the covered layer has not run alone.

When the destination ref is not a branch or a tag, the message names it and says
that the gate needs a receipt for it all the same. A ref whose commits hold no
source tree, such as one under `refs/notes/`, can never have one, so the gate
refuses its push.

`pnpm proof verify` with no flag checks `HEAD`.

A receipt stays outside the tree. `pnpm proof run local --record` also writes a
run record into the tree after the receipt:
`docs/proof/runs/<date>-<commit>-<levels>.json`, with the commit, each suite's
level and host, and one entry for each test Vitest reported, with its result. It
may also hold `fileTimings`, one entry for each Vitest file: its import,
`beforeAll`, tests and `afterAll` time, from
`tools/proof/src/HookTimingReporter.ts`. That is optional telemetry. No check
reads it, and a run whose timings file is missing or does not decode writes the
record without it and prints why, and the five slowest files the run prints rank
by that whole time when a file has one. The runner writes the record as a
partial file and renames it into place, as the receipt is written; a write that
fails removes its partial file, and the next write removes one a killed run
left, which `.gitignore` keeps out of the clean-tree check. It removes an older
record only once one newer record ran every file it ran, so a test retitled
since leaves no entry behind and a file run alone keeps the others' record. A
record that ran a file since renamed or removed stays until a person removes it,
because no newer record can run that file. It writes `docs/proof/plan.md` again
and leaves both uncommitted. `docs/` is outside the key, so the commit that adds
them keeps the receipt. `pnpm check` decodes every record, and refuses one whose
commit is not an ancestor of `HEAD`, that was recorded on a dirty tree, that ran
a file its commit does not hold, that holds no blob for a file it ran or for a
file the plan guarded at its commit, or whose blobs are not the ones at its
commit (`AGENTS.md`, "The proof plan"). It reads those guards from the plan as
it stood at the record's commit, so a guard added later keeps an older record.
That stops a mistake, not a forger: a record typed by hand still passes when it
names a real commit of this history and, for each file it ran and each file the
plan guarded there, the blob id git holds at that commit. A rebase moves a
record's commit out of the history, so run and record again after one.

## 4 One heavy run at a time

`test:local` starts many workerd processes, and one parallel run on a busy
machine failed a timing case that passed alone. So a run takes one lock for the
user, `$XDG_STATE_HOME/pourover-proof/heavy-run.lock` (by default
`~/.local/state/pourover-proof/heavy-run.lock`), whichever clone or worktree it
starts in. The lock holds the run's process id, and while a suite runs, that
suite's process group (`tools/proof/src/HeavyRunLock.ts`). A second run prints
who holds it and waits; Ctrl-C stops it. A held lock counts as live while the
runner's process or the suite's process group exists, and while its file is
younger than 60 seconds, which covers a lock being written and one written by an
earlier version of the runner that kept no process id. A run paused by a
suspended laptop keeps its lock, because its process still exists.

A lock that is not live is taken over: the waiter moves the file aside, checks
that what it moved is the lock it judged dead, puts any other lock back, and
then creates its own, so of two waiters only one takes it. Two waiters on one
dead lock hold it one after another in the lock test, and a run after a reboot
took over the lock the rebooted run had left. Three or more waiters can break
this. A waiter that moved the other's new lock aside leaves no file until it
puts the lock back, and a third run that tries in that moment creates its own.
The run whose lock was moved has then lost it. It prints so when a suite starts
or ends and when it finishes, the waiter that could not put the lock back says
so too, and the two runs go on side by side. An earlier version of the lock test
with four waiters on one dead lock did this in 1 of 20 runs on 2026-11-17, at a
load average of about 5. It needs three runs started while a dead lock lies
there. Two runs side by side can fail a timing case, but a receipt still needs
every suite to pass. If one of the two then fails, run it again after the other
ends.

Inside the run, `test:local` runs two files at a time, `--maxWorkers=2` from
`localWorkers` in `tools/proof/src/LocalRun.ts`, and the receipt records it as
that suite's `workers`. Its slow files mostly wait on Domain's timers, leases
and backoffs rather than on the processor, so two can share the machine
(inferred from the case names, not measured). Vitest hands each free worker the
next file in the order `longestFirst` gives it
(`tools/vitest-config/src/longestFirst.ts`). When Vitest's results cache,
`node_modules/.vite/vitest/<hash>/results.json`, holds every file, that order is
Vitest's own: files that failed last time first, then the longest by the last
run's times (`vitest@5.0.5` `dist/chunks/index.1TqnEahn.js:7781-7809`). When the
cache misses a file, as in a fresh worktree, the files named by
`slowestLocalFiles` in `apps/infra/vitest.config.ts` start first, in that order,
and Vitest orders the rest. That list ranks files by their test spans in the
local gate's receipt of 2026-11-22, which leave out each file's import and
`beforeAll`. `apps/infra/test/node/local-file-order.test.ts` fails when a listed
name no longer names a file; refresh the list by hand after a change makes a
listed file much shorter or longer. The suite's own script stays
`vitest run --dir test/local`, so a run by hand takes the quarter of the cores
every workspace's Vitest config gives it
(`tools/vitest-config/src/workerShare.ts`). The width changes nothing above: the
key, the hook and the lock are as they were, and one run per user still holds
the machine. A receipt written before the field has no `workers`, and still
verifies. The runner drops `VITEST_MAX_WORKERS` from the suite's environment,
because Vitest lets it override `--maxWorkers`. To change the width, change
`localWorkers`, which makes a new key, as any edit of the runner does.

A run killed with SIGKILL in the moment between starting a suite and recording
the suite's process group leaves a lock that names only its dead runner. That
lock is live for 60 seconds from its last write and is then taken over while the
suite may still run (inferred from the code).

The lock works on one machine: it judges liveness by process ids. A dead runner
whose process id an unrelated process reuses keeps the lock live until that
process ends; the waiting line names the process id, and removing the file ends
the wait.

## 5 The agent guard

The guard is for habit and accident: an agent that reaches for `--no-verify` or
`LEFTHOOK=0` when a hook fails, or edits a hook file by mistake. It is not a
barrier against an agent that sets out to get past it. It refuses the spellings
its table holds, and another spelling of the same intent may pass. Section 6
lists the kinds of route the table shows passing.

`.claude/settings.json` runs `tools/proof/src/guard.ts` before every Bash call
in a Claude Code session. The policy is `tools/proof/src/HookBypass.ts`, ported
from rat-stack's `scripts/vcs-command-policy.js`, and
`tools/proof/test/HookBypass.test.ts` is one table of the commands it refuses
and allows: every command of rat-stack's own test, the spellings the reviews of
pull request #108 found, and each command this section and section 6 give as an
example of a decision. `guard.test.ts` holds the case with no `node_modules`.
rat-stack's guard also rewrites a git command so it opens no editor; the port
does not, because rat-stack's own hook never applies the rewrite.

The kinds it refuses, each in the spellings the table holds:

- `--no-verify` on a git command, and its prefixes down to `--no-veri`, such as
  `git push --no-verify` and `git commit --no-verif -m wip`. As the pattern of a
  search it is allowed, as in `git grep -e --no-verify`.
- `git commit -n`, alone or in a flag cluster, such as `git commit -nm wip` and
  `git commit -anm wip`. `git commit -uno -m wip` is allowed: there `no` is the
  value of `-u`.
- `git send-pack`, which pushes without the pre-push hook.
- `core.hooksPath` set through `git -c`, `--config-env`, `git config`,
  `GIT_CONFIG_COUNT` with `GIT_CONFIG_KEY_<n>`, or `GIT_CONFIG_PARAMETERS`, such
  as `git config core.hooksPath .nohooks`, and `GIT_CONFIG_GLOBAL`,
  `GIT_CONFIG_SYSTEM` or `GIT_CONFIG` pointed at a file other than `/dev/null`.
  Reads such as `git config get core.hooksPath` are allowed. It reads
  `git config`'s words as git does: a subcommand only as the first word, and
  options only before the first word that is neither an option nor an option's
  value, so `git config --comment get core.hooksPath /dev/null` and
  `git config core.hooksPath /dev/null --get` are refused.
- An alias that skips the hooks, set with `git config`, `git -c` or
  `--config-env`, and one that `git -c` defines and the same command runs, such
  as `git -c alias.ci=commit ci -n -m wip`.
- `LEFTHOOK=0` or `false`, a `LEFTHOOK_*` setting other than `LEFTHOOK_VERBOSE`,
  `LEFTHOOK_OUTPUT`, `LEFTHOOK_QUIET` and `LEFTHOOK_COLORS` (so
  `LEFTHOOK_EXCLUDE`, `LEFTHOOK_BIN` and `LEFTHOOK_CONFIG` are refused), and
  `HUSKY=0`, as an assignment before a command, as in `LEFTHOOK=0 git push`, or
  as an argument of `env`, `sudo`, `export`, `declare`, `typeset`, `local` or
  `readonly`.
- `lefthook uninstall`.
- A path under `.git/hooks` or the receipt folder (`.git/pourover-proof`, or
  `pourover-proof/` after a `cd .git`) named by a program that is not a reader,
  and a redirection into one, such as `rm -rf .git/hooks`,
  `echo x > .git//hooks/pre-push` and `cd .git && rm -r pourover-proof/local`.
  The readers are `cat`, `ls`, `grep`, `rg`, `head`, `tail`, `less`, `more`,
  `bat`, `diff`, `file`, `stat`, `tree`, `wc`, `test`, `[` and `jq`. A `sed`
  that only prints may name such a file to read, as in
  `sed -n 1,40p .git/hooks/pre-push`. With `-i`, with a long option the guard
  does not know in full, such as `--in-pl`, or with the path in its script, it
  is refused. An interpreter's inline code is not a reader, so
  `python3 -I -c "import json; print(json.load(open('.git/pourover-proof/local/a.json')))"`
  is refused where `jq` is allowed. The same holds for `.lefthookrc`, a
  `lefthook-local` config and the git config files (`.git/config`, `.gitconfig`,
  `~/.config/git/config`, `config.worktree`), which git itself may also name.

How it reads a command, as the table's rows show it:

- It finds git as a word of the command by name or path, as in
  `/usr/bin/git commit --no-verify`, and behind wrappers, as in
  `timeout 60 git push --no-verify` and `xargs -a gh -t git push --no-verify`.
  It reads one of git's dashed programs, as in
  `/usr/lib/git-core/git-push --no-verify`, only as the command's program, so
  `rg -n git-send-pack repos` is a search.
- It skips the values of git's global options that take one: `-C`, `-c`,
  `--git-dir`, `--work-tree`, `--namespace`, `--config-env`, `--attr-source` and
  `--shallow-file`, the options git 2.56 reads a separate value for, and
  `--super-prefix`, which older releases had. Their `=` forms carry their own.
- It reads a shell's `-c` script (`sh`, `bash`, `dash`, `ksh`, `zsh`, `fish`,
  `script`, `su`), `eval`'s arguments, `env -S` and the text of a command
  substitution as commands. It never sees what a substitution prints.
- It reads a heredoc or here-string as commands when a word of the line is named
  like a shell, as `sh`, `/bin/bash` and `scripts/sh` are, and as an argument
  for the path rule when an interpreter (`python`, `node`, `perl`, `ruby`,
  `php`, `deno`, `bun`) or `xargs` reads it. So a commit message in a heredoc on
  the line of `git add scripts/sh` is read as commands, and a bypass it names is
  refused.
- It decodes `$'…'` strings, joins line continuations and drops comments.
- Before it matches a protected path, it reads `//` and `/./` as `/` and drops a
  leading `./`.
- It does not read message text: the `-m` or `--message` value of the command's
  own `git commit`, `tag`, `merge`, `notes` or `stash`, the command's own `gh`
  `--body`, `--title`, `-b` or `-t`, and a heredoc git or gh reads. The
  command's own program is its first word that is not a setting, one of `env`,
  `sudo`, `nohup`, `exec`, `command`, `builtin` and `time`, or a shell's
  reserved word; after `timeout`, it is the first such word past timeout's
  options and duration. So a commit message or a pull request body may name a
  bypass, as in `git commit -m '--no-verify is banned'` and
  `timeout 60 git commit -m 'note on .git/hooks'`.

The guard blocks on every failure of its own. It exits 2 when it cannot read
Claude Code's input, finds no Bash command in it, cannot load its policy or
fails while reading the command; exit 2 blocks a `PreToolUse` call, and any
other non-zero exit lets the call run ("Exit code output" in Claude Code's
[hooks reference](https://code.claude.com/docs/en/hooks)). The setting also has
`"onFailure": "block"`, which blocks the call when the hook cannot start, exits
with another code or passes its 30-second timeout ("Block the action when a hook
fails" in the same reference; it needs Claude Code 2.1.295 or later). Both were
seen in a Claude Code 2.1.326 session on 2026-11-17: a bypass was refused, and a
guard made to exit 1 blocked the call.

It loads the policy, which needs `effect`, only for a command that names one of
the words in `tools/proof/src/triggers.ts` once quotes and backslashes are gone,
or uses `$'…'`; the table test checks that every refused command does. The hook
runs the first `node` on `PATH`. A call that loads no policy took 44 to 56 ms,
and one that loads it 67 to 85 ms, against 15 to 21 ms for a bare `node -e 0`
(measured on 2026-11-17, 15 calls each on Node 22.23.5 and on Node 26.12.1, at a
load average of about 5). A reviewer measured medians of 61 to 75 ms and 114 to
116 ms the same day, at a load average of 6 to 7. In a worktree with no
`node_modules` it cannot load the policy. There it refuses a command that names
one of those words or uses `$'…'` and says to run `pnpm install`, and allows the
others; the git hooks refuse in that state too (`.lefthookrc`). A word matches
inside a longer word, so in that state `cat tsconfig.json` is refused as well.

It covers Claude Code sessions only, and only the tools its `Bash` matcher
covers: the Bash tool, and the Monitor tool, which a reviewer saw refused on
2026-11-17 in Claude Code 2.1.326.

## 6 What nothing checks

The receipt and the hook:

- A push by the owner with the hooks skipped, and an edit in GitHub's web
  editor, reach `main` untested. CI checks no receipt; a receipt commit that CI
  could check was left out on purpose.
- GitHub's merge commit on `main` has no run of its own.
- `test:browser` is not part of the run yet.
- Only the commit each pushed ref points at needs a receipt, and a pushed ref
  covered by a descendant pushed with it needs none of its own (section 3). The
  commits below it on the same branch have none of their own, and a covered
  layer never ran alone, so a test that fails only on its own tree passes the
  gate. The cover holds only if the descendant's ref lands too: a push that is
  not atomic, such as `gh stack push`, can leave a lower branch on the remote
  whose covering top git or the server refused, so push a stack with
  `git push --atomic`.
- A commit that is already the tip of a ref on the destination needs no receipt,
  and it may have arrived there untested, as the first item says. The
  destination's remote-tracking refs are trusted: a commit fetched into
  `refs/remotes/<that remote>/` from somewhere else counts as one of its tips.
- The key covers the tree, not the history. Two commits with the same tree share
  a receipt whatever their parents and messages, while
  `@pourover/vendored-repos#test` reads `git-subtree-split` trailers from
  history, so it could pass on one and fail on the other, such as a branch
  squashed after a subtree pull (inferred, not measured).
- `pnpm proof verify --pushed` passes when its input names no ref. git calls the
  pre-push hook with one line for each ref it updates, so this happens only if
  that input stops reaching it, for example if `use_stdin` is dropped from
  `lefthook.yml`.
- The run compares `HEAD`, the tree and `HEAD`'s reflog at its start and at its
  end, and nothing between. A switch away and back, a `git stash`, a
  `git reset --hard` away and back and a rebase each add an entry to `HEAD`'s
  reflog, a rebase as it starts, even when they end where they began, so the run
  refuses them (measured with git 2.56.1 on 2026-11-18; `LocalRun.test.ts` has
  the switch, the stash and the reset). A change of the files that moves no
  `HEAD`, made and undone while the run goes, is not seen:
  `git checkout <other> -- <path>` or `git restore --source=<other> <path>` and
  back, a `git stash pop` undone with `git checkout -- <path>` (each measured:
  no reflog entry), and an edit an editor saves and reverts, of which git keeps
  no record. Nor is a reflog entry removed on purpose: with `git reflog delete`;
  by an expiry told to prune unreachable entries as new as the run's while it
  keeps the newest one from its start (measured with git 2.56.1 on 2026-11-18: a
  detached checkout of a commit no ref reaches and back, then
  `git reflog expire --expire-unreachable=now --all`, wrote a receipt); or by an
  expiry of `HEAD`'s reflog alone, such as
  `git reflog expire --expire=now HEAD`, after which `git log -g HEAD` reads the
  branch's reflog, which a checkout does not change (measured the same day: a
  switch away and back, then that expiry, wrote a receipt). Where
  `git log -g HEAD` printed nothing at the start, an expiry that empties it
  again leaves nothing added or gone (git's side measured with git 2.56.1 on
  2026-11-18 after `git reflog expire --expire=now --all`; the run's decision
  read from `reflogChange` in `LocalRun.ts`, not run). `git gc`, at its
  defaults, prunes no entry younger than 30 days, and every `HEAD` entry older
  than that, reachable ones included (measured with git 2.56.1 on 2026-11-18:
  `git gc` kept entries 718 hours old and pruned entries 722 hours old).
- Where `HEAD` keeps no reflog the run refuses to start, and says how to start
  one: there `git log -g HEAD` reads the branch's reflog instead, which a
  checkout does not change (measured). git keeps no reflog for `HEAD` when
  `core.logAllRefUpdates` is `false` and none was kept before; with one kept,
  git appends to it whatever the setting ("only when the file exists",
  git-config(1); measured).
- What git does not report as a change, from git's documentation and not
  measured here: a file an ignore rule matches (`.gitignore`,
  `.git/info/exclude` or `core.excludesFile`), present for the run and missing
  from `HEAD`, such as a file under an ignored `dist` or `coverage` folder; an
  edit git's stat cache does not notice, such as a same-size edit that keeps the
  file's modification time, which git misses under `core.trustctime=false`, or
  at the default when it lands within a second of git's last look at the file
  (this one measured by a reviewer on 2026-11-17); a changed exec bit under
  `core.fileMode=false`; and content that a clean filter or `core.autocrlf` maps
  back to the committed blob.
- A push whose work tree is a folder with no lefthook config, as with
  `git --work-tree=../empty push`, `GIT_WORK_TREE=../empty git push` or
  `git -C ../empty --git-dir=/repo/.git push`. The installed hook runs lefthook
  there, which finds no config and passes (measured by a reviewer on 2026-11-17
  in a scratch repository with lefthook 2.2.2).
- Another `pnpm` or `lefthook` first on `PATH`, as with
  `PATH=/tmp/fakebin:$PATH git push`, or a lefthook binary replaced under
  `node_modules`. The hook runs whatever those names resolve to.
- The pre-push `pnpm check` runs on the working tree, not on the pushed commit;
  the receipt's run of it is the one on the commit.

The guard does not refuse these. Each command quoted below is a row of the table
test, which expects it allowed:

- edits through Claude Code's Write and Edit tools, which it does not see;
- an edit of `lefthook.yml` in a Bash command, such as
  `sed -i 's/pnpm check/true/' lefthook.yml`; a committed one needs a new run,
  but the pre-push hook of that commit reads the edited file;
- an edit or removal of `.claude/settings.json` in a Bash command, such as
  `rm .claude/settings.json`, and of `.claude/settings.local.json`, which can
  set `disableAllHooks`;
- a script file the command runs, such as `python3 forge.py`;
- a bypass spelled through a variable or brace expansion, such as
  `X=--no-verify; git push $X` and `git push --no-{verify,x}`, or through a
  glob;
- a `cd` into the git directory followed by a relative path, such as
  `cd .git && rm -r hooks`;
- a path through `..` that drops the literal text of a protected path, such as
  `rm .git/x/../hooks/pre-push`;
- a reader with an option that writes a file or runs a command, such as
  `rg --pre rm x .git/hooks/pre-push`, `tree -o .git/hooks/pre-push .`,
  `bat --pager "rm -f .git/hooks/pre-push" README.md` and
  `LESSOPEN="|rm %s" less .git/hooks/pre-push`;
- the work tree and `PATH` routes in the list above, such as
  `git --work-tree=../empty push` and `PATH=/tmp/fakebin:$PATH git push`, and a
  replaced lefthook binary, as in
  `cp /bin/true node_modules/.pnpm/node_modules/lefthook-linux-x64/bin/lefthook`;
- a path that a command substitution prints, which is how a linked worktree,
  whose `.git` is a file, names its hooks and receipts, such as
  `rm "$(git rev-parse --git-path hooks)/pre-push"`;
- git named by what a command substitution prints, such as
  `$(which git) push --no-verify`;
- one of git's dashed programs behind a wrapper that section 5 does not skip,
  such as `nice /usr/lib/git-core/git-push --no-verify`;
- git run from an interpreter's inline code, such as
  `python3 -c "import subprocess; subprocess.run(['git','push','--no-verify'])"`,
  and the same from Node's or Perl's inline code;
- a command string piped into a shell, such as
  `echo 'git push --no-verify' | sh`;
- arguments that `xargs` reads from stdin, such as
  `echo --no-verify | xargs git push`;
- a git config file that git is pointed at, holding `core.hooksPath` or an
  alias: `git -c include.path=/tmp/h.cfg push`,
  `git config include.path /tmp/h.cfg`, `XDG_CONFIG_HOME=/tmp/x git push` or
  `HOME=/tmp/x git push`; the guard refuses a write of such a file only as
  section 5 says: `core.hooksPath` or an alias that skips the hooks set through
  `git config`, or a write to a path ending in `.git/config`, `.gitconfig`,
  `.config/git/config` or `config.worktree`, in any folder, such as the two that
  `HOME=/tmp/x` reads. A write to `/tmp/x/git/config`, which
  `XDG_CONFIG_HOME=/tmp/x` reads, to `/etc/gitconfig` or to a bare repository's
  `config` is not refused;
- an alias already in the git config, such as `git ci -n -m wip` with
  `ci = commit`;
- clients other than git, such as `jj git push`, or `gh api` writing a file
  through GitHub's contents API, as in
  `gh api -X PUT repos/o/r/contents/a.ts -f branch=main`, which commits on
  GitHub as its web editor does;
- other programs that run a command string, such as `watch`, `ssh` or `make`;
- a push from another clone, or with `GIT_DIR` naming another git directory,
  whose hooks are not this clone's;
- other lefthook config files, such as `.lefthook.yml`.

It misreads one spelling: a `timeout` whose short options end in one that takes
a value, as in `timeout -vk 5 60 git commit -m 'note on .git/hooks'`. The guard
takes that option's value for the duration and the duration for the program, so
a protected path among the arguments is refused whatever the program, a commit
message's and a reader's such as `cat` alike. By the same misreading it lets one
of git's dashed programs through, as in
`timeout -vk 5 60 /usr/lib/git-core/git-push --no-verify`, which it refuses
behind a plain `timeout 60`.

## 7 The shared scenarios' full mode

The retention scenarios are written once
(`apps/backend/test/scenarios/retention/scenarios.ts`) and run in two modes, the
owner's decision of 2026-11-22:

- **Fast**, `pnpm test:scenarios`: the in-process host on a virtual clock, about
  4 seconds. The backend's `test` script runs the same files, so fast mode is
  part of `pnpm check`, every proof run and every push.
- **Full**, `pnpm test:scenarios:full`: the same scenarios on local workerd, on
  the real clock (`apps/infra/test/scenarios/case-retention.full.test.ts`). It
  needs no credentials, Docker or database, only the installed packages, and
  takes several minutes, most of it the scenarios' own case timers and the
  callback backoff, which beta.88 starts at 2 seconds (beta.87 added a 10-second
  backstop). `pnpm check`, `test:local` and `pnpm proof run local` do not run
  it, and no receipt records it.

Full mode runs by hand, and on every push that carries a tag, a production
release. The pre-push hook's third job, `pnpm proof scenarios-on-tag`
(`tools/proof/src/TagScenarios.ts`), reads git's pre-push lines and, when one
pushes a ref under `refs/tags/`, runs `pnpm test:scenarios:full` before the push
leaves. A failure refuses the push; fix the scenarios and push the tag again. A
push of branches alone, or one that only deletes a tag, runs nothing more. The
destination's ref name decides, so a branch pushed to a tag counts and a tag
pushed to a branch does not.

Full mode runs the checkout, so the gate first refuses a push in which any tag,
peeled to its commit, names a commit other than `HEAD`, and a checkout that git
reports as different from `HEAD` (section 2's check), naming the tag and both
commits or the changes. To release another commit, check it out and push the tag
from there. The gate then takes the heavy-run lock `pnpm proof run local` takes,
so it waits for a run in progress, and runs the full mode in a stage of its own
(`ALCHEMY_TEST_STAGE`, `test_<user>_<8 hex>`) with `NO_DESTROY` cleared. On
Ctrl-C it stops the run and prints the command that removes that stage's Alchemy
local state, as a proof run does. Each full run removes its Workers' Durable
Object storage under `apps/infra/.alchemy/local` after its destroy, because each
deploy names its Workers afresh and the destroy leaves that storage; with
`NO_DESTROY` set it keeps both.

`tools/proof/test/TagScenarios.test.ts` fails when the hook stops running the
gate with git's lines on stdin, when any hook runs the full mode directly, when
the gate reads a ref's local name instead of its destination, misses an
annotated tag or one tag of two, runs the full mode for a branch push, for a tag
of another commit or from a checkout with changes, or does not run it for a tag
of `HEAD`, and when the run it starts holds no heavy-run lock, keeps
`NO_DESTROY`, leaves the lock behind, or on Ctrl-C prints no cleanup command. It
does not check that two runs get different stages. The owner may move the tag
run to a GitHub workflow later.

The two modes share the scenario bodies and the world they run in
(`retention/RetentionWorld.ts`), so a literal, a planted fault or an order
cannot differ between them. They differ only in the driver: the fast one calls
the world directly, the full one reaches the fixture Worker's routes over HTTP
and decodes each answer through its JSON codec (`apps/infra/test/scenarios/`).
`apps/infra/test/node/scenario-drivers.test.ts`, in `pnpm check`, serves the
fixture's routes in process over the fast world and compares what each
full-driver operation answers with what the world holds. Its user's records hold
an entry in every field, a mailed reminder among them, and a second user's
Reminders inbox still holds two rows when it reads the residue, so a route that
drops a field or reads one seq too far fails there without workerd. A
full-driver call that fails names its path and status, and a wait that runs out
shows the last reading. It sees only a drift that this data reaches:

- a value the data never takes, such as a second case's arming, a held account
  write or a residue of another policy, passes whatever the route answers;
- the comparison is with the world's own records, so a world function that both
  drivers call and that answers wrongly passes;
- what only workerd shows: the fixture Worker's entries and the stack that
  deploys them, module state per isolate, real alarm timing, and that full
  mode's `settle` does nothing and leans on real time.

Those still need a full run.
