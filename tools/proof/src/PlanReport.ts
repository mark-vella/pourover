import * as Array from "effect/Array";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { type Plan, planProblems, recordProblems, staleRows } from "./PlanCheck.ts";
import { readView, renderView, viewFile, writeView } from "./PlanView.ts";
import { areas, fileGuards, promises } from "./ProofPlan.ts";
import { decodedRecords, readRecords, recordsDirectory } from "./RunRecord.ts";

export class PlanBroken extends Schema.TaggedError<PlanBroken, { readonly brand: unique symbol }>()("PlanBroken", {
  problems: Schema.Array(Schema.String),
}) {}

const repositoryPlan: Plan = { promises, areas, fileGuards };

const loadRecords = Effect.fnUntraced(function* (root: string) {
  const read = yield* readRecords({ root });

  const problems = Array.filterMap(read, ({ name, record }) =>
    Result.isFailure(record)
      ? Result.succeed(
          `${recordsDirectory}/${name}: does not decode as a run record (${record.failure.message}). The runner writes every record and no person edits one: restore it with git, or remove it.`,
        )
      : Result.failVoid,
  );

  return { problems, records: decodedRecords(read) };
});

export const checkPlan = Effect.fn("Proof.checkPlan")(function* ({
  root,
  plan = repositoryPlan,
}: {
  readonly root: string;
  readonly plan?: Plan;
}) {
  const { problems: undecoded, records } = yield* loadRecords(root);
  const untrusted = yield* recordProblems({ root, records });
  const problems = yield* planProblems({ root, plan, records });
  const view = yield* readView({ root });
  const expected = renderView({ plan, records });

  const viewProblems = Option.match(view, {
    onNone: () => [`${viewFile} is missing. Run: pnpm proof plan write`],
    onSome: (text) =>
      text === expected ? [] : [`${viewFile} differs from the plan and its run records. Run: pnpm proof plan write`],
  });

  const all = [...undecoded, ...untrusted, ...problems, ...viewProblems];

  if (Array.isReadonlyArrayNonEmpty(all)) {
    return yield* PlanBroken.make({ problems: all });
  }

  const stale = yield* staleRows({ root, plan, records, level: "deployed" });

  yield* Console.error(
    Array.join(
      [
        `proof: the proof plan holds: ${Record.size(plan.promises)} promises, every cited test found, every covered test file cited.`,
        ...Array.match(stale, {
          onEmpty: () => ["proof: no run record holds a deployed test, so every deployed cell says not run."],
          onNonEmpty: (lines) => Array.map(lines, (line) => `proof: ${line}`),
        }),
      ],
      "\n",
    ),
  );

  return stale;
});

// The one writer of the view: from the repository's plan and the records that decode.
export const refreshView = Effect.fn("Proof.refreshView")(function* ({ root }: { readonly root: string }) {
  const { records } = yield* loadRecords(root);

  return yield* writeView({ root, text: renderView({ plan: repositoryPlan, records }) });
});

export const writePlanView = Effect.fn("Proof.writePlanView")(function* ({ root }: { readonly root: string }) {
  const file = yield* refreshView({ root });

  yield* Console.error(`proof: wrote ${file}`);
});
