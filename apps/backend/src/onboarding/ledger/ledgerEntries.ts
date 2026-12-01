import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as String from "effect/String";

import type { CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";

import { CaseErasureEntry, LedgerStorageFailed } from "./CaseErasureLedgerRpcs.ts";

const StoredEntry = Schema.toCodecJson(CaseErasureEntry);

type StoredEntryJson = typeof StoredEntry.Encoded;

type ListOptions = { readonly prefix: string; readonly limit?: number };

export type LedgerTransaction = {
  readonly put: (key: string, value: StoredEntryJson) => Promise<void>;
  readonly delete: (keys: globalThis.Array<string>) => Promise<number>;
  readonly list: (options: ListOptions) => Promise<Map<string, unknown>>;
  readonly getAlarm: () => Promise<number | null>;
  readonly setAlarm: (scheduledTime: number) => Promise<void>;
  readonly deleteAlarm: () => Promise<void>;
};

export type LedgerStorage = {
  readonly list: (options: ListOptions) => Promise<Map<string, unknown>>;
  readonly setAlarm: (scheduledTime: number) => Promise<void>;
  readonly transaction: <A>(run: (txn: LedgerTransaction) => Promise<A>) => Promise<A>;
};

const ENTRY_PREFIX = "erasure:";

const keyOf = (through: number) => `${ENTRY_PREFIX}${String.padStart(16, "0")(globalThis.String(through))}`;

const encodeEntry = Schema.encodeEffect(StoredEntry);

const decodeEntry = Schema.decodeUnknownEffect(StoredEntry);

const decodeEntryResult = Schema.decodeUnknownResult(StoredEntry);

const expiryRetry = Duration.hours(1);

type Expiring = { readonly key: string; readonly expiresAt: number };

const byExpiry = Order.mapInput(Order.Number, ({ expiresAt }: Expiring) => expiresAt);

/** One client's erasure rows: each lives `retention` past its latest record, and the object's alarm deletes it. */
export const ledgerEntries = (storage: LedgerStorage, retention: Duration.Duration) => {
  const logStorageFailure =
    (operation: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      effect.pipe(
        Effect.tapError(() =>
          Effect.logWarning("Case erasure ledger storage failed").pipe(Effect.annotateLogs({ operation })),
        ),
      );

  const stored = <A>(operation: string, run: () => Promise<A>) =>
    Effect.tryPromise({ try: run, catch: () => LedgerStorageFailed.make({}) }).pipe(logStorageFailure(operation));

  const storedRows = (operation: string) =>
    stored(operation, () => storage.list({ prefix: ENTRY_PREFIX })).pipe(Effect.map(Array.fromIterable));

  const expiryOf = (entry: CaseErasureEntry) =>
    DateTime.toEpochMillis(DateTime.addDuration(entry.recordedAt, retention));

  const recordErasure = Effect.fnUntraced(function* (request: CaseErasureRequest) {
    const recordedAt = yield* DateTime.now;
    const entry = { ...request, recordedAt };

    // An entry that does not encode fails as the storage write it would have aborted did.
    const encoded = yield* encodeEntry(entry).pipe(
      Effect.mapError(() => LedgerStorageFailed.make({})),
      logStorageFailure("RecordErasure"),
    );

    yield* stored("RecordErasure", () =>
      // oxlint-disable-next-line effecttsgo/async-function -- DurableObjectStorage.transaction takes a Promise-returning callback whose awaited calls join the transaction.
      storage.transaction(async (txn) => {
        await txn.put(keyOf(request.through), encoded);

        const alarm = await txn.getAlarm();

        if (alarm === null) {
          await txn.setAlarm(expiryOf(entry));
        }
      }),
    );

    return entry;
  });

  const listErasures = () =>
    storedRows("ListErasures").pipe(
      Effect.flatMap(Effect.forEach(([, row]) => decodeEntry(row), { concurrency: 1 })),
      Effect.catchTag("SchemaError", Effect.die),
    );

  const expire = Effect.fnUntraced(function* () {
    const now = yield* DateTime.now;
    const rows = yield* storedRows("ExpireErasures");

    const [entries, undecodable] = Array.partition(rows, ([key, row]) =>
      Result.map(decodeEntryResult(row), (entry): Expiring => ({ key, expiresAt: expiryOf(entry) })),
    );

    const isGone = ({ expiresAt }: Expiring) => expiresAt <= DateTime.toEpochMillis(now);

    const [kept, gone] = Array.partition(entries, (entry) =>
      isGone(entry) ? Result.fail(entry) : Result.succeed(entry),
    );

    yield* stored("ExpireErasures", () =>
      // oxlint-disable-next-line effecttsgo/async-function -- DurableObjectStorage.transaction takes a Promise-returning callback whose awaited calls join the transaction.
      storage.transaction(async (txn) => {
        await txn.delete(Array.map(gone, ({ key }) => key));

        const remaining = await txn.list({ prefix: ENTRY_PREFIX, limit: 1 });
        const next = Array.head(Array.sort(kept, byExpiry));

        const nextAt = Option.match(next, {
          onSome: ({ expiresAt }) => Option.some(expiresAt),
          onNone: () =>
            remaining.size > 0
              ? Option.some(now.pipe(DateTime.addDuration(retention), DateTime.toEpochMillis))
              : Option.none(),
        });

        await (Option.isSome(nextAt) ? txn.setAlarm(nextAt.value) : txn.deleteAlarm());
      }),
    );

    if (gone.length > 0) {
      yield* Effect.logInfo("Case erasure entries expired").pipe(Effect.annotateLogs({ expired: gone.length }));
    }

    if (undecodable.length > 0) {
      yield* Effect.logError("Case erasure entries undecodable").pipe(
        Effect.annotateLogs({ undecodable: undecodable.length }),
      );
    }
  });

  const retryExpiry = Effect.gen(function* () {
    const now = yield* DateTime.now;
    const retryAt = DateTime.toEpochMillis(DateTime.addDuration(now, expiryRetry));

    yield* stored("RetryExpiry", () => storage.setAlarm(retryAt));
  });

  return {
    recordErasure,
    listErasures,
    alarm: () =>
      expire().pipe(
        Effect.catchTag("LedgerStorageFailed", () => retryExpiry),
        Effect.orDie,
      ),
  };
};
