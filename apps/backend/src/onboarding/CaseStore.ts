import type * as Alchemy from "alchemy";
import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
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
    Case: ({ through, openedSeq, mode }) => {
      const { review, finalNotice, expiry } = caseTimerIds(openedSeq);
      const cancelScheduledIds = [review, finalNotice, expiry];

      return mode === "unresolved"
        ? { through, cancelAllScheduledInState: "Expired" as const, cancelScheduledIds }
        : { through, cancelScheduledIds };
    },
    Deletion: ({ through }) => ({
      through,
      cancelAllScheduledInState: "Deleted" as const,
      cancelScheduledIds: [],
      unlistInState: "Deleted" as const,
    }),
    Churn: ({ through }) => ({ through, cancelScheduledIds: [] }),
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

    const inbox = Array.reduce(purged, 0, (total, { purged: count }) => total + count);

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

export const CaseStoreLive = CaseStoreFromLedger.pipe(Layer.provide(CaseErasureLedger.layer));

export const HostedCaseStore = CaseStoreLive.pipe(Layer.provide(DomainCloudflare.layerErasure));

export type CaseReapplyService = {
  readonly reapply: (input: {
    readonly userId: UserId;
  }) => Effect.Effect<
    ReapplyAnswer,
    CaseErasureLedgerUnavailable | AccountUpdateFailed | AccountWriteConfigurationFailed,
    Alchemy.RuntimeContext
  >;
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

const byThrough = Order.mapInput(Order.Number, ({ through }: CaseErasureRequest) => through);

type ErasedEntry = Types.ExcludeTag<CaseErasureEntry, "Deletion">;

type EntryResult = { readonly entry: CaseErasureEntry; readonly result: ReapplyResult };

type Completion = { readonly completed: ReadonlyArray<EntryResult>; readonly confirmed: Option.Option<ErasedThrough> };

const requestOf = (entry: CaseErasureEntry): CaseErasureRequest =>
  CaseErasureEntry.match(entry, {
    Case: ({ recordedAt: _recordedAt, ...request }) => CaseErasureRequest.cases.Case.make(request),
    Deletion: ({ recordedAt: _recordedAt, ...request }) => CaseErasureRequest.cases.Deletion.make(request),
    Churn: ({ recordedAt: _recordedAt, ...request }) => CaseErasureRequest.cases.Churn.make(request),
  });

const reappliedOf = ({ entry, result }: EntryResult, authUser: Option.Option<AuthUserDeletion>): ReappliedErasure =>
  CaseErasureEntry.match(entry, {
    Case: ({ through, mode, recordedAt }) => ReappliedErasure.cases.Case.make({ through, mode, recordedAt, result }),
    Deletion: ({ through, recordedAt }) =>
      Option.match(authUser, {
        onNone: () => ReappliedErasure.cases.Deletion.make({ through, recordedAt, result }),
        onSome: (deleted) => ReappliedErasure.cases.Deletion.make({ through, recordedAt, result, authUser: deleted }),
      }),
    Churn: ({ through, recordedAt }) => ReappliedErasure.cases.Churn.make({ through, recordedAt, result }),
  });

const byEntry = Order.mapInput(byThrough, ({ entry }: EntryResult) => entry);

const logReapplied = (userId: UserId, completed: ReadonlyArray<EntryResult>) =>
  Effect.forEach(
    Array.sort(completed, byEntry),
    ({ entry, result }) =>
      Effect.logInfo("Account case erase reapplied").pipe(
        Effect.annotateLogs({ userId, through: entry.through, kind: entry._tag, result: result._tag }),
      ),
    { concurrency: 1, discard: true },
  );

const nothingCompleted: Completion = { completed: [], confirmed: Option.none() };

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
    ? Option.exists(workflowExpiryAt(stored, entry.through), ({ generation }) => generation === entry.generation)
    : Option.exists(
        expiryAt(stored, entry.through),
        ({ openedSeq, outcome }) => openedSeq === entry.openedSeq && outcome === entry.mode,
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
    const floor = Array.reduce(entries, seen, (highest, { through }) => Math.max(highest, through));
    const version = yield* erasure.advanceVersion(source, floor);

    yield* Effect.logInfo("Account case version advanced").pipe(
      Effect.annotateLogs({ userId, before: version.before, after: version.after }),
    );
    yield* Effect.forEach(
      erasedViews,
      (view) =>
        Effect.flatMap(erasure.seedView(view, source), ({ before, after }) =>
          Effect.logInfo("Progress view seeded").pipe(
            Effect.annotateLogs({ userId, view: view.viewName, before, after }),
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

  const reExpire = Effect.fnUntraced(function* (entry: CaseEntry, version: number) {
    const current = yield* onboardings.get(entry.userId);

    if (Predicate.isTagged(current, "NotStarted")) {
      return ReapplyResult.cases.NothingToErase.make({ version });
    }

    const withCase = yield* onboardings.send(
      ExpireAccountCase.make({ userId: entry.userId, openedSeq: entry.openedSeq }),
    );

    const expiry = yield* Option.match(committedIn(withCase, "AccountCaseExpired"), {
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

    return Option.match(expiry, {
      onNone: () => ReapplyResult.cases.BehindUnhandled.make({ version, state: current._tag }),
      onSome: (through) => ReapplyResult.cases.ReExpired.make({ through }),
    });
  });

  const reExpireWorkflow = Effect.fnUntraced(function* (
    userId: UserId,
    churns: Array.NonEmptyReadonlyArray<ErasedEntry>,
    version: number,
  ) {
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

  const erasureHolds = Effect.fnUntraced(function* (entry: ErasedEntry, before: number) {
    if (entry.through > before) {
      return false;
    }

    const stored = yield* erasure.lastEventThrough(ClientOnboarding.ref(entry.userId), entry.through);

    return Predicate.isTagged(stored, "None") || isOwnExpiry(stored, entry);
  });

  const completeExpiry = Effect.fnUntraced(function* (
    userId: UserId,
    before: number,
    entries: ReadonlyArray<CaseErasureEntry>,
  ) {
    const current = yield* onboardings.get(userId);

    // A case-expire timer can commit between the advance and this read, above `before`; CaseErasure has not seen it.
    if (!Predicate.isTagged(current, "Expired") || current.erasedThrough > before) {
      return nothingCompleted;
    }

    const through = current.erasedThrough;
    const stored = yield* erasure.lastEventThrough(ClientOnboarding.ref(userId), through);

    if (Predicate.isTagged(stored, "None")) {
      if (Array.some(entries, (entry) => entry.through === through)) {
        return nothingCompleted;
      }

      yield* onboardings.send(ConfirmCaseErased.make({ userId, through }));

      return { completed: [], confirmed: Option.some(through) };
    }

    const expiry = yield* Option.match(expiryAt(stored, through), {
      onNone: () => Effect.die(new Error("An Expired workflow's stored history at its seq is not its expiry")),
      onSome: Effect.succeed,
    });

    if (expiry.outcome !== "unresolved") {
      return yield* Effect.die(new Error("An Expired workflow's stored expiry is resolved"));
    }

    const { openedSeq, openedAt } = expiry;

    const entry = yield* ledger.record(
      CaseErasureRequest.cases.Case.make({ userId, through, openedSeq, openedAt, mode: "unresolved" }),
    );

    const result = yield* eraseAgain(entry);

    yield* alert.raise({ userId, stage: "expired", expiresAt: caseClock(expiry, timings).expiresAt });

    return { completed: [{ entry, result }], confirmed: Option.none() };
  });

  const reapplyErasures = Effect.fnUntraced(function* (
    userId: UserId,
    before: number,
    entries: ReadonlyArray<ErasedEntry>,
  ) {
    const { completed, confirmed } = yield* completeExpiry(userId, before, entries);

    const remaining = Array.filter(
      entries,
      ({ through }) => !Array.some(completed, ({ entry }) => entry.through === through),
    );

    const recorded = yield* Effect.forEach(
      Array.sort(remaining, byThrough),
      (entry) =>
        Effect.map(ledger.record(requestOf(entry)), ({ recordedAt }): ErasedEntry => ({ ...entry, recordedAt })),
      { concurrency: 1 },
    );

    const classified = yield* Effect.forEach(
      recorded,
      (entry) => Effect.map(erasureHolds(entry, before), (held) => ({ entry, held })),
      { concurrency: 1 },
    );

    const erased = yield* Effect.forEach(
      Array.filter(classified, ({ held }) => held),
      ({ entry }) => Effect.map(eraseAgain(entry), (result) => ({ entry, result })),
      { concurrency: 1 },
    );

    const diverged = Array.filterMap(classified, ({ entry, held }) => (held ? Result.failVoid : Result.succeed(entry)));

    const [divergedCases, divergedChurns] = Array.partition(diverged, (entry) =>
      Predicate.isTagged(entry, "Case") ? Result.succeed(entry) : Result.fail(entry),
    );

    const reExpired = yield* Array.matchLeft(divergedCases, {
      onNonEmpty: (oldest) =>
        Effect.map(reExpire(oldest, before), (result) =>
          Array.map(diverged, (entry): EntryResult => ({ entry, result })),
        ),
      onEmpty: () =>
        Array.isReadonlyArrayNonEmpty(divergedChurns)
          ? reExpireWorkflow(userId, divergedChurns, before)
          : Effect.succeed<ReadonlyArray<EntryResult>>([]),
    });

    return { completed: Array.appendAll(Array.appendAll(completed, erased), reExpired), confirmed };
  });

  const strandedDeletion = Effect.fnUntraced(function* (
    userId: UserId,
    current: ClientOnboardingState,
    entries: ReadonlyArray<CaseErasureEntry>,
  ) {
    if (!Predicate.isTagged(current, "Deleted")) {
      return Option.none();
    }

    const { erasedThrough: through, requestedAt } = current;

    if (Array.some(entries, (entry) => Predicate.isTagged(entry, "Deletion") && entry.through === through)) {
      return Option.none();
    }

    const stored = yield* erasure.lastEventThrough(ClientOnboarding.ref(userId), through);

    return Predicate.isTagged(stored, "Stored")
      ? Option.some(CaseErasureRequest.cases.Deletion.make({ userId, through, requestedAt }))
      : Option.none();
  });

  const deleteAgain = Effect.fnUntraced(function* (userId: UserId, requestedAt: DateTime.Utc) {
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

  const deleteAuthUser = (userId: UserId) =>
    accountStatus.deleteAuthUser({ userId }).pipe(
      Effect.as<AuthUserDeletion>("deleted"),
      Effect.catchTag("AccountNotDeletable", () =>
        Effect.logError("Account not deletable").pipe(
          Effect.annotateLogs({ userId }),
          Effect.as<AuthUserDeletion>("not-deletable"),
        ),
      ),
    );

  const reapplyDeletion = Effect.fnUntraced(function* (
    userId: UserId,
    current: ClientOnboardingState,
    requests: ReadonlyArray<CaseErasureRequest>,
    requestedAt: DateTime.Utc,
  ) {
    const recorded = yield* Effect.forEach(Array.sort(requests, byThrough), ledger.record, { concurrency: 1 });

    const redo = Predicate.isTagged(current, "Deleted")
      ? Effect.forEach(recorded, (entry) => Effect.map(eraseAgain(entry), (result) => ({ entry, result })), {
          concurrency: 1,
        })
      : Effect.map(deleteAgain(userId, requestedAt), (result) => Array.map(recorded, (entry) => ({ entry, result })));

    const completed = yield* redo;

    const authUser = yield* deleteAuthUser(userId).pipe(Effect.tapError(() => logReapplied(userId, completed)));

    return { completed, authUser };
  });

  const armChurnExpiry = Effect.fnUntraced(function* (userId: UserId) {
    const current = yield* onboardings.get(userId);
    const job = Option.flatMap(offsets.expireAfterChurn, (period) => churnExpiry(userId, current, period));

    if (Option.isNone(job)) {
      return;
    }

    const { command, options } = job.value;

    yield* onboardings.schedule(command, options);
    yield* Effect.logInfo("Workflow expiry armed").pipe(
      Effect.annotateLogs({
        userId,
        generation: command.generation,
        expiresAt: DateTime.formatIso(options.at),
      }),
    );
  });

  const reapply = Effect.fn("CaseReapply.reapply")(function* ({ userId }: { readonly userId: UserId }) {
    const entries = yield* ledger.entries({ userId });
    const version = yield* advance(userId, entries);
    const current = yield* onboardings.get(userId);
    const stranded = yield* strandedDeletion(userId, current, entries);

    const [erasedEntries, deletionEntries] = Array.partition(entries, (entry) =>
      Predicate.isTagged(entry, "Deletion") ? Result.fail(entry) : Result.succeed(entry),
    );

    const deletions = Array.sort(
      Array.appendAll(
        Array.map(deletionEntries, ({ recordedAt: _recordedAt, ...request }) =>
          CaseErasureRequest.cases.Deletion.make(request),
        ),
        Option.toArray(stranded),
      ),
      byThrough,
    );

    const { completed, confirmed, authUser } = yield* Array.matchLeft(deletions, {
      onEmpty: () =>
        Effect.map(reapplyErasures(userId, version.before, erasedEntries), (erasures) => ({
          ...erasures,
          authUser: Option.none<AuthUserDeletion>(),
        })),
      onNonEmpty: ({ requestedAt }) =>
        Effect.map(
          reapplyDeletion(userId, current, [...Array.map(erasedEntries, requestOf), ...deletions], requestedAt),
          ({ completed: deleted, authUser: answered }) => ({
            completed: deleted,
            confirmed: Option.none<ErasedThrough>(),
            authUser: Option.some(answered),
          }),
        ),
    });

    yield* logReapplied(userId, completed);
    yield* armChurnExpiry(userId);

    const reapplied = Array.map(Array.sort(completed, byEntry), (entryResult) => reappliedOf(entryResult, authUser));

    const answer = { version, reapplied } satisfies ReapplyAnswer;

    return Option.match(confirmed, {
      onNone: () => answer,
      onSome: (through) => ({ ...answer, confirmed: through }) satisfies ReapplyAnswer,
    });
  });

  return { reapply } satisfies CaseReapplyService;
});

export class CaseReapply extends Context.Service<CaseReapply, CaseReapplyService>()(
  "@pourover/backend/onboarding/CaseStore/CaseReapply",
  { make: makeReapply },
) {
  static readonly layer = Layer.effect(this, this.make);
}

export const HostedCaseReapply = CaseReapply.layer.pipe(
  Layer.provide(Layer.mergeAll(DomainCloudflare.layerErasure, CaseErasureLedger.layer)),
);
