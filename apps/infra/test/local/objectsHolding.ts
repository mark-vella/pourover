import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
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
    ? String.includes(text)(value)
    : Predicate.isUint8Array(value) && String.includes(text)(new TextDecoder("latin1").decode(value));

class StorageUnreadable extends Schema.TaggedError<StorageUnreadable, { readonly brand: unique symbol }>()(
  "StorageUnreadable",
  { file: Schema.String, cause: Schema.Defect() },
) {}

// Domain's values are V8-serialized in each object's SQLite rows, where an ASCII string stays readable as one byte per
// character. Reading the rows, not the file, skips the free pages SQLite keeps after a delete. workerd writes in WAL mode
// while the test reads, and a read that meets an exclusive lock, as while workerd's last connection to the file closes
// (sqlite.org/wal.html, section 9), fails at once with "database is locked" unless a busy timeout lets it wait.
const rowsHold = (file: string, text: string) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => new DatabaseSync(file, { readOnly: true, timeout: 5_000 }),
      catch: (cause) => StorageUnreadable.make({ file, cause }),
    }),
    (database) =>
      Effect.try({
        try: () => {
          const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();

          return Array.some(tables, ({ name }) => {
            const rows = database.prepare(`SELECT * FROM "${globalThis.String(name)}"`);

            rows.setReadBigInts(true);

            return Array.some(rows.all(), (row) => Array.some(Record.values(row), (value) => holdsText(value, text)));
          });
        },
        catch: (cause) => StorageUnreadable.make({ file, cause }),
      }),
    (database) => Effect.sync(() => database.close()),
  );

/**
 * The objects of a local Worker whose stored rows hold `text`, by route, sorted. Since beta.88 every object of a model
 * lives in one class (`<Model>.Domain`), so the class alone no longer says which object holds the text: the fixture
 * names each object it can by its file, and a holder it cannot name is reported by its path. Local workerd keeps each
 * object of a class in its own SQLite file under `.alchemy/local/<worker>-<class>/` (measured), and each deploy names
 * the Worker anew while an earlier deploy's files stay, so only this deploy's Worker is read.
 */
export const objectsHolding = Effect.fnUntraced(function* (
  worker: string,
  text: string,
  named: ReadonlyArray<NamedObject>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const local = path.resolve(".alchemy", "local");
  const names = yield* fs.readDirectory(local);
  const classes = Array.filter(names, String.startsWith(`${worker}-`));

  const holding = yield* Effect.forEach(
    classes,
    (directory) =>
      Effect.gen(function* () {
        const files = yield* fs.readDirectory(path.join(local, directory));
        const databases = Array.filter(files, (file) => String.endsWith(".sqlite")(file) && file !== "metadata.sqlite");

        const held = yield* Effect.forEach(
          databases,
          (file) =>
            Effect.map(rowsHold(path.join(local, directory, file), text), (holds) =>
              holds
                ? Option.some(
                    Option.match(
                      Array.findFirst(named, (object) => object.file === file),
                      { onNone: () => `unnamed ${directory}/${file}`, onSome: ({ route }) => route },
                    ),
                  )
                : Option.none(),
            ),
          { concurrency: 1 },
        );

        return Array.getSomes(held);
      }),
    { concurrency: 1 },
  );

  return Array.sort(Array.dedupe(Array.flatten(holding)), String.Order);
});

/**
 * Whether the object stored in `file`, of the local Worker `worker`, holds a value under the storage key `key`. Domain's
 * keys are the `key` column of workerd's key-value table in the object's SQLite file.
 */
export const storesKey = Effect.fnUntraced(function* (worker: string, file: string, key: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const local = path.resolve(".alchemy", "local");
  const names = yield* fs.readDirectory(local);
  const classes = Array.filter(names, String.startsWith(`${worker}-`));

  const found = yield* Effect.forEach(
    classes,
    (directory) =>
      Effect.gen(function* () {
        const database = path.join(local, directory, file);
        const exists = yield* fs.exists(database);

        if (!exists) {
          return false;
        }

        return yield* keyStored(database, key);
      }),
    { concurrency: 1 },
  );

  return Array.some(found, (stored) => stored);
});

const keyStored = (file: string, key: string) =>
  Effect.acquireUseRelease(
    Effect.try({
      try: () => new DatabaseSync(file, { readOnly: true, timeout: 5_000 }),
      catch: (cause) => StorageUnreadable.make({ file, cause }),
    }),
    (database) =>
      Effect.try({
        try: () => {
          const tables = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();

          return Array.some(tables, ({ name }) => {
            const table = globalThis.String(name);
            const columns = database.prepare(`PRAGMA table_info("${table}")`).all();

            return (
              Array.some(columns, (column) => column.name === "key") &&
              database.prepare(`SELECT 1 FROM "${table}" WHERE key = ?`).get(key) !== undefined
            );
          });
        },
        catch: (cause) => StorageUnreadable.make({ file, cause }),
      }),
    (database) => Effect.sync(() => database.close()),
  );
