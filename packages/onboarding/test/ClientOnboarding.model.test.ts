import * as Arbitrary from "effect/Arbitrary";
import * as Array from "effect/Array";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Formatter from "effect/Formatter";
import * as Layer from "effect/Layer";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";

import * as Domain from "@alchemy.run/domain";
import * as InMemory from "@alchemy.run/domain/InMemory";
import { assert, describe, expect, it } from "@effect/vitest";

import type { Actor } from "@pourover/auth/Identity";

import { AccountUnwritableReason } from "../src/AccountStatus.external.ts";
import { AcceptTerms } from "../src/Client/AcceptTerms.command.ts";
import { AccountCaseSeq, ErasedThrough } from "../src/Client/AccountCase.ts";
import { AccountResolutionAuthority } from "../src/Client/AccountResolutionAuthority.context.ts";
import type { AccountResolutionDisabled } from "../src/Client/AccountResolutionDisabled.rejection.ts";
import { AccountWriteAttempt } from "../src/Client/AccountWriteOutcome.ts";
import { ChurnClient } from "../src/Client/ChurnClient.command.ts";
import { ClientOnboarding } from "../src/Client/ClientOnboarding.aggregate.ts";
import { ClientOnboardingState } from "../src/Client/ClientOnboardingState.ts";
import { ClientProgress, ClientProgressLive } from "../src/Client/ClientProgress.view.ts";
import { CompleteOnboarding } from "../src/Client/CompleteOnboarding.command.ts";
import { ConfirmCaseErased } from "../src/Client/ConfirmCaseErased.command.ts";
import { DeleteAccount } from "../src/Client/DeleteAccount.command.ts";
import { ExpireAccountCase } from "../src/Client/ExpireAccountCase.command.ts";
import { ExpireWorkflow } from "../src/Client/ExpireWorkflow.command.ts";
import { Generation } from "../src/Client/Generation.ts";
import type { ReauthenticationRequired } from "../src/Client/ReauthenticationRequired.rejection.ts";
import { RecheckAccountWrite } from "../src/Client/RecheckAccountWrite.command.ts";
import { RemindClient, ReminderStage } from "../src/Client/RemindClient.command.ts";
import { RequireAccountResolution } from "../src/Client/RequireAccountResolution.command.ts";
import { AccountCaseReviewStage, ReviewAccountCase } from "../src/Client/ReviewAccountCase.command.ts";
import { SaveProfile } from "../src/Client/SaveProfile.command.ts";
import { StartOnboarding } from "../src/Client/StartOnboarding.command.ts";
import { StopReminders } from "../src/Client/StopReminders.command.ts";
import { Submit } from "../src/Client/Submit.command.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import type { OnboardingForbidden } from "../src/OnboardingForbidden.rejection.ts";
import type { Profile } from "../src/Profile.ts";
import type { StepNotAllowed } from "../src/StepNotAllowed.rejection.ts";
import { UserId } from "../src/UserId.ts";
import { settle } from "./settle.ts";

