import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Predicate from "effect/Predicate";
import * as Ref from "effect/Ref";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import * as InMemory from "@alchemy.run/domain/InMemory";
import { describe, expect, it } from "@effect/vitest";

import * as AccountStatus from "../src/AccountStatus.external.ts";
import { AcceptTerms } from "../src/Client/AcceptTerms.command.ts";
import { AccountCaseSeq, accountCaseTimings } from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import { firstAttempt } from "../src/Client/AccountWriteOutcome.ts";
import * as CaseStore from "../src/Client/CaseStore.external.ts";
import { ChurnClient } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { DeleteAccount } from "../src/Client/DeleteAccount.command.ts";
import { ExpireAccountCase } from "../src/Client/ExpireAccountCase.command.ts";
import { ExpireWorkflow } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import { UserId } from "../src/UserId.ts";
import { errorLines, makeLogLines } from "./logLines.ts";
import { settle } from "./settle.ts";

const asSam = Effect.provideService(CurrentActor, { userId: "u-sam", role: "client", status: "created" });

const asSamSignedIn = Effect.provideService(CurrentActor, {
  userId: "u-sam",
  role: "client",
  status: "created",
  sessionStartedAt: DateTime.makeUnsafe("2026-11-02T08:58:00Z"),
});

const recording = Effect.provideService(AccountResolutionAuthority, "record");

type Erase = CaseStore.CaseStore["Service"]["erase"];

type Onboardings = ClientOnboarding["Service"];

type Step<E> = (onboardings: Onboardings) => Effect.Effect<unknown, E>;

const target = UserId.make("u-sam");

const profileSaved = (onboardings: Onboardings) =>
  onboardings
    .send(SaveProfile.make({ userId: target, profile: { displayName: "Alexandra", countryCode: "MT" } }))
    .pipe(asSam);

const opened = Effect.fnUntraced(function* (onboardings: Onboardings) {
  yield* profileSaved(onboardings);
  yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSam);
  yield* onboardings.send(Submit.make({ userId: target })).pipe(asSam);
  yield* onboardings
    .send(RequireAccountResolution.make({ userId: target, attempt: firstAttempt, reason: "missing-user" }))
    .pipe(recording);
});

const runLogging = Effect.fnUntraced(function* <EGiven, EWhen>(
  erase: Erase,
  params: {
    readonly lines: globalThis.Array<string>;
    readonly given: Step<EGiven>;
    readonly when: Step<EWhen>;
  },
) {
  const { lines, given, when } = params;
  const raised = yield* Ref.make(0);
  const erasures = yield* Ref.make(0);
  const platform = InMemory.make({ manual: true, now: () => Date.parse("2026-10-27T10:00:05Z") });

  const counted: Erase = (request) => Ref.update(erasures, (count) => count + 1).pipe(Effect.andThen(erase(request)));

  const hosted = yield* Layer.build(
    Onboarding.layer(
      onboardingHandlers("record", accountCaseTimings).pipe(
        Layer.provide([
          ReminderOffsets.layer,
          ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
          AccountStatus.AccountStatus.toLayer(
            Effect.succeed({
              markOnboarded: () => Effect.void,
              deleteAuthUser: () => Effect.die("no account is deleted"),
            }),
          ),
          AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Ref.update(raised, (count) => count + 1) })),
          CaseStore.CaseStore.toLayer(
            Effect.succeed({
              erase: counted,
              eraseDeletion: () => Effect.die("no account is deleted"),
              eraseChurn: () => Effect.die("no workflow expires"),
            }),
          ),
        ]),
      ),
    ).pipe(Layer.provide(platform.layer)),
  );

  const onboardings = Context.get(hosted, ClientOnboarding);

  yield* given(onboardings);
  yield* settle(platform.control);
  lines.splice(0);

  yield* when(onboardings);

  const failures = yield* settle(platform.control);
  const state = yield* onboardings.get(target);
  const alerts = yield* Ref.get(raised);
  const erased = yield* Ref.get(erasures);

  return { failures, state: state._tag, alerts, erased, logged: [...lines] };
}, Effect.scoped);

