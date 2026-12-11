import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as String from "effect/String";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as Story from "effect/ui/testing/Story";
import * as UiStruct from "effect/ui/UiStruct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";
import * as FieldModule from "@pourover/ui-www/Field";

import { LoggedInRoute, stopRemindersSearch } from "../../routes.ts";
import * as OnboardingCommand from "./command.ts";
import { OnboardingPageMessage as Message, OnboardingPageEvents } from "./message.ts";
import * as Model from "./model.ts";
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

const initial = Model.initModel(userId, atOnboarding);

const loaded = (progress: Progress) => applyProgress(initial, progress);

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const editedId = ClientCommandId.make("u-sam:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");

const send = (intent: Model.Intent, maybeResend = Option.none<ClientCommandId>()) =>
  OnboardingCommand.SendStep.make({ userId, intent, resend: maybeResend });

const failed = (intent: Model.Intent, problem: Model.Problem) =>
  Message.FailedStep({ intent, problem, commandId: sentId });

const focus = HtmlCommand.Focus.make({ ref: OnboardingCommand.ScreenHeading });

type StoryStep = <S extends Story.Steps.Any>(s: S) => S;

const focused: StoryStep = (s) => s.resolve(focus, { found: true });

const started: StoryStep = (s) => s.resolve(OnboardingCommand.StartOnboarding, undefined);

const quiet: StoryStep = (s) =>
  s.check((state) => {
    expect(state.emitted).toStrictEqual([]);
  });

const routeChanged = (route: LoggedInRoute) => Message.ChangedRoute({ route });

it.effect("a restarted watch shows loading until its first frame, and a stopped page stays stopped", () =>
  Effect.gen(function* () {
    const s = yield* story;

    s.given(UiStruct.evolve(loaded(expired), { route: atAccount }))
      .subscription("effect/ui/Router", routeChanged(atOnboarding))
      .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loading()))
      .send(Message.ReceivedProgress({ progress: needsProfile }))
      .pipe(focused)
      .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: needsProfile })));

    const stopped = UiStruct.evolve(Model.initModel(userId, atAccount), {
      workflow: Model.Workflow.Failed({ problem: Model.Problem.Unavailable() }),
    });

    const t = yield* story;

    t.given(stopped)
      .subscription("effect/ui/Router", routeChanged(atOnboarding))
      .check((state) => expect(state.model).toStrictEqual(UiStruct.evolve(stopped, { route: atOnboarding })));
  }),
);

it.effect("entering the page starts the workflow, and the watch shows its progress", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .expectExact(OnboardingCommand.startOnboarding(userId))
        .pipe(started)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: notStarted })))
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .check((state) =>
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: needsProfile })),
        ),
    ),
  ),
);

it.effect("a valid profile is saved, trimmed, and the watch moves the page to the terms", () =>
  story.pipe(
    Effect.map((s) => {
      const saving = Model.Intent.SaveProfile({ profile });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "  Sam  " }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(saving), focus)
        .pipe(focused)
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Predicting({ intent: saving })))
        .keepPending(OnboardingCommand.SendStep)
        .send(Message.ReceivedProgress({ progress: needsTerms }))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .check((state) => {
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: needsTerms }));
          expect(state.model.action).toStrictEqual(Model.Action.Idle());
        });
    }),
  ),
);

it.effect("an incomplete profile sends nothing and marks the missing fields", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .send(Message.SubmittedProfileForm())
        .expectNone()
        .check((state) => {
          expect([state.model.displayName._tag, state.model.countryCode._tag]).toStrictEqual(["Invalid", "Invalid"]);
        }),
    ),
  ),
);

it.effect("a 65-character display name sends nothing and says why", () =>
  story.pipe(
    Effect.map((s) => {
      const tooLong = Function.pipe("a", String.repeat(65));

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: tooLong }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectNone()
        .check((state) => {
          expect(state.model.displayName).toStrictEqual(
            FieldModule.Invalid({ value: tooLong, errors: ["Display name must be at most 64 characters"] }),
          );
        });
    }),
  ),
);

it.effect("a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved", () =>
  story.pipe(
    Effect.map((s) => {
      const longest = {
        displayName: Function.pipe(globalThis.String.fromCodePoint(0x1f600), String.repeat(64)),
        countryCode: "MT",
      } as const;

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: ` ${longest.displayName} ` }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(Model.Intent.SaveProfile({ profile: longest })), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep());
    }),
  ),
);