// A model test: generated command sequences run against the real ClientOnboarding aggregate and the real
// ClientProgress View on Domain.InMemory, and seven laws are checked after every step. The model hosts no policies, so
// the test sends every timer itself, stale ones included, and every recorded event comes from one generated step.
//
// A failure, a defect outside a step included, prints its seed, the shrunk sequence, the law it broke and a replay
// command. Overrides, read through Config: ONBOARDING_MODEL_SEED and ONBOARDING_MODEL_RUNS search elsewhere,
// ONBOARDING_MODEL_REPLAY replays a failure.
//
// What a green run does not show. Each of the first four was planted in the aggregate and passed every run; the rest
// follow from how the test is built.
// - Step order. A step taken from the wrong state passes when decide and evolve agree on it, such as Submit from
//   NeedsTerms into Finishing. Law 0 catches it only when evolve has no branch for it.
// - RecheckAccountWrite recording after the account write's outcome is final.
// - A client step that records nothing where it should record, or that accepts with nothing where it should refuse:
//   StopReminders in NeedsProfile, SaveProfile with a new profile in ReadyToSubmit or a fresh DeleteAccount in
//   Completed recording nothing, or AcceptTerms in NotStarted accepted instead of refused with StepNotAllowed. Law 1
//   judges only a repeat, law 3 starts at a recorded stop and law 4 at a recorded deletion. Only laws 5 and 7 check
//   which refusal a step gets. The coverage guard notices a lost step only when it is the one way into a state.
// - Resolved cases. No RetryAccountResolution or AbandonAccountResolution is sent, so no Completed holds a case, no
//   Finishing holds an Abandoned write and no resolved case expires, and the rules for them are never reached.
// - The aggregate's rules through law 6. The View folds with the aggregate's own evolve, so law 6 checks the View's
//   hosting and subscription only.
// - The policies. Whether they arm the right command, number, time and name, and how real timers race client steps,
//   is left to their own tests.
// - Sub-states. The search must reach every state tag, not every shape of one.
// - The edges of law 7. Sessions are 1 or 11 minutes old, so neither the 10-minute boundary nor a session without a
//   recorded start is sent.

const defaultSeed = 20261117;

const defaultRuns = 300;

const laws = {
  died: "0. nothing in a run dies",
  repeat: "1. repeating a client step records nothing, but Submit while the account write is pending",
  stale: "2. a timer or write outcome that names a stale generation, attempt, case or erase records nothing",
  stopped: "3. once RemindersStopped is recorded, no later ReminderDue is recorded",
  deleted: "4. once the state is Deleted, every step records nothing or is refused",
  foreign: "5. a step by another client is refused and records nothing",
  view: "6. the progress View equals the aggregate after every step",
  fresh:
    "7. a DeleteAccount on a stale session records nothing, and outside Deleted is refused with ReauthenticationRequired",
} as const;

// `step` is 0 for a defect before the first step. `trace` describes each step that ran, with the numbers it named.
class LawBroken extends Schema.TaggedError<LawBroken, { readonly brand: unique symbol }>()("LawBroken", {
  law: Schema.String,
  step: Schema.Int,
  detail: Schema.String,
  trace: Schema.Array(Schema.String),
}) {}

class OnboardingUnderTest extends Domain.Model("OnboardingUnderTest", {
  aggregates: [ClientOnboarding],
  views: [ClientProgress],
}) {}

type ClientOnboardingEvent = Domain.Aggregate.EventOf<typeof ClientOnboarding>;

const sam = UserId.make("u-sam");

const t0 = Date.parse("2026-11-17T09:00:00Z");

const profiles = {
  Sam: { displayName: "Sam", countryCode: "MT" },
  Samantha: { displayName: "Samantha", countryCode: "MT" },
} satisfies Record.ReadonlyRecord<string, Profile>;

// The number a timer names: the latest the run has seen, an earlier one counted back from it, or one never seen. The
// latest is not stale; every other one is.
const LatestPick = Schema.TaggedStruct("Latest", {});

const EarlierPick = Schema.TaggedStruct("Earlier", {
  back: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 3 })),
});

const UnseenPick = Schema.TaggedStruct("Unseen", {});

const Pick = Schema.Union([LatestPick, EarlierPick, UnseenPick]);

type Pick = typeof Pick.Type;

const StartStep = Schema.TaggedStruct("StartOnboarding", {});

const SaveStep = Schema.TaggedStruct("SaveProfile", { profile: Schema.Literals(["Sam", "Samantha"]) });

const AcceptStep = Schema.TaggedStruct("AcceptTerms", {});

const SubmitStep = Schema.TaggedStruct("Submit", {});

const StopStep = Schema.TaggedStruct("StopReminders", {});

const DeleteStep = Schema.TaggedStruct("DeleteAccount", { session: Schema.Literals(["fresh", "stale"]) });

