import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";

import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";
import * as DomainInMemory from "@alchemy.run/domain/InMemory";
import { expect, it } from "@effect/vitest";

import { AccountNotDeletable, AccountStatus, AccountUpdateFailed } from "@pourover/onboarding/AccountStatus.external";
import { AccountCaseSeq, ErasedThrough, accountCaseTimings } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import {
  type CaseErasureMode,
  CaseErasureRequest,
  CaseErasureResult,
  CaseStore,
} from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { DeleteAccount } from "@pourover/onboarding/Client/DeleteAccount.command";
import { Generation } from "@pourover/onboarding/Client/Generation";
import { ReminderMail } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { SaveProfile } from "@pourover/onboarding/Client/SaveProfile.command";
import { ReappliedErasure, ReapplyResult } from "@pourover/onboarding/ClientMaintenanceReapply";
import { CurrentActor } from "@pourover/onboarding/CurrentActor.context";
import { Onboarding, onboardingHandlers } from "@pourover/onboarding/Onboarding.model";
import { UserId } from "@pourover/onboarding/UserId";

import { CaseReapply, CaseStoreFromLedger } from "../../src/onboarding/CaseStore.ts";
import { CaseTimings } from "../../src/onboarding/CaseTimings.ts";
import { CaseErasureLedger, CaseErasureLedgerUnavailable } from "../../src/onboarding/ledger/CaseErasureLedger.ts";
import { CaseErasureEntry } from "../../src/onboarding/ledger/CaseErasureLedgerRpcs.ts";
import { inWorkerEvent } from "../support/inWorkerEvent.ts";
import { withLogLines } from "../support/withLogLines.ts";

type Call =
  | { readonly call: "record"; readonly erasure: unknown }
  | { readonly call: "eraseHistory"; readonly target: string; readonly request: unknown }
  | { readonly call: "purgeInbox"; readonly policy: string; readonly source: string; readonly through: number }
  | { readonly call: "eraseView"; readonly view: string; readonly source: string; readonly request: unknown };

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
const behind: DomainCloudflare.EraseHistoryResult = { _tag: "Behind", version: 0 };

const erasedHistory: DomainCloudflare.EraseHistoryResult = {
  // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
  _tag: "Erased",
  counts: { events: 8, receipts: 6, outbox: 2, scheduled: 3 },
};

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
const viewErased: DomainCloudflare.EraseViewResult = { _tag: "Erased", inputs: 4 };

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
const viewBehind: DomainCloudflare.EraseViewResult = { _tag: "Behind", checkpoint: 7 };

const seeded = { before: 6, after: 6 };

const openedAt = DateTime.makeUnsafe("2026-10-27T10:00:05Z");

const erasing = (
  version: "behind" | "current",
  ledger: "up" | "down" = "up",
  view: "behind" | "current" = "current",
) => {
  const calls: globalThis.Array<Call> = [];

  const recording = Layer.succeed(CaseErasureLedger, {
    record: (erasure) =>
      ledger === "up"
        ? Effect.sync(() => {
            calls.push({ call: "record", erasure });

            return { ...erasure, recordedAt: openedAt };
          })
        : Effect.fail(CaseErasureLedgerUnavailable.make({})),
    entries: () => Effect.succeed([]),
  });

  const erasure = Layer.succeed(DomainCloudflare.DomainErasure, {
    eraseHistory: (target, request) =>
      Effect.sync(() => {
        calls.push({ call: "eraseHistory", target: `${target.aggregate}/${target.id}`, request });

        return version === "behind" ? behind : erasedHistory;
      }),
    purgeInbox: (policy, source, through) =>
      Effect.sync(() => {
        calls.push({
          call: "purgeInbox",
          policy: policy.policyName,
          source: `${source.aggregate}/${source.id}`,
          through,
        });

        return { purged: policy.policyName === "AccountWrite" ? 1 : 0 };
      }),
    eraseView: (erased, source, request) =>
      Effect.sync(() => {
        calls.push({ call: "eraseView", view: erased.viewName, source: `${source.aggregate}/${source.id}`, request });

        return view === "behind" ? viewBehind : viewErased;
      }),
    seedView: () => Effect.die(new Error("An erase never seeds a view")),
    seenThrough: () => Effect.die(new Error("An erase never reads the seen high-water")),
    advanceVersion: () => Effect.die(new Error("An erase never advances the version")),
    lastEventThrough: () => Effect.die(new Error("An erase never reads a stored event")),
  });

  return { calls, store: CaseStoreFromLedger.pipe(Layer.provide(Layer.merge(erasure, recording))) };
};

