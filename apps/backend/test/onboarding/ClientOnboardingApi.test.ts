import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Function from "effect/Function";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpServer from "effect/http/HttpServer";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Redacted from "effect/Redacted";
import * as RpcClientError from "effect/rpc/RpcClientError";
import * as String from "effect/String";
import * as TestClock from "effect/testing/TestClock";

import * as Domain from "@alchemy.run/domain";
import type * as Aggregate from "@alchemy.run/domain/Aggregate";
import * as DomainInMemory from "@alchemy.run/domain/InMemory";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { expect, it } from "@effect/vitest";

import { AccountNotOnboardable, AccountWriteRpcs, ContactNotFound, SessionLookupFailed } from "@pourover/auth/AuthRpcs";
import type { Actor } from "@pourover/auth/Identity";
import { EmailAddress, type MailMessage, MailUnavailable, Mailer, type MailerService } from "@pourover/mail";
import {
  AccountNotWritable,
  AccountStatus,
  AccountUpdateFailed,
  AccountWriteConfigurationFailed,
} from "@pourover/onboarding/AccountStatus.external";
import { AbandonAccountResolution } from "@pourover/onboarding/Client/AbandonAccountResolution.command";
import {
  AccountCase,
  AccountCaseSeq,
  ErasedThrough,
  accountCaseTimings,
} from "@pourover/onboarding/Client/AccountCase";
import {
  type AccountResolution,
  AccountResolutionAuthority,
} from "@pourover/onboarding/Client/AccountResolutionAuthority.context";
import { AccountResolutionDisabled } from "@pourover/onboarding/Client/AccountResolutionDisabled.rejection";
import {
  AccountResolutionRequestId,
  AccountWriteAttempt,
  AccountWriteOutcome,
  firstAttempt,
  pendingFirstAttempt,
} from "@pourover/onboarding/Client/AccountWriteOutcome";
import { CaseErasureResult, CaseStore } from "@pourover/onboarding/Client/CaseStore.external";
import { ClientOnboarding } from "@pourover/onboarding/Client/ClientOnboarding.aggregate";
import { ClientOnboardingState } from "@pourover/onboarding/Client/ClientOnboardingState";
import { CompleteOnboarding } from "@pourover/onboarding/Client/CompleteOnboarding.command";
import { Generation } from "@pourover/onboarding/Client/Generation";
import { ReauthenticationRequired } from "@pourover/onboarding/Client/ReauthenticationRequired.rejection";
import { RecheckAccountWrite } from "@pourover/onboarding/Client/RecheckAccountWrite.command";
import { ReminderMail, ReminderMailUnavailable } from "@pourover/onboarding/Client/ReminderMail.external";
import { ReminderOffsets } from "@pourover/onboarding/Client/ReminderOffsets";
import { RequireAccountResolution } from "@pourover/onboarding/Client/RequireAccountResolution.command";
import { RetryAccountResolution } from "@pourover/onboarding/Client/RetryAccountResolution.command";
import { ClientCommandId, ClientCommandIdRefused } from "@pourover/onboarding/ClientCommandId";
import { ClientOnboardingApi } from "@pourover/onboarding/ClientOnboardingApi.api";
import { OnboardingForbidden } from "@pourover/onboarding/OnboardingForbidden.rejection";
import { AuthenticationUnavailable, Unauthorized } from "@pourover/onboarding/Session.middleware";
import { StepNotAllowed } from "@pourover/onboarding/StepNotAllowed.rejection";
import { UserId } from "@pourover/onboarding/UserId";

import * as ActorLookupModule from "../../src/auth/ActorLookup.ts";
import * as AccountCaseAlert from "../../src/onboarding/AccountCaseAlert.ts";
import * as AccountStatusAdapter from "../../src/onboarding/AccountStatus.ts";
import * as ComposeOnboarding from "../../src/onboarding/composeOnboarding.ts";
import * as ReminderEmails from "../../src/onboarding/ReminderEmails.ts";
import * as ReminderMailAdapter from "../../src/onboarding/ReminderMail.ts";
import * as CloudflareNativeRpcHandler from "../../src/rpc/CloudflareNativeRpcHandler.ts";

const now = DateTime.makeUnsafe("2026-10-27T09:00:00.000Z");

const sessions: Record.ReadonlyRecord<string, Actor | null | "lookup-failed" | "unreachable"> = {
  "session=sam": { userId: "u-sam", role: "client", status: "created" },
  "session=sam-signed-in": {
    userId: "u-sam",
    role: "client",
    status: "created",
    sessionStartedAt: DateTime.makeUnsafe("2026-10-27T08:58:00.000Z"),
  },
  "session=sam-stale": {
    userId: "u-sam",
    role: "client",
    status: "created",
    sessionStartedAt: DateTime.makeUnsafe("2026-10-27T08:49:00.000Z"),
  },
  "session=alex": { userId: "u-alex", role: "client", status: "created" },
  "session=root": { userId: "u-root", role: "superadmin", status: "created" },
  "session=root-sam": { userId: "u-sam", role: "superadmin", status: "created" },
  "session=u-1": { userId: "u-1", role: "client", status: "created" },
  "session=u-10": { userId: "u-10", role: "client", status: "created" },
  "session=churn": { userId: "churn", role: "client", status: "created" },
  "session=revoked": null,
  "session=db-down": "lookup-failed",
  "session=auth-down": "unreachable",
};

const ActorLookupTest = Layer.succeed(ActorLookupModule.ActorLookup, {
  getActor: (request) => {
    const found = Option.getOrNull(Record.get(sessions, request.cookie));

    if (found === "lookup-failed") {
      return SessionLookupFailed.make({});
    }

    if (found === "unreachable") {
      return RpcClientError.RpcClientError.make({
        reason: RpcClientError.RpcClientDefect.make({ message: "Auth Worker unreachable", cause: null }),
      });
    }

    return Effect.succeed(found);
  },
});

const fixedClock = () => DateTime.toEpochMillis(now);

const manualPlatform = (clock: () => number) => DomainInMemory.make({ manual: true, now: clock });

const settle = (control: DomainInMemory.Control) =>
  control.drain.pipe(
    Effect.andThen(Effect.yieldNow),
    Effect.andThen(control.idle),
    Effect.repeat({ until: Boolean, times: 200 }),
    Effect.flatMap((settled) => (settled ? Effect.void : Effect.die("the in-memory domain did not settle"))),
  );

const recordingAccountStatus = (marked: globalThis.Array<string>) =>
  AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: () => Effect.die("this fixture deletes no account"),
      markOnboarded: (input) => Effect.sync(() => void marked.push(input.userId)),
    }),
  );

const sendsEveryReminder = ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void }));

const noCaseExpires = CaseStore.toLayer(
  Effect.succeed({
    erase: () => Effect.die("no account case expires here"),
    eraseDeletion: () => Effect.die("no account is deleted here"),
    eraseChurn: () => Effect.die("no workflow expires here"),
  }),
);

const fixedAdapters = Layer.mergeAll(ActorLookupTest, ReminderOffsets.layer, AccountCaseAlert.AccountCaseAlertLive);

const sharedAdapters = Layer.mergeAll(fixedAdapters, sendsEveryReminder, noCaseExpires);

const world = (accountResolution: AccountResolution = "record") =>
  ComposeOnboarding.composeOnboarding(accountResolution, accountCaseTimings);

const as = (cookie: string) => ({ headers: { cookie } });

const anonymous = { headers: {} };

const sam = UserId.make("u-sam");

const profile = { displayName: "Sam", countryCode: "MT" } as const;

type ClientOnboardingApiClient = Effect.Success<typeof ClientOnboardingApi.clientInProcess>;

interface InWorldContext {
  readonly api: ClientOnboardingApiClient;
  readonly onboardings: ClientOnboarding["Service"];
  readonly marked: ReadonlyArray<string>;
  readonly settled: Effect.Effect<void>;
}

const inWorld = Effect.fnUntraced(function* <A, E>(test: (context: InWorldContext) => Effect.Effect<A, E>) {
  const marked: globalThis.Array<string> = [];
  const platform = manualPlatform(fixedClock);

  const services = yield* Layer.build(
    world().pipe(Layer.provide([recordingAccountStatus(marked), sharedAdapters, platform.layer])),
  );

  const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
  const onboardings = Context.get(services, ClientOnboarding);

  return yield* test({ api, onboardings, marked, settled: settle(platform.control) });
}, Effect.scoped);