const ClientCommand = Schema.Union([StartStep, SaveStep, AcceptStep, SubmitStep, StopStep, DeleteStep]);

type ClientCommand = typeof ClientCommand.Type;

const RemindStep = Schema.TaggedStruct("RemindClient", { stage: ReminderStage });

const ChurnStep = Schema.TaggedStruct("ChurnClient", {});

const ExpireWorkflowStep = Schema.TaggedStruct("ExpireWorkflow", {});

const CompleteStep = Schema.TaggedStruct("CompleteOnboarding", {});

const RecheckStep = Schema.TaggedStruct("RecheckAccountWrite", {});

const RequireStep = Schema.TaggedStruct("RequireAccountResolution", { reason: AccountUnwritableReason });

const ReviewStep = Schema.TaggedStruct("ReviewAccountCase", { stage: AccountCaseReviewStage });

const ExpireCaseStep = Schema.TaggedStruct("ExpireAccountCase", {});

const ConfirmStep = Schema.TaggedStruct("ConfirmCaseErased", {});

const TimerCommand = Schema.Union([
  RemindStep,
  ChurnStep,
  ExpireWorkflowStep,
  CompleteStep,
  RecheckStep,
  RequireStep,
  ReviewStep,
  ExpireCaseStep,
  ConfirmStep,
]);

type TimerCommand = typeof TimerCommand.Type;

const Advance = Schema.Literals([
  "1 minute",
  "9 minutes",
  "11 minutes",
  "1 hour",
  "12 hours",
  "7 days",
  "31 days",
  "40 days",
]);

const SamStep = Schema.TaggedStruct("Sam", { command: ClientCommand });

const AnnStep = Schema.TaggedStruct("Ann", { command: ClientCommand });

// A timer names one generation, attempt, case or erase, by `names`; RecheckAccountWrite names none.
const TimerStep = Schema.TaggedStruct("Timer", { command: TimerCommand, names: Pick });

const AdvanceStep = Schema.TaggedStruct("Advance", { by: Advance });

const Step = Schema.Union([SamStep, AnnStep, TimerStep, AdvanceStep]);

type Step = typeof Step.Type;

// Picks one Arbitrary in proportion to its weight. A roll shrinks toward the first choice.
const weighted = <A>(
  choices: Array.NonEmptyReadonlyArray<readonly [weight: number, choice: Arbitrary.Arbitrary<A>]>,
) => {
  // The running sums, from 0 to the total. A choice is picked by a roll below its own sum and at or above the one
  // before it, so every choice but the last is paired with its sum, and a roll below none of them picks the last.
  const sums = Array.scan(choices, 0, (sum, [weight]) => sum + weight);
  const total = Array.lastNonEmpty(sums);
  const earlier = Array.zip(Array.drop(Array.dropRight(sums, 1), 1), choices);
  const [, last] = Array.lastNonEmpty(choices);

  return Arbitrary.flatMap(
    Arbitrary.schema(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: total - 1 }))),
    (roll) =>
      Option.match(
        Array.findFirst(earlier, ([sum]) => roll < sum),
        { onNone: () => last, onSome: ([, [, choice]]) => choice },
      ),
  );
};

const commands = <A>(
  wrap: (command: ClientCommand) => A,
  choices: Array.NonEmptyReadonlyArray<readonly [weight: number, member: Schema.Codec<ClientCommand>]>,
) =>
  weighted(Array.map(choices, ([weight, member]) => [weight, Arbitrary.map(Arbitrary.schema(member), wrap)] as const));

// A deletion ends the workflow for good, so it is rare enough that most runs reach the later states first.
const samSteps = commands(
  (command): Step => SamStep.make({ command }),
  [
    [3, StartStep],
    [4, SaveStep],
    [4, AcceptStep],
    [4, SubmitStep],
    [2, StopStep],
    [1, DeleteStep],
  ],
);

const annSteps = Arbitrary.map(Arbitrary.schema(ClientCommand), (command): Step => AnnStep.make({ command }));