const erase = (mode: CaseErasureMode, version: "behind" | "current") => {
  const { calls, store } = erasing(version);

  return Effect.gen(function* () {
    const context = yield* Layer.build(store);
    const caseStore = Context.get(context, CaseStore);

    const result = yield* caseStore
      .erase({
        userId: UserId.make("u-sam"),
        through: ErasedThrough.make(8),
        openedSeq: AccountCaseSeq.make(5),
        openedAt,
        mode,
      })
      .pipe(inWorkerEvent);

    return { result, calls };
  }).pipe(Effect.scoped);
};

const recorded = (mode: CaseErasureMode) => ({
  call: "record",
  erasure: CaseErasureRequest.cases.Case.make({
    userId: UserId.make("u-sam"),
    through: ErasedThrough.make(8),
    openedSeq: AccountCaseSeq.make(5),
    openedAt,
    mode,
  }),
});

const purges = Array.map(
  ["AccountWrite", "Reminders", "ReminderDelivery", "AccountCaseRetention", "AccountCaseAlerts"],
  (policy) => ({ call: "purgeInbox", policy, source: "ClientOnboarding/u-sam", through: 8 }),
);

const progressErased = (through: number, unlistInState?: "Deleted") => ({
  call: "eraseView",
  view: "ClientProgress",
  source: "ClientOnboarding/u-sam",
  request: unlistInState === undefined ? { through } : { through, unlistInState },
});

it.effect("erases an unresolved case with every timer of the expired workflow, then every other policy's rows", () =>
  Effect.gen(function* () {
    const erased = yield* erase("unresolved", "current");

    expect(erased).toStrictEqual({
      result: CaseErasureResult.cases.Erased.make({
        counts: { events: 8, receipts: 6, outbox: 2, scheduled: 3, inbox: 1 },
      }),
      calls: [
        recorded("unresolved"),
        {
          call: "eraseHistory",
          target: "ClientOnboarding/u-sam",
          request: {
            through: 8,
            cancelAllScheduledInState: "Expired",
            cancelScheduledIds: ["case-review:5", "case-final:5", "case-expire:5"],
          },
        },
        ...purges,
        progressErased(8),
      ],
    });
  }),
);

it.effect("erases a resolved case with only that case's timers, keeping the completed workflow's own", () =>
  Effect.gen(function* () {
    const erased = yield* erase("resolved", "current");

    expect(erased.calls).toStrictEqual([
      recorded("resolved"),
      {
        call: "eraseHistory",
        target: "ClientOnboarding/u-sam",
        request: { through: 8, cancelScheduledIds: ["case-review:5", "case-final:5", "case-expire:5"] },
      },
      ...purges,
      progressErased(8),
    ]);
  }),
);

it.effect("purges no policy when the stored workflow is behind the expiry", () =>
  Effect.gen(function* () {
    const erased = yield* erase("unresolved", "behind");

    expect({ result: erased.result, calls: Array.map(erased.calls, ({ call }) => call) }).toStrictEqual({
      result: CaseErasureResult.cases.Behind.make({ version: 0 }),
      calls: ["record", "eraseHistory"],
    });
  }),
);

it.effect("erases nothing and is unavailable when the ledger cannot record the erasure", () =>
  Effect.gen(function* () {
    const { calls, store } = erasing("current", "down");
    const context = yield* Layer.build(store);

    const failure = yield* Context.get(context, CaseStore)
      .erase({
        userId: UserId.make("u-sam"),
        through: ErasedThrough.make(8),
        openedSeq: AccountCaseSeq.make(5),
        openedAt,
        mode: "unresolved",
      })
      .pipe(inWorkerEvent, Effect.flip);

    expect({ failure: failure._tag, calls }).toStrictEqual({ failure: "CaseStoreUnavailable", calls: [] });
  }).pipe(Effect.scoped),
);

const requestedAt = DateTime.makeUnsafe("2026-11-02T09:00:00Z");

const eraseDeletion = (version: "behind" | "current", ledger: "up" | "down" = "up") => {
  const { calls, store } = erasing(version, ledger);

  return Effect.gen(function* () {
    const context = yield* Layer.build(store);

    const result = yield* Context.get(context, CaseStore)
      .eraseDeletion({ userId: UserId.make("u-sam"), through: ErasedThrough.make(6), requestedAt })
      .pipe(inWorkerEvent, Effect.result);

    return { result, calls };
  }).pipe(Effect.scoped);
};

const deletionPurges = Array.map(purges, (purge) => ({ ...purge, through: 6 }));

