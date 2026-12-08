import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Result from "effect/Result";
import * as String from "effect/String";
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from "node:sqlite";
import * as v8 from "node:v8";

/** What the host observes of one object: its native alarm, a gated section that died, and the macrotasks it asks for. */
export interface ObjectEvents {
  /** The native alarm moved; `undefined` clears it. */
  readonly alarmSet: (at: number | undefined) => void;
  /** A `blockConcurrencyWhile` section died or was rejected, which a caller that swallows its failure would leave unseen. */
  readonly gateDied: (cause: Cause.Cause<unknown>) => void;
  /** One of the fake's own native storage or SQL methods threw or rejected, which a caller that swallows its failure would leave unseen. */
  readonly storageFailed: (method: string, cause: unknown) => void;
  /** A task for the next macrotask, counted by the host's quiescence barrier. */
  readonly later: (task: () => void) => void;
  /** Work the object hands to `waitUntil`, which outlives the event that started it. */
  readonly waitUntil: (promise: Promise<unknown>) => void;
}

/** What a test planted on one native storage or SQL call: fail it, or run a write just before or just after it. */
export type PlantedFault =
  | { readonly kind: "fail" }
  | { readonly kind: "before" | "after"; readonly write: () => void };

/** A test's fault for one native storage or SQL call, decided as the call starts from its method and arguments. */
type PlantFault = (call: {
  readonly method: string;
  readonly args: ReadonlyArray<unknown>;
}) => PlantedFault | undefined;

const plantedFailures = new WeakSet<Error>();

/** Whether an error is the one a planted `fail` threw, which the host expects and does not report. */
export const isPlantedFailure = (failure: Error) => plantedFailures.has(failure);

const plantedFailure = (method: string) => {
  const failure = new Error(`The test planted a failure of storage ${method}`);
  plantedFailures.add(failure);

  return failure;
};

interface ListOptions {
  readonly prefix?: string;
  readonly start?: string;
  readonly startAfter?: string;
  readonly end?: string;
  readonly reverse?: boolean;
  readonly limit?: number;
}

interface Cursor {
  readonly toArray: () => ReadonlyArray<globalThis.Record<string, SQLOutputValue>>;
  readonly one: () => globalThis.Record<string, SQLOutputValue>;
  readonly next: () => IteratorResult<globalThis.Record<string, SQLOutputValue>>;
  readonly raw: () => Iterator<ReadonlyArray<SQLOutputValue>>;
  readonly [Symbol.iterator]: () => Iterator<globalThis.Record<string, SQLOutputValue>>;
  readonly columnNames: ReadonlyArray<string>;
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/** What outlives an object's process: its SQLite database, key-value rows included, and its native alarm. */
export interface PersistedObject {
  readonly db: DatabaseSync;
  alarm: number | undefined;
}

/** A new object's empty storage, with workerd's key-value table. */
export const persistedObject = (): PersistedObject => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE _cf_KV (key TEXT PRIMARY KEY, value BLOB NOT NULL)");

  return { db, alarm: undefined };
};

/** A value workerd's KV storage keeps: whatever V8's structured clone accepts. */
type Stored = Parameters<typeof v8.serialize>[0];

const isSqlInput = (value: unknown): value is SQLInputValue =>
  value === null || Predicate.isString(value) || Predicate.isNumber(value) || Predicate.isBigInt(value);

const readsRows = (statement: string) => /^\s*(SELECT|WITH|PRAGMA)\b|\bRETURNING\b/iu.test(statement);