const run = <EGiven, EWhen>(erase: Erase, params: { readonly given: Step<EGiven>; readonly when: Step<EWhen> }) => {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(
      Function.pipe(
        line,
        String.replace(/^timestamp=\S+ (level=\S+) fiber=#\d+ /, "$1 "),
        String.replace(/ domain\.command_id=\S+ domain\.correlation_id=\S+/, ""),
        String.replace(/ cause=.*/, ""),
      ),
    );
  });

  return runLogging(erase, { lines, given: params.given, when: params.when }).pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
  );
};

const expireCase = (onboardings: Onboardings) =>
  onboardings.send(ExpireAccountCase.make({ userId: target, openedSeq: AccountCaseSeq.make(4) }));

const expiredWith = (erase: Erase) => run(erase, { given: opened, when: expireCase });

const erased = () =>
  Effect.succeed(
    CaseStore.CaseErasureResult.cases.Erased.make({
      counts: { events: 5, receipts: 5, outbox: 0, scheduled: 3, inbox: 0 },
    }),
  );

const dies = (failures: ReadonlyArray<unknown>) =>
  Array.map(failures, (cause) => Cause.isCause(cause) && Cause.hasDies(cause));

describe("CaseErasure on an expired case", () => {
  it.effect("erases it, raises its alert and confirms it", () =>
    Effect.gen(function* () {
      const outcome = yield* expiredWith(erased);

      expect(outcome).toStrictEqual({ failures: [], state: "NotStarted", alerts: 1, erased: 1, logged: [] });
    }),
  );
});

describe("CaseErasure, when the store cannot erase", () => {
  it.effect("dies on an unavailable store, so the delivery is redelivered, and confirms nothing", () =>
    Effect.gen(function* () {
      const outcome = yield* expiredWith(() => CaseStore.CaseStoreUnavailable.make({}));

      expect({ ...outcome, failures: dies(outcome.failures) }).toStrictEqual({
        failures: [true],
        state: "Expired",
        alerts: 0,
        erased: 1,
        logged: ['level=ERROR message="policy CaseErasure failed"'],
      });
    }),
  );

  it.effect("acknowledges a store behind the expiry with one warning that carries no profile", () =>
    Effect.gen(function* () {
      const outcome = yield* expiredWith(() =>
        Effect.succeed(CaseStore.CaseErasureResult.cases.Behind.make({ version: 0 })),
      );

      expect(outcome).toStrictEqual({
        failures: [],
        state: "Expired",
        alerts: 0,
        erased: 1,
        logged: [
          'level=WARN message="Account case erase skipped" domain.policy=CaseErasure domain.key=ClientOnboarding/u-sam ' +
            "domain.source=ClientOnboarding/u-sam domain.seq=5 domain.event=AccountCaseExpired userId=u-sam " +
            "openedSeq=4 mode=unresolved",
        ],
      });
    }),
  );
});

type Deletion = {
  readonly eraseDeletion: CaseStore.CaseStore["Service"]["eraseDeletion"];
  readonly deleteAuthUser: AccountStatus.AccountStatus["Service"]["deleteAuthUser"];
};

const counts = { events: 4, receipts: 4, outbox: 1, scheduled: 1, inbox: 1 };

const erasesDeletion = () => Effect.succeed(CaseStore.CaseErasureResult.cases.Erased.make({ counts }));

const deletesAuthUser = () => Effect.void;