it.effect("records a deletion, then erases its history with every scheduled job, then every other policy's rows", () =>
  Effect.gen(function* () {
    const erased = yield* eraseDeletion("current");

    expect(erased).toStrictEqual({
      result: Result.succeed(
        CaseErasureResult.cases.Erased.make({ counts: { events: 8, receipts: 6, outbox: 2, scheduled: 3, inbox: 1 } }),
      ),
      calls: [
        {
          call: "record",
          erasure: CaseErasureRequest.cases.Deletion.make({
            userId: UserId.make("u-sam"),
            through: ErasedThrough.make(6),
            requestedAt,
          }),
        },
        {
          call: "eraseHistory",
          target: "ClientOnboarding/u-sam",
          request: {
            through: 6,
            cancelAllScheduledInState: "Deleted",
            cancelScheduledIds: [],
            unlistInState: "Deleted",
          },
        },
        ...deletionPurges,
        progressErased(6, "Deleted"),
      ],
    });
  }),
);

it.effect("purges no policy when the stored workflow is behind the deletion", () =>
  Effect.gen(function* () {
    const erased = yield* eraseDeletion("behind");

    expect({ result: erased.result, calls: Array.map(erased.calls, ({ call }) => call) }).toStrictEqual({
      result: Result.succeed(CaseErasureResult.cases.Behind.make({ version: 0 })),
      calls: ["record", "eraseHistory"],
    });
  }),
);

it.effect("erases nothing of a deleted account and is unavailable when the ledger cannot record it", () =>
  Effect.gen(function* () {
    const erased = yield* eraseDeletion("current", "down");

    expect({
      failure: Result.isFailure(erased.result) && erased.result.failure._tag,
      calls: erased.calls,
    }).toStrictEqual({ failure: "CaseStoreUnavailable", calls: [] });
  }),
);

const eraseChurn = (version: "behind" | "current", ledger: "up" | "down" = "up") => {
  const { calls, store } = erasing(version, ledger);

  return Effect.gen(function* () {
    const context = yield* Layer.build(store);

    const result = yield* Context.get(context, CaseStore)
      .eraseChurn({ userId: UserId.make("u-sam"), through: ErasedThrough.make(9), generation: Generation.make(3) })
      .pipe(inWorkerEvent, Effect.result);

    return { result, calls };
  }).pipe(Effect.scoped);
};

it.effect("records a workflow expiry, then erases its history cancelling no job, then every other policy's rows", () =>
  Effect.gen(function* () {
    const erased = yield* eraseChurn("current");

    expect(erased).toStrictEqual({
      result: Result.succeed(
        CaseErasureResult.cases.Erased.make({ counts: { events: 8, receipts: 6, outbox: 2, scheduled: 3, inbox: 1 } }),
      ),
      calls: [
        {
          call: "record",
          erasure: CaseErasureRequest.cases.Churn.make({
            userId: UserId.make("u-sam"),
            through: ErasedThrough.make(9),
            generation: Generation.make(3),
          }),
        },
        { call: "eraseHistory", target: "ClientOnboarding/u-sam", request: { through: 9, cancelScheduledIds: [] } },
        ...Array.map(purges, (purge) => ({ ...purge, through: 9 })),
        progressErased(9),
      ],
    });
  }),
);

it.effect("purges no policy when the stored workflow is behind the workflow expiry", () =>
  Effect.gen(function* () {
    const erased = yield* eraseChurn("behind");

    expect({ result: erased.result, calls: Array.map(erased.calls, ({ call }) => call) }).toStrictEqual({
      result: Result.succeed(CaseErasureResult.cases.Behind.make({ version: 0 })),
      calls: ["record", "eraseHistory"],
    });
  }),
);

it.effect("erases nothing of an expired workflow and is unavailable when the ledger cannot record it", () =>
  Effect.gen(function* () {
    const erased = yield* eraseChurn("current", "down");

    expect({
      failure: Result.isFailure(erased.result) && erased.result.failure._tag,
      calls: erased.calls,
    }).toStrictEqual({ failure: "CaseStoreUnavailable", calls: [] });
  }),
);

it.effect(
  "dies when the progress view has not applied the erase yet, after erasing the history, so it is redelivered",
  () =>
    Effect.gen(function* () {
      const { calls, store } = erasing("current", "up", "behind");
      const context = yield* Layer.build(store);

      const { result: exit, lines } = yield* withLogLines(
        Context.get(context, CaseStore)
          .eraseChurn({ userId: UserId.make("u-sam"), through: ErasedThrough.make(9), generation: Generation.make(3) })
          .pipe(inWorkerEvent, Effect.exit),
      );

      expect({
        died: Exit.hasDies(exit),
        calls: Array.map(calls, ({ call }) => call),
        lines,
      }).toStrictEqual({
        died: true,
        calls: ["record", "eraseHistory", ...Array.map(purges, ({ call }) => call), "eraseView"],
        lines: ['level=ERROR message="View erase behind" userId=u-sam through=9 view=ClientProgress checkpoint=7'],
      });
    }).pipe(Effect.scoped),
);