it.effect("a display name of only spaces is required, not too long", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "   " }))
        .check((state) => {
          expect(state.model.displayName).toStrictEqual(
            FieldModule.Invalid({ value: "   ", errors: ["Display name is required"] }),
          );
        }),
    ),
  ),
);

it.effect(
  "a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it",
  () =>
    story.pipe(
      Effect.map((s) => {
        const accepting = Model.Intent.AcceptTerms();

        s.given(loaded(needsTerms))
          .send(Message.ClickedAcceptTerms())
          .expectExact(send(accepting), focus)
          .pipe(focused)
          .check((state) => {
            expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: needsTerms }),
              action: Model.Action.Predicting({ intent: accepting }),
            });
          })
          .keepPending(OnboardingCommand.SendStep)
          .send(Message.ClickedAcceptTerms())
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
          .expectNone()
          .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Confirming({ intent: accepting })))
          .send(Message.ReceivedProgress({ progress: ready }))
          .check((state) => {
            expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: ready }),
              action: Model.Action.Idle(),
            });
          });
      }),
    ),
);

it.effect("a frame that differs from the prediction replaces it while the reply is still out", () =>
  story.pipe(
    Effect.map((s) => {
      const submitting = Model.Intent.Submit();

      s.given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Predicting({ intent: submitting })))
        .keepPending(OnboardingCommand.SendStep)
        .send(Message.ReceivedProgress({ progress: completed }))
        .pipe(focused)
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: completed }),
            action: Model.Action.Sending({ intent: submitting, recorded: true }),
          });
        })
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Idle()));
    }),
  ),
);

it.effect("a lost reply leaves the step unconfirmed, and taking it again resends it under the same id", () =>
  story.pipe(
    Effect.map((s) => {
      const accepting = Model.Intent.AcceptTerms();

      s.given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(accepting, Model.Problem.Unavailable()))
        .pipe(focused)
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: needsTerms }),
            action: Model.Action.Unconfirmed({ intent: accepting, commandId: sentId }),
          });
        })
        .pipe(quiet)
        .send(Message.ClickedAcceptTerms())
        .expectExact(send(accepting, Option.some(sentId)), focus)
        .pipe(focused)
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Predicting({ intent: accepting })))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .send(Message.ReceivedProgress({ progress: ready }))
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: ready }),
            action: Model.Action.Idle(),
          });
        });
    }),
  ),
);

it.effect("a changed profile after a lost reply is a new intent, so it goes out under a new id", () =>
  story.pipe(
    Effect.map((s) => {
      const first = Model.Intent.SaveProfile({ profile });
      const changed = { displayName: "Samuel", countryCode: "MT" } as const;

      s.given(UiStruct.evolve(loaded(needsProfile), { displayName: FieldModule.Valid({ value: "Sam" }) }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(first, Model.Problem.Unavailable()))
        .pipe(focused)
        .send(Message.SubmittedProfileForm())
        .expectExact(send(first, Option.some(sentId)), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(first, Model.Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(Model.Intent.SaveProfile({ profile: changed })), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep());
    }),
  ),
);

it.effect(
  "a profile reply before its frame opens no other step, and a frame without the profile keeps the prediction",
  () =>
    story.pipe(
      Effect.map((s) => {
        const saving = Model.Intent.SaveProfile({ profile });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Sam" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
          .send(Message.ClickedAcceptTerms())
          .expectNone()
          .send(Message.ReceivedProgress({ progress: needsProfile }))
          .send(Message.ClickedAcceptTerms())
          .expectNone()
          .check((state) => {
            expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: needsProfile }),
              action: Model.Action.Confirming({ intent: saving }),
            });
          })
          .send(Message.ReceivedProgress({ progress: needsTerms }))
          .send(Message.ClickedAcceptTerms())
          .expectExact(send(Model.Intent.AcceptTerms()), focus)
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep());
      }),
    ),
);

it.effect("a lost reply keeps its id through frames that do not record the step and a restarted watch", () =>
  story.pipe(
    Effect.map((s) => {
      const saving = Model.Intent.SaveProfile({ profile });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(saving, Model.Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: needsProfile }))
        .send(Message.ReceivedProgress({ progress: churnedAtProfile }))
        .send(Message.FailedWatchProgress({ problem: Model.Problem.Unavailable() }))
        .pipe(focused)
        .send(Message.ClickedRetry())
        .pipe(started)
        .send(Message.ReceivedProgress({ progress: churnedAtProfile }))
        .pipe(focused)
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: churnedAtProfile }),
            action: Model.Action.Unconfirmed({ intent: saving, commandId: sentId }),
          });
        })
        .send(Message.SubmittedProfileForm())
        .expectExact(send(saving, Option.some(sentId)), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep());
    }),
  ),
);