const deletedLogging = Effect.fnUntraced(function* (deletion: Deletion, lines: globalThis.Array<string>) {
  const calls: globalThis.Array<string> = [];
  const platform = InMemory.make({ manual: true, now: () => Date.parse("2026-11-02T09:00:00Z") });

  const hosted = yield* Layer.build(
    Onboarding.layer(
      onboardingHandlers("record", accountCaseTimings).pipe(
        Layer.provide([
          ReminderOffsets.layer,
          ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
          AccountStatus.AccountStatus.toLayer(
            Effect.succeed({
              markOnboarded: (args) => Effect.sync(() => void calls.push(`markOnboarded ${args.userId}`)),
              deleteAuthUser: (args) =>
                Effect.suspend(() => {
                  calls.push(`deleteAuthUser ${args.userId}`);

                  return deletion.deleteAuthUser(args);
                }),
            }),
          ),
          AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
          CaseStore.CaseStore.toLayer(
            Effect.succeed({
              erase: () => Effect.die("no account case expires here"),
              eraseDeletion: (args) =>
                Effect.suspend(() => {
                  calls.push(`eraseDeletion ${args.userId} through ${args.through}`);

                  return deletion.eraseDeletion(args);
                }),
              eraseChurn: () => Effect.die("no workflow expires here"),
            }),
          ),
        ]),
      ),
    ).pipe(Layer.provide(platform.layer)),
  );

  const onboardings = Context.get(hosted, ClientOnboarding);

  yield* settle(platform.control);

  yield* onboardings
    .send(SaveProfile.make({ userId: target, profile: { displayName: "Alexandra", countryCode: "MT" } }))
    .pipe(asSam);
  yield* onboardings.send(AcceptTerms.make({ userId: target })).pipe(asSam);
  yield* onboardings.send(Submit.make({ userId: target })).pipe(asSam);
  yield* onboardings.send(DeleteAccount.make({ userId: target })).pipe(asSamSignedIn);
  lines.splice(0);

  const failures = yield* settle(platform.control);
  const state = yield* onboardings.get(target);

  return {
    failures: Array.map(failures, (cause) => Cause.isCause(cause) && Cause.hasDies(cause)),
    state: state._tag,
    calls,
    logged: [...lines],
  };
}, Effect.scoped);

const deletedWith = (deletion: Partial<Deletion>) => {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(
      Function.pipe(
        line,
        String.replace(/^timestamp=\S+ (level=\S+) fiber=#\d+ /, "$1 "),
        String.replace(/ domain\.command_id=\S+ domain\.correlation_id=\S+/, ""),
        String.replace(/ cause=.*/, ""),
      ),
    );
  });

  return deletedLogging({ eraseDeletion: erasesDeletion, deleteAuthUser: deletesAuthUser, ...deletion }, lines).pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
  );
};

const deletionContext =
  "domain.policy=CaseErasure domain.key=ClientOnboarding/u-sam domain.source=ClientOnboarding/u-sam domain.seq=4 " +
  "domain.event=AccountDeletionRequested";

describe("CaseErasure on a deleted account", () => {
  it.effect("erases the history through the request, then deletes the auth user, and writes no pending account", () =>
    Effect.gen(function* () {
      const outcome = yield* deletedWith({});

      expect(outcome).toStrictEqual({
        failures: [],
        state: "Deleted",
        calls: ["eraseDeletion u-sam through 4", "deleteAuthUser u-sam"],
        logged: [],
      });
    }),
  );

  it.effect("acknowledges a store behind the request with one warning, and deletes no auth user", () =>
    Effect.gen(function* () {
      const outcome = yield* deletedWith({
        eraseDeletion: () => Effect.succeed(CaseStore.CaseErasureResult.cases.Behind.make({ version: 3 })),
      });

      expect(outcome).toStrictEqual({
        failures: [],
        state: "Deleted",
        calls: ["eraseDeletion u-sam through 4"],
        logged: [`level=WARN message="Account deletion erase skipped" ${deletionContext} userId=u-sam through=4`],
      });
    }),
  );

  it.effect("dies on an unavailable store, so the delivery is redelivered, and deletes no auth user", () =>
    Effect.gen(function* () {
      const outcome = yield* deletedWith({ eraseDeletion: () => CaseStore.CaseStoreUnavailable.make({}) });

      expect(outcome).toStrictEqual({
        failures: [true],
        state: "Deleted",
        calls: ["eraseDeletion u-sam through 4"],
        logged: ['level=ERROR message="policy CaseErasure failed"'],
      });
    }),
  );

  it.effect("dies on a failed auth delete, so the erase and the delete are redelivered", () =>
    Effect.gen(function* () {
      const outcome = yield* deletedWith({ deleteAuthUser: () => AccountStatus.AccountUpdateFailed.make({}) });

      expect(outcome).toStrictEqual({
        failures: [true],
        state: "Deleted",
        calls: ["eraseDeletion u-sam through 4", "deleteAuthUser u-sam"],
        logged: ['level=ERROR message="policy CaseErasure failed"'],
      });
    }),
  );

  it.effect("acknowledges an account that is not a client's with one error, as its onboarding is already erased", () =>
    Effect.gen(function* () {
      const outcome = yield* deletedWith({ deleteAuthUser: () => AccountStatus.AccountNotDeletable.make({}) });

      expect(outcome).toStrictEqual({
        failures: [],
        state: "Deleted",
        calls: ["eraseDeletion u-sam through 4", "deleteAuthUser u-sam"],
        logged: [`level=ERROR message="Account not deletable" ${deletionContext} userId=u-sam`],
      });
    }),
  );
});