it.effect("seeds the progress view after advancing the version past what every reader saw, before erasing again", () =>
  Effect.gen(function* () {
    const sam = UserId.make("u-sam");
    const calls: globalThis.Array<string> = [];

    const ledger = Layer.succeed(CaseErasureLedger, {
      record: (request) => Effect.succeed({ ...request, recordedAt: openedAt }),
      entries: () =>
        Effect.succeed([
          CaseErasureEntry.cases.Churn.make({
            userId: sam,
            through: ErasedThrough.make(5),
            generation: Generation.make(2),
            recordedAt: openedAt,
          }),
        ]),
    });

    const erasure = Layer.mock(DomainCloudflare.DomainErasure, {
      seenThrough: () => Effect.sync(() => void calls.push("seenThrough")).pipe(Effect.as(7)),
      advanceVersion: (_source, to) =>
        Effect.sync(() => void calls.push(`advanceVersion ${to}`)).pipe(Effect.as({ before: 3, after: to })),
      seedView: (view) => Effect.sync(() => void calls.push(`seedView ${view.viewName}`)).pipe(Effect.as(seeded)),
      eraseHistory: () => Effect.sync(() => void calls.push("eraseHistory")).pipe(Effect.as(erasedHistory)),
      purgeInbox: () => Effect.succeed({ purged: 0 }),
      eraseView: (view) => Effect.sync(() => void calls.push(`eraseView ${view.viewName}`)).pipe(Effect.as(viewErased)),
    });

    const context = yield* Layer.build(
      CaseReapply.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ledger,
            erasure,
            Layer.mock(ClientOnboarding, {
              get: () => Effect.succeed(ClientOnboardingState.cases.NotStarted.make({ reminders: "active" })),
            }),
            Layer.mock(AccountStatus, {}),
            Layer.mock(AccountCaseAlert, {}),
            CaseTimings.layer,
            ReminderOffsets.layer,
          ),
        ),
      ),
    );

    yield* Context.get(context, CaseReapply).reapply({ userId: sam }).pipe(inWorkerEvent);

    expect(calls).toStrictEqual([
      "seenThrough",
      "advanceVersion 7",
      "seedView ClientProgress",
      "eraseHistory",
      "eraseView ClientProgress",
    ]);
  }).pipe(Effect.scoped),
);

it.effect(
  "erases every entry of a deleted workflow again, re-records each, and reports an auth user it cannot delete",
  () =>
    Effect.gen(function* () {
      const sam = UserId.make("u-sam");
      const recordedAt = DateTime.makeUnsafe("2026-11-03T09:00:00Z");
      const deletedAt = DateTime.makeUnsafe("2026-11-02T09:00:00Z");
      const reRecorded: globalThis.Array<string> = [];
      const erased: globalThis.Array<unknown> = [];

      const ledger = Layer.succeed(CaseErasureLedger, {
        record: (request) =>
          Effect.sync(() => {
            reRecorded.push(`${request._tag} ${request.through}`);

            return { ...request, recordedAt };
          }),
        entries: () =>
          Effect.succeed([
            CaseErasureEntry.cases.Case.make({
              userId: sam,
              through: ErasedThrough.make(4),
              openedSeq: AccountCaseSeq.make(2),
              openedAt,
              mode: "unresolved",
              recordedAt: openedAt,
            }),
            CaseErasureEntry.cases.Deletion.make({
              userId: sam,
              through: ErasedThrough.make(6),
              requestedAt: deletedAt,
              recordedAt: openedAt,
            }),
            CaseErasureEntry.cases.Churn.make({
              userId: sam,
              through: ErasedThrough.make(9),
              generation: Generation.make(3),
              recordedAt: openedAt,
            }),
          ]),
      });

      const erasure = Layer.mock(DomainCloudflare.DomainErasure, {
        eraseView: () => Effect.succeed(viewErased),
        seedView: () => Effect.succeed(seeded),
        seenThrough: () => Effect.succeed(0),
        advanceVersion: (_source, to) => Effect.succeed({ before: 6, after: to }),
        eraseHistory: (_target, request) =>
          Effect.sync(() => {
            erased.push(request);

            return erasedHistory;
          }),
        purgeInbox: () => Effect.succeed({ purged: 0 }),
      });

      const onboardings = Layer.mock(ClientOnboarding, {
        get: () =>
          Effect.succeed(
            ClientOnboardingState.cases.Deleted.make({ requestedAt: deletedAt, erasedThrough: ErasedThrough.make(6) }),
          ),
      });

      const accountStatus = Layer.mock(AccountStatus, {
        deleteAuthUser: () => Effect.fail(AccountNotDeletable.make({})),
      });

      const context = yield* Layer.build(
        CaseReapply.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              ledger,
              erasure,
              onboardings,
              accountStatus,
              Layer.mock(AccountCaseAlert, {}),
              CaseTimings.layer,
              ReminderOffsets.layer,
            ),
          ),
        ),
      );

      const { result: answer, lines } = yield* withLogLines(
        Context.get(context, CaseReapply).reapply({ userId: sam }).pipe(inWorkerEvent),
      );

      expect({
        version: answer.version,
        reapplied: Array.map(answer.reapplied, (entry) => ({
          kind: entry._tag,
          through: entry.through,
          result: entry.result._tag,
          authUser: ReappliedErasure.match(entry, {
            Case: () => "none",
            Deletion: ({ authUser }) => authUser ?? "none",
            Churn: () => "none",
          }),
        })),
        reRecorded,
        erased,
        lines,
      }).toStrictEqual({
        version: { before: 6, after: 9 },
        reapplied: [
          { kind: "Case", through: 4, result: "Erased", authUser: "none" },
          { kind: "Deletion", through: 6, result: "Erased", authUser: "not-deletable" },
          { kind: "Churn", through: 9, result: "Erased", authUser: "none" },
        ],
        reRecorded: ["Case 4", "Deletion 6", "Churn 9"],
        erased: [
          {
            through: 4,
            cancelAllScheduledInState: "Expired",
            cancelScheduledIds: ["case-review:2", "case-final:2", "case-expire:2"],
          },
          {
            through: 6,
            cancelAllScheduledInState: "Deleted",
            cancelScheduledIds: [],
            unlistInState: "Deleted",
          },
          { through: 9, cancelScheduledIds: [] },
        ],
        lines: [
          'level=INFO message="Account case version advanced" userId=u-sam before=6 after=9',
          'level=INFO message="Progress view seeded" userId=u-sam view=ClientProgress before=6 after=6',
          'level=ERROR message="Account not deletable" userId=u-sam',
          'level=INFO message="Account case erase reapplied" userId=u-sam through=4 kind=Case result=Erased',
          'level=INFO message="Account case erase reapplied" userId=u-sam through=6 kind=Deletion result=Erased',
          'level=INFO message="Account case erase reapplied" userId=u-sam through=9 kind=Churn result=Erased',
        ],
      });
    }).pipe(Effect.scoped),
);

