import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as String from "effect/String";
import {
  Command,
  Subscription,
  change,
  click,
  expect,
  expectOutMessage,
  given,
  label,
  role,
  scene,
  selector,
  submit,
  text,
  type,
} from "foldkit/scene";
import { modifyFields } from "foldkit/struct";
import { describe } from "vitest";

import { it } from "@effect/vitest";

import { ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { ClientOnboardingState, toProgress } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

import { FocusScreenHeading, SCREEN_HEADING_ID, SendStep, StartOnboarding, StopReminders } from "./command.ts";
import { OnboardingBlock, layer } from "./index.ts";
import { initModel } from "./init.ts";
import { Message } from "./message.ts";
import { Intent, Problem, ReminderStop, Workflow } from "./model.ts";
import { OutMessage } from "./outMessage.ts";
import { subscriptions } from "./subscription.ts";
import { applyProgress } from "./update.ts";

const subject = { block: OnboardingBlock, layer };

const userId = UserId.make("u-sam");

const profile = { displayName: "Sam", countryCode: "MT" } as const;

const termsAcceptedAt = DateTime.makeUnsafe("2026-10-28T09:00:00Z");

const submittedAt = DateTime.makeUnsafe("2026-10-28T10:00:00Z");

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const needsTerms: Progress = { state: "in-progress", profile, next: ["profile", "terms"] };

const ready: Progress = { state: "in-progress", profile, termsAcceptedAt, next: ["profile", "submit"] };

const finishing: Progress = { state: "finishing", profile, termsAcceptedAt, submittedAt, next: ["submit"] };

const completed: Progress = { state: "completed", profile, termsAcceptedAt, submittedAt, next: [] };

const pendingAccount: Progress = { ...finishing, accountWrite: "pending" };

const resolutionRequired: Progress = { ...finishing, accountWrite: "resolution-required", next: [] };

const abandoned: Progress = { ...finishing, accountWrite: "abandoned", next: [] };

const churned = (progress: Progress): Progress => ({ ...progress, state: "churned" });

const loaded = (progress: Progress) => applyProgress(initModel(userId), progress);

const watchShows = (progress: Progress) =>
  Subscription.emit(subscriptions.progress, Message.ReceivedProgress({ progress }));

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const send = (intent: Intent, resend = Option.none<ClientCommandId>()) => SendStep({ userId, intent, resend });

const failed = (intent: Intent, problem: Problem) => Message.FailedStep({ intent, problem, commandId: sentId });

const focused = Command.resolve(FocusScreenHeading, Message.CompletedFocusScreenHeading());

const announcer = selector("#onboarding-announcer");

describe("onboarding view", () => {
  it.effect("walks from the profile form through the terms and submit, and the watch shows the dashboard", () =>
    scene(
      subject,
      given(loaded(needsProfile)),
      expect(role("heading", { name: "Tell us about you" })).toExist(),
      expect(announcer).toHaveText(""),
      expect(role("button", { name: "Continue" })).toBeDisabled(),
      type(label("Display name"), "Sam"),
      change(label("Country"), "MT"),
      submit(role("form")),
      focused,
      expect(role("heading", { name: "Accept the terms" })).toExist(),
      expect(role("button", { name: "I accept the terms" })).toBeDisabled(),
      Command.keepPending(send(Intent.SaveProfile({ profile }))),
      watchShows(needsTerms),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("button", { name: "I accept the terms" })).not.toBeDisabled(),
      click(role("button", { name: "I accept the terms" })),
      focused,
      Command.keepPending(send(Intent.AcceptTerms())),
      watchShows(ready),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(text("Malta")).toExist(),
      click(role("button", { name: "Finish onboarding" })),
      focused,
      Command.keepPending(send(Intent.Submit())),
      watchShows(finishing),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("heading", { name: "Finishing your account" })).toExist(),
      expect(announcer).toHaveText("We are setting up your account. This takes a moment."),
      Command.expectNone(),
      watchShows(completed),
      focused,
      expect(role("heading", { name: "Welcome, Sam!" })).toExist(),
      expect(announcer).toHaveText("Your onboarding is complete."),
      expect(text("2026-10-28")).toExist(),
    ),
  );

  it.effect("a 65-character display name is described as too long and keeps the form from saving", () =>
    scene(
      subject,
      given(loaded(needsProfile)),
      type(label("Display name"), String.repeat(65)("a")),
      change(label("Country"), "MT"),
      expect(label("Display name")).toHaveAccessibleDescription("Display name must be at most 64 characters"),
      expect(role("button", { name: "Continue" })).toBeDisabled(),
      submit(role("form")),
      Command.expectNone(),
      expect(role("heading", { name: "Tell us about you" })).toExist(),
    ),
  );

  it.effect("a profile reply before its frame keeps the terms closed until the watch records the profile", () =>
    scene(
      subject,
      given(loaded(needsProfile)),
      type(label("Display name"), "Sam"),
      change(label("Country"), "MT"),
      submit(role("form")),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("heading", { name: "Accept the terms" })).toExist(),
      expect(role("button", { name: "I accept the terms" })).toBeDisabled(),
      watchShows(needsProfile),
      expect(role("heading", { name: "Accept the terms" })).toExist(),
      expect(role("button", { name: "I accept the terms" })).toBeDisabled(),
      watchShows(needsTerms),
      expect(role("button", { name: "I accept the terms" })).not.toBeDisabled(),
      click(role("button", { name: "I accept the terms" })),
      focused,
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(text("Malta")).toExist(),
      Command.keepPending(send(Intent.AcceptTerms())),
      watchShows(ready),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("button", { name: "Finish onboarding" })).not.toBeDisabled(),
    ),
  );

  it.effect.each([
    { name: "profile", progress: needsProfile, heading: "Tell us about you" },
    { name: "terms", progress: needsTerms, heading: "Accept the terms" },
    { name: "submit", progress: ready, heading: "Ready to go" },
  ])("shows a churned workflow at the step it stopped at ($name)", ({ progress, heading }) =>
    scene(subject, given(loaded(churned(progress))), expect(role("heading", { name: heading })).toExist()),
  );

  it.effect.each([
    { name: "profile", shown: loaded(needsProfile), heading: "Tell us about you" },
    { name: "terms", shown: loaded(needsTerms), heading: "Accept the terms" },
    { name: "submit", shown: loaded(ready), heading: "Ready to go" },
    { name: "finishing", shown: loaded(finishing), heading: "Finishing your account" },
    { name: "completed", shown: loaded(completed), heading: "Welcome, Sam!" },
    {
      name: "failed",
      shown: modifyFields(initModel(userId), { workflow: () => Workflow.Failed({ problem: Problem.Unavailable() }) }),
      heading: "Something went wrong",
    },
  ])("the $name screen's heading is the target its focus Command moves to", ({ shown, heading }) =>
    scene(subject, given(shown), expect(role("heading", { name: heading })).toHaveId(SCREEN_HEADING_ID)),
  );

  it.effect("resumes a churned workflow from its step", () =>
    scene(
      subject,
      given(loaded(churned(needsTerms))),
      click(role("button", { name: "I accept the terms" })),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("heading", { name: "Ready to go" })).toExist(),
      watchShows(ready),
      expect(role("heading", { name: "Ready to go" })).toExist(),
    ),
  );

  it.effect("an accepted step shows the next screen at once, and the watch fills in what the server recorded", () =>
    scene(
      subject,
      given(loaded(needsTerms)),
      click(role("button", { name: "I accept the terms" })),
      focused,
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(text("Just now")).toExist(),
      expect(role("button", { name: "Finish onboarding" })).toBeDisabled(),
      Command.keepPending(send(Intent.AcceptTerms())),
      watchShows(ready),
      expect(text("Just now")).not.toExist(),
      expect(text("2026-10-28")).toExist(),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("button", { name: "Finish onboarding" })).not.toBeDisabled(),
    ),
  );

  it.effect("a refused prediction rolls back to the watched step and shows why", () =>
    scene(
      subject,
      given(loaded(needsTerms)),
      click(role("button", { name: "I accept the terms" })),
      focused,
      expect(role("heading", { name: "Ready to go" })).toExist(),
      Command.resolve(SendStep, failed(Intent.AcceptTerms(), Problem.StepNotAllowed({ step: "terms" }))),
      focused,
      expect(role("heading", { name: "Accept the terms" })).toExist(),
      expect(role("alert")).toHaveText("That step is no longer open. Here is your latest progress."),
    ),
  );

  it.effect("a lost reply shows the watched step with a notice, and taking the step again resends the same id", () =>
    scene(
      subject,
      given(loaded(ready)),
      click(role("button", { name: "Finish onboarding" })),
      focused,
      expect(role("heading", { name: "Finishing your account" })).toExist(),
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.Unavailable())),
      focused,
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(role("alert")).toHaveText("We could not confirm that step. Try it again in a moment."),
      click(role("button", { name: "Finish onboarding" })),
      Command.expectExact(send(Intent.Submit(), Option.some(sentId)), FocusScreenHeading()),
      focused,
      expect(role("heading", { name: "Finishing your account" })).toExist(),
      Command.keepPending(send(Intent.Submit(), Option.some(sentId))),
      watchShows(finishing),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("alert")).not.toExist(),
    ),
  );

  it.effect("a lost reply after the watch recorded the terms shows the recorded step without a notice", () =>
    scene(
      subject,
      given(loaded(needsTerms)),
      click(role("button", { name: "I accept the terms" })),
      focused,
      Command.keepPending(send(Intent.AcceptTerms())),
      watchShows(ready),
      Command.resolve(SendStep, failed(Intent.AcceptTerms(), Problem.Unavailable())),
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(role("alert")).not.toExist(),
      click(role("button", { name: "Finish onboarding" })),
      Command.expectExact(send(Intent.Submit()), FocusScreenHeading()),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    ),
  );

  it.effect("a lost submit reply after the watch recorded the submit shows the finishing screen without a notice", () =>
    scene(
      subject,
      given(loaded(ready)),
      click(role("button", { name: "Finish onboarding" })),
      focused,
      Command.keepPending(send(Intent.Submit())),
      watchShows(finishing),
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.Unavailable())),
      expect(role("heading", { name: "Finishing your account" })).toExist(),
      expect(role("alert")).not.toExist(),
    ),
  );

  it.effect(
    "a saved profile whose frame the watch skipped does not hide the completed workflow another device reached",
    () =>
      scene(
        subject,
        given(loaded(needsProfile)),
        type(label("Display name"), "Samuel"),
        change(label("Country"), "MT"),
        submit(role("form")),
        focused,
        Command.resolve(SendStep, Message.SucceededStep()),
        watchShows(completed),
        focused,
        expect(role("heading", { name: "Welcome, Sam!" })).toExist(),
      ),
  );

  it.effect.each([
    { name: "ready, reply first", newer: ready, heading: "Ready to go", reply: "before" },
    { name: "ready, frame first", newer: ready, heading: "Ready to go", reply: "after" },
    { name: "finishing, reply first", newer: finishing, heading: "Finishing your account", reply: "before" },
    { name: "finishing, frame first", newer: finishing, heading: "Finishing your account", reply: "after" },
    { name: "completed, reply first", newer: completed, heading: "Welcome, Sam!", reply: "before" },
    { name: "completed, frame first", newer: completed, heading: "Welcome, Sam!", reply: "after" },
  ])(
    "a watch that skipped the saved profile's frame shows the newer progress, whichever comes first, reply or frame ($name)",
    ({ newer, heading, reply }) => {
      const replyBeforeFrame = reply === "before" ? [Command.resolve(SendStep, Message.SucceededStep())] : [];

      const replyAfterFrame = reply === "after" ? [Command.resolve(SendStep, Message.SucceededStep())] : [];

      return scene(
        subject,
        given(loaded(needsProfile)),
        type(label("Display name"), "Samuel"),
        change(label("Country"), "MT"),
        submit(role("form")),
        focused,
        Command.keepPending(send(Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } }))),
        ...replyBeforeFrame,
        watchShows(newer),
        focused,
        ...replyAfterFrame,
        expect(role("heading", { name: heading })).toExist(),
        expect(role("alert")).not.toExist(),
      );
    },
  );

  it.effect("a watch that skipped the saved profile's frame and moved past it leaves the next step open", () =>
    scene(
      subject,
      given(loaded(needsProfile)),
      type(label("Display name"), "Samuel"),
      change(label("Country"), "MT"),
      submit(role("form")),
      focused,
      Command.keepPending(send(Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } }))),
      watchShows(ready),
      focused,
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(role("button", { name: "Finish onboarding" })).toBeDisabled(),
      Command.resolve(SendStep, Message.SucceededStep()),
      expect(role("button", { name: "Finish onboarding" })).not.toBeDisabled(),
      click(role("button", { name: "Finish onboarding" })),
      Command.expectExact(send(Intent.Submit()), FocusScreenHeading()),
      focused,
      Command.resolve(SendStep, Message.SucceededStep()),
    ),
  );

  it.effect("a start that fails after the watch has shown progress keeps the page, and the watch still moves it", () =>
    scene(
      subject,
      given(modifyFields(initModel(userId), { workflow: () => Workflow.Failed({ problem: Problem.Unavailable() }) })),
      click(role("button", { name: "Try again" })),
      Command.keepPending(StartOnboarding({ userId })),
      watchShows(ready),
      focused,
      Command.resolve(StartOnboarding, Message.FailedStartOnboarding({ problem: Problem.Unavailable() })),
      Subscription.expectActive(subscriptions.progress),
      expect(role("heading", { name: "Ready to go" })).toExist(),
      expect(role("alert")).not.toExist(),
      watchShows(finishing),
      focused,
      expect(role("heading", { name: "Finishing your account" })).toExist(),
    ),
  );

  it.effect.each([
    {
      name: "unavailable",
      problem: Problem.Unavailable(),
      shown: "Onboarding is unavailable right now. Try again in a moment.",
    },
    { name: "forbidden", problem: Problem.Forbidden(), shown: "This onboarding belongs to another account." },
  ])("a watch that ends $name shows why and a retry, which starts and watches again", ({ problem, shown }) =>
    scene(
      subject,
      given(loaded(ready)),
      Subscription.emit(subscriptions.progress, Message.FailedWatchProgress({ problem })),
      focused,
      Subscription.expectInactive(subscriptions.progress),
      expect(role("alert")).toHaveText(shown),
      click(role("button", { name: "Try again" })),
      Command.expectExact(StartOnboarding({ userId })),
      Subscription.expectActive(subscriptions.progress),
      expect(announcer).toHaveText("Loading your onboarding..."),
      Command.keepPending(StartOnboarding({ userId })),
      watchShows(ready),
      focused,
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      expect(role("heading", { name: "Ready to go" })).toExist(),
    ),
  );

  it.effect.each([
    {
      name: "step not allowed",
      problem: Problem.StepNotAllowed({ step: "submit" }),
      shown: "That step is no longer open. Here is your latest progress.",
    },
    { name: "forbidden", problem: Problem.Forbidden(), shown: "This onboarding belongs to another account." },
  ])("shows a refused submit as its message ($name)", ({ problem, shown }) =>
    scene(
      subject,
      given(loaded(ready)),
      click(role("button", { name: "Finish onboarding" })),
      focused,
      Command.resolve(SendStep, failed(Intent.Submit(), problem)),
      focused,
      expect(role("alert")).toHaveText(shown),
      expect(role("heading", { name: "Ready to go" })).toExist(),
    ),
  );

  it.effect("a page waiting for its first frame watches the workflow", () =>
    scene(
      subject,
      given(initModel(userId)),
      Subscription.expectActive(subscriptions.progress),
      expect(announcer).toHaveText("Loading your onboarding..."),
      expect(announcer).toHaveAttr("role", "status"),
    ),
  );

  it.effect("a failed start shows its message without a watch, and a retry watches again", () =>
    scene(
      subject,
      given(modifyFields(initModel(userId), { workflow: () => Workflow.Failed({ problem: Problem.Unavailable() }) })),
      expect(role("alert")).toHaveText("Onboarding is unavailable right now. Try again in a moment."),
      Subscription.expectInactive(subscriptions.progress),
      click(role("button", { name: "Try again" })),
      Command.expectExact(StartOnboarding({ userId })),
      Subscription.expectActive(subscriptions.progress),
      Command.resolve(StartOnboarding, Message.SucceededStartOnboarding()),
      expect(announcer).toHaveText("Loading your onboarding..."),
    ),
  );

  it.effect("a stop in flight shows that reminders are being turned off, above the page", () =>
    scene(
      subject,
      given(modifyFields(loaded(needsProfile), { reminderStop: () => ReminderStop.Stopping() })),
      expect(text("Turning off reminder emails...")).toHaveAttr("role", "status"),
      expect(role("heading", { name: "Tell us about you" })).toExist(),
    ),
  );

  it.effect.each([
    {
      name: "stopped",
      progress: needsTerms,
      reminderStop: ReminderStop.Stopped(),
      shown: "Reminder emails are off. You can still finish onboarding whenever you like.",
    },
    {
      name: "finishing, not needed",
      progress: finishing,
      reminderStop: ReminderStop.NotNeeded(),
      shown: "You have already submitted your onboarding, so there are no reminder emails to turn off.",
    },
    {
      name: "completed, not needed",
      progress: completed,
      reminderStop: ReminderStop.NotNeeded(),
      shown: "You have already submitted your onboarding, so there are no reminder emails to turn off.",
    },
  ])("shows the answer to a stop without an error ($name)", ({ progress, reminderStop, shown }) =>
    scene(
      subject,
      given(modifyFields(loaded(progress), { reminderStop: () => reminderStop })),
      expect(text(shown)).toExist(),
      expect(role("alert")).not.toExist(),
    ),
  );

  it.effect("a failed stop shows why and retries until it works", () =>
    scene(
      subject,
      given(
        modifyFields(loaded(needsTerms), {
          reminderStop: () => ReminderStop.Failed({ problem: Problem.Unavailable() }),
        }),
      ),
      expect(role("alert")).toContainText(
        "We could not turn off reminder emails. Onboarding is unavailable right now. Try again in a moment.",
      ),
      click(role("button", { name: "Try again" })),
      Command.expectExact(StopReminders({ userId })),
      expect(text("Turning off reminder emails...")).toHaveAttr("role", "status"),
      Command.resolve(StopReminders, Message.FailedStopReminders({ problem: Problem.Forbidden() })),
      expect(role("alert")).toContainText(
        "We could not turn off reminder emails. This onboarding belongs to another account.",
      ),
      click(role("button", { name: "Try again" })),
      Command.resolve(StopReminders, Message.SucceededStopReminders({ progress: needsTerms })),
      expect(text("Reminder emails are off. You can still finish onboarding whenever you like.")).toHaveAttr(
        "role",
        "status",
      ),
      expect(role("alert")).not.toExist(),
      expect(role("heading", { name: "Accept the terms" })).toExist(),
    ),
  );
});

