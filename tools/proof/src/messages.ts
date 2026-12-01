import * as Array from "effect/Array";
import * as Option from "effect/Option";
import * as String from "effect/String";

import type { GitCommandFailed } from "./Git.ts";
import type { DirtyTree, HeadUnlogged, SuiteCannotRun, SuiteFailed, TreeMoved } from "./LocalRun.ts";
import { Coverage, type ReceiptMissing } from "./LocalVerify.ts";
import type { PlanBroken } from "./PlanReport.ts";
import type { DockerUnavailable, PostgresNotStarted } from "./ProofPostgres.ts";
import type { FullScenariosFailed, TagNotAtHead, TagTreeDirty } from "./TagScenarios.ts";

export const runAgain = "Run: pnpm proof run local";

// The index flags hide an edit from git status, so the run could pass on files HEAD does not hold.
const hiddenHint =
  "A skip-worktree or assume-unchanged file may differ from HEAD unseen: clear the flag with git update-index --no-skip-worktree or --no-assume-unchanged <file>, or leave a sparse checkout with git sparse-checkout disable.";

const changesText = ({ entries, hidden }: { readonly entries: string; readonly hidden: ReadonlyArray<string> }) =>
  Array.join(
    Array.filter([entries, ...hidden, Array.isReadonlyArrayNonEmpty(hidden) ? hiddenHint : ""], (line) => line !== ""),
    "\n",
  );

export const dirtyTree = (error: DirtyTree) =>
  `proof: ${error.root} has changes that are not committed. A receipt describes one commit, so commit or remove them first:\n${changesText(error)}`;

export const headUnlogged = ({ root }: HeadUnlogged) =>
  `proof: ${root} keeps no reflog for HEAD, so the run cannot see a checkout away and back made while it runs, and it stops before any suite. Turn the reflog on with git config core.logAllRefUpdates true, start it with git update-ref -m "proof: start the HEAD reflog" HEAD HEAD, then run pnpm proof run local again.`;

export const suiteCannotRun = ({ suite, missing, setup }: SuiteCannotRun) =>
  `proof: ${suite} cannot run without ${Array.join(missing, ", ")}. No suite is skipped, so the run stops and writes no receipt. ${setup}`;

export const suiteFailed = ({ suite, reason }: SuiteFailed) =>
  `proof: ${suite} failed, so the run wrote no receipt: ${reason}`;

// A reflog entry says the suites may have run on another commit's files, though HEAD and the tree ended where they began.
const reflogText = ({ reflogAdded, newestGone }: TreeMoved) =>
  Array.join(
    [
      Array.isReadonlyArrayNonEmpty(reflogAdded)
        ? `\nHEAD's reflog gained these entries during the run, so a suite may have run on other files:\n${Array.join(reflogAdded, "\n")}`
        : "",
      Option.match(newestGone, {
        onNone: () => "",
        onSome: (entry) =>
          `\nHEAD's reflog no longer holds the entry that was newest when the run began, so the run cannot see what came after it (a git gc, git maintenance run or git reflog expire prunes old entries):\n${entry}`,
      }),
    ],
    "",
  );

export const treeMoved = (error: TreeMoved) => {
  const changes = changesText(error);

  return `proof: ${error.root} moved off ${error.commit} or changed during the run, so the run wrote no receipt. ${runAgain}${changes === "" ? "" : `\n${changes}`}${reflogText(error)}`;
};

// No suite tore its stacks down, so their local state stays on disk (docs/guides/local-gate.md).
const stageCleanup = (stage: string) =>
  `rm -rf apps/infra/.alchemy/state/*/${stage} apps/infra/.alchemy/bundles/*-${stage}-*`;

export const interruptedStage = (stage: string) =>
  `proof: interrupted. Stage ${stage} keeps its Alchemy local state; remove it: ${stageCleanup(stage)}`;

const isBranchOrTag = (ref: string) => String.startsWith("refs/heads/")(ref) || String.startsWith("refs/tags/")(ref);

// A ref outside refs/heads and refs/tags gets no exemption, and one that holds no source tree, such as a notes ref, can
// never get a receipt.
const notBranchOrTag = (refs: ReadonlyArray<string>) =>
  Array.match(
    Array.filter(refs, (ref) => !isBranchOrTag(ref)),
    {
      onEmpty: () =>
        `${runAgain} on that commit, or on a descendant of it that you push in the same push, then push again.`,
      onNonEmpty: (others) =>
        `${Array.join(others, ", ")} is not a branch or a tag, and the gate needs a receipt for it all the same. If the commit holds this repository's files, run pnpm proof run local on it, then push again. A ref whose commits hold no source tree, such as one under refs/notes/, can never have a receipt, so the gate always refuses it.`,
    },
  );

