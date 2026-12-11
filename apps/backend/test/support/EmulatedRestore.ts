import * as Array from "effect/Array";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as String from "effect/String";

import * as Cloudflare from "@alchemy.run/cloudflare";
import { type AggregateKit, type HandleInput, Platform, type StoredResult } from "@alchemy.run/domain/Platform";

type SqlValue = ArrayBuffer | string | number | null;

type Snapshot = {
  readonly kv: ReadonlyArray<readonly [string, unknown]>;
  readonly tables: ReadonlyArray<{
    readonly name: string;
    readonly rows: ReadonlyArray<globalThis.Record<string, SqlValue>>;
  }>;
  readonly alarm: number | null;
};

type Action = Data.TaggedEnum<{
  Snapshot: { readonly point: string };
  Restore: { readonly point: string; readonly alarm: "keep" | "drop" };
}>;

const Action = Data.taggedEnum<Action>();

type Observed = {
  readonly command: string;
  readonly state: string;
  readonly version: number;
  readonly events: ReadonlyArray<number>;
  readonly receipts: ReadonlyArray<number>;
  readonly scheduled: ReadonlyArray<string>;
};

// What every aggregate object of this process saw, captured and is asked to do next, by user id: one workerd isolate
// locally (apps/infra/test/local/redelivery/worker.ts), or one Vitest file on the in-process host, which clears them
// with `forgetRestores` as each world ends.
const observed: globalThis.Record<string, globalThis.Array<Observed>> = {};

const snapshots: globalThis.Record<string, globalThis.Record<string, Snapshot>> = {};

const pendingActions: globalThis.Record<string, Action> = {};

const nativeStorage = Effect.serviceOption(Cloudflare.DurableObjectState).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.die(new Error("The fixture ran outside a Durable Object")),
      onSome: (found) => Effect.succeed(found.raw.storage),
    }),
  ),
);

type NativeStorage = Effect.Success<typeof nativeStorage>;

const seqOf = (key: string) =>
  Function.pipe(
    key,
    String.lastIndexOf(":"),
    Option.getOrElse(() => -1),
    (index) => Function.pipe(key, String.slice(index + 1)),
    Number,
  );

/** Returns an accepted command's stored version across beta.88 and legacy receipts, or `-1` for a rejection. */
export const receiptVersion = (sent: StoredResult) => {
  if (Predicate.isTagged(sent, "Rejected")) {
    return -1;
  }

  return "stored" in sent ? sent.stored.version : sent.receipt.version;
};

/** Returns non-system SQLite table names, excluding Cloudflare's inaccessible `_cf_` tables. */
const userTables = (native: NativeStorage) =>
  Array.map(
    native.sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '_cf_%' AND name NOT LIKE 'sqlite_%'",
      )
      .toArray(),
    (table) => table.name,
  );

const scheduledIds = (native: NativeStorage) =>
  userTables(native).includes("alchemy_alarm_callbacks")
    ? Array.map(
        native.sql
          .exec<{ id: string }>("SELECT id FROM alchemy_alarm_callbacks WHERE callback = 'domain:schedule' ORDER BY id")
          .toArray(),
        (row) => row.id,
      )
    : [];

const snapshotOf = Effect.fnUntraced(function* (native: NativeStorage) {
  const kv = yield* Effect.promise(() => native.list());
  const alarm = yield* Effect.promise(() => native.getAlarm());

  const tables = Array.map(userTables(native), (name) => ({
    name,
    rows: native.sql.exec<globalThis.Record<string, SqlValue>>(`SELECT * FROM "${name}"`).toArray(),
  }));

  return { kv: [...kv], tables, alarm } satisfies Snapshot;
});

const DELETE_BATCH = 128;

const batches = <A>(items: ReadonlyArray<A>) =>
  Array.map(Array.range(0, Math.max(0, Math.ceil(items.length / DELETE_BATCH) - 1)), (index) =>
    items.slice(index * DELETE_BATCH, (index + 1) * DELETE_BATCH),
  );

const restoreWhole = Effect.fnUntraced(function* (
  native: NativeStorage,
  input: { readonly snapshot: Snapshot; readonly alarm: "keep" | "drop" },
) {
  const { snapshot, alarm } = input;
  const current = yield* Effect.promise(() => native.list());

  yield* Effect.forEach(batches([...current.keys()]), (keys) => Effect.promise(() => native.delete(keys)), {
    concurrency: "unbounded",
    discard: true,
  });

  yield* Effect.forEach(
    batches(snapshot.kv),
    (entries) => Effect.promise(() => native.put(Record.fromEntries(entries))),
    { concurrency: "unbounded", discard: true },
  );

  const restoredTables = Function.pipe(
    snapshot.tables,
    Array.map((table) => table.name),
    (names) => new Set(names),
  );

  for (const name of userTables(native)) {
    native.sql.exec(restoredTables.has(name) ? `DELETE FROM "${name}"` : `DROP TABLE "${name}"`);
  }

  for (const { name, rows } of snapshot.tables) {
    for (const row of rows) {
      const columns = Record.keys(row);

      native.sql.exec(
        `INSERT INTO "${name}" (${Function.pipe(
          columns,
          Array.map((column) => `"${column}"`),
          Array.join(", "),
        )}) VALUES (${Function.pipe(
          columns,
          Array.map(() => "?"),
          Array.join(", "),
        )})`,
        ...Array.map(columns, (column) => row[column]),
      );
    }
  }

  yield* Effect.promise(() =>
    alarm === "keep" && snapshot.alarm !== null ? native.setAlarm(snapshot.alarm) : native.deleteAlarm(),
  );
});