describe("account setup outcomes", () => {
  const waiting = "We are setting up your account. This takes a moment.";

  const needsAttention =
    "Your onboarding is saved, but we could not finish setting up your account. It is on hold until the problem is resolved, and this page updates when it is.";

  const stopped = "Your onboarding is saved, but setting up your account has stopped and will not continue on its own.";

  it.effect("a finishing frame without an account write, or with a pending one, keeps the waiting screen", () =>
    scene(
      subject,
      given(loaded(finishing)),
      expect(role("heading", { name: "Finishing your account" })).toExist(),
      expect(announcer).toHaveText(waiting),
      watchShows(pendingAccount),
      Command.expectNone(),
      expect(role("heading", { name: "Finishing your account" })).toExist(),
      expect(announcer).toHaveText(waiting),
    ),
  );

  it.effect(
    "an account that needs resolution shows a lasting notice and keeps watching, and later frames return to waiting and the dashboard",
    () =>
      scene(
        subject,
        given(loaded(finishing)),
        watchShows(resolutionRequired),
        focused,
        expect(role("heading", { name: "Your account setup needs attention" })).toExist(),
        expect(text(needsAttention)).toExist(),
        expect(announcer).toHaveText(needsAttention),
        expect(role("alert")).not.toExist(),
        expect(role("button")).not.toExist(),
        Command.expectNone(),
        Subscription.expectActive(subscriptions.progress),
        watchShows(resolutionRequired),
        Command.expectNone(),
        expect(role("heading", { name: "Your account setup needs attention" })).toExist(),
        watchShows(pendingAccount),
        focused,
        expect(role("heading", { name: "Finishing your account" })).toExist(),
        expect(announcer).toHaveText(waiting),
        watchShows(completed),
        focused,
        expect(role("heading", { name: "Welcome, Sam!" })).toExist(),
      ),
  );

  it.effect(
    "an abandoned account setup says it stopped, sends nothing and keeps watching, so a later frame still replaces it",
    () =>
      scene(
        subject,
        given(loaded(resolutionRequired)),
        watchShows(abandoned),
        focused,
        expect(role("heading", { name: "Account setup stopped" })).toExist(),
        expect(text(stopped)).toExist(),
        expect(announcer).toHaveText(stopped),
        expect(role("alert")).not.toExist(),
        expect(role("button")).not.toExist(),
        Command.expectNone(),
        Subscription.expectActive(subscriptions.progress),
        watchShows(completed),
        focused,
        expect(role("heading", { name: "Welcome, Sam!" })).toExist(),
      ),
  );

  it.effect(
    "a submit whose watch reaches a resolution notice before its reply keeps the notice when the reply lands",
    () =>
      scene(
        subject,
        given(loaded(ready)),
        click(role("button", { name: "Finish onboarding" })),
        focused,
        Command.keepPending(send(Intent.Submit())),
        expect(role("heading", { name: "Finishing your account" })).toExist(),
        watchShows(resolutionRequired),
        focused,
        expect(role("heading", { name: "Your account setup needs attention" })).toExist(),
        Command.resolve(SendStep, Message.SucceededStep()),
        Command.expectNone(),
        expect(role("heading", { name: "Your account setup needs attention" })).toExist(),
        expect(role("alert")).not.toExist(),
      ),
  );

  it.effect(
    "a submit reply before its frame shows the waiting prediction only until the watch shows the abandoned notice",
    () =>
      scene(
        subject,
        given(loaded(ready)),
        click(role("button", { name: "Finish onboarding" })),
        focused,
        Command.resolve(SendStep, Message.SucceededStep()),
        expect(role("heading", { name: "Finishing your account" })).toExist(),
        watchShows(abandoned),
        focused,
        expect(role("heading", { name: "Account setup stopped" })).toExist(),
        Command.expectNone(),
      ),
  );

  it.effect("a lost submit reply after the watch showed an abandoned setup leaves the notice without a warning", () =>
    scene(
      subject,
      given(loaded(ready)),
      click(role("button", { name: "Finish onboarding" })),
      focused,
      Command.keepPending(send(Intent.Submit())),
      watchShows(abandoned),
      focused,
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.Unavailable())),
      expect(role("heading", { name: "Account setup stopped" })).toExist(),
      expect(role("alert")).not.toExist(),
      Command.expectNone(),
    ),
  );

  it.effect("a submit refused after the watch moved past the notice to completion leaves the dashboard", () =>
    scene(
      subject,
      given(loaded(ready)),
      click(role("button", { name: "Finish onboarding" })),
      focused,
      Command.keepPending(send(Intent.Submit())),
      watchShows(resolutionRequired),
      focused,
      watchShows(completed),
      focused,
      Command.resolve(SendStep, failed(Intent.Submit(), Problem.StepNotAllowed({ step: "submit" }))),
      expect(role("heading", { name: "Welcome, Sam!" })).toExist(),
      expect(role("heading", { name: "Your account setup needs attention" })).not.toExist(),
      Command.expectNone(),
    ),
  );
});

