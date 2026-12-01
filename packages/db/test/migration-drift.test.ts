import { sqliteTable, text } from "drizzle-orm/sqlite-core";
import * as Effect from "effect/Effect";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";

import { durableObjectMigrations, pendingStatements, readMigrations } from "./DurableMigrations.ts";

const addColumn = new URL("./fixtures/add-column/", import.meta.url);

const parent = sqliteTable("parent", {
  id: text().primaryKey(),
  name: text(),
  nickname: text(),
});

const child = sqliteTable("child", {
  id: text().primaryKey(),
  label: text(),
  parentId: text()
    .notNull()
    .references(() => parent.id, { onDelete: "cascade" }),
});

describe("Durable Object migration drift", () => {
  it.layer(NodeServices.layer)((withFiles) => {
    for (const { name, loadSchema, directory } of durableObjectMigrations) {
      withFiles.effect(`${name} migrations match the schema`, () =>
        Effect.gen(function* () {
          const schema = yield* loadSchema;
          const migrations = yield* readMigrations(directory);
          const pending = yield* pendingStatements(schema, migrations);

          expect(pending).toEqual([]);
        }),
      );
    }

    withFiles.effect("lists no statements for a schema its migrations already describe", () =>
      Effect.gen(function* () {
        const migrations = yield* readMigrations(addColumn);
        const pending = yield* pendingStatements({ parent, child }, migrations);

        expect(pending).toEqual([]);
      }),
    );

    withFiles.effect("lists the statements a schema change still needs", () =>
      Effect.gen(function* () {
        const migrations = yield* readMigrations(addColumn);
        const pending = yield* pendingStatements({ parent }, migrations);

        expect(pending).toEqual(["DROP TABLE `child`;"]);
      }),
    );

    withFiles.effect("fails with the generation step when a table rename needs a decision", () =>
      Effect.gen(function* () {
        const renamed = sqliteTable("parent_renamed", {
          id: text().primaryKey(),
          name: text(),
          nickname: text(),
        });

        const migrations = yield* readMigrations(addColumn);
        const failure = yield* Effect.flip(pendingStatements({ parent: renamed }, migrations));

        expect(failure._tag).toBe("MigrationGenerationFailed");
        expect(failure.operation).toBe("generateMigration");
      }),
    );
  });
});