const timer = (weight: number, member: Schema.Codec<TimerCommand>) => [weight, Arbitrary.schema(member)] as const;

const picks = weighted<Pick>([
  [4, Arbitrary.schema(LatestPick)],
  [1, Arbitrary.schema(EarlierPick)],
  [1, Arbitrary.schema(UnseenPick)],
]);

const timerCommands = weighted([
  timer(2, RemindStep),
  timer(1, ChurnStep),
  timer(1, ExpireWorkflowStep),
  timer(3, CompleteStep),
  timer(1, RecheckStep),
  timer(3, RequireStep),
  timer(1, ReviewStep),
  timer(3, ExpireCaseStep),
  timer(2, ConfirmStep),
]);

const timerSteps = Arbitrary.map(Arbitrary.all({ command: timerCommands, names: picks }), ({ command, names }): Step =>
  TimerStep.make({ command, names: names satisfies Pick }),
);

const advanceSteps = Arbitrary.map(Arbitrary.schema(Advance), (by): Step => AdvanceStep.make({ by }));

// Of every 20 steps, about 9 are Sam's, 2 another client's, 7 timers and 2 clock advances.
const step = weighted([
  [9, samSteps],
  [2, annSteps],
  [7, timerSteps],
  [2, advanceSteps],
]);

const sequences = Arbitrary.array(step, { minLength: 1, maxLength: 40 });

const sameState = Schema.toEquivalence(ClientOnboardingState);

const sameCommand = Schema.toEquivalence(ClientCommand);

const record = Effect.provideService(AccountResolutionAuthority, "record");

const actor = (userId: string, sessionStartedAt: number): Actor => ({
  userId,
  role: "client",
  status: "created",
  sessionStartedAt: DateTime.makeUnsafe(sessionStartedAt),
});

// How long before a step its session started: well inside recentSignIn's 10-minute window, or one minute past it.
const sessionAge = { fresh: Duration.minutes(1), stale: Duration.minutes(11) } as const;

// What one step committed: its events and the stream's version after it.
type Sent = { readonly events: ReadonlyArray<ClientOnboardingEvent>; readonly version: number };

type Refusal = OnboardingForbidden | StepNotAllowed | ReauthenticationRequired | AccountResolutionDisabled;

// A step to send, whether it names a number a later one replaced or the run never recorded, and which number it names.
type Attempt = { readonly stale: boolean; readonly naming: string; readonly send: Effect.Effect<Sent, Refusal> };

const sent = <E, R>(effect: Effect.Effect<Sent, E, R>) =>
  Effect.map(effect, ({ events, version }): Sent => ({ events, version }));

// Every number a timer can name, in the order the run recorded them.
type Pools = {
  generation: globalThis.Array<number>;
  attempt: globalThis.Array<number>;
  case: globalThis.Array<number>;
  through: globalThis.Array<number>;
};

const resolve = (pick: Pick, pool: ReadonlyArray<number>, version: number) =>
  Match.valueTags(pick, {
    Latest: () => Array.last(pool),
    Earlier: ({ back }) => Array.get(pool, Math.max(0, pool.length - 1 - back)),
    Unseen: () => Option.none(),
  }).pipe(Option.getOrElse(() => version + 1));

const isStale = (value: number, pool: ReadonlyArray<number>) =>
  Option.match(Array.last(pool), { onNone: () => true, onSome: (latest) => value !== latest });

