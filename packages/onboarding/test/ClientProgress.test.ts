import * as Array from "effect/Array";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Order from "effect/Order";
import * as Record from "effect/Record";
import * as Stream from "effect/Stream";

import type * as Domain from "@alchemy.run/domain";
import * as InMemory from "@alchemy.run/domain/InMemory";
import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";

import type { Actor } from "@pourover/auth/Identity";

import { AccountStatus } from "../src/AccountStatus.external.ts";
import { AccountWriteAbandoned } from "../src/Client/AbandonAccountResolution.command.ts";
import { TermsAccepted } from "../src/Client/AcceptTerms.command.ts";
import * as AccountCase from "../src/Client/AccountCase.ts";
import { AccountCaseAlert } from "../src/Client/AccountCaseAlert.external.ts";
import * as AccountWriteOutcome from "../src/Client/AccountWriteOutcome.ts";
import { CaseStore } from "../src/Client/CaseStore.external.ts";
import { Churned } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import type { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { ClientProgress } from "../src/Client/ClientProgress.view.ts";
import { OnboardingCompleted } from "../src/Client/CompleteOnboarding.command.ts";
import { CaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { AccountDeletionRequested } from "../src/Client/DeleteAccount.command.ts";
import { AccountCaseExpired } from "../src/Client/ExpireAccountCase.command.ts";
import { WorkflowExpired } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import { OnboardingResumed } from "../src/Client/OnboardingResumed.event.ts";
import { AccountWriteRechecked } from "../src/Client/RecheckAccountWrite.command.ts";
import { ReminderDue } from "../src/Client/RemindClient.command.ts";
import { ReminderMail } from "../src/Client/ReminderMail.external.ts";
import { ReminderOffsets } from "../src/Client/ReminderOffsets.ts";
import { AccountResolutionRequired } from "../src/Client/RequireAccountResolution.command.ts";
import { AccountWriteRetried } from "../src/Client/RetryAccountResolution.command.ts";
import { AccountCaseReviewDue } from "../src/Client/ReviewAccountCase.command.ts";
import { ProfileSaved } from "../src/Client/SaveProfile.command.ts";
import { OnboardingStarted } from "../src/Client/StartOnboarding.command.ts";
import { RemindersStopped } from "../src/Client/StopReminders.command.ts";
import { OnboardingSubmitted, SubmissionRepeated } from "../src/Client/Submit.command.ts";
import { ClientOnboardingApi } from "../src/ClientOnboardingApi.api.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { Onboarding, onboardingHandlers } from "../src/Onboarding.model.ts";
import type { Profile } from "../src/Profile.ts";
import { Session, Unauthorized } from "../src/Session.middleware.ts";
import { UserId } from "../src/UserId.ts";
import { erasesEveryCase } from "./erasesEveryCase.ts";
import { settle } from "./settle.ts";

type ClientOnboardingEvent = Domain.Aggregate.EventOf<typeof ClientOnboarding>;

const profile: Profile = { displayName: "Sam", countryCode: "MT" };

const signedInAt = Date.parse("2026-11-12T09:00:00Z");

const actors = {
  "session=sam": {
    userId: "u-sam",
    role: "client",
    status: "created",
    sessionStartedAt: DateTime.makeUnsafe(signedInAt),
  },
  "session=alex": { userId: "u-alex", role: "client", status: "created" },
} satisfies Record.ReadonlyRecord<string, Actor>;

const SessionStub = Layer.succeed(
  Session,
  Session.of((effect, request) =>
    Option.match(Record.get<string, Actor>(actors, request.headers["cookie"] ?? ""), {
      onNone: () => Unauthorized.make({}),
      onSome: (actor) => Effect.provideService(effect, CurrentActor, actor),
    }),
  ),
);

const as = (cookie: string) => ({ headers: { cookie } });

const sam = UserId.make("u-sam");

const hostOnInMemory = Effect.fnUntraced(function* (platform: ReturnType<typeof InMemory.make>) {
  const hosted = yield* Onboarding.layer(
    onboardingHandlers("retry", AccountCase.accountCaseTimings).pipe(
      Layer.provide([
        ReminderOffsets.layer,
        ReminderMail.toLayer(Effect.succeed({ send: () => Effect.void })),
        AccountStatus.toLayer(Effect.succeed({ markOnboarded: () => Effect.void, deleteAuthUser: () => Effect.void })),
        erasesEveryCase,
        AccountCaseAlert.toLayer(Effect.succeed({ raise: () => Effect.void })),
      ]),
    ),
  ).pipe(Layer.provideMerge(SessionStub), Layer.provide(platform.layer), Layer.build);

  yield* settle(platform.control);

  const api = yield* Effect.provideContext(ClientOnboardingApi.clientInProcess, hosted);

  return { api, onboardings: Context.get(hosted, ClientOnboarding) };
});

describe("ClientProgress over the Onboarding model", () => {
  it.effect("follows the aggregate's state through a client's whole workflow, frame by frame", () =>
    Effect.gen(function* () {
      const platform = InMemory.make({ manual: true, now: () => signedInAt + 60_000 });
      const { api, onboardings } = yield* hostOnInMemory(platform);
      const untouched = yield* api.ClientProgress.get(sam, as("session=sam"));

      const frames: globalThis.Array<string | null> = [];

      const watching = yield* api.ClientProgress.watch(sam, as("session=sam")).pipe(
        Stream.runForEach((frame) => Effect.sync(() => void frames.push(frame.state?._tag ?? null))),
        Effect.forkChild,
      );

      yield* settle(platform.control);

      const pairs: globalThis.Array<{
        readonly view: ClientOnboardingState | null;
        readonly aggregate: ClientOnboardingState;
      }> = [];

      const agreesAfter = Effect.fnUntraced(function* (receipt: { readonly stream: string; readonly version: number }) {
        yield* settle(platform.control);

        const snapshot = yield* api.ClientProgress.snapshot(sam, { ...as("session=sam"), atLeast: receipt });
        const aggregate = yield* onboardings.get(sam);

        pairs.push({ view: snapshot.state, aggregate });
      });

      const saved = yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));

      yield* agreesAfter(saved);

      const accepted = yield* api.AcceptTerms({ userId: sam }, as("session=sam"));

      yield* agreesAfter(accepted);

      const submitted = yield* api.Submit({ userId: sam }, as("session=sam"));

      yield* agreesAfter(submitted);

      const completed = yield* api.ClientProgress.get(sam, as("session=sam"));
      const deleted = yield* api.DeleteAccount({ userId: sam }, as("session=sam"));

      yield* agreesAfter(deleted);

      const afterDeletion = yield* api.ClientProgress.get(sam, as("session=sam"));

      yield* Fiber.interrupt(watching);

      Array.forEach(pairs, (pair) => expect(pair.view).toStrictEqual(pair.aggregate));

      expect({
        untouched,
        frames,
        snapshots: pairs.length,
        completed: completed?._tag,
        afterDeletion: afterDeletion?._tag,
      }).toStrictEqual({
        untouched: null,
        frames: [null, "NeedsTerms", "ReadyToSubmit", "Finishing", "Completed", "Deleted"],
        snapshots: 4,
        completed: "Completed",
        afterDeletion: "Deleted",
      });
    }),
  );

  it.effect("lets only the client the key names read it, and no one without a session", () =>
    Effect.gen(function* () {
      const platform = InMemory.make({ manual: true, now: () => signedInAt + 60_000 });
      const { api } = yield* hostOnInMemory(platform);

      yield* api.SaveProfile({ userId: sam, profile }, as("session=sam"));
      yield* settle(platform.control);

      type CookieHeaders = { readonly headers: { readonly cookie?: string | undefined } };

      const firstFrame = (cookie: CookieHeaders) =>
        api.ClientProgress.watch(sam, cookie).pipe(Stream.take(1), Stream.runCollect, Effect.flip);

      const firstEvent = (cookie: CookieHeaders) =>
        api.ClientProgress.events(sam, cookie).pipe(Stream.take(1), Stream.runCollect, Effect.flip);

      const foreignGet = yield* api.ClientProgress.get(sam, as("session=alex")).pipe(Effect.flip);
      const foreignSnapshot = yield* api.ClientProgress.snapshot(sam, as("session=alex")).pipe(Effect.flip);
      const foreignWatch = yield* firstFrame(as("session=alex"));
      const foreignEvents = yield* firstEvent(as("session=alex"));
      const foreignList = yield* api.ClientProgress.list(sam, as("session=alex")).pipe(Effect.flip);
      const anonymousGet = yield* api.ClientProgress.get(sam, { headers: {} }).pipe(Effect.flip);
      const anonymousWatch = yield* firstFrame({ headers: {} });
      const anonymousEvents = yield* firstEvent({ headers: {} });

      expect(
        Array.map(
          [
            foreignGet,
            foreignSnapshot,
            foreignWatch,
            foreignEvents,
            foreignList,
            anonymousGet,
            anonymousWatch,
            anonymousEvents,
          ],
          (error) => error._tag,
        ),
      ).toStrictEqual([
        "OnboardingForbidden",
        "OnboardingForbidden",
        "OnboardingForbidden",
        "OnboardingForbidden",
        "OnboardingForbidden",
        "Unauthorized",
        "Unauthorized",
        "Unauthorized",
      ]);
    }),
  );
});

