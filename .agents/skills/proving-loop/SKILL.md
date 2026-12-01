---
name: proving-loop
description: >-
  Prove a change in Pourover before you hand it back: show the test failing first and then passing, say exactly what
  ran and what it printed, and label each claim measured, traced or inferred. Use when you change code or tests, run
  tests to check a change, or are about to report a result, "tests pass" or "done".
---

# Prove the change

`AGENTS.md` holds the rules this loop relies on. This page says how to use them, in order, and points at each one.

## 1 Say what will prove it

Before you edit, name what a caller sees when the change works, and the test that observes it. If no test observes
it, write that test first. A test that cannot fail proves nothing: it must check an outcome against a literal or a
law, not recompute the expected value.

## 2 Show it failing, then passing

Run the test where the change is missing. For a bug fix, run it on the unfixed code. For a feature or a guard, plant a
small temporary violation, such as the guard removed. It must fail on the assertion you wrote, not on a setup error or
a timeout. Then restore the code, run the same command again and show it pass. Remove every plant before you commit.

## 3 Run the command that proves it

| What you need to show                         | Command                                                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------ |
| One test file, or one test in it              | `pnpm --filter <package> exec vitest run <file>`, with `-t "<test name>"` to narrow it     |
| A local workerd file in `apps/infra`          | `pnpm --filter @pourover/infra exec vitest run test/local/<file> --no-file-parallelism`    |
| The change is ready to hand back              | `pnpm check` ("Linting and formatting" in `AGENTS.md`)                                     |
| The commit may be pushed                      | `pnpm proof run local` on that commit (`docs/guides/local-gate.md`)                        |
| The browser suite                             | `pnpm --filter @pourover/infra test:browser` (`docs/guides/browser-tests.md`)              |

Run one local workerd file, the browser suite or the local gate at a time, never two side by side: one parallel
`test:local` run on a busy machine failed a timing case that passed alone (`docs/guides/local-gate.md` section 4). Never
deploy, destroy or run a deployed suite without the owner's word in this conversation. Never loosen, skip or reorder a
test or a wait to get green ("Test cleanup and isolation" in `AGENTS.md`).

## 4 A run that ran no test is not a pass

Read the summary line, not only the exit code. The number of tests that passed must be the number you meant to run.
Every workspace's Vitest config loads `failEmptyRun` (`tools/vitest-config/src/failEmptyRun.ts`), and
`tools/vitest-config/test/every-workspace.test.ts` fails when one does not. So a run in which every test was skipped,
such as a `-t` filter that matches nothing, exits 1 and prints `No test ran`. Fix the filter; never add
`--passWithNoTests` to get past it. `vitest related` and `vitest --changed` turn `passWithNoTests` on themselves, so
there an empty run exits 0. A file filter that matches no file exits 1 with `No test files found`, and Playwright exits
1 with `No tests found`.

## 5 Say what ran

Report each command exactly as you ran it, the summary line it printed (files and tests passed, failed and skipped)
and its exit code. For a planted failure, show the failing output, then the passing one. A test you did not run is
"not run", with the reason. It never "passes".

## 6 Label every claim

- **Measured**: you ran it and saw the output. Give the command and what it printed.
- **Traced**: you followed the code and did not run it. Cite each step as `path:N` ("Writing architecture examples"
  in `AGENTS.md`).
- **Inferred**: it follows from what you measured or traced, but nothing observed it. Say what it rests on.

`AGENTS.md` writes these as "measured", "traced, not measured" and "inferred from source". Keep those words. A timing
case that fails once on a busy machine and passes alone is recorded as that, with the load average `uptime` prints at
the time. It is not a reason to change an assertion or a wait.