it.effect("takes the owner from a saved profile to completed, through the account write", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const saved = yield* context.api.SaveProfile({ userId: sam, profile }, as("session=sam"));
      const accepted = yield* context.api.AcceptTerms({ userId: sam }, as("session=sam"));
      const submitted = yield* context.api.Submit({ userId: sam }, as("session=sam"));

      yield* context.settled;
      const completed = yield* context.onboardings.get(sam);

      expect({ saved, accepted, submitted, completed, marked: context.marked }).toStrictEqual({
        saved: {
          reply: { state: "in-progress", profile, next: ["profile", "terms"] },
          stream: "ClientOnboarding/u-sam",
          version: 1,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 1 }],
        },
        accepted: {
          reply: { state: "in-progress", profile, termsAcceptedAt: now, next: ["profile", "submit"] },
          stream: "ClientOnboarding/u-sam",
          version: 2,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 2 }],
        },
        submitted: {
          reply: {
            state: "finishing",
            profile,
            termsAcceptedAt: now,
            submittedAt: now,
            accountWrite: "pending",
            next: ["submit"],
          },
          stream: "ClientOnboarding/u-sam",
          version: 3,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 3 }],
        },
        completed: ClientOnboardingState.cases.Completed.make({
          profile,
          termsAcceptedAt: now,
          submittedAt: now,
          completedAt: now,
        }),
        marked: ["u-sam"],
      });
    }),
  ),
);

it.effect("starts the owner's workflow once through the Session middleware and refuses everyone else", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const refusals = yield* Effect.all(
        [
          Effect.flip(context.api.StartOnboarding({ userId: sam }, anonymous)),
          Effect.flip(context.api.StartOnboarding({ userId: sam }, as("session=db-down"))),
          Effect.flip(context.api.StartOnboarding({ userId: sam }, as("session=alex"))),
          Effect.flip(context.api.StartOnboarding({ userId: sam }, as("session=root-sam"))),
          Effect.flip(context.api.StartOnboarding({ userId: sam }, { ...as("session=sam"), commandId: "start-1" })),
        ],
        { concurrency: 1 },
      );

      const untouched = yield* context.onboardings.get(sam);
      const started = yield* context.api.StartOnboarding({ userId: sam }, as("session=sam"));
      const startedAgain = yield* context.api.StartOnboarding({ userId: sam }, as("session=sam"));
      const state = yield* context.onboardings.get(sam);

      expect({ refusals, untouched, started, startedAgain, state }).toStrictEqual({
        refusals: [
          Unauthorized.make({}),
          AuthenticationUnavailable.make({}),
          OnboardingForbidden.make({}),
          OnboardingForbidden.make({}),
          ClientCommandIdRefused.make({}),
        ],
        untouched: ClientOnboardingState.cases.NotStarted.make({ reminders: "active" }),
        started: {
          reply: { state: "in-progress", next: ["profile"] },
          stream: "ClientOnboarding/u-sam",
          version: 1,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 1 }],
        },
        startedAgain: {
          reply: { state: "in-progress", next: ["profile"] },
          stream: "ClientOnboarding/u-sam",
          version: 1,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 1 }],
        },
        state: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt: now,
          generation: Generation.make(1),
          reminders: "active",
        }),
      });
    }),
  ),
);

it.effect("rechecks a failed account write two minutes after the submit, which completes the workflow", () =>
  Effect.gen(function* () {
    yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
    const clock = yield* Clock.Clock;
    const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());
    const attempts: globalThis.Array<{ readonly userId: string; readonly outcome: "failed" | "ok" }> = [];

    const failsOnce = AccountStatus.toLayer(
      Effect.succeed({
        deleteAuthUser: () => Effect.die("this fixture deletes no account"),
        markOnboarded: (input) =>
          Effect.suspend(() => {
            const outcome = attempts.length === 0 ? "failed" : "ok";
            attempts.push({ userId: input.userId, outcome });

            return outcome === "failed" ? AccountUpdateFailed.make({}) : Effect.void;
          }),
      }),
    );

    const services = yield* Layer.build(world().pipe(Layer.provide([failsOnce, sharedAdapters, platform.layer])));

    const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
    const onboardings = Context.get(services, ClientOnboarding);
    const read = onboardings.get(sam);
    const settled = settle(platform.control);

    yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
    yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
    const submitted = yield* api.Submit({ userId: sam }, as("session=sam"));

    yield* settled;
    const afterFailure = yield* read;

    yield* TestClock.adjust("119 seconds");
    yield* settled;
    const beforeRecheck = yield* read;

    yield* TestClock.adjust("1 second");
    yield* settled;
    const afterRecheck = yield* read;

    yield* TestClock.adjust("2 minutes");
    yield* settled;
    const afterFinalRecheck = yield* read;

    const failures = Array.map(platform.control.failures, (failure) =>
      Cause.isCause(failure) ? { dies: Cause.hasDies(failure), defect: Cause.squash(failure) } : failure,
    );

    const completed = ClientOnboardingState.cases.Completed.make({
      profile,
      termsAcceptedAt: now,
      submittedAt: now,
      completedAt: DateTime.makeUnsafe("2026-10-27T09:02:00.000Z"),
    });

    expect({
      submitted: submitted.reply,
      afterFailure,
      beforeRecheck,
      afterRecheck,
      afterFinalRecheck,
      attempts,
      failures,
    }).toStrictEqual({
      submitted: {
        state: "finishing",
        profile,
        termsAcceptedAt: now,
        submittedAt: now,
        accountWrite: "pending",
        next: ["submit"],
      },
      afterFailure: ClientOnboardingState.cases.Finishing.make({
        reminders: "active",
        profile,
        termsAcceptedAt: now,
        submittedAt: now,
        accountWrite: pendingFirstAttempt,
      }),
      beforeRecheck: ClientOnboardingState.cases.Finishing.make({
        reminders: "active",
        profile,
        termsAcceptedAt: now,
        submittedAt: now,
        accountWrite: pendingFirstAttempt,
      }),
      afterRecheck: completed,
      afterFinalRecheck: completed,
      attempts: [
        { userId: "u-sam", outcome: "failed" },
        { userId: "u-sam", outcome: "ok" },
      ],
      failures: [{ dies: true, defect: AccountUpdateFailed.make({}) }],
    });
  }).pipe(Effect.scoped),
);

const submitWith = Effect.fnUntraced(function* (markOnboarded: AccountStatus["Service"]["markOnboarded"]) {
  yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
  const clock = yield* Clock.Clock;
  const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());

  const accountStatus = AccountStatus.toLayer(
    Effect.succeed({ deleteAuthUser: () => Effect.die("this fixture deletes no account"), markOnboarded }),
  );

  const services = yield* Layer.build(world().pipe(Layer.provide([accountStatus, sharedAdapters, platform.layer])));

  const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
  const onboardings = Context.get(services, ClientOnboarding);

  yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
  yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
  yield* api.Submit({ userId: sam }, as("session=sam"));
  yield* settle(platform.control);

  const failures = () =>
    Array.map(platform.control.failures, (failure) => (Cause.isCause(failure) ? Cause.squash(failure) : failure));

  return { api, onboardings, settled: settle(platform.control), failures };
});

it.effect("records a confirmed unwritable account once, acknowledges it, and writes it no more", () =>
  Effect.gen(function* () {
    const attempts: globalThis.Array<string> = [];

    const { api, onboardings, settled, failures } = yield* submitWith((input) =>
      Effect.suspend(() => {
        attempts.push(input.userId);

        return AccountNotWritable.make({ reason: "missing-user" });
      }),
    );

    const afterFailure = yield* onboardings.get(sam);
    const submittedAgain = yield* api.Submit({ userId: sam }, as("session=sam"));

    yield* TestClock.adjust("10 minutes");
    yield* settled;
    const afterRechecks = yield* onboardings.get(sam);

    const unwritable = ClientOnboardingState.cases.Finishing.make({
      reminders: "active",
      profile,
      termsAcceptedAt: now,
      submittedAt: now,
      accountWrite: AccountWriteOutcome.cases.ResolutionRequired.make({
        attempt: firstAttempt,
        reason: "missing-user",
        at: now,
      }),
      case: AccountCase.make({ openedAt: now, openedSeq: AccountCaseSeq.make(4) }),
    });

    expect({ afterFailure, submittedAgain, afterRechecks, attempts, failures: failures() }).toStrictEqual({
      afterFailure: unwritable,
      submittedAgain: {
        reply: {
          state: "finishing",
          profile,
          termsAcceptedAt: now,
          submittedAt: now,
          accountWrite: "resolution-required",
          next: [],
        },
        stream: "ClientOnboarding/u-sam",
        version: 4,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 4 }],
      },
      afterRechecks: unwritable,
      attempts: ["u-sam"],
      failures: [],
    });
  }).pipe(Effect.scoped),
);

