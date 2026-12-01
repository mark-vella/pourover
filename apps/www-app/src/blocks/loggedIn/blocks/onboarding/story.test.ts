import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as String from "effect/String";
import { Invalid, NotValidated, Valid } from "foldkit/fieldValidation";
import { Command, expectNoOutMessage, expectOutMessage, given, init, message, model, story } from "foldkit/story";
import { modifyFields } from "foldkit/struct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

import { FocusScreenHeading, SendStep, StartOnboarding, StopReminders } from "./command.ts";
import { OnboardingBlock, layer } from "./index.ts";
import { initModel } from "./init.ts";
import { Message } from "./message.ts";
import { Action, Intent, Problem, ReminderStop, Workflow } from "./model.ts";
import { OutMessage } from "./outMessage.ts";
import { applyProgress } from "./update.ts";

const subject = { block: OnboardingBlock, layer };

const userId = UserId.make("u-sam");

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

const loaded = (progress: Progress) => applyProgress(initModel(userId), progress);

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const editedId = ClientCommandId.make("u-sam:1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d");

const send = (intent: Intent, resend = Option.none<ClientCommandId>()) => SendStep({ userId, intent, resend });

const failed = (intent: Intent, problem: Problem) => Message.FailedStep({ intent, problem, commandId: sentId });

const focus = FocusScreenHeading();

const focused = Command.resolve(FocusScreenHeading, Message.CompletedFocusScreenHeading());

