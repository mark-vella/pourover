import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";

/** An object the fixture can name, and the SQLite file local workerd keeps it in. */
export interface NamedObject {
  readonly route: string;
  readonly file: string;
}

const holdsText = (value: SQLOutputValue, text: string) =>
  Predicate.isString(value)
    ? Function.pipe(value, String.includes(text))
    : Predicate.isUint8Array(value) && Function.pipe(new TextDecoder("latin1").decode(value), String.includes(text));

class StorageUnreadable extends Schema.TaggedError<StorageUnreadable, { readonly brand: unique symbol }>()(
  "StorageUnreadable",
  { file: Schema.String, cause: Schema.Defect() },
) {}

// Domain's values are V8-serialized in each object's SQLite rows, where an ASCII string stays readable as one byte per
// character. Reading the rows, not the file, skips the free pages SQLite keeps after a delete. workerd writes in WAL mode
// while the test reads, and a read that meets an exclusive lock, as while workerd's last connection to the file closes
// (sqlite.org/wal.html, section 9), fails at once with "database is locked" unless a busy timeout lets it wait.
const rowsHold = (input: { readonly file: string; readonly text: string }) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => new DatabaseSync(input.file, { readOnly: true, timeout: 5_000 }),
      catch: (cause) => StorageUnreadable.make({ file: input.file, cause }),
    }),
    (database) =>
      Effect.try({
        try: () => {
          const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();

          for (const table of tables) {
            const rows = database.prepare(`SELECT * FROM "${globalThis.String(table.name)}"`);

            rows.setReadBigInts(true);

            if (
              Array.some(rows.all(), (row) => Array.some(Record.values(row), (value) => holdsText(value, input.text)))
            ) {
              return true;
            }
          }

          return false;
        },
        catch: (cause) => StorageUnreadable.make({ file: input.file, cause }),
      }),
    (database) => Effect.sync(() => database.close()),
  );

/**
 * Lists the sorted routes of a local Worker's objects whose stored rows hold `text`.
 *
 * Since beta.88 every object of a model lives in one class (`<Model>.Domain`), so the class alone no longer says which
 * object holds the text: the fixture names each object it can by its file, and a holder it cannot name is reported by
 * its path. Local workerd keeps each object of a class in its own SQLite file under `.alchemy/local/<worker>-<class>/`
 * (measured), and each deploy names the Worker anew while an earlier deploy's files stay, so only this deploy's Worker
 * is read.
 */
export const objectsHolding = Effect.fnUntraced(function* (input: {
  readonly worker: string;
  readonly text: string;
  readonly named: ReadonlyArray<NamedObject>;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const local = path.resolve(".alchemy", "local");
  const names = yield* fs.readDirectory(local);
  const classes = Array.filter(names, (name) => Function.pipe(name, String.startsWith(`${input.worker}-`)));

  return yield* Effect.forEach(
    classes,
    (directory) =>
      Effect.gen(function* () {
        const files = yield* fs.readDirectory(path.join(local, directory));

        const databases = Array.filter(
          files,
          (file) => Function.pipe(file, String.endsWith(".sqlite")) && file !== "metadata.sqlite",
        );

        return yield* Effect.forEach(
          databases,
          (file) =>
            Effect.map(rowsHold({ file: path.join(local, directory, file), text: input.text }), (holds) =>
              holds
                ? Option.some(
                    Option.match(
                      Array.findFirst(input.named, (object) => object.file === file),
                      { onNone: () => `unnamed ${directory}/${file}`, onSome: (object) => object.route },
                    ),
                  )
                : Option.none(),
            ),
          { concurrency: 1 },
        ).pipe(Effect.map(Array.getSomes));
      }),
    { concurrency: 1 },
  ).pipe(Effect.map((holding) => Function.pipe(holding, Array.flatten, Array.dedupe, Array.sort(String.Order))));
});

/**
 * Reports whether the object stored in `file` for local Worker `worker` holds a value under storage key `key`.
 *
 * Domain's keys are stored in the `key` column of workerd's key-value table in the object's SQLite file.
 */
export const storesKey = Effect.fnUntraced(function* (input: {
  readonly worker: string;
  readonly file: string;
  readonly key: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const local = path.resolve(".alchemy", "local");
  const names = yield* fs.readDirectory(local);
  const classes = Array.filter(names, (name) => Function.pipe(name, String.startsWith(`${input.worker}-`)));

  return yield* Effect.forEach(
    classes,
    (directory) =>
      Effect.gen(function* () {
        const database = path.join(local, directory, input.file);
        const exists = yield* fs.exists(database);

        if (!exists) {
          return false;
        }

        return yield* keyStored({ file: database, key: input.key });
      }),
    { concurrency: 1 },
  ).pipe(Effect.map((found) => Array.some(found, (stored) => stored)));
});

const keyStored = (input: { readonly file: string; readonly key: string }) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => new DatabaseSync(input.file, { readOnly: true, timeout: 5_000 }),
      catch: (cause) => StorageUnreadable.make({ file: input.file, cause }),
    }),
    (database) =>
      Effect.try({
        try: () => {
          const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();

          for (const table of tables) {
            const tableName = globalThis.String(table.name);
            const columns = database.prepare(`PRAGMA table_info("${tableName}")`).all();

            if (
              Array.some(columns, (column) => column.name === "key") &&
              database.prepare(`SELECT 1 FROM "${tableName}" WHERE key = ?`).get(input.key) !== undefined
            ) {
              return true;
            }
          }

          return false;
        },
        catch: (cause) => StorageUnreadable.make({ file: input.file, cause }),
      }),
    (database) => Effect.sync(() => database.close()),
  );
