import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as String from "effect/String";
import { describe, expect } from "vitest";

import * as HtmlCommand from "@effect/ui/html/HtmlCommand";
import * as Story from "@effect/ui/testing/Story";
import * as UiStruct from "@effect/ui/UiStruct";
import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import { Invalid, NotValidated, Valid } from "@pourover/ui-www/Field";

import { LoggedInRoute, stopRemindersSearch } from "../../routes.ts";
import { ScreenHeading, SendStep, StartOnboarding, StopReminders, startOnboarding } from "./command.ts";
import { OnboardingPageMessage as Message, OnboardingPageEvents } from "./message.ts";
import { Action, Intent, Problem, ReminderStop, Workflow, initModel } from "./model.ts";
import { OnboardingPageNoDeps } from "./OnboardingPage.ts";
import { applyProgress } from "./update.ts";

const userId = UserId.make("u-sam");

const atOnboarding = LoggedInRoute.Onboarding();

const atAccount = LoggedInRoute.Account();

const story = Story.make(OnboardingPageNoDeps, { initialRoute: atOnboarding, userId });

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const samuel = { displayName: "Samuel", countryCode: "MT" } as const;

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-28T10:00:00Z");

const notStarted: Progress = { state: "not-started", next: ["profile"] };

const expired: Progress = { state: "not-started", next: [] };

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const needsTerms: Progress = { state: "in-progress", profile, next: ["profile", "terms"] };

const ready: Progress = { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] };

const completed: Progress = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] };

const churnedAtProfile: Progress = { state: "churned", next: ["profile"] };

const churnedAtTerms: Progress = { state: "churned", profile, next: ["profile", "terms"] };

const initial = initModel(userId, atOnboarding);

const loaded = (progress: Progress) => applyProgress(initial, progress);

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const editedId = ClientCommandId.make("u-sam:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");

const send = (intent: Intent, resend = Option.none<ClientCommandId>()) => SendStep.make({ userId, intent, resend });

const failed = (intent: Intent, problem: Problem) => Message.FailedStep({ intent, problem, commandId: sentId });

const focus = HtmlCommand.Focus.make({ ref: ScreenHeading });

const focused = <S extends Story.Steps.Any>(s: S): S => s.resolve(focus, { found: true });

const started = <S extends Story.Steps.Any>(s: S): S => s.resolve(StartOnboarding, undefined);

const quiet = <S extends Story.Steps.Any>(s: S): S =>
  s.check(({ emitted }) => {
    expect(emitted).toStrictEqual([]);
  });

const routeChanged = (route: LoggedInRoute) => Message.ChangedRoute({ route });