describe("onboarding", () => {
  it.effect("a restarted watch shows loading until its first frame, and a stopped page stays stopped", () =>
    Effect.gen(function* () {
      yield* story(
        subject,
        given(loaded(expired)),
        message(Message.InformedOfWatchRestart()),
        model((restarted) => expect(restarted.workflow).toStrictEqual(Workflow.Loading())),
        message(Message.ReceivedProgress({ progress: needsProfile })),
        Command.resolve(FocusScreenHeading, Message.CompletedFocusScreenHeading()),
        model((shown) => expect(shown.workflow).toStrictEqual(Workflow.Loaded({ progress: needsProfile }))),
      );

      const stopped = modifyFields(initModel(userId), {
        workflow: () => Workflow.Failed({ problem: Problem.Unavailable() }),
      });

      yield* story(
        subject,
        given(stopped),
        message(Message.InformedOfWatchRestart()),
        model((restarted) => expect(restarted).toStrictEqual(stopped)),
      );
    }),
  );

  it.effect("entering the page starts the workflow, and the watch shows its progress", () =>
    story(
      subject,
      init(userId, false),
      Command.expectExact(StartOnboarding({ userId })),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      message(Message.ReceivedProgress({ progress: notStarted })),
      focused,
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: notStarted }));
      }),
      message(Message.ReceivedProgress({ progress: needsProfile })),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: needsProfile }));
      }),
    ),
  );

  it.effect("a valid profile is saved, trimmed, and the watch moves the page to the terms", () => {
    const saving = Intent.SaveProfile({ profile });

    return story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: "  Sam  " })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(saving), focus),
      focused,
      model((next) => {
        expect(next.action).toStrictEqual(Action.Predicting({ intent: saving }));
      }),
      message(Message.ReceivedProgress({ progress: needsTerms })),
      Command.resolve(SendStep, Message.SucceededStep()),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms }));
        expect(next.action).toStrictEqual(Action.Idle());
      }),
    );
  });

  it.effect("an incomplete profile sends nothing and marks the missing fields", () =>
    story(
      subject,
      given(loaded(needsProfile)),
      message(Message.SubmittedProfileForm()),
      Command.expectNone(),
      model((next) => {
        expect([next.displayName._tag, next.countryCode._tag]).toStrictEqual(["Invalid", "Invalid"]);
      }),
    ),
  );

  it.effect("a 65-character display name sends nothing and says why", () =>
    story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: String.repeat(65)("a") })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      Command.expectNone(),
      model((next) => {
        expect(next.displayName).toStrictEqual(
          Invalid({ value: String.repeat(65)("a"), errors: ["Display name must be at most 64 characters"] }),
        );
      }),
    ),
  );

  it.effect("a display name of 64 emoji, counted as characters rather than UTF-16 units, is saved", () => {
    const longest = { displayName: String.repeat(64)("😀"), countryCode: "MT" } as const;

    return story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: ` ${longest.displayName} ` })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(Intent.SaveProfile({ profile: longest })), focus),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    );
  });

  it.effect("a display name of only spaces is required, not too long", () =>
    story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: "   " })),
      model((next) => {
        expect(next.displayName).toStrictEqual(Invalid({ value: "   ", errors: ["Display name is required"] }));
      }),
    ),
  );

  it.effect(
    "a step is predicted at once, stays predicted when its reply beats its frame, and the frame confirms it",
    () => {
      const accepting = Intent.AcceptTerms();

      return story(
        subject,
        given(loaded(needsTerms)),
        message(Message.ClickedAcceptTerms()),
        Command.expectExact(send(accepting), focus),
        focused,
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: needsTerms }),
            action: Action.Predicting({ intent: accepting }),
          });
        }),
        message(Message.ClickedAcceptTerms()),
        Command.resolve(SendStep, Message.SucceededStep()),
        Command.expectNone(),
        model((next) => {
          expect(next.action).toStrictEqual(Action.Confirming({ intent: accepting }));
        }),
        message(Message.ReceivedProgress({ progress: ready })),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: ready }),
            action: Action.Idle(),
          });
        }),
      );
    },
  );

  it.effect("a frame that differs from the prediction replaces it while the reply is still out", () => {
    const submitting = Intent.Submit();

    return story(
      subject,
      given(loaded(ready)),
      message(Message.ClickedSubmit()),
      focused,
      model((next) => {
        expect(next.action).toStrictEqual(Action.Predicting({ intent: submitting }));
      }),
      message(Message.ReceivedProgress({ progress: completed })),
      focused,
      model((next) => {
        expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
          workflow: Workflow.Loaded({ progress: completed }),
          action: Action.Sending({ intent: submitting, recorded: true }),
        });
      }),
      Command.resolve(SendStep, Message.SucceededStep()),
      model((next) => {
        expect(next.action).toStrictEqual(Action.Idle());
      }),
    );
  });

  it.effect("a lost reply leaves the step unconfirmed, and taking it again resends it under the same id", () => {
    const accepting = Intent.AcceptTerms();

    return story(
      subject,
      given(loaded(needsTerms)),
      message(Message.ClickedAcceptTerms()),
      focused,
      Command.resolve(SendStep, failed(accepting, Problem.Unavailable())),
      focused,
      model((next) => {
        expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
          workflow: Workflow.Loaded({ progress: needsTerms }),
          action: Action.Unconfirmed({ intent: accepting, commandId: sentId }),
        });
      }),
      expectNoOutMessage(),
      message(Message.ClickedAcceptTerms()),
      Command.expectExact(send(accepting, Option.some(sentId)), focus),
      focused,
      model((next) => {
        expect(next.action).toStrictEqual(Action.Predicting({ intent: accepting }));
      }),
      Command.resolve(SendStep, Message.SucceededStep()),
      message(Message.ReceivedProgress({ progress: ready })),
      model((next) => {
        expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
          workflow: Workflow.Loaded({ progress: ready }),
          action: Action.Idle(),
        });
      }),
    );
  });

  it.effect("a changed profile after a lost reply is a new intent, so it goes out under a new id", () => {
    const first = Intent.SaveProfile({ profile });
    const changed = { displayName: "Samuel", countryCode: "MT" } as const;

    return story(
      subject,
      given(modifyFields(loaded(needsProfile), { displayName: () => Valid({ value: "Sam" }) })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      focused,
      Command.resolve(SendStep, failed(first, Problem.Unavailable())),
      focused,
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(first, Option.some(sentId)), focus),
      focused,
      Command.resolve(SendStep, failed(first, Problem.Unavailable())),
      focused,
      message(Message.ChangedDisplayName({ value: "Samuel" })),
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(Intent.SaveProfile({ profile: changed })), focus),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    );
  });

  it.effect(
    "a profile reply before its frame opens no other step, and a frame without the profile keeps the prediction",
    () => {
      const saving = Intent.SaveProfile({ profile });

      return story(
        subject,
        given(loaded(needsProfile)),
        message(Message.ChangedDisplayName({ value: "Sam" })),
        message(Message.ChangedCountryCode({ value: "MT" })),
        message(Message.SubmittedProfileForm()),
        focused,
        Command.resolve(SendStep, Message.SucceededStep()),
        message(Message.ClickedAcceptTerms()),
        Command.expectNone(),
        message(Message.ReceivedProgress({ progress: needsProfile })),
        message(Message.ClickedAcceptTerms()),
        Command.expectNone(),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: needsProfile }),
            action: Action.Confirming({ intent: saving }),
          });
        }),
        message(Message.ReceivedProgress({ progress: needsTerms })),
        message(Message.ClickedAcceptTerms()),
        Command.expectExact(send(Intent.AcceptTerms()), focus),
        focused,
        Command.resolve(SendStep, Message.SucceededStep()),
      );
    },
  );

  it.effect("a lost reply keeps its id through frames that do not record the step and a restarted watch", () => {
    const saving = Intent.SaveProfile({ profile });

    return story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: "Sam" })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      focused,
      Command.resolve(SendStep, failed(saving, Problem.Unavailable())),
      focused,
      message(Message.ReceivedProgress({ progress: needsProfile })),
      message(Message.ReceivedProgress({ progress: churnedAtProfile })),
      message(Message.FailedWatchProgress({ problem: Problem.Unavailable() })),
      focused,
      message(Message.ClickedRetry()),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      message(Message.ReceivedProgress({ progress: churnedAtProfile })),
      focused,
      model((next) => {
        expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
          workflow: Workflow.Loaded({ progress: churnedAtProfile }),
          action: Action.Unconfirmed({ intent: saving, commandId: sentId }),
        });
      }),
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(saving, Option.some(sentId)), focus),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    );
  });

  it.effect("an edited profile after a lost reply and a frame that does not record it goes out under a new id", () =>
    story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: "Sam" })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      focused,
      Command.resolve(SendStep, failed(Intent.SaveProfile({ profile }), Problem.Unavailable())),
      focused,
      message(Message.ReceivedProgress({ progress: churnedAtProfile })),
      message(Message.ChangedDisplayName({ value: "Samuel" })),
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } })), focus),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    ),
  );

  it.effect("a frame that records a step with a lost reply settles it, so the next step goes out under a new id", () =>
    story(
      subject,
      given(loaded(needsTerms)),
      message(Message.ClickedAcceptTerms()),
      focused,
      Command.resolve(SendStep, failed(Intent.AcceptTerms(), Problem.Unavailable())),
      focused,
      message(Message.ReceivedProgress({ progress: ready })),
      focused,
      model((next) => {
        expect(next.action).toStrictEqual(Action.Idle());
      }),
      message(Message.ClickedSubmit()),
      Command.expectExact(send(Intent.Submit()), focus),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    ),
  );

  it.effect.each([
    {
      name: "terms recorded as ready",
      from: needsTerms,
      click: Message.ClickedAcceptTerms(),
      intent: Intent.AcceptTerms(),
      recorded: ready,
      recordedFocus: [],
    },
    {
      name: "submit recorded as finishing",
      from: ready,
      click: Message.ClickedSubmit(),
      intent: Intent.Submit(),
      recorded: finishing,
      recordedFocus: [],
    },
    {
      name: "submit recorded as completed",
      from: ready,
      click: Message.ClickedSubmit(),
      intent: Intent.Submit(),
      recorded: completed,
      recordedFocus: [focused],
    },
  ])(
    "a lost reply after the watch recorded its step leaves the step settled ($name)",
    ({ from, click, intent, recorded, recordedFocus }) =>
      story(
        subject,
        given(loaded(from)),
        message(click),
        focused,
        message(Message.ReceivedProgress({ progress: recorded })),
        ...recordedFocus,
        Command.resolve(SendStep, failed(intent, Problem.Unavailable())),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: recorded }),
            action: Action.Idle(),
          });
        }),
        expectNoOutMessage(),
      ),
  );

  it.effect(
    "a frame with an earlier profile does not record an edited one, so the edit's lost reply keeps its id",
    () => {
      const first = Intent.SaveProfile({ profile });
      const editing = Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } });

      return story(
        subject,
        given(loaded(needsProfile)),
        message(Message.ChangedDisplayName({ value: "Sam" })),
        message(Message.ChangedCountryCode({ value: "MT" })),
        message(Message.SubmittedProfileForm()),
        focused,
        Command.resolve(SendStep, failed(first, Problem.Unavailable())),
        focused,
        message(Message.ChangedDisplayName({ value: "Samuel" })),
        message(Message.SubmittedProfileForm()),
        Command.expectExact(send(editing), focus),
        focused,
        message(Message.ReceivedProgress({ progress: needsTerms })),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: needsTerms }),
            action: Action.Predicting({ intent: editing }),
          });
        }),
        Command.resolve(
          SendStep,
          Message.FailedStep({ intent: editing, problem: Problem.Unavailable(), commandId: editedId }),
        ),
        model((next) => {
          expect(next.action).toStrictEqual(Action.Unconfirmed({ intent: editing, commandId: editedId }));
        }),
        message(
          Message.ReceivedProgress({
            progress: { ...needsTerms, profile: { displayName: "Samuel", countryCode: "MT" } },
          }),
        ),
        model((next) => {
          expect(next.action).toStrictEqual(Action.Idle());
        }),
      );
    },
  );

  it.effect.each([
    { name: "ready", newer: ready },
    { name: "finishing", newer: finishing },
    { name: "completed", newer: completed },
  ])("a profile reply before a newer frame that skipped the saved profile settles the step ($name)", ({ newer }) => {
    const saving = Intent.SaveProfile({ profile: samuel });

    return story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: "Samuel" })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
      model((next) => {
        expect(next.action).toStrictEqual(Action.Confirming({ intent: saving }));
      }),
      message(Message.ReceivedProgress({ progress: newer })),
      focused,
      model((next) => {
        expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
          workflow: Workflow.Loaded({ progress: newer }),
          action: Action.Idle(),
        });
      }),
    );
  });

  it.effect.each([
    { name: "ready", newer: ready },
    { name: "finishing", newer: finishing },
    { name: "completed", newer: completed },
  ])(
    "a newer frame that skipped the saved profile ends its prediction but not its send, and the reply settles it ($name)",
    ({ newer }) => {
      const saving = Intent.SaveProfile({ profile: samuel });

      return story(
        subject,
        given(loaded(needsProfile)),
        message(Message.ChangedDisplayName({ value: "Samuel" })),
        message(Message.ChangedCountryCode({ value: "MT" })),
        message(Message.SubmittedProfileForm()),
        focused,
        message(Message.ReceivedProgress({ progress: newer })),
        focused,
        model((next) => {
          expect(next.action).toStrictEqual(Action.Sending({ intent: saving, recorded: false }));
        }),
        Command.resolve(SendStep, Message.SucceededStep()),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: newer }),
            action: Action.Idle(),
          });
        }),
      );
    },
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
    ({ newer, settled }) => {
      const saving = Intent.SaveProfile({ profile: samuel });

      return story(
        subject,
        given(loaded(needsProfile)),
        message(Message.ChangedDisplayName({ value: "Samuel" })),
        message(Message.ChangedCountryCode({ value: "MT" })),
        message(Message.SubmittedProfileForm()),
        focused,
        message(Message.ReceivedProgress({ progress: newer })),
        focused,
        Command.resolve(SendStep, failed(saving, Problem.Unavailable())),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: newer }),
            action: settled,
          });
        }),
        expectNoOutMessage(),
      );
    },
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
    ({ newer, settled }) => {
      const saving = Intent.SaveProfile({ profile: samuel });

      return story(
        subject,
        given(loaded(needsProfile)),
        message(Message.ChangedDisplayName({ value: "Samuel" })),
        message(Message.ChangedCountryCode({ value: "MT" })),
        message(Message.SubmittedProfileForm()),
        focused,
        Command.resolve(SendStep, failed(saving, Problem.Unavailable())),
        focused,
        message(Message.ReceivedProgress({ progress: newer })),
        focused,
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: newer }),
            action: settled,
          });
        }),
      );
    },
  );

  it.effect("a recorded step stays settled when a later frame from another device changes the profile", () => {
    const saving = Intent.SaveProfile({ profile });

    return story(
      subject,
      given(loaded(needsProfile)),
      message(Message.ChangedDisplayName({ value: "Sam" })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      focused,
      message(Message.ReceivedProgress({ progress: needsTerms })),
      message(Message.ReceivedProgress({ progress: { ...needsTerms, profile: samuel } })),
      model((next) => {
        expect(next.action).toStrictEqual(Action.Sending({ intent: saving, recorded: true }));
      }),
      Command.resolve(SendStep, failed(saving, Problem.Unavailable())),
      model((next) => {
        expect(next.action).toStrictEqual(Action.Idle());
      }),
    );
  });

  it.effect(
    "a rejected prediction rolls back to the watched step and shows why, until the watch shows a change",
    () => {
      const problem = Problem.StepNotAllowed({ step: "terms" });

      return story(
        subject,
        given(loaded(needsTerms)),
        message(Message.ClickedAcceptTerms()),
        focused,
        Command.resolve(SendStep, failed(Intent.AcceptTerms(), problem)),
        focused,
        Command.expectNone(),
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: needsTerms }),
            action: Action.Refused({ problem }),
          });
        }),
        message(Message.ReceivedProgress({ progress: finishing })),
        focused,
        model((next) => {
          expect({ workflow: next.workflow, action: next.action }).toStrictEqual({
            workflow: Workflow.Loaded({ progress: finishing }),
            action: Action.Idle(),
          });
        }),
        expectNoOutMessage(),
      );
    },
  );

  it.effect(
    "after submit, the watch takes the page from finishing to completed and focuses its heading, sending no step",
    () =>
      story(
        subject,
        given(loaded(needsTerms)),
        message(Message.ClickedAcceptTerms()),
        focused,
        message(Message.ReceivedProgress({ progress: ready })),
        Command.resolve(SendStep, Message.SucceededStep()),
        message(Message.ClickedSubmit()),
        Command.expectExact(send(Intent.Submit()), focus),
        focused,
        message(Message.ReceivedProgress({ progress: finishing })),
        Command.resolve(SendStep, Message.SucceededStep()),
        Command.expectNone(),
        model((next) => {
          expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: finishing }));
        }),
        message(Message.ReceivedProgress({ progress: completed })),
        Command.expectExact(focus),
        focused,
        model((next) => {
          expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: completed }));
        }),
      ),
  );

  it.effect("a reply that settles after a newer watched state leaves that state in place", () =>
    story(
      subject,
      given(loaded(needsTerms)),
      message(Message.ClickedAcceptTerms()),
      focused,
      message(Message.ReceivedProgress({ progress: ready })),
      message(Message.ReceivedProgress({ progress: finishing })),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: finishing }));
        expect(next.action).toStrictEqual(Action.Idle());
      }),
      message(Message.ClickedSubmit()),
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.StepNotAllowed({ step: "submit" }))),
      message(Message.ReceivedProgress({ progress: completed })),
      focused,
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: completed }));
        expect(next.action).toStrictEqual(Action.Idle());
      }),
    ),
  );

  it.effect("a churned workflow shows the step it stopped at, and taking that step resumes it", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ReceivedProgress({ progress: churnedAtTerms })),
      focused,
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: churnedAtTerms }));
        expect(next.displayName).toStrictEqual(Valid({ value: "Sam" }));
      }),
      message(Message.ClickedAcceptTerms()),
      Command.expectExact(send(Intent.AcceptTerms()), focus),
      focused,
      message(Message.ReceivedProgress({ progress: ready })),
      Command.resolve(SendStep, Message.SucceededStep()),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: ready }));
        expect(next.action).toStrictEqual(Action.Idle());
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect("a forbidden step keeps the page and shows why", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ClickedSubmit()),
      focused,
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.Forbidden())),
      focused,
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: ready }));
        expect(next.action).toStrictEqual(Action.Refused({ problem: Problem.Forbidden() }));
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect("a lost session is reported to the parent", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ClickedSubmit()),
      focused,
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.SignedOut())),
      expectOutMessage(OutMessage.LostSession()),
    ),
  );

  it.effect("a failed start stops the page and offers a retry that starts it again", () =>
    story(
      subject,
      given(initModel(userId)),
      message(Message.FailedStartOnboarding({ problem: Problem.Forbidden() })),
      focused,
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Failed({ problem: Problem.Forbidden() }));
      }),
      message(Message.ClickedRetry()),
      Command.expectExact(StartOnboarding({ userId })),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loading());
      }),
      message(Message.ReceivedProgress({ progress: ready })),
      focused,
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      model((next) => {
        expect(next.displayName).toStrictEqual(Valid({ value: "Sam" }));
      }),
    ),
  );

  it.effect("a start that fails after the watch has shown progress leaves the page running", () =>
    story(
      subject,
      given(modifyFields(initModel(userId), { workflow: () => Workflow.Failed({ problem: Problem.Unavailable() }) })),
      message(Message.ClickedRetry()),
      message(Message.ReceivedProgress({ progress: notStarted })),
      focused,
      Command.resolve(StartOnboarding, Message.FailedStartOnboarding({ problem: Problem.Unavailable() })),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: notStarted }));
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect("a start refused for a lost session after the watch has shown progress is reported to the parent", () =>
    story(
      subject,
      given(loaded(notStarted)),
      message(Message.FailedStartOnboarding({ problem: Problem.SignedOut() })),
      expectOutMessage(OutMessage.LostSession()),
    ),
  );

  it.effect.each([
    { name: "refused", problem: Problem.Forbidden() },
    { name: "out of reconnects", problem: Problem.Unavailable() },
  ])("a watch that ends $name stops the page, and a retry starts it again", ({ problem }) =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.FailedWatchProgress({ problem })),
      focused,
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Failed({ problem }));
      }),
      expectNoOutMessage(),
      message(Message.ClickedRetry()),
      Command.expectExact(StartOnboarding({ userId })),
      model((next) => {
        expect(next.workflow).toStrictEqual(Workflow.Loading());
      }),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
    ),
  );

  it.effect("a watch refused for a lost session is reported to the parent", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.FailedWatchProgress({ problem: Problem.SignedOut() })),
      expectOutMessage(OutMessage.LostSession()),
    ),
  );

  it.effect(
    "entering from the stop link sends one StopReminders beside the start, and a click while it runs sends no second",
    () =>
      story(
        subject,
        init(userId, true),
        Command.expectExact(StartOnboarding({ userId }), StopReminders({ userId })),
        message(Message.ClickedRetryStopReminders()),
        Command.expectExact(StartOnboarding({ userId }), StopReminders({ userId })),
        Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
        Command.resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms })),
        model((next) => {
          expect(next.reminderStop).toStrictEqual(ReminderStop.Stopped());
        }),
      ),
  );

  it.effect("the stop link reaching a page already open sends one stop, and again while it runs sends no second", () =>
    story(
      subject,
      given(loaded(needsTerms)),
      message(Message.InformedOfStopRemindersLink()),
      Command.expectExact(StopReminders({ userId })),
      model((next) => {
        expect(next.reminderStop).toStrictEqual(ReminderStop.Stopping());
      }),
      message(Message.InformedOfStopRemindersLink()),
      Command.resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms })),
      Command.expectNone(),
      model((next) => {
        expect(next.reminderStop).toStrictEqual(ReminderStop.Stopped());
      }),
    ),
  );

  it.effect("a stop's reply changes only the reminder notice, never the watched progress", () =>
    story(
      subject,
      given(modifyFields(loaded(needsTerms), { reminderStop: () => ReminderStop.Stopping() })),
      message(Message.SucceededStopReminders({ progress: ready })),
      model((next) => {
        expect(next.reminderStop).toStrictEqual(ReminderStop.Stopped());
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms }));
      }),
    ),
  );

  it.effect("entering without the stop link sends no StopReminders", () =>
    story(
      subject,
      init(userId, false),
      Command.expectExact(StartOnboarding({ userId })),
      model((next) => {
        expect(next.reminderStop).toStrictEqual(ReminderStop.NotAsked());
      }),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
    ),
  );

  it.effect("a failed stop offers a retry, which sends the stop again and confirms it", () =>
    story(
      subject,
      given(modifyFields(loaded(needsTerms), { reminderStop: () => ReminderStop.Stopping() })),
      message(Message.FailedStopReminders({ problem: Problem.Unavailable() })),
      model((next) => {
        expect(next.reminderStop).toStrictEqual(ReminderStop.Failed({ problem: Problem.Unavailable() }));
        expect(next.workflow).toStrictEqual(Workflow.Loaded({ progress: needsTerms }));
      }),
      message(Message.ClickedRetryStopReminders()),
      Command.expectExact(StopReminders({ userId })),
      message(Message.ClickedRetryStopReminders()),
      Command.resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms })),
      Command.expectNone(),
      model((next) => {
        expect(next.reminderStop).toStrictEqual(ReminderStop.Stopped());
      }),
      expectNoOutMessage(),
    ),
  );

  it.effect.each([
    { name: "finishing, not needed", progress: finishing, expected: ReminderStop.NotNeeded() },
    { name: "completed, not needed", progress: completed, expected: ReminderStop.NotNeeded() },
    { name: "churned, stopped", progress: churnedAtTerms, expected: ReminderStop.Stopped() },
  ])(
    "a stop answered with the workflow's progress says whether reminders were still due ($name)",
    ({ progress, expected }) =>
      story(
        subject,
        given(modifyFields(loaded(progress), { reminderStop: () => ReminderStop.Stopping() })),
        message(Message.SucceededStopReminders({ progress })),
        model((next) => {
          expect(next.reminderStop).toStrictEqual(expected);
        }),
      ),
  );

  it.effect("a stop refused for a lost session is reported to the parent", () =>
    story(
      subject,
      given(modifyFields(loaded(ready), { reminderStop: () => ReminderStop.Stopping() })),
      message(Message.FailedStopReminders({ problem: Problem.SignedOut() })),
      expectOutMessage(OutMessage.LostSession()),
    ),
  );
});