it.effect("an edited profile after a lost reply and a frame that does not record it goes out under a new id", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.SaveProfile({ profile }), Model.Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: churnedAtProfile }))
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(Model.Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } })), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep()),
    ),
  ),
);

it.effect("a frame that records a step with a lost reply settles it, so the next step goes out under a new id", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.AcceptTerms(), Model.Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ReceivedProgress({ progress: ready }))
        .pipe(focused)
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Idle()))
        .send(Message.ClickedSubmit())
        .expectExact(send(Model.Intent.Submit()), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep()),
    ),
  ),
);

it.effect.each([
  {
    name: "terms recorded as ready",
    from: needsTerms,
    click: Message.ClickedAcceptTerms(),
    intent: Model.Intent.AcceptTerms(),
    recorded: ready,
    recordedFocus: false,
  },
  {
    name: "submit recorded as finishing",
    from: ready,
    click: Message.ClickedSubmit(),
    intent: Model.Intent.Submit(),
    recorded: finishing,
    recordedFocus: false,
  },
  {
    name: "submit recorded as completed",
    from: ready,
    click: Message.ClickedSubmit(),
    intent: Model.Intent.Submit(),
    recorded: completed,
    recordedFocus: true,
  },
])("a lost reply after the watch recorded its step leaves the step settled ($name)", (entry) =>
  story.pipe(
    Effect.map((s) => {
      s.given(loaded(entry.from)).send(entry.click).pipe(focused).keepPending(OnboardingCommand.SendStep);
      s.send(Message.ReceivedProgress({ progress: entry.recorded }));

      if (entry.recordedFocus) {
        s.pipe(focused);
      }

      s.resolve(OnboardingCommand.SendStep, failed(entry.intent, Model.Problem.Unavailable()))
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: entry.recorded }),
            action: Model.Action.Idle(),
          });
        })
        .pipe(quiet);
    }),
  ),
);

it.effect("a frame with an earlier profile does not record an edited one, so the edit's lost reply keeps its id", () =>
  story.pipe(
    Effect.map((s) => {
      const first = Model.Intent.SaveProfile({ profile });
      const editing = Model.Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(first, Model.Problem.Unavailable()))
        .pipe(focused)
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.SubmittedProfileForm())
        .expectExact(send(editing), focus)
        .pipe(focused)
        .keepPending(OnboardingCommand.SendStep)
        .send(Message.ReceivedProgress({ progress: needsTerms }))
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: needsTerms }),
            action: Model.Action.Predicting({ intent: editing }),
          });
        })
        .resolve(
          OnboardingCommand.SendStep,
          Message.FailedStep({ intent: editing, problem: Model.Problem.Unavailable(), commandId: editedId }),
        )
        .check((state) =>
          expect(state.model.action).toStrictEqual(Model.Action.Unconfirmed({ intent: editing, commandId: editedId })),
        )
        .send(
          Message.ReceivedProgress({
            progress: { ...needsTerms, profile: { displayName: "Samuel", countryCode: "MT" } },
          }),
        )
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Idle()));
    }),
  ),
);

it.effect.each([
  { name: "ready", newer: ready },
  { name: "finishing", newer: finishing },
  { name: "completed", newer: completed },
])("a profile reply before a newer frame that skipped the saved profile settles the step ($name)", (entry) =>
  story.pipe(
    Effect.map((s) => {
      const saving = Model.Intent.SaveProfile({ profile: samuel });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Samuel" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Confirming({ intent: saving })))
        .send(Message.ReceivedProgress({ progress: entry.newer }))
        .pipe(focused)
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: entry.newer }),
            action: Model.Action.Idle(),
          });
        });
    }),
  ),
);