describe("onboarding", () => {
  it.effect("a restarted watch shows loading until its first frame, and a stopped page stays stopped", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(loaded(expired), { route: atAccount }))
        .subscription("@effect/ui/Router", routeChanged(atOnboarding))
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loading()))
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .pipe(focused)
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: needsProfile })));

      const stopped = UiStruct.evolve(initModel(userId, atAccount), {
        workflow: Workflow.Failed({ problem: Problem.Unavailable() }),
      });

      const t = yield* story;

      t.given(stopped)
        .subscription("@effect/ui/Router", routeChanged(atOnboarding))
        .check(({ model }) => expect(model).toStrictEqual(UiStruct.evolve(stopped, { route: atOnboarding })));
    }),
  );

  it.effect("entering the page starts the workflow, and the watch shows its progress", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.expectExact(startOnboarding(userId))
        .pipe(started)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: notStarted })))
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: needsProfile })));
    }),
  );

  it.effect("a valid profile is saved, trimmed, and the watch moves the page to the terms", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const saving = Intent.SaveProfile({ profile });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "  Sam  " }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(saving), focus)
        .pipe(focused)
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Predicting({ intent: saving })))
        .keepPending(SendStep)
        .send(Message.ReceivedProgress({ progress: needsTerms }))
        .resolve(SendStep, Message.SucceededStep())
        .check(({ model }) => {
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms }));
          expect(model.action).toStrictEqual(Action.Idle());
        });
    }),
  );

  it.effect("an incomplete profile sends nothing and marks the missing fields", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsProfile))
        .send(Message.SubmittedProfileForm())
        .expectNone()
        .check(({ model }) => {
          expect([model.displayName._tag, model.countryCode._tag]).toStrictEqual(["Invalid", "Invalid"]);
        });
    }),
  );

  it.effect("a 65-character display name sends nothing and says why", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: String.repeat(65)("a") }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectNone()
        .check(({ model }) => {
          expect(model.displayName).toStrictEqual(
            Invalid({ value: String.repeat(65)("a"), errors: ["Display name must be at most 64 characters"] }),
          );
        });
    }),
  );

  it.effect("a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved", () =>
    Effect.gen(function* () {
      const s = yield* story;

      const longest = {
        displayName: String.repeat(64)(globalThis.String.fromCodePoint(0x1f600)),
        countryCode: "MT",
      } as const;

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: ` ${longest.displayName} ` }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(Intent.SaveProfile({ profile: longest })), focus)
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep());
    }),
  );

  it.effect("a display name of only spaces is required, not too long", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "   " }))
        .check(({ model }) => {
          expect(model.displayName).toStrictEqual(Invalid({ value: "   ", errors: ["Display name is required"] }));
        });
    }),
  );

  it.effect(
    "a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it",
    () =>
      Effect.gen(function* () {
        const s = yield* story;
        const accepting = Intent.AcceptTerms();

        s.given(loaded(needsTerms))
          .send(Message.ClickedAcceptTerms())
          .expectExact(send(accepting), focus)
          .pipe(focused)
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: needsTerms }),
              action: Action.Predicting({ intent: accepting }),
            });
          })
          .keepPending(SendStep)
          .send(Message.ClickedAcceptTerms())
          .resolve(SendStep, Message.SucceededStep())
          .expectNone()
          .check(({ model }) => expect(model.action).toStrictEqual(Action.Confirming({ intent: accepting })))
          .send(Message.ReceivedProgress({ progress: ready }))
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: ready }),
              action: Action.Idle(),
            });
          });
      }),
  );

  it.effect("a frame that differs from the prediction replaces it while the reply is still out", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const submitting = Intent.Submit();

      s.given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Predicting({ intent: submitting })))
        .keepPending(SendStep)
        .send(Message.ReceivedProgress({ progress: completed }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: completed }),
            action: Action.Sending({ intent: submitting, recorded: true }),
          });
        })
        .resolve(SendStep, Message.SucceededStep())
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Idle()));
    }),
  );

  it.effect("a lost reply leaves the step unconfirmed, and taking it again resends it under the same id", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const accepting = Intent.AcceptTerms();

      s.given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .resolve(SendStep, failed(accepting, Problem.Unavailable()))
        .pipe(focused)
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: needsTerms }),
            action: Action.Unconfirmed({ intent: accepting, commandId: sentId }),
          });
        })
        .pipe(quiet)
        .send(Message.ClickedAcceptTerms())
        .expectExact(send(accepting, Option.some(sentId)), focus)
        .pipe(focused)
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Predicting({ intent: accepting })))
        .resolve(SendStep, Message.SucceededStep())
        .send(Message.ReceivedProgress({ progress: ready }))
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: ready }),
            action: Action.Idle(),
          });
        });
    }),
  );

  it.effect("a changed profile after a lost reply is a new intent, so it goes out under a new id", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const first = Intent.SaveProfile({ profile });
      const changed = { displayName: "Samuel", countryCode: "MT" } as const;

      s.given(UiStruct.evolve(loaded(needsProfile), { displayName: Valid({ value: "Sam" }) }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(SendStep, failed(first, Problem.Unavailable()))
        .pipe(focused)
        .send(Message.SubmittedProfileForm())
        .expectExact(send(first, Option.some(sentId)), focus)
        .pipe(focused)
        .resolve(SendStep, failed(first, Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(Intent.SaveProfile({ profile: changed })), focus)
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep());
    }),
  );

  it.effect(
    "a profile reply before its frame opens no other step, and a frame without the profile keeps the prediction",
    () =>
      Effect.gen(function* () {
        const s = yield* story;
        const saving = Intent.SaveProfile({ profile });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Sam" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .resolve(SendStep, Message.SucceededStep())
          .send(Message.ClickedAcceptTerms())
          .expectNone()
          .send(Message.ReceivedProgress({ progress: needsProfile }))
          .send(Message.ClickedAcceptTerms())
          .expectNone()
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: needsProfile }),
              action: Action.Confirming({ intent: saving }),
            });
          })
          .send(Message.ReceivedProgress({ progress: needsTerms }))
          .send(Message.ClickedAcceptTerms())
          .expectExact(send(Intent.AcceptTerms()), focus)
          .pipe(focused)
          .resolve(SendStep, Message.SucceededStep());
      }),
  );

  it.effect("a lost reply keeps its id through frames that do not record the step and a restarted watch", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const saving = Intent.SaveProfile({ profile });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(SendStep, failed(saving, Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .send(Message.ReceivedProgress({ progress: churnedAtProfile }))
        .send(Message.FailedWatchProgress({ problem: Problem.Unavailable() }))
        .pipe(focused)
        .send(Message.ClickedRetry())
        .pipe(started)
        .send(Message.ReceivedProgress({ progress: churnedAtProfile }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: churnedAtProfile }),
            action: Action.Unconfirmed({ intent: saving, commandId: sentId }),
          });
        })
        .send(Message.SubmittedProfileForm())
        .expectExact(send(saving, Option.some(sentId)), focus)
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep());
    }),
  );

  it.effect("an edited profile after a lost reply and a frame that does not record it goes out under a new id", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(SendStep, failed(Intent.SaveProfile({ profile }), Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: churnedAtProfile }))
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } })), focus)
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep());
    }),
  );

  it.effect("a frame that records a step with a lost reply settles it, so the next step goes out under a new id", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .resolve(SendStep, failed(Intent.AcceptTerms(), Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: ready }))
        .pipe(focused)
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Idle()))
        .send(Message.ClickedSubmit())
        .expectExact(send(Intent.Submit()), focus)
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep());
    }),
  );

  it.effect.each([
    {
      name: "terms recorded as ready",
      from: needsTerms,
      click: Message.ClickedAcceptTerms(),
      intent: Intent.AcceptTerms(),
      recorded: ready,
      recordedFocus: false,
    },
    {
      name: "submit recorded as finishing",
      from: ready,
      click: Message.ClickedSubmit(),
      intent: Intent.Submit(),
      recorded: finishing,
      recordedFocus: false,
    },
    {
      name: "submit recorded as completed",
      from: ready,
      click: Message.ClickedSubmit(),
      intent: Intent.Submit(),
      recorded: completed,
      recordedFocus: true,
    },
  ])(
    "a lost reply after the watch recorded its step leaves the step settled ($name)",
    ({ from, click, intent, recorded, recordedFocus }) =>
      Effect.gen(function* () {
        const s = yield* story;

        s.given(loaded(from)).send(click).pipe(focused).keepPending(SendStep);
        s.send(Message.ReceivedProgress({ progress: recorded }));

        if (recordedFocus) {
          s.pipe(focused);
        }

        s.resolve(SendStep, failed(intent, Problem.Unavailable()))
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: recorded }),
              action: Action.Idle(),
            });
          })
          .pipe(quiet);
      }),
  );

  it.effect(
    "a frame with an earlier profile does not record an edited one, so the edit's lost reply keeps its id",
    () =>
      Effect.gen(function* () {
        const s = yield* story;
        const first = Intent.SaveProfile({ profile });
        const editing = Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Sam" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .resolve(SendStep, failed(first, Problem.Unavailable()))
          .pipe(focused)
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.SubmittedProfileForm())
          .expectExact(send(editing), focus)
          .pipe(focused)
          .keepPending(SendStep)
          .send(Message.ReceivedProgress({ progress: needsTerms }))
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: needsTerms }),
              action: Action.Predicting({ intent: editing }),
            });
          })
          .resolve(
            SendStep,
            Message.FailedStep({ intent: editing, problem: Problem.Unavailable(), commandId: editedId }),
          )
          .check(({ model }) =>
            expect(model.action).toStrictEqual(Action.Unconfirmed({ intent: editing, commandId: editedId })),
          )
          .send(
            Message.ReceivedProgress({
              progress: { ...needsTerms, profile: { displayName: "Samuel", countryCode: "MT" } },
            }),
          )
          .check(({ model }) => expect(model.action).toStrictEqual(Action.Idle()));
      }),
  );

  it.effect.each([
    { name: "ready", newer: ready },
    { name: "finishing", newer: finishing },
    { name: "completed", newer: completed },
  ])("a profile reply before a newer frame that skipped the saved profile settles the step ($name)", ({ newer }) =>
    Effect.gen(function* () {
      const s = yield* story;
      const saving = Intent.SaveProfile({ profile: samuel });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep())
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Confirming({ intent: saving })))
        .send(Message.ReceivedProgress({ progress: newer }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: newer }),
            action: Action.Idle(),
          });
        });
    }),
  );

  it.effect.each([
    { name: "ready", newer: ready },
    { name: "finishing", newer: finishing },
    { name: "completed", newer: completed },
  ])(
    "a newer frame that skipped the saved profile ends its prediction but not its send, and the reply settles it ($name)",
    ({ newer }) =>
      Effect.gen(function* () {
        const s = yield* story;
        const saving = Intent.SaveProfile({ profile: samuel });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .keepPending(SendStep)
          .send(Message.ReceivedProgress({ progress: newer }))
          .pipe(focused)
          .check(({ model }) => expect(model.action).toStrictEqual(Action.Sending({ intent: saving, recorded: false })))
          .resolve(SendStep, Message.SucceededStep())
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: newer }),
              action: Action.Idle(),
            });
          });
      }),
  );

  it.effect.each([
    {
      name: "ready keeps it",
      newer: ready,
      settled: Action.Unconfirmed({ intent: Intent.SaveProfile({ profile: samuel }), commandId: sentId }),
    },
    { name: "finishing settles it", newer: finishing, settled: Action.Idle() },
    { name: "completed settles it", newer: completed, settled: Action.Idle() },
  ])(
    "a lost profile reply after a newer frame that skipped the saved profile keeps its id only while the step is open ($name)",
    ({ newer, settled }) =>
      Effect.gen(function* () {
        const s = yield* story;
        const saving = Intent.SaveProfile({ profile: samuel });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .keepPending(SendStep)
          .send(Message.ReceivedProgress({ progress: newer }))
          .pipe(focused)
          .resolve(SendStep, failed(saving, Problem.Unavailable()))
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: newer }),
              action: settled,
            });
          })
          .pipe(quiet);
      }),
  );

  it.effect.each([
    {
      name: "ready keeps it",
      newer: ready,
      settled: Action.Unconfirmed({ intent: Intent.SaveProfile({ profile: samuel }), commandId: sentId }),
    },
    { name: "finishing settles it", newer: finishing, settled: Action.Idle() },
    { name: "completed settles it", newer: completed, settled: Action.Idle() },
  ])(
    "a lost profile reply before a newer frame that skipped the saved profile keeps its id only while the step is open ($name)",
    ({ newer, settled }) =>
      Effect.gen(function* () {
        const s = yield* story;
        const saving = Intent.SaveProfile({ profile: samuel });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .resolve(SendStep, failed(saving, Problem.Unavailable()))
          .pipe(focused)
          .send(Message.ReceivedProgress({ progress: newer }))
          .pipe(focused)
          .check(({ model }) => {
            expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
              workflow: Workflow.Loaded({ progress: newer }),
              action: settled,
            });
          });
      }),
  );

  it.effect("a recorded step stays settled when a later frame from another device changes the profile", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const saving = Intent.SaveProfile({ profile });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .keepPending(SendStep)
        .send(Message.ReceivedProgress({ progress: needsTerms }))
        .send(Message.ReceivedProgress({ progress: { ...needsTerms, profile: samuel } }))
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Sending({ intent: saving, recorded: true })))
        .resolve(SendStep, failed(saving, Problem.Unavailable()))
        .check(({ model }) => expect(model.action).toStrictEqual(Action.Idle()));
    }),
  );

  it.effect("a rejected prediction rolls back to the watched step and shows why, until the watch shows a change", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const problem = Problem.StepNotAllowed({ step: "terms" });

      s.given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .resolve(SendStep, failed(Intent.AcceptTerms(), problem))
        .pipe(focused)
        .expectNone()
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: needsTerms }),
            action: Action.Refused({ problem }),
          });
        })
        .send(Message.ReceivedProgress({ progress: finishing }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: finishing }),
            action: Action.Idle(),
          });
        })
        .pipe(quiet);
    }),
  );

  it.effect(
    "after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step",
    () =>
      Effect.gen(function* () {
        const s = yield* story;

        s.given(loaded(needsTerms))
          .send(Message.ClickedAcceptTerms())
          .pipe(focused)
          .keepPending(SendStep)
          .send(Message.ReceivedProgress({ progress: ready }))
          .resolve(SendStep, Message.SucceededStep())
          .send(Message.ClickedSubmit())
          .expectExact(send(Intent.Submit()), focus)
          .pipe(focused)
          .keepPending(SendStep)
          .send(Message.ReceivedProgress({ progress: finishing }))
          .resolve(SendStep, Message.SucceededStep())
          .expectNone()
          .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: finishing })))
          .send(Message.ReceivedProgress({ progress: completed }))
          .expectExact(focus)
          .pipe(focused)
          .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: completed })));
      }),
  );

  it.effect("a reply that settles after a newer watched state leaves that state in place", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .keepPending(SendStep)
        .send(Message.ReceivedProgress({ progress: ready }))
        .send(Message.ReceivedProgress({ progress: finishing }))
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep())
        .check(({ model }) => {
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: finishing }));
          expect(model.action).toStrictEqual(Action.Idle());
        })
        .send(Message.ClickedSubmit())
        .resolve(SendStep, failed(Intent.Submit(), Problem.StepNotAllowed({ step: "submit" })))
        .send(Message.ReceivedProgress({ progress: completed }))
        .pipe(focused)
        .check(({ model }) => {
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: completed }));
          expect(model.action).toStrictEqual(Action.Idle());
        });
    }),
  );

  it.effect("a churned workflow shows the step it stopped at, and taking that step resumes it", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: churnedAtTerms }))
        .pipe(focused)
        .check(({ model }) => {
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: churnedAtTerms }));
          expect(model.displayName).toStrictEqual(Valid({ value: "Sam" }));
        })
        .send(Message.ClickedAcceptTerms())
        .expectExact(send(Intent.AcceptTerms()), focus)
        .pipe(focused)
        .keepPending(SendStep)
        .send(Message.ReceivedProgress({ progress: ready }))
        .resolve(SendStep, Message.SucceededStep())
        .check(({ model }) => {
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: ready }));
          expect(model.action).toStrictEqual(Action.Idle());
        })
        .pipe(quiet);
    }),
  );

  it.effect("a forbidden step keeps the page and shows why", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .resolve(SendStep, failed(Intent.Submit(), Problem.Forbidden()))
        .pipe(focused)
        .check(({ model }) => {
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: ready }));
          expect(model.action).toStrictEqual(Action.Refused({ problem: Problem.Forbidden() }));
        })
        .pipe(quiet);
    }),
  );

  it.effect("a lost session is reported to the parent", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .resolve(SendStep, failed(Intent.Submit(), Problem.SignedOut()))
        .emitted(OnboardingPageEvents.LostSession());
    }),
  );

  it.effect("a failed start stops the page and offers a retry that starts it again", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(initial)
        .send(Message.FailedStartOnboarding({ problem: Problem.Forbidden() }))
        .pipe(focused)
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Failed({ problem: Problem.Forbidden() })))
        .send(Message.ClickedRetry())
        .expectExact(startOnboarding(userId))
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loading()))
        .keepPending(StartOnboarding)
        .send(Message.ReceivedProgress({ progress: ready }))
        .pipe(focused, started)
        .check(({ model }) => expect(model.displayName).toStrictEqual(Valid({ value: "Sam" })));
    }),
  );

  it.effect("a start that fails after the watch has shown progress leaves the page running", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(initial, { workflow: Workflow.Failed({ problem: Problem.Unavailable() }) }))
        .send(Message.ClickedRetry())
        .keepPending(StartOnboarding)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .fail(StartOnboarding, Problem.Unavailable())
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: notStarted })))
        .pipe(quiet);
    }),
  );

  it.effect("a start refused for a lost session after the watch has shown progress is reported to the parent", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(notStarted))
        .send(Message.FailedStartOnboarding({ problem: Problem.SignedOut() }))
        .emitted(OnboardingPageEvents.LostSession());
    }),
  );

  it.effect.each([
    { name: "refused", problem: Problem.Forbidden() },
    { name: "out of reconnects", problem: Problem.Unavailable() },
  ])("a watch that ends $name stops the page, and a retry starts it again", ({ problem }) =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.FailedWatchProgress({ problem }))
        .pipe(focused)
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Failed({ problem })))
        .pipe(quiet)
        .send(Message.ClickedRetry())
        .expectExact(startOnboarding(userId))
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loading()))
        .pipe(started);
    }),
  );

  it.effect("a watch refused for a lost session is reported to the parent", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.FailedWatchProgress({ problem: Problem.SignedOut() }))
        .emitted(OnboardingPageEvents.LostSession());
    }),
  );

  it.effect(
    "entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second",
    () =>
      Effect.gen(function* () {
        const s = yield* Story.make(OnboardingPageNoDeps, {
          initialRoute: LoggedInRoute.Onboarding({ search: stopRemindersSearch(true) }),
          userId,
        });

        s.expectExact(startOnboarding(userId), StopReminders.make({ userId }))
          .keepPending(StartOnboarding)
          .keepPending(StopReminders)
          .send(Message.ClickedRetryStopReminders())
          .expectExact(startOnboarding(userId), StopReminders.make({ userId }))
          .pipe(started)
          .resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
          .check(({ model }) => expect(model.reminderStop).toStrictEqual(ReminderStop.Stopped()));
      }),
  );

  it.effect("a route change on the page that is not an entry keeps the shown progress", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(needsTerms))
        .subscription("@effect/ui/Router", routeChanged(atOnboarding))
        .expectNone()
        .check(({ model }) => expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms })));
    }),
  );

  it.effect("the stop link reaching a page already open sends one stop, and again while it runs sends no second", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const withStop = LoggedInRoute.Onboarding({ search: stopRemindersSearch(true) });

      s.given(loaded(needsTerms))
        .subscription("@effect/ui/Router", routeChanged(withStop))
        .expectExact(StopReminders.make({ userId }))
        .check(({ model }) => expect(model.reminderStop).toStrictEqual(ReminderStop.Stopping()))
        .keepPending(StopReminders)
        .subscription("@effect/ui/Router", routeChanged(withStop))
        .resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
        .expectNone()
        .check(({ model }) => expect(model.reminderStop).toStrictEqual(ReminderStop.Stopped()));
    }),
  );

  it.effect("a stop's reply changes only the reminder notice, never the watched progress", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(loaded(needsTerms), { reminderStop: ReminderStop.Stopping() }))
        .send(Message.SucceededStopReminders({ progress: ready }))
        .check(({ model }) => {
          expect(model.reminderStop).toStrictEqual(ReminderStop.Stopped());
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms }));
        });
    }),
  );

  it.effect("entering without the stop link sends no StopReminders", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.expectExact(startOnboarding(userId))
        .check(({ model }) => expect(model.reminderStop).toStrictEqual(ReminderStop.NotAsked()))
        .pipe(started);
    }),
  );

  it.effect("a failed stop offers a retry, which sends the stop again and confirms it", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(loaded(needsTerms), { reminderStop: ReminderStop.Stopping() }))
        .send(Message.FailedStopReminders({ problem: Problem.Unavailable() }))
        .check(({ model }) => {
          expect(model.reminderStop).toStrictEqual(ReminderStop.Failed({ problem: Problem.Unavailable() }));
          expect(model.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms }));
        })
        .send(Message.ClickedRetryStopReminders())
        .expectExact(StopReminders.make({ userId }))
        .keepPending(StopReminders)
        .send(Message.ClickedRetryStopReminders())
        .resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
        .expectNone()
        .check(({ model }) => expect(model.reminderStop).toStrictEqual(ReminderStop.Stopped()))
        .pipe(quiet);
    }),
  );

  it.effect.each([
    { name: "finishing, not needed", progress: finishing, expected: ReminderStop.NotNeeded() },
    { name: "completed, not needed", progress: completed, expected: ReminderStop.NotNeeded() },
    { name: "churned, stopped", progress: churnedAtTerms, expected: ReminderStop.Stopped() },
  ])(
    "a stop answered with the workflow's progress says whether reminders were still due ($name)",
    ({ progress, expected }) =>
      Effect.gen(function* () {
        const s = yield* story;

        s.given(UiStruct.evolve(loaded(progress), { reminderStop: ReminderStop.Stopping() }))
          .send(Message.SucceededStopReminders({ progress }))
          .check(({ model }) => expect(model.reminderStop).toStrictEqual(expected));
      }),
  );

  it.effect("a stop refused for a lost session is reported to the parent", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(UiStruct.evolve(loaded(ready), { reminderStop: ReminderStop.Stopping() }))
        .send(Message.FailedStopReminders({ problem: Problem.SignedOut() }))
        .emitted(OnboardingPageEvents.LostSession());
    }),
  );
});