type ChurnRestore = {
  readonly state: ClientOnboardingState;
  readonly before: number;
  readonly through?: number;
  readonly lastEvent?: DomainCloudflare.LastEventThroughResult;
};

// oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
const erasedThroughRow: DomainCloudflare.LastEventThroughResult = { _tag: "None" };

const churnReapply = Effect.fnUntraced(function* ({
  state,
  before,
  through = 5,
  lastEvent = erasedThroughRow,
}: ChurnRestore) {
  const sam = UserId.make("u-sam");
  const erased: globalThis.Array<unknown> = [];

  const ledger = Layer.succeed(CaseErasureLedger, {
    record: (request) => Effect.succeed({ ...request, recordedAt: openedAt }),
    entries: () =>
      Effect.succeed([
        CaseErasureEntry.cases.Churn.make({
          userId: sam,
          through: ErasedThrough.make(through),
          generation: Generation.make(2),
          recordedAt: openedAt,
        }),
      ]),
  });

  const erasure = Layer.mock(DomainCloudflare.DomainErasure, {
    eraseView: () => Effect.succeed(viewErased),
    seedView: () => Effect.succeed(seeded),
    seenThrough: () => Effect.succeed(before),
    advanceVersion: (_source, to) => Effect.succeed({ before, after: Math.max(before, to) }),
    lastEventThrough: () => Effect.succeed(lastEvent),
    eraseHistory: (_target, request) =>
      Effect.sync(() => {
        erased.push(request);

        return erasedHistory;
      }),
    purgeInbox: () => Effect.succeed({ purged: 0 }),
  });

  const context = yield* Layer.build(
    CaseReapply.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          ledger,
          erasure,
          Layer.mock(ClientOnboarding, { get: () => Effect.succeed(state) }),
          Layer.mock(AccountStatus, {}),
          Layer.mock(AccountCaseAlert, {}),
          CaseTimings.layer,
          ReminderOffsets.layer,
        ),
      ),
    ),
  );

  const answer = yield* Context.get(context, CaseReapply).reapply({ userId: sam }).pipe(inWorkerEvent);

  return { results: Array.map(answer.reapplied, ({ result }) => result._tag), erased };
}, Effect.scoped);

it.effect("erases a workflow expiry row again on a workflow restored to before it started, and sends nothing", () =>
  Effect.gen(function* () {
    const reapplied = yield* churnReapply({
      state: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
      before: 2,
    });

    expect(reapplied).toStrictEqual({ results: ["Erased"], erased: [{ through: 5, cancelScheduledIds: [] }] });
  }),
);