// Each OnboardingStarted, ProfileSaved, TermsAccepted and OnboardingResumed starts a generation, its seq. A submit
// starts account write attempt 1. AccountResolutionRequired opens a case at its seq, since this test never retries. An
// expiry or a deletion request names the seq an erase runs through.
const remember = (pools: Pools, { events, version }: Sent) =>
  Array.forEach(events, (event, index) => {
    const seq = version - events.length + 1 + index;

    Match.valueTags(event, {
      OnboardingStarted: () => pools.generation.push(seq),
      ProfileSaved: () => pools.generation.push(seq),
      TermsAccepted: () => pools.generation.push(seq),
      OnboardingResumed: () => pools.generation.push(seq),
      OnboardingSubmitted: () => pools.attempt.push(1),
      AccountWriteRetried: ({ attempt }) => pools.attempt.push(attempt),
      AccountResolutionRequired: () => pools.case.push(seq),
      AccountCaseExpired: () => pools.through.push(seq),
      WorkflowExpired: () => pools.through.push(seq),
      AccountDeletionRequested: () => pools.through.push(seq),
      SubmissionRepeated: () => 0,
      AccountWriteRechecked: () => 0,
      AccountWriteAbandoned: () => 0,
      OnboardingCompleted: () => 0,
      ReminderDue: () => 0,
      Churned: () => 0,
      RemindersStopped: () => 0,
      AccountCaseReviewDue: () => 0,
      CaseErased: () => 0,
    });
  });

const tags = (events: ReadonlyArray<ClientOnboardingEvent>) => Array.map(events, (event) => event._tag);

const showCommand = (command: ClientCommand | TimerCommand) => {
  const { _tag: name, ...rest } = command;
  const fields: Record.ReadonlyRecord<string, string> = rest;

  return Record.isEmptyRecord(fields) ? name : `${name} ${Formatter.format(fields)}`;
};

// A step as generated. A timer's number is known only once the run reaches it, so a run appends it (`naming`).
const showStep = (current: Step) =>
  Match.valueTags(current, {
    Sam: ({ command }) => `Sam: ${showCommand(command)}`,
    Ann: ({ command }) => `Ann, on Sam's workflow: ${showCommand(command)}`,
    Timer: ({ command }) => `timer: ${showCommand(command)}`,
    Advance: ({ by }) => `the clock moves ${by}`,
  });