describe("an expired account case", () => {
  const resolutionRequired: Progress = { ...finishing, accountWrite: "resolution-required", next: [] };

  it.effect("drops the erased profile from the form and opens no step until the watch starts over", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: resolutionRequired }))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: expired }))
        .expectExact(focus)
        .pipe(focused)
        .check(({ model }) => {
          expect({ displayName: model.displayName, countryCode: model.countryCode }).toStrictEqual({
            displayName: NotValidated({ value: "" }),
            countryCode: NotValidated({ value: "" }),
          });
        })
        .send(Message.ClickedSubmit())
        .send(Message.ClickedAcceptTerms())
        .send(Message.SubmittedProfileForm())
        .expectNone()
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .expectExact(focus)
        .pipe(focused)
        .check(({ model }) => {
          expect({ workflow: model.workflow, action: model.action, displayName: model.displayName }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: notStarted }),
            action: Action.Idle(),
            displayName: NotValidated({ value: "" }),
          });
        });
    }),
  );

  it.effect("a reconnect that skips the expired frame still drops the erased profile from the form", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: resolutionRequired }))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ displayName: model.displayName, countryCode: model.countryCode }).toStrictEqual({
            displayName: NotValidated({ value: "" }),
            countryCode: NotValidated({ value: "" }),
          });
        });
    }),
  );

  it.effect("a retried watch that resumes after the erase drops the erased profile from the form", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: resolutionRequired }))
        .pipe(focused)
        .send(Message.FailedWatchProgress({ problem: Problem.Unavailable() }))
        .pipe(focused)
        .send(Message.ClickedRetry())
        .pipe(started)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ displayName: model.displayName, countryCode: model.countryCode }).toStrictEqual({
            displayName: NotValidated({ value: "" }),
            countryCode: NotValidated({ value: "" }),
          });
        });
    }),
  );

  it.effect(
    "a retry whose start lands before the watch's first frame still drops the erased profile from the form",
    () =>
      Effect.gen(function* () {
        const s = yield* story;

        s.given(loaded(ready))
          .send(Message.ReceivedProgress({ progress: resolutionRequired }))
          .pipe(focused)
          .send(Message.FailedWatchProgress({ problem: Problem.Unavailable() }))
          .pipe(focused)
          .send(Message.ClickedRetry())
          .pipe(started)
          .send(Message.ReceivedProgress({ progress: needsProfile }))
          .pipe(focused)
          .check(({ model }) => {
            expect({ displayName: model.displayName, countryCode: model.countryCode }).toStrictEqual({
              displayName: NotValidated({ value: "" }),
              countryCode: NotValidated({ value: "" }),
            });
          });
      }),
  );

  it.effect("a reconnect after another device started over drops the erased profile from the form", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: resolutionRequired }))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ displayName: model.displayName, countryCode: model.countryCode }).toStrictEqual({
            displayName: NotValidated({ value: "" }),
            countryCode: NotValidated({ value: "" }),
          });
        });
    }),
  );

  it.effect("a profile step whose reply was lost before the erase goes with the erased form", () =>
    Effect.gen(function* () {
      const s = yield* story;
      const saving = Intent.SaveProfile({ profile: samuel });

      s.given(loaded(ready))
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(SendStep, failed(saving, Problem.Unavailable()))
        .pipe(focused)
        .check(({ model }) =>
          expect(model.action).toStrictEqual(Action.Unconfirmed({ intent: saving, commandId: sentId })),
        )
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .pipe(focused)
        .check(({ model }) => {
          expect({
            action: model.action,
            displayName: model.displayName,
            countryCode: model.countryCode,
          }).toStrictEqual({
            action: Action.Idle(),
            displayName: NotValidated({ value: "" }),
            countryCode: NotValidated({ value: "" }),
          });
        })
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(saving), focus)
        .pipe(focused)
        .resolve(SendStep, Message.SucceededStep());
    }),
  );

  it.effect("what the visitor types after the erase survives the frames that follow", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: resolutionRequired }))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .send(Message.ChangedDisplayName({ value: "Alex" }))
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .check(({ model }) => expect(model.displayName).toStrictEqual(Valid({ value: "Alex" })));
    }),
  );

  it.effect("a retried watch keeps a profile the visitor typed but never sent", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(notStarted))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.FailedWatchProgress({ problem: Problem.Unavailable() }))
        .pipe(focused)
        .send(Message.ClickedRetry())
        .pipe(started)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .check(({ model }) => {
          expect({ displayName: model.displayName, countryCode: model.countryCode }).toStrictEqual({
            displayName: Valid({ value: "Sam" }),
            countryCode: Valid({ value: "MT" }),
          });
        });
    }),
  );

  it.effect("a later not-started frame keeps what the visitor typed into the form", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(notStarted))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .check(({ model }) => expect(model.displayName).toStrictEqual(Valid({ value: "Sam" })));
    }),
  );

  it.effect("a submit predicted before the case expired stops deciding the screen, so its refusal opens nothing", () =>
    Effect.gen(function* () {
      const s = yield* story;

      s.given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .keepPending(SendStep)
        .send(Message.ReceivedProgress({ progress: expired }))
        .pipe(focused)
        .check(({ model }) =>
          expect(model.action).toStrictEqual(Action.Sending({ intent: Intent.Submit(), recorded: false })),
        )
        .resolve(SendStep, failed(Intent.Submit(), Problem.StepNotAllowed({ step: "submit" })))
        .send(Message.ClickedSubmit())
        .expectNone();
    }),
  );
});