it.effect.each([
  { name: "ready", newer: ready },
  { name: "finishing", newer: finishing },
  { name: "completed", newer: completed },
])(
  "a newer frame that skipped the saved profile ends its prediction but not its send, and the reply settles it ($name)",
  (entry) =>
    story.pipe(
      Effect.map((s) => {
        const saving = Model.Intent.SaveProfile({ profile: samuel });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .keepPending(OnboardingCommand.SendStep)
          .send(Message.ReceivedProgress({ progress: entry.newer }))
          .pipe(focused)
          .check((state) =>
            expect(state.model.action).toStrictEqual(Model.Action.Sending({ intent: saving, recorded: false })),
          )
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
          .check((state) => {
            expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: entry.newer }),
              action: Model.Action.Idle(),
            });
          });
      }),
    ),
);

it.effect.each([
  {
    name: "ready keeps it",
    newer: ready,
    settled: Model.Action.Unconfirmed({ intent: Model.Intent.SaveProfile({ profile: samuel }), commandId: sentId }),
  },
  { name: "finishing settles it", newer: finishing, settled: Model.Action.Idle() },
  { name: "completed settles it", newer: completed, settled: Model.Action.Idle() },
])(
  "a lost profile reply after a newer frame that skipped the saved profile keeps its id only while the step is open ($name)",
  (entry) =>
    story.pipe(
      Effect.map((s) => {
        const saving = Model.Intent.SaveProfile({ profile: samuel });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .keepPending(OnboardingCommand.SendStep)
          .send(Message.ReceivedProgress({ progress: entry.newer }))
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, failed(saving, Model.Problem.Unavailable()))
          .check((state) => {
            expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: entry.newer }),
              action: entry.settled,
            });
          })
          .pipe(quiet);
      }),
    ),
);

it.effect.each([
  {
    name: "ready keeps it",
    newer: ready,
    settled: Model.Action.Unconfirmed({ intent: Model.Intent.SaveProfile({ profile: samuel }), commandId: sentId }),
  },
  { name: "finishing settles it", newer: finishing, settled: Model.Action.Idle() },
  { name: "completed settles it", newer: completed, settled: Model.Action.Idle() },
])(
  "a lost profile reply before a newer frame that skipped the saved profile keeps its id only while the step is open ($name)",
  (entry) =>
    story.pipe(
      Effect.map((s) => {
        const saving = Model.Intent.SaveProfile({ profile: samuel });

        s.given(loaded(needsProfile))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, failed(saving, Model.Problem.Unavailable()))
          .pipe(focused)
          .send(Message.ReceivedProgress({ progress: entry.newer }))
          .pipe(focused)
          .check((state) => {
            expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: entry.newer }),
              action: entry.settled,
            });
          });
      }),
    ),
);

it.effect("a recorded step stays settled when a later frame from another device changes the profile", () =>
  story.pipe(
    Effect.map((s) => {
      const saving = Model.Intent.SaveProfile({ profile });

      s.given(loaded(needsProfile))
        .send(Message.ChangedDisplayName({ value: "Sam" }))
        .send(Message.ChangedCountryCode({ value: "MT" }))
        .send(Message.SubmittedProfileForm())
        .pipe(focused)
        .keepPending(OnboardingCommand.SendStep)
        .send(Message.ReceivedProgress({ progress: needsTerms }))
        .send(Message.ReceivedProgress({ progress: { ...needsTerms, profile: samuel } }))
        .check((state) =>
          expect(state.model.action).toStrictEqual(Model.Action.Sending({ intent: saving, recorded: true })),
        )
        .resolve(OnboardingCommand.SendStep, failed(saving, Model.Problem.Unavailable()))
        .check((state) => expect(state.model.action).toStrictEqual(Model.Action.Idle()));
    }),
  ),
);

it.effect("a rejected prediction rolls back to the watched step and shows why, until the watch shows a change", () =>
  story.pipe(
    Effect.map((s) => {
      const problem = Model.Problem.StepNotAllowed({ step: "terms" });

      s.given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.AcceptTerms(), problem))
        .pipe(focused)
        .expectNone()
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: needsTerms }),
            action: Model.Action.Refused({ problem }),
          });
        })
        .send(Message.ReceivedProgress({ progress: finishing }))
        .pipe(focused)
        .check((state) => {
          expect({ workflow: state.model.workflow, action: state.model.action }).toStrictEqual({
            workflow: Model.Workflow.Loaded({ progress: finishing }),
            action: Model.Action.Idle(),
          });
        })
        .pipe(quiet);
    }),
  ),
);