const named = (commit: string, refs: ReadonlyArray<string>) =>
  Array.isReadonlyArrayNonEmpty(refs) ? `${commit} (${Array.join(refs, ", ")})` : commit;

// A pushed descendant that has no receipt of its own covers nothing, so the message names it and the way out.
const noDescendant = (descendants: ReadonlyArray<string>) =>
  Array.match(descendants, {
    onEmpty: () => "No commit pushed with it has it as an ancestor and a receipt of its own.",
    onNonEmpty: (found) =>
      `Pushed with it, with it as an ancestor, but with no receipt of its own either: ${Array.join(found, ", ")}. A run on the top of the stack covers every layer pushed with it.`,
  });

export const receiptMissing = ({ missing }: ReceiptMissing) =>
  Array.join(
    Array.map(
      missing,
      ({ commit, key, path, refs, descendants }) =>
        `proof: no passing local run for ${commit} (receipt ${key}.json, looked for at ${path}). ${noDescendant(descendants)} ${notBranchOrTag(refs)}`,
    ),
    "\n",
  );

// git decides which refs it updates after the hook passes, and does not tell the hook whether the push is atomic.
export const atomicHint =
  "proof: a commit covered by a descendant is covered only if the descendant's ref lands in this push too. A push that is not atomic can land the lower ref while git or the server refuses the top's; push a stack with git push --atomic, which lands every ref or none.";

// One line for each pushed commit the gate let through, naming the receipt that covers it, and the atomic hint when a
// descendant covers any of them.
export const covered = (coverage: ReadonlyArray<Coverage>) =>
  Array.match(coverage, {
    onEmpty: () => "proof: nothing new to check",
    onNonEmpty: (entries) =>
      Array.join(
        Array.appendAll(
          Array.map(
            entries,
            Coverage.match({
              Own: ({ commit, refs, key }) =>
                `proof: ${named(commit, refs)} is covered by its own passing local run (receipt ${key}.json)`,
              Descendant: ({ commit, refs, descendant, descendantRefs, key }) =>
                `proof: ${named(commit, refs)} is covered by the passing local run of ${named(descendant, descendantRefs)}, pushed with it (receipt ${key}.json); it has not run alone`,
            }),
          ),
          Array.some(entries, Coverage.guards.Descendant) ? [atomicHint] : [],
        ),
        "\n",
      ),
  });

export const gitFailed = ({ args, exitCode, stderr }: GitCommandFailed) =>
  `proof: git ${Array.join(args, " ")} failed with exit ${exitCode}: ${stderr}`;

export const planBroken = ({ problems }: PlanBroken) =>
  `proof: the proof plan does not hold, ${problems.length} problem(s):\n  ${Array.join(problems, "\n  ")}`;

// The run starts Postgres only for a variable the shell leaves unset, so either fix works.
export const dockerUnavailable = ({ message }: DockerUnavailable) =>
  `proof: Docker does not answer (${message}), and the Postgres suites need it, so the run stops before any suite and writes no receipt. Start Docker (sudo systemctl start docker, or open Docker Desktop), or set POUROVER_TEST_POSTGRES_URL and AUTH_GRANTS_LOCAL_ADMIN_URL to a Postgres of your own, then run pnpm proof run local again.`;

export const postgresNotStarted = ({ container, message }: PostgresNotStarted) =>
  `proof: the run could not start Postgres in container ${container}, so it ran no suite and wrote no receipt: ${message}`;

export const fullScenariosFailed = ({ tags, exitCode }: FullScenariosFailed) =>
  `proof: the full scenarios failed (exit ${exitCode}), so the push of ${Array.join(tags, ", ")} is refused. Fix them and push the tag again; run them alone with pnpm test:scenarios:full.`;

export const tagNotAtHead = ({ tag, commit, head }: TagNotAtHead) =>
  `proof: ${tag} names ${commit}, but the checkout is at ${head}, and the full scenarios run on the checkout, so the push is refused. Check out ${commit} and push the tag from there.`;

export const tagTreeDirty = (error: TagTreeDirty) =>
  `proof: ${error.root} has changes that are not committed, so the full scenarios would not run the files ${Array.join(error.tags, ", ")} names, and the push is refused. Commit or remove them first:\n${changesText(error)}`;