it.effect("redelivers an account write refused for its configuration, and completes once it is repaired", () =>
  Effect.gen(function* () {
    const attempts: globalThis.Array<"refused" | "ok"> = [];

    const { onboardings, settled, failures } = yield* submitWith(() =>
      Effect.suspend(() => {
        const outcome = attempts.length === 0 ? "refused" : "ok";
        attempts.push(outcome);

        return outcome === "refused" ? AccountWriteConfigurationFailed.make({}) : Effect.void;
      }),
    );

    const afterRefusal = yield* onboardings.get(sam);

    yield* TestClock.adjust("2 minutes");
    yield* settled;
    const afterRecheck = yield* onboardings.get(sam);

    expect({ afterRefusal, afterRecheck, attempts, failures: failures() }).toStrictEqual({
      afterRefusal: ClientOnboardingState.cases.Finishing.make({
        reminders: "active",
        profile,
        termsAcceptedAt: now,
        submittedAt: now,
        accountWrite: pendingFirstAttempt,
      }),
      afterRecheck: ClientOnboardingState.cases.Completed.make({
        profile,
        termsAcceptedAt: now,
        submittedAt: now,
        completedAt: DateTime.makeUnsafe("2026-10-27T09:02:00.000Z"),
      }),
      attempts: ["refused", "ok"],
      failures: [AccountWriteConfigurationFailed.make({})],
    });
  }).pipe(Effect.scoped),
);

type QueuedCase = {
  readonly markOnboarded: AccountStatus["Service"]["markOnboarded"];
  readonly beforeDrain: (context: {
    readonly onboardings: ClientOnboarding["Service"];
    readonly api: ClientOnboardingApiClient;
  }) => Effect.Effect<unknown>;
};

const drainedAfter = Effect.fnUntraced(function* (queued: QueuedCase) {
  yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
  const clock = yield* Clock.Clock;
  const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());
  const writes: globalThis.Array<string> = [];

  const counted = AccountStatus.toLayer(
    Effect.succeed({
      deleteAuthUser: () => Effect.die("this fixture deletes no account"),
      markOnboarded: (input) =>
        Effect.sync(() => writes.push(input.userId)).pipe(Effect.andThen(queued.markOnboarded(input))),
    }),
  );

  const services = yield* Layer.build(world().pipe(Layer.provide([counted, sharedAdapters, platform.layer])));

  const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
  const onboardings = Context.get(services, ClientOnboarding);

  yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
  yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
  yield* api.Submit({ userId: sam }, as("session=sam"));
  yield* queued.beforeDrain({ onboardings, api });
  yield* settle(platform.control);
  yield* TestClock.adjust("10 minutes");
  yield* settle(platform.control);

  const state = yield* onboardings.get(sam);
  const accountWrite = Predicate.isTagged(state, "Finishing") ? state.accountWrite : state._tag;

  const failures = Array.map(platform.control.failures, (failure) =>
    Cause.isCause(failure) ? Cause.squash(failure) : failure,
  );

  return { writes, accountWrite, failures };
});

const unwritable = () => AccountNotWritable.make({ reason: "missing-user" });

const resolutionRequired = (attempt: AccountWriteAttempt) =>
  AccountWriteOutcome.cases.ResolutionRequired.make({ attempt, reason: "missing-user", at: now });

const asRecorder = Effect.provideService(AccountResolutionAuthority, "record");

const requireResolution = (onboardings: ClientOnboarding["Service"]) =>
  onboardings
    .send(RequireAccountResolution.make({ userId: sam, attempt: firstAttempt, reason: "missing-user" }))
    .pipe(asRecorder, Effect.orDie);

const retried = AccountResolutionRequestId.make("retry-1");

const abandoned = AccountResolutionRequestId.make("abandon-1");

it.effect("starts no account write for a repeated Submit staged behind a write that required resolution", () =>
  Effect.gen(function* () {
    const result = yield* drainedAfter({
      markOnboarded: unwritable,
      beforeDrain: (context) => context.api.Submit({ userId: sam }, as("session=sam")).pipe(Effect.orDie),
    });

    expect(result).toStrictEqual({ writes: ["u-sam"], accountWrite: resolutionRequired(firstAttempt), failures: [] });
  }).pipe(Effect.scoped),
);

it.effect("starts no account write for a staged delivery or recheck whose attempt already required resolution", () =>
  Effect.gen(function* () {
    const result = yield* drainedAfter({
      markOnboarded: () => Effect.void,
      beforeDrain: (context) =>
        context.onboardings
          .send(RecheckAccountWrite.make({ userId: sam }))
          .pipe(Effect.andThen(requireResolution(context.onboardings))),
    });

    expect(result).toStrictEqual({ writes: [], accountWrite: resolutionRequired(firstAttempt), failures: [] });
  }).pipe(Effect.scoped),
);

it.effect("starts no account write for a staged delivery whose attempt was abandoned", () =>
  Effect.gen(function* () {
    const result = yield* drainedAfter({
      markOnboarded: () => Effect.void,
      beforeDrain: (context) =>
        requireResolution(context.onboardings).pipe(
          Effect.andThen(
            context.onboardings
              .send(AbandonAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: abandoned }))
              .pipe(asRecorder, Effect.orDie),
          ),
        ),
    });

    expect(result).toStrictEqual({
      writes: [],
      accountWrite: AccountWriteOutcome.cases.Abandoned.make({
        attempt: firstAttempt,
        reason: "missing-user",
        at: now,
      }),
      failures: [],
    });
  }).pipe(Effect.scoped),
);

it.effect("starts no account write for a staged delivery once its workflow completed", () =>
  Effect.gen(function* () {
    const result = yield* drainedAfter({
      markOnboarded: () => Effect.void,
      beforeDrain: (context) =>
        context.onboardings.send(CompleteOnboarding.make({ userId: sam, attempt: firstAttempt })),
    });

    expect(result).toStrictEqual({ writes: [], accountWrite: "Completed", failures: [] });
  }).pipe(Effect.scoped),
);

it.effect("writes a retried account once, for the new attempt, and not for the staged delivery of the old one", () =>
  Effect.gen(function* () {
    const result = yield* drainedAfter({
      markOnboarded: () => Effect.void,
      beforeDrain: (context) =>
        requireResolution(context.onboardings).pipe(
          Effect.andThen(
            context.onboardings
              .send(RetryAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: retried }))
              .pipe(asRecorder, Effect.orDie),
          ),
        ),
    });

    expect(result).toStrictEqual({ writes: ["u-sam"], accountWrite: "Completed", failures: [] });
  }).pipe(Effect.scoped),
);

it.effect(
  "churns an idle workflow a month and a day after its last activity, and the owner's next step resumes it",
  () =>
    Effect.gen(function* () {
      yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
      const clock = yield* Clock.Clock;
      const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());

      const services = yield* Layer.build(
        world().pipe(Layer.provide([recordingAccountStatus([]), sharedAdapters, platform.layer])),
      );

      const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
      const onboardings = Context.get(services, ClientOnboarding);
      const read = onboardings.get(sam);
      const settled = settle(platform.control);

      yield* api.StartOnboarding({ userId: sam }, as("session=sam"));
      yield* settled;
      yield* TestClock.adjust("31 days");
      yield* settled;
      const churned = yield* read;
      const refused = yield* Effect.flip(api.AcceptTerms({ userId: sam }, as("session=sam")));
      const resumed = yield* api.StartOnboarding({ userId: sam }, as("session=sam"));
      const afterResume = yield* read;

      expect({ churned, refused, resumed: resumed.reply, afterResume }).toStrictEqual({
        churned: ClientOnboardingState.cases.Churned.make({
          churnedAt: DateTime.makeUnsafe("2026-11-27T09:00:00.000Z"),
          resume: ClientOnboardingState.cases.NeedsProfile.make({
            startedAt: now,
            generation: Generation.make(1),
            reminders: "active",
          }),
        }),
        refused: StepNotAllowed.make({ step: "terms", progress: { state: "churned", next: ["profile"] } }),
        resumed: { state: "in-progress", next: ["profile"] },
        afterResume: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt: now,
          generation: Generation.make(6),
          reminders: "active",
        }),
      });
    }).pipe(Effect.scoped),
);

const notOnboardableAuthWorker = Effect.fnUntraced(function* (writes: globalThis.Array<string>) {
  const handlers = yield* AccountWriteRpcs.toHandlers({
    MarkOnboarded: (input) =>
      Effect.sync(() => writes.push(input.userId)).pipe(
        Effect.andThen(AccountNotOnboardable.make({ reason: "missing-user" })),
      ),
    GetContact: () => Effect.die("the account write never reads a contact"),
    DeleteAuthUser: () => Effect.die("the account write never deletes an account"),
    DescribeAuthUser: () => Effect.die("the account write never describes a user"),
  });

  const call = yield* CloudflareNativeRpcHandler.makeCloudflareNativeRpcHandler(AccountWriteRpcs).pipe(
    Effect.provideContext(handlers),
  );

  return {
    call: (request) => call(structuredClone(request)).pipe(Effect.map((batch) => structuredClone(batch))),
  } satisfies ActorLookupModule.AuthWorkerRpc;
});