describe("an expired account case", () => {
  it.effect("drops the erased profile from the form and opens no step until the watch starts over", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ReceivedProgress({ progress: { ...finishing, accountWrite: "resolution-required", next: [] } })),
      focused,
      message(Message.ReceivedProgress({ progress: expired })),
      Command.expectExact(focus),
      focused,
      model((next) => {
        expect({ displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
          displayName: NotValidated({ value: "" }),
          countryCode: NotValidated({ value: "" }),
        });
      }),
      message(Message.ClickedSubmit()),
      message(Message.ClickedAcceptTerms()),
      message(Message.SubmittedProfileForm()),
      Command.expectNone(),
      message(Message.ReceivedProgress({ progress: notStarted })),
      Command.expectExact(focus),
      focused,
      model((next) => {
        expect({ workflow: next.workflow, action: next.action, displayName: next.displayName }).toStrictEqual({
          workflow: Workflow.Loaded({ progress: notStarted }),
          action: Action.Idle(),
          displayName: NotValidated({ value: "" }),
        });
      }),
    ),
  );

  it.effect("a reconnect that skips the expired frame still drops the erased profile from the form", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ReceivedProgress({ progress: { ...finishing, accountWrite: "resolution-required", next: [] } })),
      focused,
      message(Message.ReceivedProgress({ progress: notStarted })),
      focused,
      model((next) => {
        expect({ displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
          displayName: NotValidated({ value: "" }),
          countryCode: NotValidated({ value: "" }),
        });
      }),
    ),
  );

  it.effect("a retried watch that resumes after the erase drops the erased profile from the form", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ReceivedProgress({ progress: { ...finishing, accountWrite: "resolution-required", next: [] } })),
      focused,
      message(Message.FailedWatchProgress({ problem: Problem.Unavailable() })),
      focused,
      message(Message.ClickedRetry()),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      message(Message.ReceivedProgress({ progress: notStarted })),
      focused,
      model((next) => {
        expect({ displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
          displayName: NotValidated({ value: "" }),
          countryCode: NotValidated({ value: "" }),
        });
      }),
    ),
  );

  it.effect(
    "a retry whose start lands before the watch's first frame still drops the erased profile from the form",
    () =>
      story(
        subject,
        given(loaded(ready)),
        message(
          Message.ReceivedProgress({ progress: { ...finishing, accountWrite: "resolution-required", next: [] } }),
        ),
        focused,
        message(Message.FailedWatchProgress({ problem: Problem.Unavailable() })),
        focused,
        message(Message.ClickedRetry()),
        Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
        message(Message.ReceivedProgress({ progress: needsProfile })),
        focused,
        model((next) => {
          expect({ displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
            displayName: NotValidated({ value: "" }),
            countryCode: NotValidated({ value: "" }),
          });
        }),
      ),
  );

  it.effect("a reconnect after another device started over drops the erased profile from the form", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ReceivedProgress({ progress: { ...finishing, accountWrite: "resolution-required", next: [] } })),
      focused,
      message(Message.ReceivedProgress({ progress: needsProfile })),
      focused,
      model((next) => {
        expect({ displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
          displayName: NotValidated({ value: "" }),
          countryCode: NotValidated({ value: "" }),
        });
      }),
    ),
  );

  it.effect("a profile step whose reply was lost before the erase goes with the erased form", () => {
    const saving = Intent.SaveProfile({ profile: samuel });

    return story(
      subject,
      given(loaded(ready)),
      message(Message.ChangedDisplayName({ value: "Samuel" })),
      message(Message.SubmittedProfileForm()),
      focused,
      Command.resolve(SendStep, failed(saving, Problem.Unavailable())),
      focused,
      model((next) => {
        expect(next.action).toStrictEqual(Action.Unconfirmed({ intent: saving, commandId: sentId }));
      }),
      message(Message.ReceivedProgress({ progress: needsProfile })),
      focused,
      model((next) => {
        expect({ action: next.action, displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
          action: Action.Idle(),
          displayName: NotValidated({ value: "" }),
          countryCode: NotValidated({ value: "" }),
        });
      }),
      message(Message.ChangedDisplayName({ value: "Samuel" })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.SubmittedProfileForm()),
      Command.expectExact(send(saving), focus),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    );
  });

  it.effect("what the visitor types after the erase survives the frames that follow", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ReceivedProgress({ progress: { ...finishing, accountWrite: "resolution-required", next: [] } })),
      focused,
      message(Message.ReceivedProgress({ progress: notStarted })),
      focused,
      message(Message.ChangedDisplayName({ value: "Alex" })),
      message(Message.ReceivedProgress({ progress: needsProfile })),
      model((next) => {
        expect(next.displayName).toStrictEqual(Valid({ value: "Alex" }));
      }),
    ),
  );

  it.effect("a retried watch keeps a profile the visitor typed but never sent", () =>
    story(
      subject,
      given(loaded(notStarted)),
      message(Message.ChangedDisplayName({ value: "Sam" })),
      message(Message.ChangedCountryCode({ value: "MT" })),
      message(Message.FailedWatchProgress({ problem: Problem.Unavailable() })),
      focused,
      message(Message.ClickedRetry()),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      message(Message.ReceivedProgress({ progress: notStarted })),
      focused,
      model((next) => {
        expect({ displayName: next.displayName, countryCode: next.countryCode }).toStrictEqual({
          displayName: Valid({ value: "Sam" }),
          countryCode: Valid({ value: "MT" }),
        });
      }),
    ),
  );

  it.effect("a later not-started frame keeps what the visitor typed into the form", () =>
    story(
      subject,
      given(loaded(notStarted)),
      message(Message.ChangedDisplayName({ value: "Sam" })),
      message(Message.ReceivedProgress({ progress: notStarted })),
      model((next) => {
        expect(next.displayName).toStrictEqual(Valid({ value: "Sam" }));
      }),
    ),
  );

  it.effect("a submit predicted before the case expired stops deciding the screen, so its refusal opens nothing", () =>
    story(
      subject,
      given(loaded(ready)),
      message(Message.ClickedSubmit()),
      focused,
      message(Message.ReceivedProgress({ progress: expired })),
      focused,
      model((next) => {
        expect(next.action).toStrictEqual(Action.Sending({ intent: Intent.Submit(), recorded: false }));
      }),
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.StepNotAllowed({ step: "submit" }))),
      message(Message.ClickedSubmit()),
      Command.expectNone(),
    ),
  );
});