it.effect("erases a held workflow expiry row again under a newer workflow, and expires nothing", () =>
  Effect.gen(function* () {
    const newer = ClientOnboardingState.cases.NeedsProfile.make({
      startedAt: openedAt,
      generation: Generation.make(6),
      reminders: "active",
    });

    const reapplied = yield* churnReapply({ state: newer, before: 6 });

    expect(reapplied).toStrictEqual({ results: ["Erased"], erased: [{ through: 5, cancelScheduledIds: [] }] });
  }),
);

it.effect("erases a diverged workflow expiry row again under a workflow started after it, and expires nothing", () =>
  Effect.gen(function* () {
    const startedAfter = ClientOnboardingState.cases.NeedsProfile.make({
      startedAt: openedAt,
      generation: Generation.make(6),
      reminders: "active",
    });

    const reapplied = yield* churnReapply({
      state: startedAfter,
      before: 7,
      through: 4,
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
      lastEvent: { _tag: "Stored", seq: 3, event: { _tag: "Churned" } },
    });

    expect(reapplied).toStrictEqual({ results: ["Erased"], erased: [{ through: 4, cancelScheduledIds: [] }] });
  }),
);

it.effect("logs the erases it made again before an auth user deletion that fails, and fails with it", () =>
  Effect.gen(function* () {
    const sam = UserId.make("u-sam");
    const deletedAt = DateTime.makeUnsafe("2026-11-02T09:00:00Z");

    const ledger = Layer.succeed(CaseErasureLedger, {
      record: (request) => Effect.succeed({ ...request, recordedAt: openedAt }),
      entries: () =>
        Effect.succeed([
          CaseErasureEntry.cases.Deletion.make({
            userId: sam,
            through: ErasedThrough.make(6),
            requestedAt: deletedAt,
            recordedAt: openedAt,
          }),
        ]),
    });

    const erasure = Layer.mock(DomainCloudflare.DomainErasure, {
      eraseView: () => Effect.succeed(viewErased),
      seedView: () => Effect.succeed(seeded),
      seenThrough: () => Effect.succeed(6),
      advanceVersion: () => Effect.succeed({ before: 6, after: 6 }),
      eraseHistory: () => Effect.succeed(erasedHistory),
      purgeInbox: () => Effect.succeed({ purged: 0 }),
    });

    const deleted = ClientOnboardingState.cases.Deleted.make({
      requestedAt: deletedAt,
      erasedThrough: ErasedThrough.make(6),
    });

    const context = yield* Layer.build(
      CaseReapply.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ledger,
            erasure,
            Layer.mock(ClientOnboarding, { get: () => Effect.succeed(deleted) }),
            Layer.mock(AccountStatus, { deleteAuthUser: () => Effect.fail(AccountUpdateFailed.make({})) }),
            Layer.mock(AccountCaseAlert, {}),
            CaseTimings.layer,
            ReminderOffsets.layer,
          ),
        ),
      ),
    );

    const { result: failure, lines } = yield* withLogLines(
      Context.get(context, CaseReapply).reapply({ userId: sam }).pipe(inWorkerEvent, Effect.flip),
    );

    expect({ failure: failure._tag, lines }).toStrictEqual({
      failure: "AccountUpdateFailed",
      lines: [
        'level=INFO message="Account case version advanced" userId=u-sam before=6 after=6',
        'level=INFO message="Progress view seeded" userId=u-sam view=ClientProgress before=6 after=6',
        'level=INFO message="Account case erase reapplied" userId=u-sam through=6 kind=Deletion result=Erased',
      ],
    });
  }).pipe(Effect.scoped),
);

