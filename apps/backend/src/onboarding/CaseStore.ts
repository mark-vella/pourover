import type * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Predicate from "effect/Predicate";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type * as Types from "effect/Types";

import type * as Aggregate from "@alchemy.run/domain/Aggregate";
import * as DomainCloudflare from "@alchemy.run/domain/Cloudflare";

import {
  AccountStatus,
  type AccountUpdateFailed,
  type AccountWriteConfigurationFailed,
} from "@pourover/onboarding/AccountStatus.external";
import { ErasedThrough, caseClock, caseTimerIds } from "@pourover/onboarding/Client/AccountCase";
import { AccountCaseAlert } from "@pourover/onboarding/Client/AccountCaseAlert.external";
import { CaseErasure } from "@pourover/onboarding/Client/CaseErasure.policy";
import { CaseReapplyAuthority } from "@pourover/onboarding/Client/CaseReapplyAuthority.context";
import {
  CaseErasureRequest,
  CaseErasureResult,
  CaseStore,
  CaseStoreUnavailable,
} from "@pourover/onboarding/Client/CaseStore.external";
import { churnExpiry } from "@pourover/onboarding/Client/churnExpiry";
import { ClientOnboarding, expiredThrough, startedAfter } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import type { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import type { ClientProgress } from "@pourover/onboarding/Client/ClientProgress.view";
import { ConfirmCaseErased } from "@pourover/onboarding/Client/ConfirmCaseErased.command";
import { DeleteRestoredAccount } from "@pourover/onboarding/Client/DeleteRestoredAccount.command";
import { AccountCaseExpired, ExpireAccountCase } from "@pourover/onboarding/Client/ExpireAccountCase.command";
import { ExpireRestoredCase } from "@pourover/onboarding/Client/ExpireRestoredCase.command";
import { ExpireRestoredWorkflow } from "@pourover/onboarding/Client/ExpireRestoredWorkflow.command";
import { WorkflowExpired } from "@pourover/onboarding/Client/ExpireWorkflow.command";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import {
  type AuthUserDeletion,
  ReappliedErasure,
  type ReapplyAnswer,
  ReapplyResult,
} from "@pourover/onboarding/ClientMaintenanceReapply";
import { Onboarding } from "@pourover/onboarding/Onboarding.model";
import type { UserId } from "@pourover/onboarding/UserId";

import { CaseTimings } from "./CaseTimings.ts";
import { CaseErasureLedger, type CaseErasureLedgerUnavailable } from "./ledger/CaseErasureLedger.ts";
import { CaseErasureEntry } from "./ledger/CaseErasureLedgerRpcs.ts";

type CaseEntry = typeof CaseErasureEntry.cases.Case.Type;

const purgedPolicies = Array.filter(Onboarding.definitions.policies, (policy) => policy !== CaseErasure);

const erasedViews = Onboarding.views;

const historyOf = (request: CaseErasureRequest): DomainCloudflare.EraseHistory<typeof ClientOnboarding> =>
  Match.valueTags(request, {
    Case: (caseRequest) => {
      const { through, openedSeq, mode } = caseRequest;
      const { review, finalNotice, expiry } = caseTimerIds(openedSeq);
      const cancelScheduledIds = [review, finalNotice, expiry];

      return mode === "unresolved"
        ? { through, cancelAllScheduledInState: "Expired" as const, cancelScheduledIds }
        : { through, cancelScheduledIds };
    },
    Deletion: (deletion) => ({
      through: deletion.through,
      cancelAllScheduledInState: "Deleted" as const,
      cancelScheduledIds: [],
      unlistInState: "Deleted" as const,
    }),
    Churn: (churn) => ({ through: churn.through, cancelScheduledIds: [] }),
  });

const viewErasureOf = (request: CaseErasureRequest): DomainCloudflare.EraseView<typeof ClientProgress> =>
  Predicate.isTagged(request, "Deletion")
    ? { through: request.through, unlistInState: "Deleted" }
    : { through: request.through };

const eraseRows = (erasure: DomainCloudflare.DomainErasure["Service"]) =>
  Effect.fnUntraced(function* (request: CaseErasureRequest) {
    const source = ClientOnboarding.ref(request.userId);
    const erased = yield* erasure.eraseHistory(source, historyOf(request));

    if (Predicate.isTagged(erased, "Behind")) {
      return CaseErasureResult.cases.Behind.make({ version: erased.version });
    }

    const purged = yield* Effect.forEach(
      purgedPolicies,
      (policy) => erasure.purgeInbox(policy, source, request.through),
      { concurrency: 1 },
    );

    const inbox = Array.reduce(purged, 0, (total, result) => total + result.purged);

    yield* Effect.forEach(
      erasedViews,
      (view) =>
        erasure.eraseView(view, source, viewErasureOf(request)).pipe(
          Effect.flatMap((result) =>
            Predicate.isTagged(result, "Behind")
              ? Effect.logError("View erase behind").pipe(
                  Effect.annotateLogs({
                    userId: request.userId,
                    through: request.through,
                    view: view.viewName,
                    checkpoint: result.checkpoint,
                  }),
                  Effect.andThen(Effect.die(new Error(`View ${view.viewName} is behind ${request.through}`))),
                )
              : Effect.void,
          ),
        ),
      { concurrency: 1, discard: true },
    );

    return CaseErasureResult.cases.Erased.make({ counts: { ...erased.counts, inbox } });
  });

/** Layer that implements `CaseStore` by recording each erasure in `CaseErasureLedger` before erasing Domain rows. */
export const CaseStoreFromLedger = CaseStore.toLayer(
  Effect.gen(function* () {
    const erasure = yield* DomainCloudflare.DomainErasure;
    const ledger = yield* CaseErasureLedger;
    const erase = eraseRows(erasure);

    const recordThenErase = Effect.fnUntraced(function* (request: CaseErasureRequest) {
      yield* ledger.record(request).pipe(
        Effect.tapError(() =>
          Effect.logWarning("Case erasure ledger unavailable").pipe(
            Effect.annotateLogs({ userId: request.userId, through: request.through }),
          ),
        ),
        Effect.mapError(() => CaseStoreUnavailable.make({})),
      );

      return yield* erase(request);
    });

    return {
      erase: (caseErasure) => recordThenErase(CaseErasureRequest.cases.Case.make(caseErasure)),
      eraseDeletion: (deletion) => recordThenErase(CaseErasureRequest.cases.Deletion.make(deletion)),
      eraseChurn: (churn) => recordThenErase(CaseErasureRequest.cases.Churn.make(churn)),
    };
  }),
);

/** Layer that wires `CaseStoreFromLedger` to `CaseErasureLedger.layer`. */
export const CaseStoreLive = CaseStoreFromLedger.pipe(Layer.provide(CaseErasureLedger.layer));

/** Layer that wires `CaseStoreLive` to Cloudflare's `DomainErasure` host layer. */
export const HostedCaseStore = CaseStoreLive.pipe(Layer.provide(DomainCloudflare.layerErasure));

/** Typed errors that reapplying recorded case erasures for a user can raise. */
export type CaseReapplyError = CaseErasureLedgerUnavailable | AccountUpdateFailed | AccountWriteConfigurationFailed;

/** Service contract for reapplying recorded case erasures and deletions onto a restored workflow. */
export type CaseReapplyService = {
  readonly reapply: (input: {
    readonly userId: UserId;
  }) => Effect.Effect<ReapplyAnswer, CaseReapplyError, Alchemy.RuntimeContext>;
};

type Receipt = {
  readonly version: number;
  readonly events: ReadonlyArray<Aggregate.EventOf<typeof ClientOnboarding>>;
};

type ErasingEvent = "AccountCaseExpired" | "AccountDeletionRequested" | "WorkflowExpired";

const committedIn = (receipt: Receipt, tag: ErasingEvent) =>
  Array.some(receipt.events, (event) => Predicate.isTagged(event, tag))
    ? Option.some(ErasedThrough.make(receipt.version))
    : Option.none();

const byThrough = Order.mapInput(Order.Number, (request: CaseErasureRequest) => request.through);

type ErasedEntry = Types.ExcludeTag<CaseErasureEntry, "Deletion">;

type EntryResult = { readonly entry: CaseErasureEntry; readonly result: ReapplyResult };

type Completion = {
  readonly completed: ReadonlyArray<EntryResult>;
  readonly maybeConfirmed: Option.Option<ErasedThrough>;
};

const requestOf = (entry: CaseErasureEntry): CaseErasureRequest =>
  CaseErasureEntry.match(entry, {
    Case: (caseEntry) => {
      const { recordedAt: _recordedAt, ...request } = caseEntry;

      return CaseErasureRequest.cases.Case.make(request);
    },
    Deletion: (deletionEntry) => {
      const { recordedAt: _recordedAt, ...request } = deletionEntry;

      return CaseErasureRequest.cases.Deletion.make(request);
    },
    Churn: (churnEntry) => {
      const { recordedAt: _recordedAt, ...request } = churnEntry;

      return CaseErasureRequest.cases.Churn.make(request);
    },
  });

const reappliedOf = (entryResult: EntryResult, maybeAuthUser: Option.Option<AuthUserDeletion>): ReappliedErasure => {
  const { entry, result } = entryResult;

  return CaseErasureEntry.match(entry, {
    Case: (caseEntry) =>
      ReappliedErasure.cases.Case.make({
        through: caseEntry.through,
        mode: caseEntry.mode,
        recordedAt: caseEntry.recordedAt,
        result,
      }),
    Deletion: (deletionEntry) =>
      Option.match(maybeAuthUser, {
        onNone: () =>
          ReappliedErasure.cases.Deletion.make({
            through: deletionEntry.through,
            recordedAt: deletionEntry.recordedAt,
            result,
          }),
        onSome: (deleted) =>
          ReappliedErasure.cases.Deletion.make({
            through: deletionEntry.through,
            recordedAt: deletionEntry.recordedAt,
            result,
            authUser: deleted,
          }),
      }),
    Churn: (churnEntry) =>
      ReappliedErasure.cases.Churn.make({
        through: churnEntry.through,
        recordedAt: churnEntry.recordedAt,
        result,
      }),
  });
};

const byEntry = Order.mapInput(byThrough, (entryResult: EntryResult) => entryResult.entry);

const logReapplied = (userId: UserId, completed: ReadonlyArray<EntryResult>) =>
  Effect.forEach(
    Array.sort(completed, byEntry),
    (entryResult) =>
      Effect.logInfo("Account case erase reapplied").pipe(
        Effect.annotateLogs({
          userId,
          through: entryResult.entry.through,
          kind: entryResult.entry._tag,
          result: entryResult.result._tag,
        }),
      ),
    { concurrency: 1, discard: true },
  );

const nothingCompleted: Completion = { completed: [], maybeConfirmed: Option.none() };

const decodeExpiry = Schema.decodeUnknownOption(Schema.toCodecJson(AccountCaseExpired));

const decodeWorkflowExpiry = Schema.decodeUnknownOption(Schema.toCodecJson(WorkflowExpired));

const isStoredAt = (
  stored: DomainCloudflare.LastEventThroughResult,
  through: number,
): stored is Types.ExtractTag<DomainCloudflare.LastEventThroughResult, "Stored"> =>
  Predicate.isTagged(stored, "Stored") && stored.seq === through;

const expiryAt = (stored: DomainCloudflare.LastEventThroughResult, through: number) =>
  isStoredAt(stored, through) ? decodeExpiry(stored.event) : Option.none();

const workflowExpiryAt = (stored: DomainCloudflare.LastEventThroughResult, through: number) =>
  isStoredAt(stored, through) ? decodeWorkflowExpiry(stored.event) : Option.none();

const isOwnExpiry = (stored: DomainCloudflare.LastEventThroughResult, entry: ErasedEntry) =>
  Predicate.isTagged(entry, "Churn")
    ? Option.exists(workflowExpiryAt(stored, entry.through), (expiry) => expiry.generation === entry.generation)
    : Option.exists(
        expiryAt(stored, entry.through),
        (expiry) => expiry.openedSeq === entry.openedSeq && expiry.outcome === entry.mode,
      );

const makeReapply = Effect.gen(function* () {
  const erasure = yield* DomainCloudflare.DomainErasure;
  const ledger = yield* CaseErasureLedger;
  const onboardings = yield* ClientOnboarding;
  const alert = yield* AccountCaseAlert;
  const accountStatus = yield* AccountStatus;
  const timings = yield* CaseTimings;
  const offsets = yield* ReminderOffsets;
  const erase = eraseRows(erasure);
  const asReapply = Effect.provideService(CaseReapplyAuthority, "reapply");

  const advance = Effect.fnUntraced(function* (userId: UserId, entries: ReadonlyArray<CaseErasureEntry>) {
    const source = ClientOnboarding.ref(userId);
    const seen = yield* erasure.seenThrough(source);
    const floor = Array.reduce(entries, seen, (highest, entry) => Math.max(highest, entry.through));
    const version = yield* erasure.advanceVersion(source, floor);

    yield* Effect.logInfo("Account case version advanced").pipe(
      Effect.annotateLogs({ userId, before: version.before, after: version.after }),
    );
    yield* Effect.forEach(
      erasedViews,
      (view) =>
        Effect.flatMap(erasure.seedView(view, source), (seeded) =>
          Effect.logInfo("Progress view seeded").pipe(
            Effect.annotateLogs({ userId, view: view.viewName, before: seeded.before, after: seeded.after }),
          ),
        ),
      { concurrency: 1, discard: true },
    );

    return version;
  });

  const eraseAgain = Effect.fnUntraced(function* (entry: CaseErasureEntry) {
    const erased = yield* erase(requestOf(entry));

    if (Predicate.isTagged(erased, "Behind")) {
      return yield* Effect.die(new Error(`An entry through ${entry.through} is behind a version at or above it`));
    }

    if (Predicate.isTagged(entry, "Case") && entry.mode === "unresolved") {
      const current = yield* onboardings.get(entry.userId);

      if (Option.isSome(expiredThrough(current, entry.through))) {
        yield* onboardings.send(ConfirmCaseErased.make({ userId: entry.userId, through: entry.through }));
      }
    }

    return ReapplyResult.cases.Erased.make({ counts: erased.counts });
  });

  const reExpire = Effect.fnUntraced(function* (input: { readonly entry: CaseEntry; readonly version: number }) {
    const { entry, version } = input;
    const current = yield* onboardings.get(entry.userId);

    if (Predicate.isTagged(current, "NotStarted")) {
      return ReapplyResult.cases.NothingToErase.make({ version });
    }

    const withCase = yield* onboardings.send(
      ExpireAccountCase.make({ userId: entry.userId, openedSeq: entry.openedSeq }),
    );

    const maybeExpiry = yield* Option.match(committedIn(withCase, "AccountCaseExpired"), {
      onSome: Effect.succeedSome,
      onNone: () =>
        onboardings
          .send(ExpireRestoredCase.make({ userId: entry.userId, openedSeq: entry.openedSeq, openedAt: entry.openedAt }))
          .pipe(
            asReapply,
            Effect.orDie,
            Effect.map((receipt) => committedIn(receipt, "AccountCaseExpired")),
          ),
    });

    return Option.match(maybeExpiry, {
      onNone: () => ReapplyResult.cases.BehindUnhandled.make({ version, state: current._tag }),
      onSome: (through) => ReapplyResult.cases.ReExpired.make({ through }),
    });
  });

  const reExpireWorkflow = Effect.fnUntraced(function* (input: {
    readonly userId: UserId;
    readonly churns: Array.NonEmptyReadonlyArray<ErasedEntry>;
    readonly version: number;
  }) {
    const { userId, churns, version } = input;
    const current = yield* onboardings.get(userId);
    const newest = Array.max(churns, byThrough);

    if (Predicate.isTagged(current, "NotStarted") || startedAfter(current, newest.through)) {
      return yield* Effect.forEach(
        churns,
        (entry) => Effect.map(eraseAgain(entry), (result): EntryResult => ({ entry, result })),
        { concurrency: 1 },
      );
    }

    const sent = yield* onboardings
      .send(ExpireRestoredWorkflow.make({ userId, through: newest.through }))
      .pipe(asReapply, Effect.orDie);

    const result = Option.match(committedIn(sent, "WorkflowExpired"), {
      onNone: () => ReapplyResult.cases.BehindUnhandled.make({ version, state: current._tag }),
      onSome: (through) => ReapplyResult.cases.ReExpired.make({ through }),
    });

    return Array.map(churns, (entry): EntryResult => ({ entry, result }));
  });

  const erasureHolds = Effect.fnUntraced(function* (input: { readonly entry: ErasedEntry; readonly before: number }) {
    const { entry, before } = input;

    if (entry.through > before) {
      return false;
    }

    const stored = yield* erasure.lastEventThrough(ClientOnboarding.ref(entry.userId), entry.through);

    return Predicate.isTagged(stored, "None") || isOwnExpiry(stored, entry);
  });

  const completeExpiry = Effect.fnUntraced(function* (input: {
    readonly userId: UserId;
    readonly before: number;
    readonly entries: ReadonlyArray<CaseErasureEntry>;
  }) {
    const { userId, before, entries } = input;
    const current = yield* onboardings.get(userId);

    // A case-expire timer can commit between the advance and this read, above `before`; CaseErasure has not seen it.
    if (!Predicate.isTagged(current, "Expired") || current.erasedThrough > before) {
      return nothingCompleted;
    }

    const { erasedThrough } = current;
    const stored = yield* erasure.lastEventThrough(ClientOnboarding.ref(userId), erasedThrough);

    if (Predicate.isTagged(stored, "None")) {
      if (Array.some(entries, (entry) => entry.through === erasedThrough)) {
        return nothingCompleted;
      }

      yield* onboardings.send(ConfirmCaseErased.make({ userId, through: erasedThrough }));

      return { completed: [], maybeConfirmed: Option.some(erasedThrough) };
    }

    const expiry = yield* Effect.fromOption(expiryAt(stored, erasedThrough)).pipe(
      Effect.mapError(() => new Error("An Expired workflow's stored history at its seq is not its expiry")),
      Effect.filterOrFail(
        (matched) => matched.outcome === "unresolved",
        () => new Error("An Expired workflow's stored expiry is resolved"),
      ),
      Effect.orDie,
    );

    const { openedSeq, openedAt } = expiry;

    const entry = yield* ledger.record(
      CaseErasureRequest.cases.Case.make({
        userId,
        through: erasedThrough,
        openedSeq,
        openedAt,
        mode: "unresolved",
      }),
    );

    const result = yield* eraseAgain(entry);

    yield* alert.raise({ userId, stage: "expired", expiresAt: caseClock(expiry, timings).expiresAt });

    return { completed: [{ entry, result }], maybeConfirmed: Option.none() };
  });

  const reapplyErasures = Effect.fnUntraced(function* (input: {
    readonly userId: UserId;
    readonly before: number;
    readonly entries: ReadonlyArray<ErasedEntry>;
  }) {
    const { userId, before, entries } = input;
    const { completed, maybeConfirmed } = yield* completeExpiry({ userId, before, entries });

    const remaining = Array.filter(
      entries,
      (entry) => !Array.some(completed, (done) => done.entry.through === entry.through),
    );

    const recorded = yield* Effect.forEach(
      Array.sort(remaining, byThrough),
      (entry) =>
        Effect.map(ledger.record(requestOf(entry)), (saved): ErasedEntry => ({
          ...entry,
          recordedAt: saved.recordedAt,
        })),
      { concurrency: 1 },
    );

    const classified = yield* Effect.forEach(
      recorded,
      (entry) => Effect.map(erasureHolds({ entry, before }), (held) => ({ entry, held })),
      { concurrency: 1 },
    );

    const erased = yield* Effect.forEach(
      Array.filter(classified, (item) => item.held),
      (item) => Effect.map(eraseAgain(item.entry), (result) => ({ entry: item.entry, result })),
      { concurrency: 1 },
    );

    const diverged = Array.filterMap(classified, (item) => (item.held ? Result.failVoid : Result.succeed(item.entry)));

    const [divergedCases, divergedChurns] = Array.partition(diverged, (entry) =>
      Predicate.isTagged(entry, "Case") ? Result.succeed(entry) : Result.fail(entry),
    );

    const reExpired: ReadonlyArray<EntryResult> = yield* Array.matchLeft(divergedCases, {
      onNonEmpty: (oldest) =>
        Effect.map(reExpire({ entry: oldest, version: before }), (result) =>
          Array.map(diverged, (entry) => ({ entry, result })),
        ),
      onEmpty: () =>
        Array.isReadonlyArrayNonEmpty(divergedChurns)
          ? reExpireWorkflow({ userId, churns: divergedChurns, version: before })
          : Effect.succeed([]),
    });

    return {
      completed: Function.pipe(completed, Array.appendAll(erased), Array.appendAll(reExpired)),
      maybeConfirmed,
    };
  });

  const strandedDeletion = Effect.fnUntraced(function* (input: {
    readonly userId: UserId;
    readonly current: ClientOnboardingState;
    readonly entries: ReadonlyArray<CaseErasureEntry>;
  }) {
    const { userId, current, entries } = input;

    if (!Predicate.isTagged(current, "Deleted")) {
      return Option.none();
    }

    const { erasedThrough, requestedAt } = current;

    if (Array.some(entries, (entry) => Predicate.isTagged(entry, "Deletion") && entry.through === erasedThrough)) {
      return Option.none();
    }

    const stored = yield* erasure.lastEventThrough(ClientOnboarding.ref(userId), erasedThrough);

    return Predicate.isTagged(stored, "Stored")
      ? Option.some(CaseErasureRequest.cases.Deletion.make({ userId, through: erasedThrough, requestedAt }))
      : Option.none();
  });

  const deleteAgain = Effect.fnUntraced(function* (input: {
    readonly userId: UserId;
    readonly requestedAt: DateTime.Utc;
  }) {
    const { userId, requestedAt } = input;

    const sent = yield* onboardings
      .send(DeleteRestoredAccount.make({ userId, requestedAt }))
      .pipe(asReapply, Effect.orDie);

    const deletion = yield* Option.match(committedIn(sent, "AccountDeletionRequested"), {
      onSome: Effect.succeed,
      onNone: () =>
        Effect.flatMap(onboardings.get(userId), (raced) =>
          Predicate.isTagged(raced, "Deleted")
            ? Effect.succeed(raced.erasedThrough)
            : Effect.die(new Error("A restored workflow that is not deleted must record its deletion")),
        ),
    });

    return ReapplyResult.cases.ReDeleted.make({ through: deletion });
  });

  const deleteAuthUser = (
    userId: UserId,
  ): Effect.Effect<AuthUserDeletion, AccountUpdateFailed | AccountWriteConfigurationFailed, Alchemy.RuntimeContext> =>
    accountStatus.deleteAuthUser({ userId }).pipe(
      Effect.as("deleted" as const),
      Effect.catchTag("AccountNotDeletable", () =>
        Effect.logError("Account not deletable").pipe(
          Effect.annotateLogs({ userId }),
          Effect.as("not-deletable" as const),
        ),
      ),
    );

  const reapplyDeletion = Effect.fnUntraced(function* (input: {
    readonly userId: UserId;
    readonly current: ClientOnboardingState;
    readonly requests: ReadonlyArray<CaseErasureRequest>;
    readonly requestedAt: DateTime.Utc;
  }) {
    const { userId, current, requests, requestedAt } = input;
    const recorded = yield* Effect.forEach(Array.sort(requests, byThrough), ledger.record, { concurrency: 1 });

    const redo = Predicate.isTagged(current, "Deleted")
      ? Effect.forEach(recorded, (entry) => Effect.map(eraseAgain(entry), (result) => ({ entry, result })), {
          concurrency: 1,
        })
      : Effect.map(deleteAgain({ userId, requestedAt }), (result) =>
          Array.map(recorded, (entry) => ({ entry, result })),
        );

    const completed = yield* redo;

    const authUser = yield* deleteAuthUser(userId).pipe(Effect.tapError(() => logReapplied(userId, completed)));

    return { completed, authUser };
  });

  const armChurnExpiry = Effect.fnUntraced(function* (userId: UserId) {
    const current = yield* onboardings.get(userId);
    const maybeJob = Option.flatMap(offsets.expireAfterChurn, (period) => churnExpiry(userId, current, period));

    if (Option.isNone(maybeJob)) {
      return;
    }

    const { command, options } = maybeJob.value;

    yield* onboardings.schedule(command, options);
    yield* Effect.logInfo("Workflow expiry armed").pipe(
      Effect.annotateLogs({
        userId,
        generation: command.generation,
        expiresAt: DateTime.formatIso(options.at),
      }),
    );
  });

  const reapply = Effect.fn("CaseReapply.reapply")(function* (input: { readonly userId: UserId }) {
    const { userId } = input;
    const entries = yield* ledger.entries({ userId });
    const version = yield* advance(userId, entries);
    const current = yield* onboardings.get(userId);
    const maybeStranded = yield* strandedDeletion({ userId, current, entries });

    const [erasedEntries, deletionEntries] = Array.partition(entries, (entry) =>
      Predicate.isTagged(entry, "Deletion") ? Result.fail(entry) : Result.succeed(entry),
    );

    const deletions = Function.pipe(
      deletionEntries,
      Array.map((entry) => {
        const { recordedAt: _recordedAt, ...request } = entry;

        return CaseErasureRequest.cases.Deletion.make(request);
      }),
      Array.appendAll(Option.toArray(maybeStranded)),
      Array.sort(byThrough),
    );

    const { completed, maybeConfirmed, maybeAuthUser } = yield* Array.matchLeft(deletions, {
      onEmpty: () =>
        Effect.map(reapplyErasures({ userId, before: version.before, entries: erasedEntries }), (erasures) => ({
          ...erasures,
          maybeAuthUser: Option.none<AuthUserDeletion>(),
        })),
      onNonEmpty: (first) =>
        Effect.map(
          reapplyDeletion({
            userId,
            current,
            requests: [...Array.map(erasedEntries, requestOf), ...deletions],
            requestedAt: first.requestedAt,
          }),
          (reapplied) => ({
            completed: reapplied.completed,
            maybeConfirmed: Option.none<ErasedThrough>(),
            maybeAuthUser: Option.some(reapplied.authUser),
          }),
        ),
    });

    yield* logReapplied(userId, completed);
    yield* armChurnExpiry(userId);

    const reapplied = Function.pipe(
      completed,
      Array.sort(byEntry),
      Array.map((entryResult) => reappliedOf(entryResult, maybeAuthUser)),
    );

    const answer = { version, reapplied } satisfies ReapplyAnswer;

    return Option.match(maybeConfirmed, {
      onNone: () => answer,
      onSome: (through) => ({ ...answer, confirmed: through }) satisfies ReapplyAnswer,
    });
  });

  return { reapply } satisfies CaseReapplyService;
});

/** Service that reapplies recorded case erasures and deletions onto a restored workflow. */
export class CaseReapply extends Context.Service<CaseReapply, CaseReapplyService>()(
  "@pourover/backend/onboarding/CaseStore/CaseReapply",
  { make: makeReapply },
) {
  /** Layer that constructs `CaseReapply` from its Domain and ledger dependencies. */
  static readonly layer = Layer.effect(this, this.make);
}

/** Layer that wires `CaseReapply.layer` to Cloudflare's `DomainErasure` and `CaseErasureLedger.layer`. */
export const HostedCaseReapply = CaseReapply.layer.pipe(
  Layer.provide([DomainCloudflare.layerErasure, CaseErasureLedger.layer]),
);