// Runs one sequence on its own platform. `trace` gets one line per step as it runs, so a defect anywhere in the run,
// the host's build and settle included, still fails as law 0 with the step it reached.
const runSequence = Effect.fnUntraced(
  function* (steps: ReadonlyArray<Step>, reached: Set<string>, trace: globalThis.Array<string>) {
    const clock = { now: t0 };
    const platform = InMemory.make({ manual: true, now: () => clock.now });

    const hosted = yield* Layer.build(
      OnboardingUnderTest.layer(ClientProgressLive).pipe(Layer.provide(platform.layer)),
    );

    const onboardings = Context.get(hosted, ClientOnboarding);
    const progress = Context.get(hosted, ClientProgress);

    const pools: Pools = { generation: [], attempt: [], case: [], through: [] };

    let version = 0;
    let state = yield* onboardings.get(sam);
    let previous: Option.Option<{ readonly command: ClientCommand; readonly accepted: boolean }> = Option.none();
    let stopped = false;
    let deleted = false;

    const asClient = (userId: string, sessionStartedAt: number) =>
      Effect.provideService(CurrentActor, actor(userId, sessionStartedAt));

    const sessionStart = (command: ClientCommand) =>
      clock.now -
      Duration.toMillis(Predicate.isTagged(command, "DeleteAccount") ? sessionAge[command.session] : sessionAge.fresh);

    const sendClient = (command: ClientCommand, userId: string): Attempt => ({
      stale: false,
      naming: "",
      send: Match.valueTags(command, {
        StartOnboarding: () => sent(onboardings.send(StartOnboarding.make({ userId: sam }))),
        SaveProfile: ({ profile }) =>
          sent(onboardings.send(SaveProfile.make({ userId: sam, profile: profiles[profile] }))),
        AcceptTerms: () => sent(onboardings.send(AcceptTerms.make({ userId: sam }))),
        Submit: () => sent(onboardings.send(Submit.make({ userId: sam }))),
        StopReminders: () => sent(onboardings.send(StopReminders.make({ userId: sam }))),
        DeleteAccount: () => sent(onboardings.send(DeleteAccount.make({ userId: sam }))),
      }).pipe(asClient(userId, sessionStart(command))),
    });

    // The number a timer names, whether a later one has replaced it or it was never recorded, and how to print it.
    const named = (kind: string, pick: Pick, pool: ReadonlyArray<number>) => {
      const value = resolve(pick, pool, version);
      const stale = isStale(value, pool);
      const which = Array.contains(pool, value) ? (stale ? "an earlier one" : "the latest") : "never recorded";

      return { value, stale, naming: `, naming ${kind} ${value} (${which})` };
    };

    const sendTimer = (command: TimerCommand, names: Pick): Attempt =>
      Match.valueTags(command, {
        RemindClient: ({ stage }) => {
          const { value, stale, naming } = named("generation", names, pools.generation);

          return {
            stale,
            naming,
            send: sent(onboardings.send(RemindClient.make({ userId: sam, stage, generation: Generation.make(value) }))),
          };
        },
        ChurnClient: () => {
          const { value, stale, naming } = named("generation", names, pools.generation);

          return {
            stale,
            naming,
            send: sent(onboardings.send(ChurnClient.make({ userId: sam, generation: Generation.make(value) }))),
          };
        },
        ExpireWorkflow: () => {
          const { value, stale, naming } = named("generation", names, pools.generation);

          return {
            stale,
            naming,
            send: sent(onboardings.send(ExpireWorkflow.make({ userId: sam, generation: Generation.make(value) }))),
          };
        },
        CompleteOnboarding: () => {
          const { value, stale, naming } = named("attempt", names, pools.attempt);

          return {
            stale,
            naming,
            send: sent(
              onboardings.send(CompleteOnboarding.make({ userId: sam, attempt: AccountWriteAttempt.make(value) })),
            ),
          };
        },
        RecheckAccountWrite: () => ({
          stale: false,
          naming: "",
          send: sent(onboardings.send(RecheckAccountWrite.make({ userId: sam }))),
        }),
        RequireAccountResolution: ({ reason }) => {
          const { value, stale, naming } = named("attempt", names, pools.attempt);

          return {
            stale,
            naming,
            send: sent(
              onboardings.send(
                RequireAccountResolution.make({ userId: sam, attempt: AccountWriteAttempt.make(value), reason }),
              ),
            ).pipe(record),
          };
        },
        ReviewAccountCase: ({ stage }) => {
          const { value, stale, naming } = named("case", names, pools.case);

          return {
            stale,
            naming,
            send: sent(
              onboardings.send(ReviewAccountCase.make({ userId: sam, stage, openedSeq: AccountCaseSeq.make(value) })),
            ),
          };
        },
        ExpireAccountCase: () => {
          const { value, stale, naming } = named("case", names, pools.case);

          return {
            stale,
            naming,
            send: sent(
              onboardings.send(ExpireAccountCase.make({ userId: sam, openedSeq: AccountCaseSeq.make(value) })),
            ),
          };
        },
        ConfirmCaseErased: () => {
          const { value, stale, naming } = named("erase", names, pools.through);

          return {
            stale,
            naming,
            send: sent(onboardings.send(ConfirmCaseErased.make({ userId: sam, through: ErasedThrough.make(value) }))),
          };
        },
      });

    for (const [index, current] of steps.entries()) {
      const at = index + 1;

      const broken = (law: string, detail: string) => LawBroken.make({ law, step: at, detail, trace });

      if (Predicate.isTagged(current, "Advance")) {
        trace.push(showStep(current));
        clock.now += Duration.toMillis(current.by);
        continue;
      }

      const stateBefore = state;

      const { stale, naming, send } = Match.valueTags(current, {
        Sam: ({ command }) => sendClient(command, "u-sam"),
        Ann: ({ command }) => sendClient(command, "u-ann"),
        Timer: ({ command, names }) => sendTimer(command, names),
      });

      trace.push(`${showStep(current)}${naming}`);

      const exit = yield* Effect.exit(send);
      const outcome = Exit.getSuccess(exit);
      const refusal = Exit.findErrorOption(exit);

      if (Exit.isFailure(exit) && Option.isNone(refusal)) {
        return yield* broken(laws.died, Cause.pretty(exit.cause));
      }

      const recorded = Option.match(outcome, { onNone: () => [], onSome: ({ events }) => events });

      const refusedWith = (tag: string) => Option.exists(refusal, (error) => Predicate.isTagged(error, tag));

      const what = `recorded [${Array.join(tags(recorded), ", ")}] from ${stateBefore._tag}`;

      const answer = Option.match(refusal, {
        onNone: () => `accepted: ${what}`,
        onSome: (error) => `refused with ${error._tag} in ${stateBefore._tag}`,
      });

      if (Predicate.isTagged(current, "Ann") && !refusedWith("OnboardingForbidden")) {
        return yield* broken(laws.foreign, answer);
      }

      const staleDeletion =
        Predicate.isTagged(current, "Sam") &&
        Predicate.isTagged(current.command, "DeleteAccount") &&
        current.command.session === "stale";

      const reauthenticates = Predicate.isTagged(stateBefore, "Deleted") || refusedWith("ReauthenticationRequired");

      if (staleDeletion && (recorded.length > 0 || !reauthenticates)) {
        return yield* broken(laws.fresh, answer);
      }

      if (deleted && recorded.length > 0) {
        return yield* broken(laws.deleted, what);
      }

      if (stopped && Array.some(recorded, (event) => Predicate.isTagged(event, "ReminderDue"))) {
        return yield* broken(laws.stopped, what);
      }

      if (stale && recorded.length > 0) {
        return yield* broken(laws.stale, what);
      }

      if (Predicate.isTagged(current, "Sam")) {
        const pendingSubmit =
          Predicate.isTagged(current.command, "Submit") &&
          Predicate.isTagged(stateBefore, "Finishing") &&
          Predicate.isTagged(stateBefore.accountWrite, "Pending");

        const repeats = Option.exists(
          previous,
          ({ command, accepted }) => accepted && sameCommand(command, current.command),
        );

        if (repeats && !pendingSubmit && recorded.length > 0) {
          return yield* broken(laws.repeat, `${current.command._tag} ${what}`);
        }

        previous = Option.some({ command: current.command, accepted: Option.isSome(outcome) });
      } else {
        previous = Option.none();
      }

      Option.match(outcome, {
        onNone: () => undefined,
        onSome: (committed) => {
          version = committed.version;
          remember(pools, committed);
        },
      });

      stopped = stopped || Array.some(recorded, (event) => Predicate.isTagged(event, "RemindersStopped"));
      deleted = deleted || Array.some(recorded, (event) => Predicate.isTagged(event, "AccountDeletionRequested"));

      const failures = yield* settle(platform.control);

      if (failures.length > 0) {
        return yield* broken(laws.view, `the View failed to apply: ${String(failures[0])}`);
      }

      state = yield* onboardings.get(sam);
      reached.add(state._tag);

      const shown = yield* progress
        .get(ClientOnboarding.ref(sam))
        .pipe(Effect.mapError(() => broken(laws.view, "the View read timed out")));

      const agrees = Option.match(shown, {
        onNone: () => version === 0,
        onSome: (viewed) => version > 0 && sameState(viewed, state),
      });

      if (!agrees) {
        return yield* broken(
          laws.view,
          `the View shows ${Option.match(shown, { onNone: () => "nothing", onSome: (viewed) => Formatter.format(viewed) })}, the aggregate ${Formatter.format(state)}`,
        );
      }
    }

    return true;
  },
  Effect.scoped,
  // A defect outside a step's send, such as a settle that never idles or a stored state that no longer decodes, would
  // otherwise skip checkEffect's shrink and report. As a law, it is shrunk and printed like any other.
  (run, _steps, _reached, trace) =>
    Effect.catchDefect(run, (defect) =>
      Effect.fail(
        LawBroken.make({ law: laws.died, step: trace.length, detail: Cause.pretty(Cause.die(defect)), trace }),
      ),
    ),
);