it.effect("answers the deletion a client recorded first when the restored workflow is deleted under reapply", () =>
  Effect.gen(function* () {
    const sam = UserId.make("u-sam");

    const asSam = Effect.provideService(CurrentActor, {
      userId: "u-sam",
      role: "client",
      status: "created",
      sessionStartedAt: DateTime.makeUnsafe("2026-11-03T08:58:00Z"),
    });

    const platform = DomainInMemory.make({ manual: true, now: () => Date.parse("2026-11-03T09:00:00Z") });

    const hosted = yield* Layer.build(
      Onboarding.layer(
        onboardingHandlers("record", accountCaseTimings).pipe(
          Layer.provide(
            Layer.mergeAll(
              ReminderOffsets.layer,
              Layer.mock(ReminderMail, {}),
              Layer.mock(AccountStatus, {}),
              Layer.mock(AccountCaseAlert, {}),
              Layer.mock(CaseStore, {}),
            ),
          ),
        ),
      ).pipe(Layer.provide(platform.layer)),
    );

    const onboardings = Context.get(hosted, ClientOnboarding);

    yield* onboardings
      .send(SaveProfile.make({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }))
      .pipe(asSam);

    const clientDeletesFirst = Layer.succeed(CaseErasureLedger, {
      record: (request) =>
        onboardings
          .send(DeleteAccount.make({ userId: sam }))
          .pipe(asSam, Effect.orDie, Effect.as({ ...request, recordedAt: openedAt })),
      entries: () =>
        Effect.succeed([
          CaseErasureEntry.cases.Deletion.make({
            userId: sam,
            through: ErasedThrough.make(4),
            requestedAt: openedAt,
            recordedAt: openedAt,
          }),
        ]),
    });

    const erasure = Layer.mock(DomainCloudflare.DomainErasure, {
      eraseView: () => Effect.succeed(viewErased),
      seedView: () => Effect.succeed(seeded),
      seenThrough: () => Effect.succeed(1),
      advanceVersion: () => Effect.succeed({ before: 1, after: 4 }),
    });

    const context = yield* Layer.build(
      CaseReapply.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            clientDeletesFirst,
            erasure,
            Layer.succeed(ClientOnboarding, onboardings),
            Layer.mock(AccountStatus, { deleteAuthUser: () => Effect.void }),
            Layer.mock(AccountCaseAlert, {}),
            CaseTimings.layer,
            ReminderOffsets.layer,
          ),
        ),
      ),
    );

    const answer = yield* Context.get(context, CaseReapply).reapply({ userId: sam }).pipe(inWorkerEvent);

    expect(answer.reapplied).toStrictEqual([
      ReappliedErasure.cases.Deletion.make({
        through: ErasedThrough.make(4),
        recordedAt: openedAt,
        result: ReapplyResult.cases.ReDeleted.make({ through: ErasedThrough.make(2) }),
        authUser: "deleted",
      }),
    ]);
  }).pipe(Effect.scoped),
);

it.effect("expires a restored workflow below the newest of two diverged workflow expiry rows, for both rows", () =>
  Effect.gen(function* () {
    const sam = UserId.make("u-sam");
    const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });
    const platform = DomainInMemory.make({ manual: true, now: () => Date.parse("2026-11-03T09:00:00Z") });

    const hosted = yield* Layer.build(
      Onboarding.layer(
        onboardingHandlers("record", accountCaseTimings).pipe(
          Layer.provide(
            Layer.mergeAll(
              ReminderOffsets.layer,
              Layer.mock(ReminderMail, {}),
              Layer.mock(AccountStatus, {}),
              Layer.mock(AccountCaseAlert, {}),
              Layer.mock(CaseStore, {}),
            ),
          ),
        ),
      ).pipe(Layer.provide(platform.layer)),
    );

    const onboardings = Context.get(hosted, ClientOnboarding);

    yield* Effect.forEach(
      ["Sam", "Samuel", "Sammy", "Sam V", "Samuel V", "Sammy V"],
      (displayName) =>
        onboardings.send(SaveProfile.make({ userId: sam, profile: { displayName, countryCode: "MT" } })).pipe(asSam),
      { concurrency: 1 },
    );

    const restored = yield* onboardings.get(sam);
    const erased: globalThis.Array<unknown> = [];

    const churnRow = (through: number, generation: number) =>
      CaseErasureEntry.cases.Churn.make({
        userId: sam,
        through: ErasedThrough.make(through),
        generation: Generation.make(generation),
        recordedAt: openedAt,
      });

    const ledger = Layer.succeed(CaseErasureLedger, {
      record: (request) => Effect.succeed({ ...request, recordedAt: openedAt }),
      entries: () => Effect.succeed([churnRow(4, 2), churnRow(10, 8)]),
    });

    const erasure = Layer.mock(DomainCloudflare.DomainErasure, {
      eraseView: () => Effect.succeed(viewErased),
      seedView: () => Effect.succeed(seeded),
      seenThrough: () => Effect.succeed(6),
      advanceVersion: () => Effect.succeed({ before: 6, after: 10 }),
      // oxlint-disable-next-line anti-slop-effect/no-manual-tagged-construction -- the host's results are plain objects with no constructor.
      lastEventThrough: () => Effect.succeed({ _tag: "Stored", seq: 3, event: { _tag: "ProfileSaved" } }),
      eraseHistory: (_target, request) =>
        Effect.sync(() => {
          erased.push(request);

          return erasedHistory;
        }),
      purgeInbox: () => Effect.succeed({ purged: 0 }),
    });

    const context = yield* Layer.build(
      CaseReapply.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            ledger,
            erasure,
            Layer.succeed(ClientOnboarding, onboardings),
            Layer.mock(AccountStatus, {}),
            Layer.mock(AccountCaseAlert, {}),
            CaseTimings.layer,
            ReminderOffsets.layer,
          ),
        ),
      ),
    );

    const answer = yield* Context.get(context, CaseReapply).reapply({ userId: sam }).pipe(inWorkerEvent);
    const after = yield* onboardings.get(sam);

    expect({
      restored: Predicate.isTagged(restored, "NeedsTerms") && restored.generation,
      reapplied: Array.map(answer.reapplied, ({ through, result }) => ({ through, result })),
      erased,
      after,
    }).toStrictEqual({
      restored: 6,
      reapplied: [
        { through: 4, result: ReapplyResult.cases.ReExpired.make({ through: ErasedThrough.make(7) }) },
        { through: 10, result: ReapplyResult.cases.ReExpired.make({ through: ErasedThrough.make(7) }) },
      ],
      erased: [],
      after: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
    });
  }).pipe(Effect.scoped),
);