describe("a deleted account", () => {
  it.effect("a watch that sees the account deleted leaves the page for the deleted notice, not the expired one", () =>
    scene(
      subject,
      given(loaded(ready)),
      Subscription.emit(subscriptions.progress, Message.ReceivedDeletion()),
      expectOutMessage(OutMessage.DeletedAccount()),
      expect(role("heading", { name: "Your onboarding has expired" })).not.toExist(),
      Command.expectNone(),
    ),
  );
});

describe("an expired account case", () => {
  const expiredNotice =
    "We are removing the onboarding details you gave us, your display name and country. Your account stays. You can start onboarding again soon, and this page updates when you can.";

  const remindersOff = "Reminder emails are off. You can still finish onboarding whenever you like.";

  const expired = toProgress(
    ClientOnboardingState.cases.Expired.make({
      reminders: "active",
      expiredAt: DateTime.makeUnsafe("2026-11-27T10:00:00Z"),
      caseOpenedAt: DateTime.makeUnsafe("2026-10-28T10:00:00Z"),
      erasedThrough: ErasedThrough.make(9),
    }),
  );

  const notStarted: Progress = { state: "not-started", next: ["profile"] };

  it.effect("shows a notice with no step while the case is erased, then the watch opens an empty profile form", () =>
    scene(
      subject,
      given(loaded(ready)),
      watchShows(resolutionRequired),
      focused,
      watchShows(expired),
      focused,
      expect(role("heading", { name: "Your onboarding has expired" })).toExist(),
      expect(text(expiredNotice)).toExist(),
      expect(announcer).toHaveText(expiredNotice),
      expect(role("form")).not.toExist(),
      expect(role("button")).not.toExist(),
      expect(role("alert")).not.toExist(),
      Command.expectNone(),
      Subscription.expectActive(subscriptions.progress),
      watchShows(notStarted),
      focused,
      expect(role("heading", { name: "Tell us about you" })).toExist(),
      expect(label("Display name")).toHaveValue(""),
      expect(role("button", { name: "Continue" })).toBeDisabled(),
      expect(announcer).toHaveText(""),
    ),
  );

  it.effect("a stop answered while the case is erased confirms it without offering to finish onboarding", () =>
    scene(
      subject,
      given(modifyFields(loaded(expired), { reminderStop: () => ReminderStop.Stopped() })),
      expect(text("Reminder emails are off.")).toHaveAttr("role", "status"),
      expect(text(remindersOff)).not.toExist(),
      expect(role("heading", { name: "Your onboarding has expired" })).toExist(),
      watchShows(notStarted),
      focused,
      expect(text(remindersOff)).toHaveAttr("role", "status"),
    ),
  );

  it.effect(
    "a submit in flight when the case expires shows the notice, and its refusal leaves it until the watch moves on",
    () =>
      scene(
        subject,
        given(loaded(ready)),
        click(role("button", { name: "Finish onboarding" })),
        focused,
        Command.keepPending(send(Intent.Submit())),
        expect(role("heading", { name: "Finishing your account" })).toExist(),
        watchShows(expired),
        focused,
        expect(role("heading", { name: "Your onboarding has expired" })).toExist(),
        Command.resolve(SendStep, failed(Intent.Submit(), Problem.StepNotAllowed({ step: "submit" }))),
        expect(role("heading", { name: "Your onboarding has expired" })).toExist(),
        expect(role("button")).not.toExist(),
        Command.expectNone(),
        watchShows(notStarted),
        focused,
        expect(role("heading", { name: "Tell us about you" })).toExist(),
        expect(role("alert")).not.toExist(),
      ),
  );
});