const allStates = Record.keys(ClientOnboardingState.cases);

const replayCommand = (replay: Arbitrary.Replay) =>
  `ONBOARDING_MODEL_REPLAY='${replay}' pnpm --filter @pourover/onboarding exec vitest run test/ClientOnboarding.model.test.ts`;

// How a check went: a search over `runs` runs from `seed`, or the replay of one failure.
type Search = { readonly seed: number; readonly runs: number; readonly replaying: boolean };

// The shrunk sequence, one line per step: as it ran, with the numbers it named, or as generated when it never ran.
const showSequence = (shrunk: ReadonlyArray<Step>, trace: ReadonlyArray<string>) =>
  Array.map(
    shrunk,
    (current, index) =>
      `  ${index + 1}. ${Option.getOrElse(Array.get(trace, index), () => `${showStep(current)}, not run`)}`,
  );

const showFailure = (failure: Arbitrary.PropertyFailure<LawBroken>, shrunk: ReadonlyArray<Step>) =>
  Match.valueTags(failure, {
    ReturnedFalse: () => ["The property returned false", "Shrunk sequence:", ...showSequence(shrunk, [])],
    PropertyError: ({ error: { law, step: at, detail, trace } }) => [
      `Law broken: ${law}`,
      at === 0 ? `Before the first step: ${detail}` : `At step ${at}: ${detail}`,
      "Shrunk sequence:",
      ...showSequence(shrunk, trace),
    ],
  });