const settle = ({ drain, idle }: DomainInMemory.Control) =>
  drain.pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(idle),
    Effect.repeat({ until: (settled) => settled, times: 200 }),
    Effect.flatMap((settled) => (settled ? Effect.void : Effect.die("the in-memory domain did not settle"))),
  );

it.effect("arms the expiry of a workflow that churned unseen by Reminders, from its churn, once", () =>
  Effect.gen(function* () {
    const sam = UserId.make("u-sam");
    const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });
    const day = 24 * 60 * 60 * 1000;
    const savedAt = Date.parse("2026-10-27T09:00:00Z");
    const clock = { now: savedAt };
    const platform = DomainInMemory.make({ manual: true, now: () => clock.now });
    const erasedChurns: globalThis.Array<number> = [];

    const hosted = yield* Layer.build(
      Onboarding.layer(
        onboardingHandlers("record", accountCaseTimings).pipe(
          Layer.provide(
            Layer.mergeAll(
              ReminderOffsets.layerOf({ ...ReminderOffsets.defaults, expireAfterChurn: Option.none() }),
              Layer.mock(ReminderMail, { send: () => Effect.void }),
              Layer.mock(AccountStatus, {}),
              Layer.mock(AccountCaseAlert, {}),
              Layer.mock(CaseStore, {
                eraseChurn: ({ generation }) =>
                  Effect.sync(() => erasedChurns.push(generation)).pipe(
                    Effect.as(CaseErasureResult.cases.Erased.make({ counts: { ...erasedHistory.counts, inbox: 0 } })),
                  ),
              }),
            ),
          ),
        ),
      ).pipe(Layer.provide(platform.layer)),
    );

    const onboardings = Context.get(hosted, ClientOnboarding);

    yield* onboardings
      .send(SaveProfile.make({ userId: sam, profile: { displayName: "Sam", countryCode: "MT" } }))
      .pipe(asSam);
    yield* settle(platform.control);
    clock.now = savedAt + 31 * day;
    yield* settle(platform.control);
    const churned = yield* onboardings.get(sam);

    const context = yield* Layer.build(
      CaseReapply.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(CaseErasureLedger, {
              record: () => Effect.die("no rows"),
              entries: () => Effect.succeed([]),
            }),
            Layer.mock(DomainCloudflare.DomainErasure, {
              eraseView: () => Effect.succeed(viewErased),
              seedView: () => Effect.succeed(seeded),
              seenThrough: () => Effect.succeed(2),
              advanceVersion: () => Effect.succeed({ before: 2, after: 2 }),
            }),
            Layer.succeed(ClientOnboarding, onboardings),
            Layer.mock(AccountStatus, {}),
            Layer.mock(AccountCaseAlert, {}),
            CaseTimings.layer,
            ReminderOffsets.layer,
          ),
        ),
      ),
    );

    clock.now = savedAt + 40 * day;
    const { reapply } = Context.get(context, CaseReapply);
    const { lines } = yield* withLogLines(reapply({ userId: sam }).pipe(inWorkerEvent));
    yield* reapply({ userId: sam }).pipe(inWorkerEvent);
    clock.now = savedAt + 90 * day - 1;
    yield* settle(platform.control);
    const justBefore = yield* onboardings.get(sam);
    clock.now = savedAt + 90 * day;
    yield* settle(platform.control);
    const expired = yield* onboardings.get(sam);

    expect({
      churned: churned._tag,
      lines,
      justBefore: justBefore._tag,
      expired,
      erasedChurns,
      failures: platform.control.failures.length,
    }).toStrictEqual({
      churned: "Churned",
      lines: [
        'level=INFO message="Account case version advanced" userId=u-sam before=2 after=2',
        'level=INFO message="Progress view seeded" userId=u-sam view=ClientProgress before=6 after=6',
        'level=INFO message="Workflow expiry armed" userId=u-sam generation=1 expiresAt=2027-01-25T09:00:00.000Z',
      ],
      justBefore: "Churned",
      expired: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
      erasedChurns: [1],
      failures: 0,
    });
  }).pipe(Effect.scoped),
);