const story = Story.make(Onboarding, {
  layer: onboardingHandlers("record", AccountCase.accountCaseTimings).pipe(Layer.provide(ReminderOffsets.layer)),
  stub: [AccountStatus, ReminderMail, AccountCaseAlert, CaseStore],
});

const ref = ClientOnboarding.ref("u-sam");

const at = (iso: string) => DateTime.makeUnsafe(iso);

const secondAttempt = AccountWriteOutcome.AccountWriteAttempt.make(2);

const retry = AccountWriteOutcome.AccountResolutionRequestId.make("retry-1");

const openedAt = at("2026-10-27T10:00:05Z");

const opened = AccountCase.AccountCaseSeq.make(4);

const submitted: ReadonlyArray<ClientOnboardingEvent> = [
  ProfileSaved.make({ profile }),
  TermsAccepted.make({ at: at("2026-10-27T09:00:00Z") }),
  OnboardingSubmitted.make({ at: at("2026-10-27T10:00:00Z") }),
];

const histories = {
  started: [OnboardingStarted.make({ at: at("2026-10-27T08:30:00Z") })],
  completed: [
    ...submitted,
    SubmissionRepeated.make({ at: at("2026-10-27T10:00:10Z"), attempt: AccountWriteOutcome.firstAttempt }),
    AccountWriteRechecked.make({ at: at("2026-10-27T10:02:00Z"), attempt: AccountWriteOutcome.firstAttempt }),
    OnboardingCompleted.make({ at: at("2026-10-27T10:02:30Z") }),
  ],
  abandoned: [
    ...submitted,
    AccountResolutionRequired.make({
      at: openedAt,
      attempt: AccountWriteOutcome.firstAttempt,
      reason: "missing-user",
    }),
    AccountWriteRetried.make({ at: at("2026-10-28T09:00:00Z"), attempt: secondAttempt, requestId: retry }),
    AccountResolutionRequired.make({ at: at("2026-10-28T09:00:05Z"), attempt: secondAttempt, reason: "missing-user" }),
    AccountWriteAbandoned.make({ at: at("2026-10-29T09:00:00Z"), attempt: secondAttempt, requestId: retry }),
  ],
  caseErased: [
    ...submitted,
    AccountResolutionRequired.make({
      at: openedAt,
      attempt: AccountWriteOutcome.firstAttempt,
      reason: "missing-user",
    }),
    AccountCaseReviewDue.make({ stage: "review", openedSeq: opened, openedAt }),
    AccountCaseExpired.make({ at: at("2026-11-26T10:00:05Z"), openedSeq: opened, openedAt, outcome: "unresolved" }),
    CaseErased.make({ at: at("2026-11-26T10:00:06Z"), through: AccountCase.ErasedThrough.make(6) }),
  ],
  churnedAndExpired: [
    OnboardingStarted.make({ at: at("2026-10-27T08:30:00Z") }),
    ReminderDue.make({ stage: "12h", generation: Generation.make(1) }),
    RemindersStopped.make({ at: at("2026-10-27T21:00:00Z") }),
    Churned.make({ at: at("2026-11-27T09:00:00Z") }),
    OnboardingResumed.make({ at: at("2026-12-01T10:00:00Z") }),
    Churned.make({ at: at("2027-01-01T10:00:00Z") }),
    WorkflowExpired.make({ generation: Generation.make(5), at: at("2027-03-01T10:00:00Z") }),
  ],
  deleted: [ProfileSaved.make({ profile }), AccountDeletionRequested.make({ at: at("2026-10-27T09:30:00Z") })],
} satisfies Record.ReadonlyRecord<string, ReadonlyArray<ClientOnboardingEvent>>;