/**
 * A native workerd `DurableObjectState` over one in-memory SQLite database, enough for Alchemy's state and storage
 * wrappers, its alarm scheduler and Domain's host. `blockConcurrencyWhile` is an input gate: one section at a time, and
 * each section starts on a later macrotask, after the current microtasks, even when the gate is open. workerd runs a
 * critical section's callback in a continuation of `cs->wait(...)`, not inside the caller's turn
 * (`blockConcurrencyWhileImpl` in workerd's `src/workerd/io/io-context.h`). Key-value rows live in
 * `_cf_KV`, the table workerd creates for them (`CREATE TABLE IF NOT EXISTS _cf_KV` in `src/workerd/util/sqlite-kv.c++`
 * of cloudflare/workerd at v1.20261026.1, the workerd installed here), which a listing of the object's own tables leaves
 * out, as `EmulatedRestore.ts` does. `id.name` answers `objectName`, the name the object was addressed by, which
 * Domain's one class per model routes on (`parseName` in @alchemy.run/domain src/Cloudflare/Router.ts).
 */
export const fakeDurableObjectState = (
  id: string,
  events: ObjectEvents,
  plant: PlantFault = () => undefined,
  persisted: PersistedObject = persistedObject(),
  objectName: string = id,
) => {
  const { db } = persisted;
  let savepoints = 0;
  let held = false;
  // Catches a nested call made synchronously in a section's callback; a later one holds the gate, which teardown reports.
  let inCallback = false;
  const waiting: globalThis.Array<() => void> = [];

  const withPlanted = <A extends ReadonlyArray<unknown>, R>(
    planted: PlantedFault | undefined,
    run: (...args: A) => R,
    args: A,
  ): R => {
    if (planted?.kind === "before") {
      planted.write();
    }

    const result = run(...args);

    if (planted?.kind === "after") {
      planted.write();
    }

    return result;
  };

  const reportingSync =
    <A extends ReadonlyArray<unknown>, R>(method: string, run: (...args: A) => R) =>
    (...args: A): R => {
      const planted = plant({ method, args });

      if (planted?.kind === "fail") {
        throw plantedFailure(method);
      }

      try {
        return withPlanted(planted, run, args);
      } catch (cause) {
        events.storageFailed(method, cause);
        throw cause;
      }
    };

  const reporting =
    <A extends ReadonlyArray<unknown>, T>(method: string, run: (...args: A) => Promise<T>) =>
    (...args: A): Promise<T> => {
      const planted = plant({ method, args });

      if (planted?.kind === "fail") {
        return Promise.reject(plantedFailure(method));
      }

      let result: Promise<T>;

      try {
        result = withPlanted(planted, run, args);
      } catch (cause) {
        result = Promise.reject(cause);
      }

      return result.catch((cause: unknown) => {
        events.storageFailed(method, cause);

        return Promise.reject(cause);
      });
    };

  const setAlarm = (at: number | undefined) => {
    persisted.alarm = at;
    events.alarmSet(at);
  };

  const changes = () => {
    const row = db.prepare("SELECT total_changes() AS count").get();

    return Predicate.isNumber(row?.["count"]) ? row["count"] : 0;
  };

  const exec = reportingSync("sql.exec", (query: string, ...bindings: ReadonlyArray<unknown>): Cursor => {
    const values = Array.map(bindings, (value) => {
      if (!isSqlInput(value)) {
        throw new TypeError("The fake SQL storage binds only null, numbers, bigints and strings");
      }

      return value;
    });

    const before = changes();
    let rows: ReadonlyArray<globalThis.Record<string, SQLOutputValue>> = [];

    for (const statement of Array.filter(String.split(";")(query), (part) => String.isNonEmpty(String.trim(part)))) {
      const prepared = db.prepare(statement);

      if (readsRows(statement)) {
        rows = prepared.all(...values);
      } else {
        prepared.run(...values);
        rows = [];
      }
    }

    const rowsWritten = changes() - before;
    const iterator = rows[Symbol.iterator]();

    return {
      toArray: () => rows,
      one: () => {
        const [only, ...rest] = rows;

        if (only === undefined || Array.isReadonlyArrayNonEmpty(rest)) {
          throw new Error(`Expected exactly one row, got ${rows.length}`);
        }

        return only;
      },
      next: () => iterator.next(),
      raw: () => Array.map(rows, (row) => Record.values(row))[Symbol.iterator](),
      [Symbol.iterator]: () => iterator,
      columnNames: rows[0] === undefined ? [] : Record.keys(rows[0]),
      rowsRead: rows.length,
      rowsWritten,
    };
  });

  const read = (key: string): Stored => {
    const row = db.prepare("SELECT value FROM _cf_KV WHERE key = ?").get(key);
    const value = row?.["value"];

    return Predicate.isUint8Array(value) ? v8.deserialize(value) : undefined;
  };

  const write = (key: string, value: Stored) => {
    db.prepare(
      "INSERT INTO _cf_KV (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value",
    ).run(key, v8.serialize(value));
  };

  const remove = (key: string) => Number(db.prepare("DELETE FROM _cf_KV WHERE key = ?").run(key).changes) > 0;

  const entries = (options: ListOptions = {}) => {
    const all = Array.filterMap(db.prepare("SELECT key, value FROM _cf_KV ORDER BY key").all(), (row) => {
      const key = row["key"];
      const value = row["value"];

      return Predicate.isString(key) && Predicate.isUint8Array(value)
        ? Result.succeed([key, v8.deserialize(value)] as const)
        : Result.failVoid;
    });

    const selected = Array.filter(
      all,
      ([key]) =>
        (options.prefix === undefined || String.startsWith(options.prefix)(key)) &&
        (options.start === undefined || key >= options.start) &&
        (options.startAfter === undefined || key > options.startAfter) &&
        (options.end === undefined || key < options.end),
    );

    const ordered = options.reverse === true ? Array.reverse(selected) : selected;

    return new Map(options.limit === undefined ? ordered : Array.take(ordered, options.limit));
  };

  const begin = reportingSync("transaction", () => {
    savepoints += 1;
    const name = `sp_${savepoints}`;
    const alarmBefore = persisted.alarm;
    let open = true;
    db.exec(`SAVEPOINT ${name}`);

    return {
      commit: reportingSync("transaction", () => {
        if (open) {
          open = false;
          db.exec(`RELEASE ${name}`);
        }
      }),
      rollback: reportingSync("transaction", () => {
        if (open) {
          open = false;
          db.exec(`ROLLBACK TO ${name}`);
          db.exec(`RELEASE ${name}`);

          if (persisted.alarm !== alarmBefore) {
            setAlarm(alarmBefore);
          }
        }
      }),
    };
  });

  const kv = {
    get: reporting("get", (keyOrKeys: string | ReadonlyArray<string>) =>
      Promise.resolve(
        Predicate.isString(keyOrKeys)
          ? read(keyOrKeys)
          : new Map(
              Array.filterMap(keyOrKeys, (key) => {
                const value = read(key);

                return value === undefined ? Result.failVoid : Result.succeed([key, value] as const);
              }),
            ),
      ),
    ),
    put: reporting("put", (keyOrEntries: string | Readonly<globalThis.Record<string, Stored>>, value?: Stored) => {
      const written = Predicate.isString(keyOrEntries)
        ? [[keyOrEntries, value] as const]
        : Record.toEntries(keyOrEntries);

      for (const [key, entry] of written) {
        write(key, entry);
      }

      return Promise.resolve();
    }),
    delete: reporting("delete", (keyOrKeys: string | ReadonlyArray<string>) =>
      Promise.resolve(
        Predicate.isString(keyOrKeys)
          ? remove(keyOrKeys)
          : Array.reduce(keyOrKeys, 0, (deleted, key) => deleted + (remove(key) ? 1 : 0)),
      ),
    ),
    list: reporting("list", (options?: ListOptions) => Promise.resolve(entries(options))),
    getAlarm: reporting("getAlarm", () => Promise.resolve(persisted.alarm ?? null)),
    setAlarm: reporting("setAlarm", (at: number | Date) =>
      Promise.resolve(setAlarm(Predicate.isDate(at) ? at.getTime() : at)),
    ),
    deleteAlarm: reporting("deleteAlarm", () => Promise.resolve(setAlarm(undefined))),
  };

  type Transaction = typeof kv & { readonly rollback: () => void };

  const storage = {
    ...kv,
    sql: { exec, databaseSize: 0 },
    sync: reporting("sync", () => Promise.resolve()),
    deleteAll: reporting("deleteAll", () => Promise.resolve(db.exec("DELETE FROM _cf_KV"))),
    transaction: <T>(closure: (transaction: Transaction) => Promise<T>): Promise<T> => {
      const savepoint = begin();

      try {
        return closure({ ...kv, rollback: savepoint.rollback }).then(
          (result) => {
            savepoint.commit();

            return result;
          },
          (cause: unknown) => {
            savepoint.rollback();

            return Promise.reject(cause);
          },
        );
      } catch (cause) {
        savepoint.rollback();

        return Promise.reject(cause);
      }
    },
    transactionSync: <T>(closure: () => T): T => {
      const savepoint = begin();

      try {
        const result = closure();
        savepoint.commit();

        return result;
      } catch (cause) {
        savepoint.rollback();
        throw cause;
      }
    },
  };

  const runNext = () => {
    const next = waiting.shift();
    held = next !== undefined;

    if (next !== undefined) {
      events.later(next);
    }
  };

  const blockConcurrencyWhile = <T>(callback: () => Promise<T>): Promise<T> => {
    if (inCallback) {
      const nested = new Error("nested blockConcurrencyWhile is not emulated");
      events.gateDied(Cause.die(nested));

      return Promise.reject(nested);
    }

    let resolve: (value: T) => void = () => undefined;
    let reject: (cause: unknown) => void = () => undefined;

    // oxlint-disable-next-line effecttsgo/new-promise -- workerd's blockConcurrencyWhile returns a Promise that settles when its section, which may wait for the gate, ends
    const promise = new Promise<T>((onValue, onCause) => {
      resolve = onValue;
      reject = onCause;
    });

    waiting.push(() => {
      let section: Promise<T>;

      inCallback = true;

      try {
        section = Promise.resolve(callback());
      } catch (cause) {
        section = Promise.reject(cause);
      } finally {
        inCallback = false;
      }

      section.then(
        (value) => {
          if (Exit.isExit(value) && Exit.isFailure(value) && Cause.hasDies(value.cause)) {
            events.gateDied(value.cause);
          }

          runNext();
          resolve(value);
        },
        (cause: unknown) => {
          events.gateDied(Cause.die(cause));
          runNext();
          reject(cause);
        },
      );
    });

    if (!held) {
      runNext();
    }

    return promise;
  };

  const native = {
    id: {
      toString: () => id,
      name: objectName,
      equals: (other: { toString: () => string }) => other.toString() === id,
    },
    storage,
    blockConcurrencyWhile,
    waitUntil: (promise: Promise<unknown>) => events.waitUntil(promise),
    exports: {},
    getWebSockets: () => [],
    acceptWebSocket: () => undefined,
    abort: () => {
      throw new Error("The in-process host does not emulate an isolate reset");
    },
  };

  return {
    native,
    /** The object's stored values and SQL rows, read past every planted fault and outside the gate, for a test to look at. */
    peek: {
      read,
      entries: (prefix: string) => entries({ prefix }),
      rows: (query: string, ...bindings: ReadonlyArray<SQLInputValue>) => db.prepare(query).all(...bindings),
    },
    /** Writes one stored value past every planted fault, as another writer of the object's storage would. */
    poke: write,
    /** The waiting turn for an event: it runs once no gated section holds the object. */
    idle: () => blockConcurrencyWhile(() => Promise.resolve(undefined)),
    /** Whether a gated section holds the object or waits for it. */
    gateHeld: () => held || waiting.length > 0,
    close: () => db.close(),
  };
};