it.effect(
  "after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step",
  () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(needsTerms))
          .send(Message.ClickedAcceptTerms())
          .pipe(focused)
          .keepPending(OnboardingCommand.SendStep)
          .send(Message.ReceivedProgress({ progress: ready }))
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
          .send(Message.ClickedSubmit())
          .expectExact(send(Model.Intent.Submit()), focus)
          .pipe(focused)
          .keepPending(OnboardingCommand.SendStep)
          .send(Message.ReceivedProgress({ progress: finishing }))
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
          .expectNone()
          .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: finishing })))
          .send(Message.ReceivedProgress({ progress: completed }))
          .expectExact(focus)
          .pipe(focused)
          .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: completed }))),
      ),
    ),
);

it.effect("a reply that settles after a newer watched state leaves that state in place", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsTerms))
        .send(Message.ClickedAcceptTerms())
        .pipe(focused)
        .keepPending(OnboardingCommand.SendStep)
        .send(Message.ReceivedProgress({ progress: ready }))
        .send(Message.ReceivedProgress({ progress: finishing }))
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .check((state) => {
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: finishing }));
          expect(state.model.action).toStrictEqual(Model.Action.Idle());
        })
        .send(Message.ClickedSubmit())
        .resolve(
          OnboardingCommand.SendStep,
          failed(Model.Intent.Submit(), Model.Problem.StepNotAllowed({ step: "submit" })),
        )
        .send(Message.ReceivedProgress({ progress: completed }))
        .pipe(focused)
        .check((state) => {
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: completed }));
          expect(state.model.action).toStrictEqual(Model.Action.Idle());
        }),
    ),
  ),
);

it.effect("a churned workflow shows the step it stopped at, and taking that step resumes it", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .send(Message.ReceivedProgress({ progress: churnedAtTerms }))
        .pipe(focused)
        .check((state) => {
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: churnedAtTerms }));
          expect(state.model.displayName).toStrictEqual(FieldModule.Valid({ value: "Sam" }));
        })
        .send(Message.ClickedAcceptTerms())
        .expectExact(send(Model.Intent.AcceptTerms()), focus)
        .pipe(focused)
        .keepPending(OnboardingCommand.SendStep)
        .send(Message.ReceivedProgress({ progress: ready }))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .check((state) => {
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: ready }));
          expect(state.model.action).toStrictEqual(Model.Action.Idle());
        })
        .pipe(quiet),
    ),
  ),
);

it.effect("a forbidden step keeps the page and shows why", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.Submit(), Model.Problem.Forbidden()))
        .pipe(focused)
        .check((state) => {
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: ready }));
          expect(state.model.action).toStrictEqual(Model.Action.Refused({ problem: Model.Problem.Forbidden() }));
        })
        .pipe(quiet),
    ),
  ),
);

it.effect("a lost session is reported to the parent", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .send(Message.ClickedSubmit())
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.Submit(), Model.Problem.SignedOut()))
        .emitted(OnboardingPageEvents.LostSession()),
    ),
  ),
);

it.effect("a failed start stops the page and offers a retry that starts it again", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(initial)
        .send(Message.FailedStartOnboarding({ problem: Model.Problem.Forbidden() }))
        .pipe(focused)
        .check((state) =>
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Failed({ problem: Model.Problem.Forbidden() })),
        )
        .send(Message.ClickedRetry())
        .expectExact(OnboardingCommand.startOnboarding(userId))
        .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loading()))
        .keepPending(OnboardingCommand.StartOnboarding)
        .send(Message.ReceivedProgress({ progress: ready }))
        .pipe(focused, started)
        .check((state) => expect(state.model.displayName).toStrictEqual(FieldModule.Valid({ value: "Sam" }))),
    ),
  ),
);

it.effect("a start that fails after the watch has shown progress leaves the page running", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(initial, { workflow: Model.Workflow.Failed({ problem: Model.Problem.Unavailable() }) }))
        .send(Message.ClickedRetry())
        .keepPending(OnboardingCommand.StartOnboarding)
        .send(Message.ReceivedProgress({ progress: notStarted }))
        .pipe(focused)
        .fail(OnboardingCommand.StartOnboarding, Model.Problem.Unavailable())
        .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: notStarted })))
        .pipe(quiet),
    ),
  ),
);

it.effect("a start refused for a lost session after the watch has shown progress is reported to the parent", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(notStarted))
        .send(Message.FailedStartOnboarding({ problem: Model.Problem.SignedOut() }))
        .emitted(OnboardingPageEvents.LostSession()),
    ),
  ),
);