const report = (result: Arbitrary.CheckResult<ReadonlyArray<Step>, LawBroken>, { seed, runs, replaying }: Search) =>
  Match.valueTags(result, {
    Passed: () => undefined,
    Exhausted: (exhausted) => Arbitrary.formatCheckFailure(exhausted),
    // A replayed failure that now keeps every law has been fixed.
    ReplayMismatch: (mismatch) =>
      mismatch.reason === "PropertyPassed" ? undefined : Arbitrary.formatCheckFailure(mismatch),
    Falsified: ({ failure, runs: run, shrinks, shrunkInput, replay }) =>
      Array.join(
        [
          replaying
            ? "The replayed onboarding model run failed again."
            : `The onboarding model failed on run ${run} of ${runs}, seed ${seed}, shrunk ${shrinks} times.`,
          ...showFailure(failure, shrunkInput),
          `Replay: ${replayCommand(replay)}`,
        ],
        "\n",
      ),
  });

describe("ClientOnboarding as a model", () => {
  it.effect(
    "keeps seven laws over generated command sequences",
    () =>
      Effect.gen(function* () {
        const seed = yield* Config.Int("ONBOARDING_MODEL_SEED").pipe(Config.withDefault(defaultSeed));
        const runs = yield* Config.Int("ONBOARDING_MODEL_RUNS").pipe(Config.withDefault(defaultRuns));
        const replay = yield* Config.option(Config.String("ONBOARDING_MODEL_REPLAY"));
        const reached = new Set<string>();

        const result = yield* Arbitrary.checkEffect(sequences, (steps) => runSequence(steps, reached, []), {
          seed,
          runs,
          size: 80,
          maxShrinks: 500,
          replay: Option.getOrUndefined(replay),
        });

        const failure = report(result, { seed, runs, replaying: Option.isSome(replay) });

        if (failure !== undefined) {
          assert.fail(failure);
        }

        // A run that never reaches a state checks no law in it, so a search must reach every one.
        if (Option.isSome(replay)) {
          return;
        }

        expect(
          Array.filter(allStates, (tag) => !reached.has(tag)),
          `no law broke, but the runs of seed ${seed} never reached these states; raise ONBOARDING_MODEL_RUNS to search further`,
        ).toStrictEqual([]);
      }),
    60_000,
  );
});
