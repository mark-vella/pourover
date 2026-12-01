/* oxlint-disable effecttsgo/async-function -- memoryStorage implements LedgerStorage, the Durable Object storage interface whose methods return Promises; async turns a thrown fault into a rejection, as the storage API reports it. */
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import { expect, it } from "@effect/vitest";

import { AccountCaseSeq, ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { CaseErasureMode, CaseErasureRequest } from "@pourover/onboarding/Client/CaseStore.external";
import { Generation } from "@pourover/onboarding/Client/Generation";
import { UserId } from "@pourover/onboarding/UserId";

import {
  type LedgerStorage,
  type LedgerTransaction,
  ledgerEntries,
} from "../../../src/onboarding/ledger/ledgerEntries.ts";
import { withLogLines } from "../../support/withLogLines.ts";

type Failing = "list" | "transaction";

const memoryStorage = () => {
  const rows = new Map<string, unknown>();
  const failing = new Set<Failing>();
  let alarm: number | null = null;

  const failOnce = (operation: Failing) => {
    if (failing.delete(operation)) {
      throw new Error(`storage ${operation} failed`);
    }
  };

  const list = async ({ prefix, limit }: { readonly prefix: string; readonly limit?: number }) => {
    failOnce("list");

    const keys = Array.sort(
      Array.filter(Array.fromIterable(rows.keys()), (key) => String.startsWith(prefix)(key)),
      (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0),
    );

    return new Map(Array.map(Array.take(keys, limit ?? keys.length), (key) => [key, rows.get(key)] as const));
  };

  const setAlarm = async (scheduledTime: number) => {
    alarm = scheduledTime;
  };

  const txn: LedgerTransaction = {
    put: async (key, value) => {
      rows.set(key, value);
    },
    delete: async (keys) => Array.length(Array.filter(keys, (key) => rows.delete(key))),
    list,
    getAlarm: async () => alarm,
    setAlarm,
    deleteAlarm: async () => {
      alarm = null;
    },
  };

  const storage: LedgerStorage = {
    list,
    setAlarm,
    transaction: async (run) => {
      failOnce("transaction");

      return run(txn);
    },
  };

  return {
    storage,
    rows,
    failing,
    alarm: () => alarm,
    throughs: () => Array.map(Array.fromIterable(rows.keys()), (key) => String.slice("erasure:".length)(key)),
  };
};

const retention = Duration.seconds(30);

const { Case, Churn, Deletion } = CaseErasureRequest.cases;

const userId = UserId.make("u-sam");

const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");

const request = (through: number) =>
  Case.make({
    userId,
    through: ErasedThrough.make(through),
    openedSeq: AccountCaseSeq.make(5),
    openedAt,
    mode: "unresolved",
  });

const deletion = Deletion.make({
  userId,
  through: ErasedThrough.make(12),
  requestedAt: DateTime.makeUnsafe("2026-11-02T09:00:00Z"),
});

const churn = Churn.make({ userId, through: ErasedThrough.make(15), generation: Generation.make(9) });

it.effect("deletes a row once its window has passed and arms the alarm for the next row", () =>
  Effect.gen(function* () {
    const memory = memoryStorage();
    const ledger = ledgerEntries(memory.storage, retention);

    yield* ledger.recordErasure(request(8));
    const armedAt = memory.alarm();
    yield* TestClock.adjust("10 seconds");
    yield* ledger.recordErasure(request(12));
    yield* TestClock.adjust("20 seconds");
    yield* ledger.alarm();
    const entries = yield* ledger.listErasures();

    expect({
      armedAt,
      kept: memory.throughs(),
      alarm: memory.alarm(),
      entries: Array.map(entries, ({ through }) => through),
    }).toStrictEqual({ armedAt: 30_000, kept: ["0000000000000012"], alarm: 40_000, entries: [12] });
  }),
);

it.effect("expires the other rows past one it cannot decode, keeps that one with a pass armed, and logs it", () =>
  Effect.gen(function* () {
    const memory = memoryStorage();
    const ledger = ledgerEntries(memory.storage, retention);

    memory.rows.set("erasure:0000000000000003", { through: "three" });
    yield* ledger.recordErasure(request(8));
    yield* TestClock.adjust("30 seconds");
    const { lines } = yield* withLogLines(ledger.alarm());
    const listed = yield* Effect.exit(ledger.listErasures());

    expect({
      kept: memory.throughs(),
      alarm: memory.alarm(),
      lines,
      listDies: Exit.hasDies(listed),
    }).toStrictEqual({
      kept: ["0000000000000003"],
      alarm: 60_000,
      lines: [
        'level=INFO message="Case erasure entries expired" expired=1',
        'level=ERROR message="Case erasure entries undecodable" undecodable=1',
      ],
      listDies: true,
    });
  }),
);

it.effect("arms the alarm again an hour later when the expiry pass cannot reach storage", () =>
  Effect.gen(function* () {
    const memory = memoryStorage();
    const ledger = ledgerEntries(memory.storage, retention);

    yield* ledger.recordErasure(request(8));
    yield* TestClock.adjust("30 seconds");
    memory.failing.add("transaction");
    const { lines } = yield* withLogLines(ledger.alarm());

    expect({ kept: memory.throughs(), alarm: memory.alarm(), lines }).toStrictEqual({
      kept: ["0000000000000008"],
      alarm: 3_630_000,
      lines: ['level=WARN message="Case erasure ledger storage failed" operation=ExpireErasures'],
    });
  }),
);

it.effect("fails a list it cannot read as a storage failure, not a defect", () =>
  Effect.gen(function* () {
    const memory = memoryStorage();
    const ledger = ledgerEntries(memory.storage, retention);

    memory.failing.add("list");
    const failure = yield* Effect.flip(ledger.listErasures());

    expect(failure._tag).toBe("LedgerStorageFailed");
  }),
);

it.effect("lists a row stored before deletion and workflow expiry, which has no _tag, as a case", () =>
  Effect.gen(function* () {
    const memory = memoryStorage();
    const ledger = ledgerEntries(memory.storage, retention);

    memory.rows.set("erasure:0000000000000008", {
      userId: "u-sam",
      through: 8,
      openedSeq: 5,
      openedAt: "2026-10-27T10:00:05.000Z",
      mode: "resolved",
      recordedAt: "2026-10-28T09:00:00.000Z",
    });

    const entries = yield* ledger.listErasures();

    expect(entries).toStrictEqual([
      {
        ...Case.make({ ...request(8), mode: "resolved" }),
        recordedAt: DateTime.makeUnsafe("2026-10-28T09:00:00Z"),
      },
    ]);
  }),
);

it.effect(
  "stores a case row as earlier releases did and the other kinds tagged, lists each and expires all three",
  () =>
    Effect.gen(function* () {
      const memory = memoryStorage();
      const ledger = ledgerEntries(memory.storage, retention);
      const recordedAt = DateTime.makeUnsafe("1970-01-01T00:00:00Z");

      yield* ledger.recordErasure(request(8));
      yield* ledger.recordErasure(deletion);
      yield* ledger.recordErasure(churn);
      const stored = Array.fromIterable(memory.rows.values());
      const listed = yield* ledger.listErasures();
      yield* TestClock.adjust("30 seconds");
      yield* ledger.alarm();

      expect({ stored, listed, kept: memory.throughs(), alarm: memory.alarm() }).toStrictEqual({
        stored: [
          {
            userId: "u-sam",
            through: 8,
            openedSeq: 5,
            openedAt: "2026-10-27T10:00:05.000Z",
            mode: "unresolved",
            recordedAt: "1970-01-01T00:00:00.000Z",
          },
          {
            // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the stored row is encoded JSON, compared as storage holds it.
            _tag: "Deletion",
            userId: "u-sam",
            through: 12,
            requestedAt: "2026-11-02T09:00:00.000Z",
            recordedAt: "1970-01-01T00:00:00.000Z",
          },
          // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the stored row is encoded JSON, compared as storage holds it.
          { _tag: "Churn", userId: "u-sam", through: 15, generation: 9, recordedAt: "1970-01-01T00:00:00.000Z" },
        ],
        listed: [
          { ...request(8), recordedAt },
          { ...deletion, recordedAt },
          { ...churn, recordedAt },
        ],
        kept: [],
        alarm: null,
      });
    }),
);

it.effect(
  "stores rows that a ledger built before the kinds reads only as cases, so rollback stops at this release",
  () =>
    Effect.gen(function* () {
      const EntryBeforeKinds = Schema.toCodecJson(
        Schema.Struct({
          userId: UserId,
          through: ErasedThrough,
          openedSeq: AccountCaseSeq,
          openedAt: Schema.DateTimeUtc,
          mode: CaseErasureMode,
          recordedAt: Schema.DateTimeUtc,
        }),
      );

      const memory = memoryStorage();
      const ledger = ledgerEntries(memory.storage, retention);

      yield* ledger.recordErasure(request(8));
      yield* ledger.recordErasure(deletion);
      yield* ledger.recordErasure(churn);

      const read = yield* Effect.forEach(
        memory.rows.values(),
        (row) =>
          Effect.match(Schema.decodeUnknownEffect(EntryBeforeKinds)(row), {
            onFailure: () => "refused",
            onSuccess: ({ through }) => `case ${through}`,
          }),
        { concurrency: 1 },
      );

      expect(read).toStrictEqual(["case 8", "refused", "refused"]);
    }),
);