const workerResolution = (env: Record.ReadonlyRecord<string, string>) =>
  AccountStatusAdapter.readAccountResolution.pipe(
    Effect.provideService(
      ConfigProvider.ConfigProvider,
      ConfigProvider.fromUnknown({ ALCHEMY_PHASE: "runtime", ...env }),
    ),
  );

const accountWriteKey = Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d");

const notOnboardableWorld = Effect.fnUntraced(function* (accountResolution: AccountResolution) {
  yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
  const clock = yield* Clock.Clock;
  const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());
  const writes: globalThis.Array<string> = [];

  const accountStatus = AccountStatus.toLayer(
    AccountStatusAdapter.makeAccountStatus(
      notOnboardableAuthWorker(writes),
      Effect.succeedSome(accountWriteKey),
      accountResolution,
    ),
  );

  const services = yield* Layer.build(
    world(accountResolution).pipe(Layer.provide([accountStatus, sharedAdapters, platform.layer])),
  );

  const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
  const onboardings = Context.get(services, ClientOnboarding);

  const failures = () =>
    Array.map(platform.control.failures, (failure) => (Cause.isCause(failure) ? Cause.squash(failure) : failure));

  return { api, onboardings, writes, failures, settled: settle(platform.control) };
});

const accountWriteOf = (state: ClientOnboardingState) =>
  Predicate.isTagged(state, "Finishing") ? state.accountWrite : state._tag;

const secondAttempt = AccountWriteOutcome.cases.Pending.make({ attempt: firstAttempt }).attempt + 1;

it.effect(
  "records, retries and abandons nothing on a Worker without a valid ACCOUNT_RESOLUTION, even from retained resolutions",
  () =>
    Effect.gen(function* () {
      const outcomes = yield* Effect.forEach(
        [{}, { ACCOUNT_RESOLUTION: "yes" }],
        (env) =>
          Effect.gen(function* () {
            const accountResolution = yield* workerResolution(env);
            const { api, onboardings, writes, failures, settled } = yield* notOnboardableWorld(accountResolution);
            const asWorker = Effect.provideService(AccountResolutionAuthority, accountResolution);
            const read = onboardings.get(sam).pipe(Effect.map(accountWriteOf));

            const sendAll = Effect.all(
              [
                Effect.flip(
                  onboardings
                    .send(RequireAccountResolution.make({ userId: sam, attempt: firstAttempt, reason: "missing-user" }))
                    .pipe(asWorker),
                ),
                Effect.flip(
                  onboardings
                    .send(RetryAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: retried }))
                    .pipe(asWorker),
                ),
                Effect.flip(
                  onboardings
                    .send(AbandonAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: abandoned }))
                    .pipe(asWorker),
                ),
              ],
              { concurrency: 1 },
            );

            yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
            yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
            yield* api.Submit({ userId: sam }, as("session=sam"));
            yield* settled;
            yield* TestClock.adjust("2 minutes");
            yield* settled;
            const onPending = yield* sendAll;
            const pending = yield* read;

            yield* requireResolution(onboardings);
            const onRequired = yield* sendAll;
            const required = yield* read;

            yield* onboardings
              .send(AbandonAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: abandoned }))
              .pipe(asRecorder, Effect.orDie);
            const onAbandoned = yield* sendAll;
            const abandonedOutcome = yield* read;

            return {
              accountResolution,
              refusals: Array.map([onPending, onRequired, onAbandoned], (refused) =>
                Array.map(refused, (error) => error._tag),
              ),
              outcomes: [pending, required, abandonedOutcome],
              writes,
              failures: failures(),
            };
          }),
        { concurrency: 1 },
      );

      const refused = ["AccountResolutionDisabled", "AccountResolutionDisabled", "AccountResolutionDisabled"];
      const seededAt = DateTime.makeUnsafe("2026-10-27T09:02:00.000Z");

      const expected = {
        accountResolution: "retry",
        refusals: [refused, refused, refused],
        outcomes: [
          pendingFirstAttempt,
          AccountWriteOutcome.cases.ResolutionRequired.make({
            attempt: firstAttempt,
            reason: "missing-user",
            at: seededAt,
          }),
          AccountWriteOutcome.cases.Abandoned.make({ attempt: firstAttempt, reason: "missing-user", at: seededAt }),
        ],
        writes: ["u-sam", "u-sam"],
        failures: [AccountUpdateFailed.make({}), AccountUpdateFailed.make({})],
      };

      expect(outcomes).toStrictEqual([expected, expected]);
    }).pipe(Effect.scoped),
);

it.effect("fails, rather than acknowledges, a delivery whose resolution the Worker's authority refuses", () =>
  Effect.gen(function* () {
    yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
    const clock = yield* Clock.Clock;
    const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());
    const writes: globalThis.Array<string> = [];

    const classifying = AccountStatus.toLayer(
      Effect.succeed({
        deleteAuthUser: () => Effect.die("this fixture deletes no account"),
        markOnboarded: (input) =>
          Effect.sync(() => writes.push(input.userId)).pipe(
            Effect.andThen(AccountNotWritable.make({ reason: "missing-user" })),
          ),
      }),
    );

    const services = yield* Layer.build(
      world("retry").pipe(Layer.provide([classifying, sharedAdapters, platform.layer])),
    );

    const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
    const onboardings = Context.get(services, ClientOnboarding);

    yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
    yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
    yield* api.Submit({ userId: sam }, as("session=sam"));
    yield* settle(platform.control);
    yield* TestClock.adjust("2 minutes");
    yield* settle(platform.control);

    const state = yield* onboardings.get(sam);

    const failures = Array.map(platform.control.failures, (failure) =>
      Cause.isCause(failure) ? Cause.squash(failure) : failure,
    );

    expect({ accountWrite: accountWriteOf(state), writes, failures }).toStrictEqual({
      accountWrite: pendingFirstAttempt,
      writes: ["u-sam", "u-sam"],
      failures: [AccountResolutionDisabled.make({}), AccountResolutionDisabled.make({})],
    });
  }).pipe(Effect.scoped),
);

it.effect("keeps retained resolutions after a record-to-retry rollback, and its queued work records none", () =>
  Effect.gen(function* () {
    const { api, onboardings, writes, failures, settled } = yield* notOnboardableWorld("retry");

    yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
    yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
    yield* api.Submit({ userId: sam }, as("session=sam"));
    yield* requireResolution(onboardings);
    yield* onboardings
      .send(RetryAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: retried }))
      .pipe(asRecorder, Effect.orDie);
    const retained = yield* onboardings.get(sam).pipe(Effect.map(accountWriteOf));

    yield* settled;
    yield* TestClock.adjust("10 minutes");
    yield* settled;

    const refused = yield* Effect.flip(
      onboardings
        .send(
          RequireAccountResolution.make({
            userId: sam,
            attempt: AccountWriteAttempt.make(secondAttempt),
            reason: "missing-user",
          }),
        )
        .pipe(Effect.provideService(AccountResolutionAuthority, "retry")),
    );

    const after = yield* onboardings.get(sam).pipe(Effect.map(accountWriteOf));

    expect({ retained, after, refused, writes, failures: failures() }).toStrictEqual({
      retained: AccountWriteOutcome.cases.Pending.make({ attempt: AccountWriteAttempt.make(secondAttempt) }),
      after: AccountWriteOutcome.cases.Pending.make({ attempt: AccountWriteAttempt.make(secondAttempt) }),
      refused: AccountResolutionDisabled.make({}),
      writes: ["u-sam", "u-sam"],
      failures: [AccountUpdateFailed.make({}), AccountUpdateFailed.make({})],
    });
  }).pipe(Effect.scoped),
);

