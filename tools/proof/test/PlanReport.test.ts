import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";

import type { Plan } from "../src/PlanCheck.ts";
import { PlanBroken, checkPlan } from "../src/PlanReport.ts";
import { renderView, writeView } from "../src/PlanView.ts";
import { notApplicable, notRun, scheduled } from "../src/ProofPlan.ts";
import { type RunRecord, blobsAt, writeRecord } from "../src/RunRecord.ts";
import { makeRepo } from "./support/gitRepo.ts";

const adds = { file: "packages/demo/test/Adds.test.ts", title: "adds two numbers" };

const repository = {
  "packages/demo/test/Adds.test.ts": 'it("adds two numbers", () => {});\n',
  "tools/proof/src/ProofPlan.ts": "export const fileGuards = {};\n",
};

const elsewhere = notApplicable("The demo has no such suite.");

const planTitled = (title: string): Plan => ({
  promises: {
    adds: {
      area: "demo",
      title,
      cells: {
        check: scheduled(adds),
        postgres: elsewhere,
        grants: elsewhere,
        local: elsewhere,
        browser: elsewhere,
        deployed: notRun("Not deployed yet."),
      },
    },
  },
  areas: { demo: { title: "Demo", covered: true, paths: ["packages/demo/test/"] } },
  fileGuards: {},
});

const localRecord = (commit: string, guards: RunRecord["guards"]): RunRecord => {
  const at = DateTime.makeUnsafe("2026-11-18T10:00:00Z");

  return {
    commit,
    dirty: false,
    startedAt: at,
    finishedAt: at,
    runs: [
      {
        level: "check",
        suite: "fixture",
        on: { kind: "local", runtime: "node" },
        judgedBy: "test results",
        startedAt: at,
        finishedAt: at,
      },
    ],
    entries: [{ level: "check", ...adds, fullName: adds.title, status: "passed", durationMs: 1 }],
    guards,
    outcome: "passed",
  };
};

const problemsOf = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flip(effect).pipe(
    Effect.map((error) => {
      assert(Schema.is(PlanBroken)(error));

      return error.problems;
    }),
  );

describe("checkPlan", () => {
  it.layer(NodeServices.layer)((repo) => {
    repo.effect("fails when the plan changes and the view does not, and passes once the view is written again", () =>
      Effect.gen(function* () {
        const { root } = yield* makeRepo(repository);
        const before = planTitled("The demo adds");
        const after = planTitled("The demo adds two numbers");

        yield* writeView({ root, text: renderView({ plan: before, records: [] }) });

        const unchanged = yield* checkPlan({ root, plan: before });
        const stale = yield* problemsOf(checkPlan({ root, plan: after }));

        yield* writeView({ root, text: renderView({ plan: after, records: [] }) });

        const rewritten = yield* checkPlan({ root, plan: after });

        expect({ unchanged, stale, rewritten }).toEqual({
          unchanged: [],
          stale: ["docs/proof/plan.md differs from the plan and its run records. Run: pnpm proof plan write"],
          rewritten: [],
        });
      }),
    );

    repo.effect("fails on a run record edited by hand into a shape that does not decode", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { root, commit } = yield* makeRepo(repository);
        const plan = planTitled("The demo adds");
        const guards = yield* blobsAt({ root, commit, paths: [adds.file] });
        const record = localRecord(commit, guards);
        const { file } = yield* writeRecord({ root, record });
        const name = path.basename(file);

        yield* writeView({
          root,
          text: renderView({ plan, records: [{ name, record }] }),
        });

        const valid = yield* checkPlan({ root, plan });
        const text = yield* fs.readFileString(path.join(root, file));

        yield* fs.writeFileString(path.join(root, file), String.replace('"dirty": false', '"dirty": "no"')(text));

        const problems = yield* problemsOf(checkPlan({ root, plan }));

        expect(valid).toEqual([]);
        expect(problems).toHaveLength(2);
        expect(problems[0]).toMatch(
          new RegExp(
            `^docs/proof/runs/${name}: does not decode as a run record \\(.*\\)\\. The runner writes every record`,
            "s",
          ),
        );
        expect(problems[1]).toBe(
          "docs/proof/plan.md differs from the plan and its run records. Run: pnpm proof plan write",
        );
      }),
    );
  });
});