it.effect.each([
  { name: "refused", problem: Model.Problem.Forbidden() },
  { name: "out of reconnects", problem: Model.Problem.Unavailable() },
])("a watch that ends $name stops the page, and a retry starts it again", (entry) =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .send(Message.FailedWatchProgress({ problem: entry.problem }))
        .pipe(focused)
        .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Failed({ problem: entry.problem })))
        .pipe(quiet)
        .send(Message.ClickedRetry())
        .expectExact(OnboardingCommand.startOnboarding(userId))
        .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loading()))
        .pipe(started),
    ),
  ),
);

it.effect("a watch refused for a lost session is reported to the parent", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .send(Message.FailedWatchProgress({ problem: Model.Problem.SignedOut() }))
        .emitted(OnboardingPageEvents.LostSession()),
    ),
  ),
);

it.effect(
  "entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second",
  () =>
    Story.make(OnboardingPageNoDeps, {
      initialRoute: LoggedInRoute.Onboarding({ search: stopRemindersSearch(true) }),
      userId,
    }).pipe(
      Effect.map((s) =>
        s
          .expectExact(OnboardingCommand.startOnboarding(userId), OnboardingCommand.StopReminders.make({ userId }))
          .keepPending(OnboardingCommand.StartOnboarding)
          .keepPending(OnboardingCommand.StopReminders)
          .send(Message.ClickedRetryStopReminders())
          .expectExact(OnboardingCommand.startOnboarding(userId), OnboardingCommand.StopReminders.make({ userId }))
          .pipe(started)
          .resolve(OnboardingCommand.StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
          .check((state) => expect(state.model.reminderStop).toStrictEqual(Model.ReminderStop.Stopped())),
      ),
    ),
);

it.effect("a route change on the page that is not an entry keeps the shown progress", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsTerms))
        .subscription("effect/ui/Router", routeChanged(atOnboarding))
        .expectNone()
        .check((state) => expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: needsTerms }))),
    ),
  ),
);

it.effect("the stop link reaching a page already open sends one stop, and again while it runs sends no second", () =>
  story.pipe(
    Effect.map((s) => {
      const withStop = LoggedInRoute.Onboarding({ search: stopRemindersSearch(true) });

      s.given(loaded(needsTerms))
        .subscription("effect/ui/Router", routeChanged(withStop))
        .expectExact(OnboardingCommand.StopReminders.make({ userId }))
        .check((state) => expect(state.model.reminderStop).toStrictEqual(Model.ReminderStop.Stopping()))
        .keepPending(OnboardingCommand.StopReminders)
        .subscription("effect/ui/Router", routeChanged(withStop))
        .resolve(OnboardingCommand.StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
        .expectNone()
        .check((state) => expect(state.model.reminderStop).toStrictEqual(Model.ReminderStop.Stopped()));
    }),
  ),
);

it.effect("a stop's reply changes only the reminder notice, never the watched progress", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(needsTerms), { reminderStop: Model.ReminderStop.Stopping() }))
        .send(Message.SucceededStopReminders({ progress: ready }))
        .check((state) => {
          expect(state.model.reminderStop).toStrictEqual(Model.ReminderStop.Stopped());
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: needsTerms }));
        }),
    ),
  ),
);

it.effect("entering without the stop link sends no StopReminders", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .expectExact(OnboardingCommand.startOnboarding(userId))
        .check((state) => expect(state.model.reminderStop).toStrictEqual(Model.ReminderStop.NotAsked()))
        .pipe(started),
    ),
  ),
);

it.effect("a failed stop offers a retry, which sends the stop again and confirms it", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(needsTerms), { reminderStop: Model.ReminderStop.Stopping() }))
        .send(Message.FailedStopReminders({ problem: Model.Problem.Unavailable() }))
        .check((state) => {
          expect(state.model.reminderStop).toStrictEqual(
            Model.ReminderStop.Failed({ problem: Model.Problem.Unavailable() }),
          );
          expect(state.model.workflow).toStrictEqual(Model.Workflow.Loaded({ progress: needsTerms }));
        })
        .send(Message.ClickedRetryStopReminders())
        .expectExact(OnboardingCommand.StopReminders.make({ userId }))
        .keepPending(OnboardingCommand.StopReminders)
        .send(Message.ClickedRetryStopReminders())
        .resolve(OnboardingCommand.StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
        .expectNone()
        .check((state) => expect(state.model.reminderStop).toStrictEqual(Model.ReminderStop.Stopped()))
        .pipe(quiet),
    ),
  ),
);

