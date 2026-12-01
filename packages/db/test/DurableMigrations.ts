import { generateDrizzleJson, generateMigration } from "drizzle-kit/payload/sqlite";
import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

class MigrationGenerationFailed extends Schema.TaggedError<
  MigrationGenerationFailed,
  { readonly brand: unique symbol }
>()("MigrationGenerationFailed", {
  operation: Schema.Literals(["importSchema", "generateSnapshot", "generateMigration"]),
  message: Schema.String,
  cause: Schema.Defect(),
}) {}

type GenerationOperation = MigrationGenerationFailed["operation"];

const generation = <A>(operation: GenerationOperation, evaluate: () => Promise<A>) =>
  Effect.tryPromise({
    try: evaluate,
    catch: (cause) =>
      MigrationGenerationFailed.make({
        operation,
        message: `${operation} failed: ${Predicate.isError(cause) ? cause.message : "rejected with a non-Error value"}`,
        cause,
      }),
  }).pipe(Effect.withSpan(`DurableMigrations.${operation}`));

interface DurableObjectMigrations {
  readonly name: string;
  readonly loadSchema: Effect.Effect<Parameters<typeof generateDrizzleJson>[0], MigrationGenerationFailed>;
  readonly directory: URL;
}

export const durableObjectMigrations: ReadonlyArray<DurableObjectMigrations> = [];

const mutableStrings = Schema.String.pipe(Schema.Array, Schema.mutable);

const Table = Schema.Struct({ entityType: Schema.Literal("tables"), name: Schema.String });

const Column = Schema.Struct({
  entityType: Schema.Literal("columns"),
  table: Schema.String,
  name: Schema.String,
  type: Schema.String,
  notNull: Schema.Boolean,
  autoincrement: Schema.NullOr(Schema.Boolean),
  default: Schema.NullOr(Schema.String),
  generated: Schema.NullOr(Schema.Struct({ type: Schema.Literals(["stored", "virtual"]), as: Schema.String })),
});

const Index = Schema.Struct({
  entityType: Schema.Literal("indexes"),
  table: Schema.String,
  name: Schema.String,
  columns: Schema.Struct({ value: Schema.String, isExpression: Schema.Boolean }).pipe(Schema.Array, Schema.mutable),
  isUnique: Schema.Boolean,
  where: Schema.NullOr(Schema.String),
  origin: Schema.Literals(["auto", "manual"]),
});

const ForeignKey = Schema.Struct({
  entityType: Schema.Literal("fks"),
  table: Schema.String,
  name: Schema.String,
  columns: mutableStrings,
  tableTo: Schema.String,
  columnsTo: mutableStrings,
  onUpdate: Schema.String,
  onDelete: Schema.String,
  nameExplicit: Schema.Boolean,
});

const PrimaryKey = Schema.Struct({
  entityType: Schema.Literal("pks"),
  table: Schema.String,
  name: Schema.String,
  columns: mutableStrings,
  nameExplicit: Schema.Boolean,
});

const Unique = Schema.Struct({
  entityType: Schema.Literal("uniques"),
  table: Schema.String,
  name: Schema.String,
  columns: mutableStrings,
  nameExplicit: Schema.Boolean,
});

const Check = Schema.Struct({
  entityType: Schema.Literal("checks"),
  table: Schema.String,
  name: Schema.String,
  value: Schema.String,
});

const View = Schema.Struct({
  entityType: Schema.Literal("views"),
  name: Schema.String,
  definition: Schema.NullOr(Schema.String),
  isExisting: Schema.Boolean,
  error: Schema.NullOr(Schema.String),
});

const Snapshot = Schema.Struct({
  version: Schema.Literal("7"),
  dialect: Schema.Literal("sqlite"),
  id: Schema.String,
  prevIds: mutableStrings,
  ddl: Schema.Union([Table, Column, Index, ForeignKey, PrimaryKey, Unique, Check, View]).pipe(
    Schema.Array,
    Schema.mutable,
  ),
  renames: mutableStrings,
});

type Snapshot = typeof Snapshot.Type;

const decodeSnapshot = Schema.decodeUnknownEffect(Schema.fromJsonString(Snapshot), { onExcessProperty: "error" });

export interface Migration {
  readonly name: string;
  readonly statements: ReadonlyArray<string>;
  readonly snapshot: Snapshot;
}

const migrationDirectory = /^\d{14}_/u;

const statementBreakpoint = /\s*-->\s*statement-breakpoint\s*/u;

export const readMigrations = Effect.fn("DurableMigrations.readMigrations")(function* (directory: URL) {
  yield* Effect.annotateCurrentSpan("migrations.directory", directory.href);

  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* path.fromFileUrl(directory);
  const entries = yield* fs.readDirectory(root);

  const names = Function.pipe(
    entries,
    Array.filter((entry) => migrationDirectory.test(entry)),
    Array.sort(Order.String),
  );

  return yield* Effect.forEach(
    names,
    (name) =>
      Effect.gen(function* () {
        const sql = yield* fs.readFileString(path.join(root, name, "migration.sql"));
        const json = yield* fs.readFileString(path.join(root, name, "snapshot.json"));
        const snapshot = yield* decodeSnapshot(json);

        const statements = Function.pipe(
          String.split(sql, statementBreakpoint),
          Array.map((statement) => String.trim(statement)),
          Array.filter((statement) => statement.length > 0),
        );

        return { name, statements, snapshot } satisfies Migration;
      }),
    { concurrency: 1 },
  );
});

export const pendingStatements = Effect.fn("DurableMigrations.pendingStatements")(function* (
  schema: Parameters<typeof generateDrizzleJson>[0],
  migrations: ReadonlyArray<Migration>,
) {
  const latest = Array.last(migrations);

  yield* Effect.annotateCurrentSpan(
    "migrations.latest",
    Option.match(latest, { onNone: () => "none", onSome: (migration) => migration.name }),
  );

  const committed = Option.match(latest, {
    onNone: () => generation("generateSnapshot", () => generateDrizzleJson({})),
    onSome: (migration) => Effect.succeed(migration.snapshot),
  });

  const previous = yield* committed;
  const current = yield* generation("generateSnapshot", () => generateDrizzleJson(schema, previous.id));

  return yield* generation("generateMigration", () => generateMigration(previous, current));
});

export interface TableRebuild {
  readonly migration: string;
  readonly table: string;
  readonly referencedBy: ReadonlyArray<string>;
}

const rebuiltTable = /^CREATE TABLE `__new_([^`]+)`/u;

const isForeignKey = Schema.is(ForeignKey);

export const tableRebuilds = (migrations: ReadonlyArray<Migration>): ReadonlyArray<TableRebuild> =>
  Array.flatMap(migrations, (migration, index) => {
    const before = Option.match(Array.get(migrations, index - 1), {
      onNone: (): Snapshot["ddl"] => [],
      onSome: (previous) => previous.snapshot.ddl,
    });

    const foreignKeys = Array.filter([...before, ...migration.snapshot.ddl], isForeignKey);

    return Array.filterMap(migration.statements, (statement) => {
      const table = rebuiltTable.exec(statement)?.[1];

      if (table === undefined) {
        return Result.failVoid;
      }

      const referencedBy = Function.pipe(
        foreignKeys,
        Array.filter((foreignKey) => foreignKey.tableTo === table && foreignKey.table !== table),
        Array.map((foreignKey) => foreignKey.table),
        Array.sort(Order.String),
        Array.dedupe,
      );

      return Result.succeed({ migration: migration.name, table, referencedBy });
    });
  });
