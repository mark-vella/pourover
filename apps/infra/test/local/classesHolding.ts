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

import * as NodeServices from "@effect/platform-node/NodeServices";

const holdsText = (value: SQLOutputValue, text: string) =>
  Predicate.isString(value)
    ? String.includes(text)(value)
    : Predicate.isUint8Array(value) && String.includes(text)(new TextDecoder("latin1").decode(value));

class StorageUnreadable extends Schema.TaggedError<StorageUnreadable, { readonly brand: unique symbol }>()(
  "StorageUnreadable",
  { file: Schema.String, cause: Schema.Defect() },
) {}

// Domain's values are V8-serialized in each object's SQLite rows, where an ASCII string stays readable as one byte
// per character. Reading the rows, not the file, skips the free pages SQLite keeps after a delete.
const rowsHold = (file: string, text: string) =>
  Effect.acquireUseRelease(
    Effect.try({
      // workerd writes in WAL mode while the test reads. A read that meets an exclusive lock, as while workerd's last
      // connection to the file closes (sqlite.org/wal.html, section 9), fails at once with "database is locked" unless a
      // busy timeout lets it wait.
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
 * Local workerd keeps each object of a class in its own SQLite file under `.alchemy/local/<worker>-<class>/`
 * (`@alchemy.run/cloudflare/src/Workers/LocalWorkerProvider.ts:375-377`), and each deploy names the Worker anew while an
 * earlier deploy's files stay (measured), so only this deploy's Worker is read.
 */
const readClassesHolding = Effect.fnUntraced(function* (worker: string, text: string) {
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

        const held = yield* Effect.forEach(databases, (file) => rowsHold(path.join(local, directory, file), text), {
          concurrency: 1,
        });

        const start = Option.match(String.lastIndexOf("-")(directory), { onNone: () => 0, onSome: (at) => at + 1 });

        return Array.some(held, (holds) => holds) ? Option.some(String.slice(start)(directory)) : Option.none();
      }),
    { concurrency: 1 },
  );

  return Array.sort(Array.getSomes(holding), String.Order);
});

/** The Durable Object classes of a local Worker whose stored rows hold `text`, sorted. */
export const classesHolding = (worker: string, text: string) =>
  readClassesHolding(worker, text).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- the test reads the stack's local Durable Object storage from disk; it provides Node's filesystem there.
    Effect.provide(NodeServices.layer),
  );