it.effect(
  "rebuilt under retry on the storage where record required resolution, writes the account no more when the 2-minute recheck fires there",
  () =>
    Effect.gen(function* () {
      yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
      const clock = yield* Clock.Clock;
      const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());
      const storage = yield* Layer.build(platform.layer);

      const hosted = (input: {
        readonly accountResolution: AccountResolution;
        readonly writes: globalThis.Array<string>;
      }) =>
        Layer.build(
          world(input.accountResolution).pipe(
            Layer.provide([
              AccountStatus.toLayer(
                AccountStatusAdapter.makeAccountStatus(
                  notOnboardableAuthWorker(input.writes),
                  Effect.succeedSome(accountWriteKey),
                  input.accountResolution,
                ),
              ),
              sharedAdapters,
              Layer.succeedContext(storage),
            ]),
          ),
        );

      const writesUnderRecord: globalThis.Array<string> = [];
      const writesUnderRetry: globalThis.Array<string> = [];

      const { required, submitted } = yield* Effect.scoped(
        Effect.gen(function* () {
          const services = yield* hosted({ accountResolution: "record", writes: writesUnderRecord });
          const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);

          yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
          yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
          const receipt = yield* api.Submit({ userId: sam }, as("session=sam"));
          yield* settle(platform.control);
          const state = yield* Context.get(services, ClientOnboarding).get(sam);

          return { required: accountWriteOf(state), submitted: receipt.version };
        }),
      );

      const rolledBack = yield* hosted({ accountResolution: "retry", writes: writesUnderRetry });
      const onboardings = Context.get(rolledBack, ClientOnboarding);

      // Domain.InMemory fires a job through the build that armed it (`timer` in @alchemy.run/domain src/InMemory.ts),
      // where Cloudflare fires the stored job into the code deployed now. Arming the same name at the same time from the
      // rebuilt host replaces that timer, so the recheck runs there.
      yield* onboardings.schedule(RecheckAccountWrite.make({ userId: sam }), {
        at: DateTime.add(now, { minutes: 2 }),
        commandId: `recheck:${submitted}`,
      });

      yield* TestClock.adjust("2 minutes");
      yield* settle(platform.control);
      yield* TestClock.adjust("10 minutes");
      yield* settle(platform.control);
      const after = yield* onboardings.get(sam).pipe(Effect.map(accountWriteOf));

      const failures = Array.map(platform.control.failures, (failure) =>
        Cause.isCause(failure) ? Cause.squash(failure) : failure,
      );

      expect({ required, writesUnderRecord, after, writesUnderRetry, failures }).toStrictEqual({
        required: resolutionRequired(firstAttempt),
        writesUnderRecord: ["u-sam"],
        after: resolutionRequired(firstAttempt),
        writesUnderRetry: [],
        failures: [],
      });
    }).pipe(Effect.scoped),
);

it.effect("with ACCOUNT_RESOLUTION=record, records each transition once, for its own attempt only", () =>
  Effect.gen(function* () {
    const accountResolution = yield* workerResolution({ ACCOUNT_RESOLUTION: "record" });
    const { api, onboardings, writes, failures, settled } = yield* notOnboardableWorld(accountResolution);
    const asWorker = Effect.provideService(AccountResolutionAuthority, accountResolution);

    const tagsOf = (receipt: { readonly events: ReadonlyArray<Aggregate.EventOf<typeof ClientOnboarding>> }) =>
      Array.map(receipt.events, (event) => event._tag);

    yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
    yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
    yield* api.Submit({ userId: sam }, as("session=sam"));
    yield* settled;
    const required = yield* onboardings.get(sam).pipe(Effect.map(accountWriteOf));

    const retry = RetryAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: retried });
    const retriedOnce = yield* onboardings.send(retry, { commandId: "operator:retry-1" }).pipe(asWorker);
    const resent = yield* onboardings.send(retry, { commandId: "operator:retry-1" }).pipe(asWorker);
    yield* settled;
    const requiredAgain = yield* onboardings.get(sam).pipe(Effect.map(accountWriteOf));

    const stale = yield* Effect.all(
      [
        onboardings.send(RequireAccountResolution.make({ userId: sam, attempt: firstAttempt, reason: "missing-user" })),
        onboardings.send(retry),
        onboardings.send(AbandonAccountResolution.make({ userId: sam, attempt: firstAttempt, requestId: abandoned })),
      ],
      { concurrency: 1 },
    ).pipe(asWorker);

    const abandonSecond = AbandonAccountResolution.make({
      userId: sam,
      attempt: AccountWriteAttempt.make(secondAttempt),
      requestId: abandoned,
    });

    const abandonedOnce = yield* onboardings.send(abandonSecond).pipe(asWorker);
    const abandonedAgain = yield* onboardings.send(abandonSecond).pipe(asWorker);
    yield* TestClock.adjust("10 minutes");
    yield* settled;
    const final = yield* onboardings.get(sam).pipe(Effect.map(accountWriteOf));

    expect({
      required,
      retried: tagsOf(retriedOnce),
      resentIsFirstReceipt: resent.version === retriedOnce.version && tagsOf(resent).length === 1,
      requiredAgain,
      stale: Array.map(stale, tagsOf),
      abandoned: [tagsOf(abandonedOnce), tagsOf(abandonedAgain)],
      final,
      writes,
      failures: failures(),
    }).toStrictEqual({
      required: resolutionRequired(firstAttempt),
      retried: ["AccountWriteRetried"],
      resentIsFirstReceipt: true,
      requiredAgain: resolutionRequired(AccountWriteAttempt.make(secondAttempt)),
      stale: [[], [], []],
      abandoned: [["AccountWriteAbandoned"], []],
      final: AccountWriteOutcome.cases.Abandoned.make({
        attempt: AccountWriteAttempt.make(secondAttempt),
        reason: "missing-user",
        at: now,
      }),
      writes: ["u-sam", "u-sam"],
      failures: [],
    });
  }).pipe(Effect.scoped),
);

const contacts: Record.ReadonlyRecord<string, string> = { "u-sam": "sam@example.com" };

const authWorkerWithContacts = Effect.gen(function* () {
  const handlers = yield* AccountWriteRpcs.toHandlers({
    MarkOnboarded: () => Effect.die("these tests record the account write through AccountStatus"),
    GetContact: (input) =>
      Function.pipe(
        Record.get(contacts, input.userId),
        Effect.fromOption,
        Effect.mapBoth({
          onFailure: () => ContactNotFound.make({}),
          onSuccess: (email) => ({ email: Redacted.make(EmailAddress.make(email)) }),
        }),
      ),
    DeleteAuthUser: () => Effect.die("reminder mail never deletes an account"),
    DescribeAuthUser: () => Effect.die("reminder mail never describes a user"),
  });

  const call = yield* CloudflareNativeRpcHandler.makeCloudflareNativeRpcHandler(AccountWriteRpcs).pipe(
    Effect.provideContext(handlers),
  );

  return {
    call: (request) => call(structuredClone(request)).pipe(Effect.map((batch) => structuredClone(batch))),
  } satisfies ActorLookupModule.AuthWorkerRpc;
});

const realReminderMail = (mailer: MailerService) =>
  ReminderMail.toLayer(
    Effect.gen(function* () {
      const auth = yield* authWorkerWithContacts;

      return yield* ReminderMailAdapter.makeReminderMail(
        Effect.succeed(auth),
        Effect.succeedSome(Redacted.make("5d0c9e1f7a3b48e2b6c1d9f04a7e3b2c8f6d1a0e9b4c7f2a5e8d3b6c9f0a1e4d")),
        Effect.succeedSome(ReminderEmails.reminderLinks(new URL("https://app.pourover.test"))),
      );
    }),
  ).pipe(Layer.provide(Layer.succeed(Mailer, mailer)));

const remindedWorld = Effect.fnUntraced(function* (mailer: MailerService) {
  yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
  const clock = yield* Clock.Clock;
  const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());

  const services = yield* Layer.build(
    world().pipe(
      Layer.provide([
        recordingAccountStatus([]),
        realReminderMail(mailer),
        noCaseExpires,
        fixedAdapters,
        platform.layer,
      ]),
    ),
  );

  const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
  const onboardings = Context.get(services, ClientOnboarding);

  return { api, onboardings, platform, settled: settle(platform.control) };
});

it.effect("mails each due reminder once to the owner's address, and none after the owner stops reminders", () =>
  Effect.gen(function* () {
    const sent: globalThis.Array<Pick<MailMessage, "to" | "subject">> = [];

    const { api, onboardings, platform, settled } = yield* remindedWorld({
      send: (message) =>
        Effect.sync(() => ({ messageId: `<m${sent.push({ to: message.to, subject: message.subject })}@test>` })),
    });

    yield* api.StartOnboarding({ userId: sam }, as("session=sam"));
    yield* settled;
    yield* TestClock.adjust("12 hours");
    yield* settled;
    const afterFirst = [...sent];

    const stopped = yield* api.StopReminders({ userId: sam }, as("session=sam"));
    yield* TestClock.adjust("31 days");
    yield* settled;
    const state = yield* onboardings.get(sam);

    expect({ afterFirst, stopped: stopped.reply, sent, state, failures: platform.control.failures }).toStrictEqual({
      afterFirst: [{ to: "sam@example.com", subject: "Finish setting up your Pourover account" }],
      stopped: { state: "in-progress", next: ["profile"] },
      sent: [{ to: "sam@example.com", subject: "Finish setting up your Pourover account" }],
      state: ClientOnboardingState.cases.Churned.make({
        churnedAt: DateTime.makeUnsafe("2026-11-27T21:00:00.000Z"),
        resume: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt: now,
          generation: Generation.make(1),
          reminders: "stopped",
        }),
      }),
      failures: [],
    });
  }).pipe(Effect.scoped),
);