const namedHistories: ReadonlyArray<readonly [string, ReadonlyArray<ClientOnboardingEvent>]> =
  Record.toEntries(histories);

const prefixes = Array.flatMap(namedHistories, (entry) =>
  Array.map(Array.range(1, entry[1].length), (length) => ({
    name: `${entry[0]} through event ${length}`,
    events: Array.take(entry[1], length),
  })),
);

describe("ClientProgress folds what the aggregate folds", () => {
  it("covers every event the aggregate records", () => {
    const recorded = new Set(Array.flatMap(namedHistories, (entry) => Array.map(entry[1], (event) => event._tag)));

    expect(Array.sort(recorded, Order.String)).toStrictEqual(
      Array.sort(Record.keys(ClientOnboarding.definition.evolve), Order.String),
    );
  });

  it.effect.each(prefixes)("holds the aggregate's state after $name", (prefix) => {
    const seen: globalThis.Array<ClientOnboardingState> = [];

    return story(
      Story.given(ref, ...prefix.events),
      Story.state(ref, (state) => void seen.push(state)),
      Story.view(ClientProgress, ref, (state) => expect(state).toStrictEqual(seen[0])),
    );
  });
});

const consumers = [
  ...Onboarding.definitions.views,
  ...Onboarding.definitions.policies,
  ...Onboarding.definitions.projections,
];

describe("ClientProgress stays a mirror that is never refolded", () => {
  it("declares no version, so no deploy recomputes a key from a history an erase has shortened", () => {
    expect(ClientProgress.definition.version).toBeUndefined();
  });

  it("emits no events, so it stores no entry that copies the profile", () => {
    expect(ClientProgress.definition.events).toStrictEqual([]);
  });

  it("has no consumer, which would copy its state into another log", () => {
    expect(
      Array.filter(consumers, (consumer) =>
        Array.some(Array.ensure(consumer.definition.from), (source) => source === ClientProgress),
      ),
    ).toStrictEqual([]);
  });
});