type EraseChurn = CaseStore.CaseStore["Service"]["eraseChurn"];

const expiredWorkflowLogging = Effect.fnUntraced(function* (eraseChurn: EraseChurn, lines: globalThis.Array<string>) {
  const calls: globalThis.Array<string> = [];
  const platform = InMemory.make({ manual: true, now: () => Date.parse("2027-01-27T09:00:00Z") });

  const hosted = yield* Layer.build(
    Onboarding.layer(
      onboardingHandlers("record", accountCaseTimings).pipe(
        Layer.provide([
          ReminderOffsets.layer,
          ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
          AccountStatus.AccountStatus.toLayer(
            Effect.succeed({
              markOnboarded: (args) => Effect.sync(() => void calls.push(`markOnboarded ${args.userId}`)),
              deleteAuthUser: (args) => Effect.sync(() => void calls.push(`deleteAuthUser ${args.userId}`)),
            }),
          ),
          AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
          CaseStore.CaseStore.toLayer(
            Effect.succeed({
              erase: () => Effect.die("no account case expires here"),
              eraseDeletion: () => Effect.die("no account is deleted here"),
              eraseChurn: (args) =>
                Effect.suspend(() => {
                  calls.push(`eraseChurn ${args.userId} through ${args.through} generation ${args.generation}`);

                  return eraseChurn(args);
                }),
            }),
          ),
        ]),
      ),
    ).pipe(Layer.provide(platform.layer)),
  );

  const onboardings = Context.get(hosted, ClientOnboarding);
  const generation = Generation.make(1);

  yield* onboardings
    .send(SaveProfile.make({ userId: target, profile: { displayName: "Alexandra", countryCode: "MT" } }))
    .pipe(asSam);
  yield* onboardings.send(ChurnClient.make({ userId: target, generation }));
  yield* settle(platform.control);
  yield* onboardings.send(ExpireWorkflow.make({ userId: target, generation }));
  lines.splice(0);

  const failures = yield* settle(platform.control);
  const state = yield* onboardings.get(target);

  return {
    failures: Array.map(failures, (cause) => Cause.isCause(cause) && Cause.hasDies(cause)),
    state,
    calls,
    logged: [...lines],
  };
}, Effect.scoped);