it.effect("fails a reminder the mail service cannot take yet, so the platform redelivers it, without a send", () =>
  Effect.gen(function* () {
    const { api, platform, settled } = yield* remindedWorld({
      send: () => MailUnavailable.make({ code: "E_RATE_LIMIT_EXCEEDED" }),
    });

    yield* api.StartOnboarding({ userId: sam }, as("session=sam"));
    yield* settled;
    yield* TestClock.adjust("12 hours");
    yield* settled;

    const failures = Array.map(platform.control.failures, (failure) =>
      Cause.isCause(failure) ? { dies: Cause.hasDies(failure), defect: Cause.squash(failure) } : failure,
    );

    expect(failures).toStrictEqual([{ dies: true, defect: ReminderMailUnavailable.make({}) }]);
  }).pipe(Effect.scoped),
);

it.effect("runs no scheduled recheck once its test world closes, after a passing or a failing test", () =>
  Effect.gen(function* () {
    yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
    const clock = yield* Clock.Clock;
    const attempts: globalThis.Array<string> = [];

    const alwaysFails = AccountStatus.toLayer(
      Effect.succeed({
        deleteAuthUser: () => Effect.die("this fixture deletes no account"),
        markOnboarded: (input) =>
          Effect.suspend(() => {
            attempts.push(input.userId);

            return AccountUpdateFailed.make({});
          }),
      }),
    );

    const submitThen = Effect.fnUntraced(
      function* <E>(finish: Effect.Effect<void, E>) {
        const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());

        const services = yield* Layer.build(world().pipe(Layer.provide([alwaysFails, sharedAdapters, platform.layer])));

        const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);

        yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
        yield* api.AcceptTerms({ userId: sam }, as("session=sam"));
        yield* api.Submit({ userId: sam }, as("session=sam"));
        yield* settle(platform.control);
        yield* finish;
      },
      Effect.scoped,
      Effect.exit,
    );

    const passed = yield* submitThen(Effect.void);
    const failed = yield* submitThen(Effect.sync(() => expect("finishing").toBe("completed")));

    yield* TestClock.adjust("10 minutes");

    expect({ passed: Exit.isSuccess(passed), failed: Exit.isFailure(failed), attempts }).toStrictEqual({
      passed: true,
      failed: true,
      attempts: ["u-sam", "u-sam"],
    });
  }),
);

it.effect("refuses a step out of order with the evidence of the owner's own progress", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const terms = yield* Effect.flip(context.api.AcceptTerms({ userId: sam }, as("session=sam")));
      const submit = yield* Effect.flip(context.api.Submit({ userId: sam }, as("session=sam")));

      expect({ terms, submit }).toStrictEqual({
        terms: StepNotAllowed.make({ step: "terms", progress: { state: "not-started", next: ["profile"] } }),
        submit: StepNotAllowed.make({ step: "submit", progress: { state: "not-started", next: ["profile"] } }),
      });
    }),
  ),
);

it.effect("answers every call without a session with Unauthorized", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const failures = yield* Effect.all(
        [
          Effect.flip(context.api.SaveProfile({ userId: sam, profile }, anonymous)),
          Effect.flip(context.api.AcceptTerms({ userId: sam }, as("session=revoked"))),
          Effect.flip(context.api.Submit({ userId: sam }, anonymous)),
          Effect.flip(context.api.ClientProgress.get(sam, as("session=revoked"))),
        ],
        { concurrency: 1 },
      );

      expect(failures).toStrictEqual([
        Unauthorized.make({}),
        Unauthorized.make({}),
        Unauthorized.make({}),
        Unauthorized.make({}),
      ]);
    }),
  ),
);

it.effect("answers AuthenticationUnavailable when the session lookup fails or the auth Worker is unreachable", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const failures = yield* Effect.all(
        [
          Effect.flip(context.api.SaveProfile({ userId: sam, profile }, as("session=db-down"))),
          Effect.flip(context.api.Submit({ userId: sam }, as("session=auth-down"))),
          Effect.flip(context.api.ClientProgress.get(sam, as("session=db-down"))),
        ],
        { concurrency: 1 },
      );

      expect(failures).toStrictEqual([
        AuthenticationUnavailable.make({}),
        AuthenticationUnavailable.make({}),
        AuthenticationUnavailable.make({}),
      ]);
    }),
  ),
);

it.effect(
  "refuses another client's and a superadmin's commands and reads, leaving the owner's workflow unchanged",
  () =>
    inWorld((context) =>
      Effect.gen(function* () {
        yield* context.api.SaveProfile({ userId: sam, profile }, as("session=sam"));

        const failures = yield* Effect.all(
          [
            Effect.flip(
              context.api.SaveProfile(
                { userId: sam, profile: { displayName: "Alex", countryCode: "DE" } },
                as("session=alex"),
              ),
            ),
            Effect.flip(context.api.AcceptTerms({ userId: sam }, as("session=alex"))),
            Effect.flip(context.api.Submit({ userId: sam }, as("session=root"))),
            Effect.flip(context.api.AcceptTerms({ userId: sam }, as("session=root-sam"))),
          ],
          { concurrency: 1 },
        );

        const owner = yield* context.onboardings.get(sam);

        expect({ failures, owner }).toStrictEqual({
          failures: [
            OnboardingForbidden.make({}),
            OnboardingForbidden.make({}),
            OnboardingForbidden.make({}),
            OnboardingForbidden.make({}),
          ],
          owner: ClientOnboardingState.cases.NeedsTerms.make({
            profile,
            generation: Generation.make(1),
            reminders: "active",
          }),
        });
      }),
    ),
);

it.effect("refuses another client's read of the owner's workflow", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      yield* context.api.SaveProfile({ userId: sam, profile }, as("session=sam"));

      const read = yield* Effect.flip(context.api.ClientProgress.get(sam, as("session=alex")));

      expect(read).toStrictEqual(OnboardingForbidden.make({}));
    }),
  ),
);

it.effect("refuses a superadmin's read of another user's workflow, even one named by the superadmin's own id", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      yield* context.api.SaveProfile({ userId: sam, profile }, as("session=sam"));

      const reads = yield* Effect.all(
        [
          Effect.flip(context.api.ClientProgress.get(sam, as("session=root"))),
          Effect.flip(context.api.ClientProgress.get(sam, as("session=root-sam"))),
        ],
        { concurrency: 1 },
      );

      expect(reads).toStrictEqual([OnboardingForbidden.make({}), OnboardingForbidden.make({})]);
    }),
  ),
);

const samsId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

it.effect("accepts the owner's own commandId, and a resend under it returns the first reply and records nothing", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const saved = yield* context.api.SaveProfile(
        { userId: sam, profile },
        { ...as("session=sam"), commandId: samsId },
      );

      const resent = yield* context.api.SaveProfile(
        { userId: sam, profile },
        { ...as("session=sam"), commandId: samsId },
      );

      const accepted = yield* context.api.AcceptTerms({ userId: sam }, as("session=sam"));
      const state = yield* context.onboardings.get(sam);

      const reply = { state: "in-progress", profile, next: ["profile", "terms"] };

      expect({ saved, resent, acceptedVersion: accepted.version, state }).toStrictEqual({
        saved: {
          reply,
          stream: "ClientOnboarding/u-sam",
          version: 1,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 1 }],
        },
        resent: {
          reply,
          stream: "ClientOnboarding/u-sam",
          version: 1,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 1 }],
        },
        acceptedVersion: 2,
        state: ClientOnboardingState.cases.ReadyToSubmit.make({
          profile,
          termsAcceptedAt: now,
          generation: Generation.make(2),
          reminders: "active",
        }),
      });
    }),
  ),
);

it.effect("refuses the owner's resend under its commandId with another input, and records nothing", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      yield* context.api.SaveProfile({ userId: sam, profile }, { ...as("session=sam"), commandId: samsId });

      const reused = yield* Effect.flip(
        context.api.SaveProfile(
          { userId: sam, profile: { displayName: "Samuel", countryCode: "DE" } },
          { ...as("session=sam"), commandId: samsId },
        ),
      );

      const state = yield* context.onboardings.get(sam);

      expect({ reused, state }).toStrictEqual({
        reused: Domain.CommandIdReused.make({ commandId: samsId }),
        state: ClientOnboardingState.cases.NeedsTerms.make({
          profile,
          generation: Generation.make(1),
          reminders: "active",
        }),
      });
    }),
  ),
);