it.effect.each([
  { name: "finishing, not needed", progress: finishing, expected: Model.ReminderStop.NotNeeded() },
  { name: "completed, not needed", progress: completed, expected: Model.ReminderStop.NotNeeded() },
  { name: "churned, stopped", progress: churnedAtTerms, expected: Model.ReminderStop.Stopped() },
])("a stop answered with the workflow's progress says whether reminders were still due ($name)", (entry) =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(entry.progress), { reminderStop: Model.ReminderStop.Stopping() }))
        .send(Message.SucceededStopReminders({ progress: entry.progress }))
        .check((state) => expect(state.model.reminderStop).toStrictEqual(entry.expected)),
    ),
  ),
);

it.effect("a stop refused for a lost session is reported to the parent", () =>
  story.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(ready), { reminderStop: Model.ReminderStop.Stopping() }))
        .send(Message.FailedStopReminders({ problem: Model.Problem.SignedOut() }))
        .emitted(OnboardingPageEvents.LostSession()),
    ),
  ),
);

describe("an expired account case", () => {
  const resolutionRequired: Progress = { ...finishing, accountWrite: "resolution-required", next: [] };

  it.effect("drops the erased profile from the form and opens no step until the watch starts over", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .send(Message.ReceivedProgress({ progress: resolutionRequired }))
          .pipe(focused)
          .send(Message.ReceivedProgress({ progress: expired }))
          .expectExact(focus)
          .pipe(focused)
          .check((state) => {
            expect({ displayName: state.model.displayName, countryCode: state.model.countryCode }).toStrictEqual({
              displayName: FieldModule.NotValidated({ value: "" }),
              countryCode: FieldModule.NotValidated({ value: "" }),
            });
          })
          .send(Message.ClickedSubmit())
          .send(Message.ClickedAcceptTerms())
          .send(Message.SubmittedProfileForm())
          .expectNone()
          .send(Message.ReceivedProgress({ progress: notStarted }))
          .expectExact(focus)
          .pipe(focused)
          .check((state) => {
            expect({
              workflow: state.model.workflow,
              action: state.model.action,
              displayName: state.model.displayName,
            }).toStrictEqual({
              workflow: Model.Workflow.Loaded({ progress: notStarted }),
              action: Model.Action.Idle(),
              displayName: FieldModule.NotValidated({ value: "" }),
            });
          }),
      ),
    ),
  );

  it.effect("a reconnect that skips the expired frame still drops the erased profile from the form", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .send(Message.ReceivedProgress({ progress: resolutionRequired }))
          .pipe(focused)
          .send(Message.ReceivedProgress({ progress: notStarted }))
          .pipe(focused)
          .check((state) => {
            expect({ displayName: state.model.displayName, countryCode: state.model.countryCode }).toStrictEqual({
              displayName: FieldModule.NotValidated({ value: "" }),
              countryCode: FieldModule.NotValidated({ value: "" }),
            });
          }),
      ),
    ),
  );

  it.effect("a retried watch that resumes after the erase drops the erased profile from the form", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .send(Message.ReceivedProgress({ progress: resolutionRequired }))
          .pipe(focused)
          .send(Message.FailedWatchProgress({ problem: Model.Problem.Unavailable() }))
          .pipe(focused)
          .send(Message.ClickedRetry())
          .pipe(started)
          .send(Message.ReceivedProgress({ progress: notStarted }))
          .pipe(focused)
          .check((state) => {
            expect({ displayName: state.model.displayName, countryCode: state.model.countryCode }).toStrictEqual({
              displayName: FieldModule.NotValidated({ value: "" }),
              countryCode: FieldModule.NotValidated({ value: "" }),
            });
          }),
      ),
    ),
  );

  it.effect(
    "a retry whose start lands before the watch's first frame still drops the erased profile from the form",
    () =>
      story.pipe(
        Effect.map((s) =>
          s
            .given(loaded(ready))
            .send(Message.ReceivedProgress({ progress: resolutionRequired }))
            .pipe(focused)
            .send(Message.FailedWatchProgress({ problem: Model.Problem.Unavailable() }))
            .pipe(focused)
            .send(Message.ClickedRetry())
            .pipe(started)
            .send(Message.ReceivedProgress({ progress: needsProfile }))
            .pipe(focused)
            .check((state) => {
              expect({ displayName: state.model.displayName, countryCode: state.model.countryCode }).toStrictEqual({
                displayName: FieldModule.NotValidated({ value: "" }),
                countryCode: FieldModule.NotValidated({ value: "" }),
              });
            }),
        ),
      ),
  );

  it.effect("a reconnect after another device started over drops the erased profile from the form", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .send(Message.ReceivedProgress({ progress: resolutionRequired }))
          .pipe(focused)
          .send(Message.ReceivedProgress({ progress: needsProfile }))
          .pipe(focused)
          .check((state) => {
            expect({ displayName: state.model.displayName, countryCode: state.model.countryCode }).toStrictEqual({
              displayName: FieldModule.NotValidated({ value: "" }),
              countryCode: FieldModule.NotValidated({ value: "" }),
            });
          }),
      ),
    ),
  );

  it.effect("a profile step whose reply was lost before the erase goes with the erased form", () =>
    story.pipe(
      Effect.map((s) => {
        const saving = Model.Intent.SaveProfile({ profile: samuel });

        s.given(loaded(ready))
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.SubmittedProfileForm())
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, failed(saving, Model.Problem.Unavailable()))
          .pipe(focused)
          .check((state) =>
            expect(state.model.action).toStrictEqual(Model.Action.Unconfirmed({ intent: saving, commandId: sentId })),
          )
          .send(Message.ReceivedProgress({ progress: needsProfile }))
          .pipe(focused)
          .check((state) => {
            expect({
              action: state.model.action,
              displayName: state.model.displayName,
              countryCode: state.model.countryCode,
            }).toStrictEqual({
              action: Model.Action.Idle(),
              displayName: FieldModule.NotValidated({ value: "" }),
              countryCode: FieldModule.NotValidated({ value: "" }),
            });
          })
          .send(Message.ChangedDisplayName({ value: "Samuel" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.SubmittedProfileForm())
          .expectExact(send(saving), focus)
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep());
      }),
    ),
  );

  it.effect("what the visitor types after the erase survives the frames that follow", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .send(Message.ReceivedProgress({ progress: resolutionRequired }))
          .pipe(focused)
          .send(Message.ReceivedProgress({ progress: notStarted }))
          .pipe(focused)
          .send(Message.ChangedDisplayName({ value: "Alex" }))
          .send(Message.ReceivedProgress({ progress: needsProfile }))
          .check((state) => expect(state.model.displayName).toStrictEqual(FieldModule.Valid({ value: "Alex" }))),
      ),
    ),
  );

  it.effect("a retried watch keeps a profile the visitor typed but never sent", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(notStarted))
          .send(Message.ChangedDisplayName({ value: "Sam" }))
          .send(Message.ChangedCountryCode({ value: "MT" }))
          .send(Message.FailedWatchProgress({ problem: Model.Problem.Unavailable() }))
          .pipe(focused)
          .send(Message.ClickedRetry())
          .pipe(started)
          .send(Message.ReceivedProgress({ progress: notStarted }))
          .pipe(focused)
          .check((state) => {
            expect({ displayName: state.model.displayName, countryCode: state.model.countryCode }).toStrictEqual({
              displayName: FieldModule.Valid({ value: "Sam" }),
              countryCode: FieldModule.Valid({ value: "MT" }),
            });
          }),
      ),
    ),
  );

  it.effect("a later not-started frame keeps what the visitor typed into the form", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(notStarted))
          .send(Message.ChangedDisplayName({ value: "Sam" }))
          .send(Message.ReceivedProgress({ progress: notStarted }))
          .check((state) => expect(state.model.displayName).toStrictEqual(FieldModule.Valid({ value: "Sam" }))),
      ),
    ),
  );

  it.effect("a submit predicted before the case expired stops deciding the screen, so its refusal opens nothing", () =>
    story.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .send(Message.ClickedSubmit())
          .pipe(focused)
          .keepPending(OnboardingCommand.SendStep)
          .send(Message.ReceivedProgress({ progress: expired }))
          .pipe(focused)
          .check((state) =>
            expect(state.model.action).toStrictEqual(
              Model.Action.Sending({ intent: Model.Intent.Submit(), recorded: false }),
            ),
          )
          .resolve(
            OnboardingCommand.SendStep,
            failed(Model.Intent.Submit(), Model.Problem.StepNotAllowed({ step: "submit" })),
          )
          .send(Message.ClickedSubmit())
          .expectNone(),
      ),
    ),
  );
});
