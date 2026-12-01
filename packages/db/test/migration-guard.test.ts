import * as Array from "effect/Array";
import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { durableObjectMigrations, readMigrations, tableRebuilds } from "./DurableMigrations.ts";

const fixture = (name: string) => new URL(`./fixtures/${name}/`, import.meta.url);

describe("Durable Object migration guard", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    for (const { name, directory } of durableObjectMigrations) {
      withFiles.effect(`${name} migrations never rebuild a referenced table`, () =>
        Effect.gen(function* () {
          const migrations = yield* readMigrations(directory);

          const referencedRebuilds = Array.filter(
            tableRebuilds(migrations),
            (rebuild) => rebuild.referencedBy.length > 0,
          );

          expect(referencedRebuilds).toEqual([]);
        }),
      );
    }

    withFiles.effect("reports a rebuild of a table another table references", () =>
      Effect.gen(function* () {
        const migrations = yield* readMigrations(fixture("referenced-rebuild"));

        expect(tableRebuilds(migrations)).toEqual([
          { migration: "20260101000001_rebuild_parent", table: "parent", referencedBy: ["child"] },
        ]);
      }),
    );

    withFiles.effect("reports no referrers for a rebuild of an unreferenced table", () =>
      Effect.gen(function* () {
        const migrations = yield* readMigrations(fixture("unreferenced-rebuild"));

        expect(tableRebuilds(migrations)).toEqual([
          { migration: "20260101000001_rebuild_child", table: "child", referencedBy: [] },
        ]);
      }),
    );

    withFiles.effect("reports no rebuild for a plain added column", () =>
      Effect.gen(function* () {
        const migrations = yield* readMigrations(fixture("add-column"));

        expect(tableRebuilds(migrations)).toEqual([]);
      }),
    );
  });
});