it.effect("refuses another client's replay of the owner's commandId, so it returns no receipt", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      yield* context.api.SaveProfile({ userId: sam, profile }, { ...as("session=sam"), commandId: samsId });

      const replay = yield* Effect.flip(
        context.api.SaveProfile(
          { userId: sam, profile: { displayName: "Alex", countryCode: "DE" } },
          { ...as("session=alex"), commandId: samsId },
        ),
      );

      const ownIdOnSamsWorkflow = yield* Effect.flip(
        context.api.SaveProfile(
          { userId: sam, profile: { displayName: "Alex", countryCode: "DE" } },
          { ...as("session=alex"), commandId: ClientCommandId.make("u-alex:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d") },
        ),
      );

      const state = yield* context.onboardings.get(sam);

      expect({ replay, ownIdOnSamsWorkflow, state }).toStrictEqual({
        replay: ClientCommandIdRefused.make({}),
        ownIdOnSamsWorkflow: OnboardingForbidden.make({}),
        state: ClientOnboardingState.cases.NeedsTerms.make({
          profile,
          generation: Generation.make(1),
          reminders: "active",
        }),
      });
    }),
  ),
);

it.effect("refuses a client's send under a scheduled command's id, so the scheduled churn still records", () =>
  Effect.gen(function* () {
    yield* now.pipe(DateTime.toEpochMillis, TestClock.setTime);
    const clock = yield* Clock.Clock;
    const platform = manualPlatform(() => clock.currentTimeMillisUnsafe());

    const services = yield* Layer.build(
      world().pipe(Layer.provide([recordingAccountStatus([]), sharedAdapters, platform.layer])),
    );

    const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
    const onboardings = Context.get(services, ClientOnboarding);
    const churn = UserId.make("churn");

    yield* api.StartOnboarding({ userId: churn }, as("session=churn"));
    yield* settle(platform.control);

    const scheduledIds = ["churn:1", "remind:12h:1", "remind:1w:1", "recheck:1"];

    const preempted = yield* Effect.forEach(
      scheduledIds,
      (commandId) => Effect.flip(api.StopReminders({ userId: churn }, { ...as("session=churn"), commandId })),
      { concurrency: 1 },
    );

    yield* TestClock.adjust("31 days");
    yield* settle(platform.control);
    const state = yield* onboardings.get(churn);

    expect({ preempted, state }).toStrictEqual({
      preempted: Array.makeBy(scheduledIds.length, () => ClientCommandIdRefused.make({})),
      state: ClientOnboardingState.cases.Churned.make({
        churnedAt: DateTime.makeUnsafe("2026-11-27T09:00:00.000Z"),
        resume: ClientOnboardingState.cases.NeedsProfile.make({
          startedAt: now,
          generation: Generation.make(1),
          reminders: "active",
        }),
      }),
    });
  }).pipe(Effect.scoped),
);

it.effect("accepts a commandId only as its client owner's userId, a colon and a UUID v4", () =>
  inWorld((context) =>
    Effect.gen(function* () {
      const uuid = "0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d";
      const u1 = UserId.make("u-1");

      const start = (input: { readonly target: UserId; readonly commandId: string; readonly cookie: string }) =>
        context.api.StartOnboarding({ userId: input.target }, { ...as(input.cookie), commandId: input.commandId }).pipe(
          Effect.map((receipt) => ({ accepted: receipt.version })),
          Effect.catch((error) => Effect.succeed({ refused: error._tag })),
        );

      const outcomes = yield* Effect.all(
        {
          emptySuffix: start({ target: sam, commandId: "u-sam:", cookie: "session=sam" }),
          plainSuffix: start({ target: sam, commandId: "u-sam:start-1", cookie: "session=sam" }),
          uppercaseUuid: start({ target: sam, commandId: `u-sam:${String.toUpperCase(uuid)}`, cookie: "session=sam" }),
          notVersion4: start({
            target: sam,
            commandId: "u-sam:0f8b1c2d-3e4f-1a5b-8c6d-7e8f9a0b1c2d",
            cookie: "session=sam",
          }),
          anotherOwnerInside: start({ target: sam, commandId: `u-sam:u-alex:${uuid}`, cookie: "session=sam" }),
          longerUserId: start({ target: u1, commandId: `u-10:${uuid}`, cookie: "session=u-1" }),
          shorterUserId: start({ target: UserId.make("u-10"), commandId: `u-1:${uuid}`, cookie: "session=u-10" }),
          superadminOwnId: start({ target: sam, commandId: `u-sam:${uuid}`, cookie: "session=root-sam" }),
          ownId: start({ target: u1, commandId: `u-1:${uuid}`, cookie: "session=u-1" }),
        },
        { concurrency: 1 },
      );

      expect(outcomes).toStrictEqual({
        emptySuffix: { refused: "ClientCommandIdRefused" },
        plainSuffix: { refused: "ClientCommandIdRefused" },
        uppercaseUuid: { refused: "ClientCommandIdRefused" },
        notVersion4: { refused: "ClientCommandIdRefused" },
        anotherOwnerInside: { refused: "ClientCommandIdRefused" },
        longerUserId: { refused: "ClientCommandIdRefused" },
        shorterUserId: { refused: "ClientCommandIdRefused" },
        superadminOwnId: { refused: "ClientCommandIdRefused" },
        ownId: { accepted: 1 },
      });
    }),
  ),
);

it.effect("deletes the client's own account through its Session, erasing its history before the auth user", () =>
  Effect.gen(function* () {
    const calls: globalThis.Array<string> = [];
    const platform = manualPlatform(fixedClock);

    const deletions = AccountStatus.toLayer(
      Effect.succeed({
        markOnboarded: () => Effect.die("no account is written here"),
        deleteAuthUser: (input) => Effect.sync(() => void calls.push(`deleteAuthUser ${input.userId}`)),
      }),
    );

    const erasures = CaseStore.toLayer(
      Effect.succeed({
        erase: () => Effect.die("no account case expires here"),
        eraseDeletion: (input) =>
          Effect.sync(() => {
            calls.push(`eraseDeletion ${input.userId} through ${input.through}`);

            return CaseErasureResult.cases.Erased.make({
              counts: { events: 2, receipts: 2, outbox: 1, scheduled: 4, inbox: 0 },
            });
          }),
        eraseChurn: () => Effect.die("no workflow expires here"),
      }),
    );

    const services = yield* Layer.build(
      world().pipe(Layer.provide([deletions, sendsEveryReminder, erasures, fixedAdapters, platform.layer])),
    );

    const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
    const onboardings = Context.get(services, ClientOnboarding);

    yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
    const foreign = yield* Effect.flip(api.DeleteAccount({ userId: sam }, as("session=alex")));
    const reply = yield* api.DeleteAccount({ userId: sam }, as("session=sam-signed-in"));
    yield* settle(platform.control);
    const resent = yield* api.DeleteAccount({ userId: sam }, as("session=sam-signed-in"));
    yield* settle(platform.control);
    const state = yield* onboardings.get(sam);

    expect({ foreign, reply, resent, state, calls }).toStrictEqual({
      foreign: OnboardingForbidden.make({}),
      reply: {
        reply: { state: "not-started", next: [] },
        stream: "ClientOnboarding/u-sam",
        version: 2,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 2 }],
      },
      resent: {
        reply: { state: "not-started", next: [] },
        stream: "ClientOnboarding/u-sam",
        version: 2,
        commits: [{ stream: "ClientOnboarding/u-sam", version: 2 }],
      },
      state: ClientOnboardingState.cases.Deleted.make({ requestedAt: now, erasedThrough: ErasedThrough.make(2) }),
      calls: ["eraseDeletion u-sam through 2", "deleteAuthUser u-sam"],
    });
  }).pipe(Effect.scoped),
);

it.effect(
  "refuses a deletion from a session that signed in over 10 minutes ago, or has no sign-in, recording nothing",
  () =>
    Effect.gen(function* () {
      const platform = manualPlatform(fixedClock);

      const noDeletion = AccountStatus.toLayer(
        Effect.succeed({
          markOnboarded: () => Effect.die("no account is written here"),
          deleteAuthUser: () => Effect.die("no auth user is deleted here"),
        }),
      );

      const services = yield* Layer.build(world().pipe(Layer.provide([noDeletion, sharedAdapters, platform.layer])));

      const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
      const onboardings = Context.get(services, ClientOnboarding);

      yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
      const stale = yield* Effect.flip(api.DeleteAccount({ userId: sam }, as("session=sam-stale")));
      const unsigned = yield* Effect.flip(api.DeleteAccount({ userId: sam }, as("session=sam")));
      yield* settle(platform.control);
      const state = yield* onboardings.get(sam);

      expect({ stale, unsigned, state: state._tag }).toStrictEqual({
        stale: ReauthenticationRequired.make({}),
        unsigned: ReauthenticationRequired.make({}),
        state: "NeedsTerms",
      });
    }).pipe(Effect.scoped),
);