const expiredWorkflowWith = (eraseChurn: EraseChurn) => {
  const lines: globalThis.Array<string> = [];

  const capture = Logger.map(Logger.formatLogFmt, (line) => {
    lines.push(
      Function.pipe(
        line,
        String.replace(/^timestamp=\S+ (level=\S+) fiber=#\d+ /, "$1 "),
        String.replace(/ domain\.command_id=\S+ domain\.correlation_id=\S+/, ""),
        String.replace(/ cause=.*/, ""),
      ),
    );
  });

  return expiredWorkflowLogging(eraseChurn, lines).pipe(
    Effect.provideService(Logger.CurrentLoggers, new Set([capture])),
  );
};

const expiredWorkflow = ClientOnboardingState.cases.NotStarted.make({ reminders: "active" });

describe("CaseErasure on an expired workflow", () => {
  it.effect("erases the history through the expiry, and leaves the auth account alone", () =>
    Effect.gen(function* () {
      const outcome = yield* expiredWorkflowWith(() =>
        Effect.succeed(CaseStore.CaseErasureResult.cases.Erased.make({ counts })),
      );

      expect(outcome).toStrictEqual({
        failures: [],
        state: expiredWorkflow,
        calls: ["eraseChurn u-sam through 3 generation 1"],
        logged: [],
      });
    }),
  );

  it.effect("acknowledges a store behind the expiry with one warning that carries no profile", () =>
    Effect.gen(function* () {
      const outcome = yield* expiredWorkflowWith(() =>
        Effect.succeed(CaseStore.CaseErasureResult.cases.Behind.make({ version: 2 })),
      );

      expect(outcome).toStrictEqual({
        failures: [],
        state: expiredWorkflow,
        calls: ["eraseChurn u-sam through 3 generation 1"],
        logged: [
          'level=WARN message="Workflow expiry erase skipped" domain.policy=CaseErasure domain.key=ClientOnboarding/u-sam ' +
            "domain.source=ClientOnboarding/u-sam domain.seq=3 domain.event=WorkflowExpired userId=u-sam through=3 " +
            "generation=1",
        ],
      });
    }),
  );

  it.effect("dies on an unavailable store, so the delivery is redelivered", () =>
    Effect.gen(function* () {
      const outcome = yield* expiredWorkflowWith(() => CaseStore.CaseStoreUnavailable.make({}));

      expect(outcome).toStrictEqual({
        failures: [true],
        state: expiredWorkflow,
        calls: ["eraseChurn u-sam through 3 generation 1"],
        logged: ['level=ERROR message="policy CaseErasure failed"'],
      });
    }),
  );
});

describe("CaseErasure deadline", () => {
  it.effect("ends a delivery whose erase has not finished after 50 seconds, under the 60-second lease", () => {
    const { lines, capture } = makeLogLines();

    return Effect.gen(function* () {
      const platform = InMemory.make({ manual: true, now: () => Date.parse("2026-11-02T09:00:00Z") });

      const hosted = yield* Layer.build(
        Onboarding.layer(
          onboardingHandlers("record", accountCaseTimings).pipe(
            Layer.provide([
              ReminderOffsets.layer,
              ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
              AccountStatus.AccountStatus.toLayer(
                Effect.succeed({ markOnboarded: () => Effect.void, deleteAuthUser: () => Effect.void }),
              ),
              AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
              CaseStore.CaseStore.toLayer(
                Effect.succeed({
                  erase: () => Effect.die("no account case expires here"),
                  eraseDeletion: () => platform.control.suspended(Effect.never),
                  eraseChurn: () => Effect.die("no workflow expires here"),
                }),
              ),
            ]),
          ),
        ).pipe(Layer.provide(platform.layer)),
      );

      const onboardings = Context.get(hosted, ClientOnboarding);

      yield* profileSaved(onboardings);
      yield* onboardings.send(DeleteAccount.make({ userId: target })).pipe(asSamSignedIn);
      yield* settle(platform.control);
      yield* TestClock.adjust("49999 millis");
      const failuresAt49999ms = yield* settle(platform.control);
      const linesAt49999ms = errorLines(lines);
      yield* TestClock.adjust("1 milli");
      const failures = yield* settle(platform.control);

      const timedOut = (found: ReadonlyArray<unknown>) =>
        Array.map(
          found,
          (failure) => Cause.isCause(failure) && Predicate.isTagged(Cause.squash(failure), "TimeoutError"),
        );

      expect({
        failuresAt49999ms: timedOut(failuresAt49999ms),
        linesAt49999ms,
        failures: timedOut(failures),
        lines: errorLines(lines),
      }).toStrictEqual({
        failuresAt49999ms: [],
        linesAt49999ms: [],
        failures: [true],
        lines: [
          'level=ERROR message="Case erasure delivery timed out" domain.policy=CaseErasure domain.key=ClientOnboarding/u-sam domain.source=ClientOnboarding/u-sam domain.seq=2 domain.event=AccountDeletionRequested userId=u-sam',
          // Domain.InMemory's own line for the death (@alchemy.run/domain src/InMemory.ts:1295), which names no client.
          'level=ERROR message="policy CaseErasure failed"',
        ],
      });
    }).pipe(Effect.scoped, capture);
  });
});