const observationOf = Effect.fnUntraced(function* (native: NativeStorage, command: string) {
  const [meta, events, receipts] = yield* Effect.promise(() =>
    Promise.all([
      native.get<{ readonly state: unknown; readonly version: number }>("meta"),
      native.list({ prefix: "event:" }),
      native.list<StoredResult>({ prefix: "receipt:" }),
    ]),
  );

  const stored = meta?.state;

  return {
    command,
    state: Predicate.isObject(stored) && Predicate.isString(stored._tag) ? stored._tag : "NotStarted",
    version: meta?.version ?? 0,
    events: Function.pipe(events.keys(), Array.fromIterable, Array.map(seqOf)),
    receipts: Function.pipe(receipts.values(), Array.fromIterable, Array.map(receiptVersion), Array.sort(Order.Number)),
    scheduled: scheduledIds(native),
  } satisfies Observed;
});

const commandTag = (command: HandleInput["command"]) =>
  Predicate.hasProperty(command, "_tag") ? globalThis.String(command._tag) : "unknown";

type CommandName = string;

type SnapshotPoint = string;

type SnapshotPointByCommand = Readonly<globalThis.Record<CommandName, SnapshotPoint>>;

const observedHandle =
  (snapshotPointByCommand: SnapshotPointByCommand) => (kit: AggregateKit) => (input: HandleInput) =>
    Effect.gen(function* () {
      const native = yield* nativeStorage;
      const command = commandTag(input.command);
      const action = pendingActions[input.id];
      const automatic = snapshotPointByCommand[command];

      delete pendingActions[input.id];

      if (action !== undefined && Predicate.isTagged(action, "Restore")) {
        const snapshot = yield* Effect.fromNullishOr(snapshots[input.id]?.[action.point]).pipe(Effect.orDie);

        yield* restoreWhole(native, { snapshot, alarm: action.alarm });
      }

      const snapshotPoint = action !== undefined && Predicate.isTagged(action, "Snapshot") ? action.point : automatic;

      if (snapshotPoint !== undefined && snapshots[input.id]?.[snapshotPoint] === undefined) {
        const snapshot = yield* snapshotOf(native);

        (snapshots[input.id] ??= {})[snapshotPoint] = snapshot;
      }

      const observation = yield* observationOf(native, command);

      (observed[input.id] ??= []).push(observation);

      return yield* kit
        .handle(input)
        .pipe(
          Effect.tap((result) =>
            action !== undefined && !Predicate.isTagged(result, "Rejected")
              ? Effect.die(new Error(`The fixture's ${command} must be refused`))
              : Effect.void,
          ),
        );
    });

/** Creates a `Platform` layer that records aggregate observations and applies scheduled snapshots and restores. */
export const observedPlatform = (snapshotPointByCommand: SnapshotPointByCommand) =>
  Layer.effect(
    Platform,
    Effect.gen(function* () {
      const platform = yield* Platform;
      const handle = observedHandle(snapshotPointByCommand);

      return Platform.of({
        ...platform,
        model: (model) =>
          Effect.map(platform.model(model), (host) => ({
            ...host,
            aggregate: (aggregate, kit) => host.aggregate(aggregate, { ...kit, handle: handle(kit) }),
          })),
      });
    }),
  );

/** Schedules a storage snapshot under `point` on the next command handled for `userId`. */
export const requestSnapshot = (userId: string, point: string) => {
  pendingActions[userId] = Action.Snapshot({ point });
};

/** Schedules a storage restore from `point` on the next command handled for `userId`. */
export const requestRestore = (userId: string, point: string, alarm: "keep" | "drop") => {
  pendingActions[userId] = Action.Restore({ point, alarm });
};

const forget = (records: globalThis.Record<string, unknown>) => {
  for (const userId of Record.keys(records)) {
    delete records[userId];
  }
};

/** Effect that clears all recorded observations, snapshots, and pending restore actions between tests. */
export const forgetRestores = Effect.sync(() => {
  forget(observed);
  forget(snapshots);
  forget(pendingActions);
});

/** Returns all aggregate observations recorded for `userId` in the current run. */
export const observationsOf = (userId: string): ReadonlyArray<Observed> => observed[userId] ?? [];