it.effect(
  "deletes on a resend under the id a stale session's deletion was refused under, once the client signed in again",
  () =>
    Effect.gen(function* () {
      const calls: globalThis.Array<string> = [];
      const platform = manualPlatform(fixedClock);

      const deletions = AccountStatus.toLayer(
        Effect.succeed({
          markOnboarded: () => Effect.die("no account is written here"),
          deleteAuthUser: (input) => Effect.sync(() => void calls.push(`deleteAuthUser ${input.userId}`)),
        }),
      );

      const erasures = CaseStore.toLayer(
        Effect.succeed({
          erase: () => Effect.die("no account case expires here"),
          eraseDeletion: (input) =>
            Effect.sync(() => {
              calls.push(`eraseDeletion ${input.userId} through ${input.through}`);

              return CaseErasureResult.cases.Erased.make({
                counts: { events: 2, receipts: 1, outbox: 1, scheduled: 4, inbox: 0 },
              });
            }),
          eraseChurn: () => Effect.die("no workflow expires here"),
        }),
      );

      const services = yield* Layer.build(
        world().pipe(Layer.provide([deletions, sendsEveryReminder, erasures, fixedAdapters, platform.layer])),
      );

      const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, services);
      const onboardings = Context.get(services, ClientOnboarding);

      yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));

      const refused = yield* Effect.flip(
        api.DeleteAccount({ userId: sam }, { ...as("session=sam-stale"), commandId: samsId }),
      );

      const resent = yield* api.DeleteAccount({ userId: sam }, { ...as("session=sam-signed-in"), commandId: samsId });

      yield* settle(platform.control);
      const state = yield* onboardings.get(sam);

      expect({ refused, resent, state, calls }).toStrictEqual({
        refused: ReauthenticationRequired.make({}),
        resent: {
          reply: { state: "not-started", next: [] },
          stream: "ClientOnboarding/u-sam",
          version: 2,
          commits: [{ stream: "ClientOnboarding/u-sam", version: 2 }],
        },
        state: ClientOnboardingState.cases.Deleted.make({ requestedAt: now, erasedThrough: ErasedThrough.make(2) }),
        calls: ["eraseDeletion u-sam through 2", "deleteAuthUser u-sam"],
      });
    }).pipe(Effect.scoped),
);

const served = () => {
  const platform = manualPlatform(fixedClock);

  return {
    servedLayer: Function.pipe(
      ClientOnboardingApi,
      Effect.map((api) => Function.pipe(api.fetch, HttpServer.serve())),
      Layer.unwrap,
      Layer.provideMerge(NodeHttpServer.layerTest),
      Layer.provideMerge(world().pipe(Layer.provide([recordingAccountStatus([]), sharedAdapters, platform.layer]))),
    ),
    settled: settle(platform.control),
  };
};

const clientWithCookie = Effect.fnUntraced(function* (input: {
  readonly http: HttpClient.HttpClient;
  readonly cookie: string;
}) {
  const protocol = yield* Layer.build(
    Domain.protocolHttp("").pipe(
      Layer.provide(
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.mapRequest(input.http, HttpClientRequest.setHeader("cookie", input.cookie)),
        ),
      ),
    ),
  );

  return yield* Effect.provideContext(ClientOnboardingApi.client, protocol);
});

const postNdjson = Effect.fnUntraced(function* (input: {
  readonly http: HttpClient.HttpClient;
  readonly body: string;
  readonly contentType?: string | undefined;
}) {
  const response = yield* input.http.execute(
    HttpClientRequest.post("/").pipe(
      HttpClientRequest.setHeader("cookie", "session=sam"),
      HttpClientRequest.bodyText(input.body, input.contentType ?? "application/ndjson"),
    ),
  );

  const text = yield* response.text;

  return { status: response.status, text };
});

const submitRequest =
  '{"_tag":"Request","id":"1","tag":"Submit","payload":{"input":{"userId":"u-sam"}},"headers":[]}\n';

const remindRequest =
  '{"_tag":"Request","id":"1","tag":"RemindClient","payload":{"input":{"userId":"u-sam","stage":"12h","generation":1}},"headers":[]}\n';

const churnRequest =
  '{"_tag":"Request","id":"2","tag":"ChurnClient","payload":{"input":{"userId":"u-sam","generation":1}},"headers":[]}\n';

const readCarryingCommandIdRequest =
  '{"_tag":"Request","id":"1","tag":"ClientProgress.get","payload":{"key":"u-sam","commandId":"churn:1"},"headers":[]}\n';

const invalidProfileRequest =
  '{"_tag":"Request","id":"1","tag":"SaveProfile","payload":{"input":{"userId":"u-sam","profile":{"displayName":" ","countryCode":"XX"}}},"headers":[]}\n';

it.live("serves the Api over HTTP, answering 200 with typed replies and failures, and reads ignore a commandId", () =>
  Effect.gen(function* () {
    const { servedLayer, settled } = served();
    const server = yield* Layer.build(servedLayer);
    const http = Context.get(server, HttpClient.HttpClient);

    const owner = yield* clientWithCookie({ http, cookie: "session=sam" });
    const stranger = yield* clientWithCookie({ http, cookie: "session=revoked" });

    const saved = yield* owner.SaveProfile({ userId: sam, profile });
    const unauthorized = yield* Effect.flip(stranger.Submit({ userId: sam }));

    const refused = yield* postNdjson({ http, body: submitRequest });
    const invalid = yield* postNdjson({ http, body: invalidProfileRequest });
    yield* settled;
    const read = yield* postNdjson({ http, body: readCarryingCommandIdRequest });

    expect({ saved: saved.reply, unauthorized, refused, invalid, read }).toStrictEqual({
      saved: { state: "in-progress", profile, next: ["profile", "terms"] },
      unauthorized: Unauthorized.make({}),
      refused: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Fail","error":{"_tag":"StepNotAllowed","step":"submit","progress":{"state":"in-progress","profile":{"displayName":"Sam","countryCode":"MT"},"next":["profile","terms"]}}}]}}\n',
      },
      invalid: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"Expected a string with no leading or trailing whitespace\\n  at [\\"input\\"][\\"profile\\"][\\"displayName\\"]"}]}}\n',
      },
      read: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Success","value":{"_tag":"NeedsTerms","profile":{"displayName":"Sam","countryCode":"MT"},"generation":1,"reminders":"active"}}}\n',
      },
    });
  }).pipe(Effect.scoped),
);

it.live("serves no reminder or churn command, so no client can send one", () =>
  Effect.gen(function* () {
    const { servedLayer } = served();
    const server = yield* Layer.build(servedLayer);
    const http = Context.get(server, HttpClient.HttpClient);
    const onboardings = Context.get(server, ClientOnboarding);

    const owner = yield* clientWithCookie({ http, cookie: "session=sam" });

    yield* owner.SaveProfile({ userId: sam, profile });
    const remind = yield* postNdjson({ http, body: remindRequest });
    const churn = yield* postNdjson({ http, body: churnRequest });
    const state = yield* onboardings.get(sam);

    expect({ remind, churn, state }).toStrictEqual({
      remind: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"Unknown request tag: RemindClient"}]}}\n',
      },
      churn: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"2","exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"Unknown request tag: ChurnClient"}]}}\n',
      },
      state: ClientOnboardingState.cases.NeedsTerms.make({
        profile,
        generation: Generation.make(1),
        reminders: "active",
      }),
    });
  }).pipe(Effect.scoped),
);

const longestName = Function.pipe("a", String.repeat(64));

const tooLongNameRequest = `{"_tag":"Request","id":"1","tag":"SaveProfile","payload":{"input":{"userId":"u-sam","profile":{"displayName":"${longestName}a","countryCode":"MT"}}},"headers":[]}\n`;

it.live("saves a 64-character display name and refuses a 65-character one before any handler runs", () =>
  Effect.gen(function* () {
    const { servedLayer } = served();
    const server = yield* Layer.build(servedLayer);
    const http = Context.get(server, HttpClient.HttpClient);
    const onboardings = Context.get(server, ClientOnboarding);

    const owner = yield* clientWithCookie({ http, cookie: "session=sam" });

    const saved = yield* owner.SaveProfile({ userId: sam, profile: { displayName: longestName, countryCode: "MT" } });

    const refused = yield* postNdjson({
      http,
      body: tooLongNameRequest,
      contentType: "application/x-ndjson",
    });

    const state = yield* onboardings.get(sam);

    expect({ saved: saved.reply.profile, refused, state }).toStrictEqual({
      saved: { displayName: longestName, countryCode: "MT" },
      refused: {
        status: 200,
        text: '{"_tag":"Exit","requestId":"1","exit":{"_tag":"Failure","cause":[{"_tag":"Die","defect":"Expected a string with at most 64 code points\\n  at [\\"input\\"][\\"profile\\"][\\"displayName\\"]"}]}}\n',
      },
      state: ClientOnboardingState.cases.NeedsTerms.make({
        profile: { displayName: longestName, countryCode: "MT" },
        generation: Generation.make(1),
        reminders: "active",
      }),
    });
  }).pipe(Effect.scoped),
);
