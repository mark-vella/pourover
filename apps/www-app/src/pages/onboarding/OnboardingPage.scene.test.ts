import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Option from "effect/Option";
import * as String from "effect/String";
import * as HtmlCommand from "effect/ui/html/HtmlCommand";
import * as HtmlLocator from "effect/ui/html/testing/HtmlLocator";
import * as HtmlScene from "effect/ui/html/testing/HtmlScene";
import * as Subscription from "effect/ui/Subscription";
import * as Locator from "effect/ui/testing/Locator";
import * as UiStruct from "effect/ui/UiStruct";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import { ErasedThrough } from "@pourover/onboarding/Client/AccountCase";
import { ClientOnboardingState, toProgress } from "@pourover/onboarding/Client/ClientOnboardingState";
import { ClientCommandId } from "@pourover/onboarding/ClientCommandId";
import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

import { LoggedInRoute } from "../../routes.ts";
import * as OnboardingCommand from "./command.ts";
import { OnboardingPageMessage as Message, OnboardingPageEvents } from "./message.ts";
import * as Model from "./model.ts";
import { OnboardingPageNoDeps } from "./OnboardingPage.ts";
import { applyProgress } from "./update.ts";

const { label, role } = HtmlLocator;

const userId = UserId.make("u-sam");

const scene = HtmlScene.make(OnboardingPageNoDeps, { initialRoute: LoggedInRoute.Onboarding(), userId });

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

const initial = Model.initModel(userId, LoggedInRoute.Onboarding());

const loaded = (progress: Progress) => applyProgress(initial, progress);

const stoppedPage: Model.OnboardingPageModel = UiStruct.evolve(initial, {
  workflow: Model.Workflow.Failed({ problem: Model.Problem.Unavailable() }),
});

const watchKey = Subscription.keyOf("WatchClientProgress", userId);

const watchShows = (progress: Progress) => Message.ReceivedProgress({ progress });

const sentId = ClientCommandId.make("u-sam:0f8b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d");

const send = (intent: Model.Intent, maybeResend = Option.none<ClientCommandId>()) =>
  OnboardingCommand.SendStep.make({ userId, intent, resend: maybeResend });

const failed = (intent: Model.Intent, problem: Model.Problem) =>
  Message.FailedStep({ intent, problem, commandId: sentId });

const focus = HtmlCommand.Focus.make({ ref: OnboardingCommand.ScreenHeading });

const focused = <S extends HtmlScene.Steps.Any>(s: S): S => s.resolve(focus, { found: true });

const watching = <S extends HtmlScene.Steps.Any>(s: S): S =>
  s.check((ctx) => expect(ctx.subscriptions()).toContain(watchKey));

const notWatching = <S extends HtmlScene.Steps.Any>(s: S): S =>
  s.check((ctx) => expect(ctx.subscriptions()).not.toContain(watchKey));

const announcer = Locator.attr("id", "onboarding-announcer");

// `@pourover/ui-www`'s Button marks a disabled button with `aria-disabled`, as the app's buttons did before Effect UI;
// `toBeDisabled` reads only the `disabled` attribute and a disabled fieldset.
const ariaDisabled = "aria-disabled";

it.effect("walks from the profile form through the terms and submit, and the watch shows the dashboard", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .expect(role("heading", { name: "Tell us about you" }))
        .toExist()
        .expect(announcer)
        .toHaveText("")
        .expect(role("button", { name: "Continue" }))
        .toHaveAttribute(ariaDisabled, "true")
        .type(label("Display name"), "Sam")
        .change(label("Country"), "MT")
        .submit(role("form"))
        .pipe(focused)
        .expect(role("heading", { name: "Accept the terms" }))
        .toExist()
        .expect(role("button", { name: "I accept the terms" }))
        .toHaveAttribute(ariaDisabled, "true")
        .keepPending(send(Model.Intent.SaveProfile({ profile })))
        .subscription(watchKey, watchShows(needsTerms))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("button", { name: "I accept the terms" }))
        .toHaveAttribute(ariaDisabled, false)
        .click(role("button", { name: "I accept the terms" }))
        .pipe(focused)
        .keepPending(send(Model.Intent.AcceptTerms()))
        .subscription(watchKey, watchShows(ready))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(Locator.text("Malta"))
        .toExist()
        .click(role("button", { name: "Finish onboarding" }))
        .pipe(focused)
        .keepPending(send(Model.Intent.Submit()))
        .subscription(watchKey, watchShows(finishing))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("heading", { name: "Finishing your account" }))
        .toExist()
        .expect(announcer)
        .toHaveText("We are setting up your account. This takes a moment.")
        .expectNone()
        .subscription(watchKey, watchShows(completed))
        .pipe(focused)
        .expect(role("heading", { name: "Welcome, Sam!" }))
        .toExist()
        .expect(announcer)
        .toHaveText("Your onboarding is complete.")
        .expect(Locator.text("2026-10-28"))
        .toExist(),
    ),
  ),
);

it.effect("a 65-character display name is described as too long and keeps the form from saving", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .type(label("Display name"), Function.pipe("a", String.repeat(65)))
        .change(label("Country"), "MT")
        .expect(label("Display name"))
        .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": "display-name-description" })
        .expect(Locator.attr("id", "display-name-description"))
        .toHaveText("Display name must be at most 64 characters")
        .expect(role("button", { name: "Continue" }))
        .toHaveAttribute(ariaDisabled, "true")
        .submit(role("form"))
        .expectNone()
        .expect(role("heading", { name: "Tell us about you" }))
        .toExist(),
    ),
  ),
);

it.effect("a blank display name is described as required, and a name that fits shows no error", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .type(label("Display name"), "   ")
        .expect(label("Display name"))
        .toHaveAttributes({ "aria-invalid": "true", "aria-describedby": "display-name-description" })
        .expect(Locator.attr("id", "display-name-description"))
        .toHaveText("Display name is required")
        .type(label("Display name"), "Sam")
        .expect(label("Display name"))
        .toHaveAttributes({ "aria-invalid": false, "aria-describedby": false })
        .expect(Locator.attr("id", "display-name-description"))
        .toBeAbsent(),
    ),
  ),
);

it.effect("a profile reply before its frame keeps the terms closed until the watch records the profile", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .type(label("Display name"), "Sam")
        .change(label("Country"), "MT")
        .submit(role("form"))
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("heading", { name: "Accept the terms" }))
        .toExist()
        .expect(role("button", { name: "I accept the terms" }))
        .toHaveAttribute(ariaDisabled, "true")
        .subscription(watchKey, watchShows(needsProfile))
        .expect(role("heading", { name: "Accept the terms" }))
        .toExist()
        .expect(role("button", { name: "I accept the terms" }))
        .toHaveAttribute(ariaDisabled, "true")
        .subscription(watchKey, watchShows(needsTerms))
        .expect(role("button", { name: "I accept the terms" }))
        .toHaveAttribute(ariaDisabled, false)
        .click(role("button", { name: "I accept the terms" }))
        .pipe(focused)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(Locator.text("Malta"))
        .toExist()
        .keepPending(send(Model.Intent.AcceptTerms()))
        .subscription(watchKey, watchShows(ready))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("button", { name: "Finish onboarding" }))
        .toHaveAttribute(ariaDisabled, false),
    ),
  ),
);

it.effect.each([
  { name: "profile", progress: needsProfile, heading: "Tell us about you" },
  { name: "terms", progress: needsTerms, heading: "Accept the terms" },
  { name: "submit", progress: ready, heading: "Ready to go" },
])("shows a churned workflow at the step it stopped at ($name)", (entry) =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(churned(entry.progress)))
        .expect(role("heading", { name: entry.heading }))
        .toExist(),
    ),
  ),
);

it.effect.each([
  { name: "profile", shown: loaded(needsProfile), heading: "Tell us about you" },
  { name: "terms", shown: loaded(needsTerms), heading: "Accept the terms" },
  { name: "submit", shown: loaded(ready), heading: "Ready to go" },
  { name: "finishing", shown: loaded(finishing), heading: "Finishing your account" },
  { name: "completed", shown: loaded(completed), heading: "Welcome, Sam!" },
  { name: "failed", shown: stoppedPage, heading: "Something went wrong" },
])("the $name screen's heading is the target its focus Command moves to", (entry) =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(entry.shown)
        .expect(role("heading", { name: entry.heading }))
        .toHaveAttribute("id", OnboardingCommand.SCREEN_HEADING_ID),
    ),
  ),
);

it.effect("resumes a churned workflow from its step", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(churned(needsTerms)))
        .click(role("button", { name: "I accept the terms" }))
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .subscription(watchKey, watchShows(ready))
        .expect(role("heading", { name: "Ready to go" }))
        .toExist(),
    ),
  ),
);

it.effect("an accepted step shows the next screen at once, and the watch fills in what the server recorded", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsTerms))
        .click(role("button", { name: "I accept the terms" }))
        .pipe(focused)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(Locator.text("Just now"))
        .toExist()
        .expect(role("button", { name: "Finish onboarding" }))
        .toHaveAttribute(ariaDisabled, "true")
        .keepPending(send(Model.Intent.AcceptTerms()))
        .subscription(watchKey, watchShows(ready))
        .expect(Locator.text("Just now"))
        .toBeAbsent()
        .expect(Locator.text("2026-10-28"))
        .toExist()
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("button", { name: "Finish onboarding" }))
        .toHaveAttribute(ariaDisabled, false),
    ),
  ),
);

it.effect("a refused prediction rolls back to the watched step and shows why", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsTerms))
        .click(role("button", { name: "I accept the terms" }))
        .pipe(focused)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .resolve(
          OnboardingCommand.SendStep,
          failed(Model.Intent.AcceptTerms(), Model.Problem.StepNotAllowed({ step: "terms" })),
        )
        .pipe(focused)
        .expect(role("heading", { name: "Accept the terms" }))
        .toExist()
        .expect(role("alert"))
        .toHaveText("That step is no longer open. Here is your latest progress."),
    ),
  ),
);

it.effect("a lost reply shows the watched step with a notice, and taking the step again resends the same id", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .click(role("button", { name: "Finish onboarding" }))
        .pipe(focused)
        .expect(role("heading", { name: "Finishing your account" }))
        .toExist()
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.Submit(), Model.Problem.Unavailable()))
        .pipe(focused)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(role("alert"))
        .toHaveText("We could not confirm that step. Try it again in a moment.")
        .click(role("button", { name: "Finish onboarding" }))
        .expectExact(send(Model.Intent.Submit(), Option.some(sentId)), focus)
        .pipe(focused)
        .expect(role("heading", { name: "Finishing your account" }))
        .toExist()
        .keepPending(send(Model.Intent.Submit(), Option.some(sentId)))
        .subscription(watchKey, watchShows(finishing))
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("alert"))
        .toBeAbsent(),
    ),
  ),
);

it.effect("a lost reply after the watch recorded the terms shows the recorded step without a notice", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsTerms))
        .click(role("button", { name: "I accept the terms" }))
        .pipe(focused)
        .keepPending(send(Model.Intent.AcceptTerms()))
        .subscription(watchKey, watchShows(ready))
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.AcceptTerms(), Model.Problem.Unavailable()))
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(role("alert"))
        .toBeAbsent()
        .click(role("button", { name: "Finish onboarding" }))
        .expectExact(send(Model.Intent.Submit()), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep()),
    ),
  ),
);

it.effect("a lost submit reply after the watch recorded the submit shows the finishing screen without a notice", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .click(role("button", { name: "Finish onboarding" }))
        .pipe(focused)
        .keepPending(send(Model.Intent.Submit()))
        .subscription(watchKey, watchShows(finishing))
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.Submit(), Model.Problem.Unavailable()))
        .expect(role("heading", { name: "Finishing your account" }))
        .toExist()
        .expect(role("alert"))
        .toBeAbsent(),
    ),
  ),
);

it.effect(
  "a saved profile whose frame the watch skipped does not hide the completed workflow another device reached",
  () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(needsProfile))
          .type(label("Display name"), "Samuel")
          .change(label("Country"), "MT")
          .submit(role("form"))
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
          .subscription(watchKey, watchShows(completed))
          .pipe(focused)
          .expect(role("heading", { name: "Welcome, Sam!" }))
          .toExist(),
      ),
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
  (entry) =>
    scene.pipe(
      Effect.map((s) => {
        s.given(loaded(needsProfile))
          .type(label("Display name"), "Samuel")
          .change(label("Country"), "MT")
          .submit(role("form"))
          .pipe(focused)
          .keepPending(send(Model.Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } })));

        if (entry.reply === "before") {
          s.resolve(OnboardingCommand.SendStep, Message.SucceededStep());
        }

        s.subscription(watchKey, watchShows(entry.newer)).pipe(focused);

        if (entry.reply === "after") {
          s.resolve(OnboardingCommand.SendStep, Message.SucceededStep());
        }

        s.expect(role("heading", { name: entry.heading }))
          .toExist()
          .expect(role("alert"))
          .toBeAbsent();
      }),
    ),
);

it.effect("a watch that skipped the saved profile's frame and moved past it leaves the next step open", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(needsProfile))
        .type(label("Display name"), "Samuel")
        .change(label("Country"), "MT")
        .submit(role("form"))
        .pipe(focused)
        .keepPending(send(Model.Intent.SaveProfile({ profile: { displayName: "Samuel", countryCode: "MT" } })))
        .subscription(watchKey, watchShows(ready))
        .pipe(focused)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(role("button", { name: "Finish onboarding" }))
        .toHaveAttribute(ariaDisabled, "true")
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
        .expect(role("button", { name: "Finish onboarding" }))
        .toHaveAttribute(ariaDisabled, false)
        .click(role("button", { name: "Finish onboarding" }))
        .expectExact(send(Model.Intent.Submit()), focus)
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, Message.SucceededStep()),
    ),
  ),
);

it.effect("a start that fails after the watch has shown progress keeps the page, and the watch still moves it", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(stoppedPage)
        .click(role("button", { name: "Try again" }))
        .keepPending(OnboardingCommand.StartOnboarding)
        .subscription(watchKey, watchShows(ready))
        .pipe(focused)
        .fail(OnboardingCommand.StartOnboarding, Model.Problem.Unavailable())
        .pipe(watching)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist()
        .expect(role("alert"))
        .toBeAbsent()
        .subscription(watchKey, watchShows(finishing))
        .pipe(focused)
        .expect(role("heading", { name: "Finishing your account" }))
        .toExist(),
    ),
  ),
);

it.effect("the watch runs only while the page holds the onboarding route", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(needsTerms), { route: LoggedInRoute.Account() }))
        .pipe(notWatching)
        .subscription("effect/ui/Router", Message.ChangedRoute({ route: LoggedInRoute.Onboarding() }))
        .pipe(watching)
        .subscription("effect/ui/Router", Message.ChangedRoute({ route: LoggedInRoute.Account() }))
        .pipe(notWatching),
    ),
  ),
);

it.effect.each([
  {
    name: "unavailable",
    problem: Model.Problem.Unavailable(),
    shown: "Onboarding is unavailable right now. Try again in a moment.",
  },
  { name: "forbidden", problem: Model.Problem.Forbidden(), shown: "This onboarding belongs to another account." },
])("a watch that ends $name shows why and a retry, which starts and watches again", (entry) =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .subscription(watchKey, Message.FailedWatchProgress({ problem: entry.problem }))
        .pipe(focused, notWatching)
        .expect(role("alert"))
        .toHaveText(entry.shown)
        .click(role("button", { name: "Try again" }))
        .expectExact(OnboardingCommand.startOnboarding(userId))
        .pipe(watching)
        .expect(announcer)
        .toHaveText("Loading your onboarding...")
        .keepPending(OnboardingCommand.StartOnboarding)
        .subscription(watchKey, watchShows(ready))
        .pipe(focused)
        .resolve(OnboardingCommand.StartOnboarding, undefined)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist(),
    ),
  ),
);

it.effect.each([
  {
    name: "step not allowed",
    problem: Model.Problem.StepNotAllowed({ step: "submit" }),
    shown: "That step is no longer open. Here is your latest progress.",
  },
  { name: "forbidden", problem: Model.Problem.Forbidden(), shown: "This onboarding belongs to another account." },
])("shows a refused submit as its message ($name)", (entry) =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(loaded(ready))
        .click(role("button", { name: "Finish onboarding" }))
        .pipe(focused)
        .resolve(OnboardingCommand.SendStep, failed(Model.Intent.Submit(), entry.problem))
        .pipe(focused)
        .expect(role("alert"))
        .toHaveText(entry.shown)
        .expect(role("heading", { name: "Ready to go" }))
        .toExist(),
    ),
  ),
);

it.effect("a page waiting for its first frame watches the workflow", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(initial)
        .pipe(watching)
        .expect(announcer)
        .toHaveText("Loading your onboarding...")
        .expect(announcer)
        .toHaveAttribute("role", "status"),
    ),
  ),
);

it.effect("a failed start shows its message without a watch, and a retry watches again", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(stoppedPage)
        .expect(role("alert"))
        .toHaveText("Onboarding is unavailable right now. Try again in a moment.")
        .pipe(notWatching)
        .click(role("button", { name: "Try again" }))
        .expectExact(OnboardingCommand.startOnboarding(userId))
        .pipe(watching)
        .resolve(OnboardingCommand.StartOnboarding, undefined)
        .expect(announcer)
        .toHaveText("Loading your onboarding..."),
    ),
  ),
);

it.effect("a stop in flight shows that reminders are being turned off, above the page", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(needsProfile), { reminderStop: Model.ReminderStop.Stopping() }))
        .expect(Locator.text("Turning off reminder emails..."))
        .toHaveAttribute("role", "status")
        .expect(role("heading", { name: "Tell us about you" }))
        .toExist(),
    ),
  ),
);

it.effect.each([
  {
    name: "stopped",
    progress: needsTerms,
    reminderStop: Model.ReminderStop.Stopped(),
    shown: "Reminder emails are off. You can still finish onboarding whenever you like.",
  },
  {
    name: "finishing, not needed",
    progress: finishing,
    reminderStop: Model.ReminderStop.NotNeeded(),
    shown: "You have already submitted your onboarding, so there are no reminder emails to turn off.",
  },
  {
    name: "completed, not needed",
    progress: completed,
    reminderStop: Model.ReminderStop.NotNeeded(),
    shown: "You have already submitted your onboarding, so there are no reminder emails to turn off.",
  },
])("shows the answer to a stop without an error ($name)", (entry) =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(UiStruct.evolve(loaded(entry.progress), { reminderStop: entry.reminderStop }))
        .expect(Locator.text(entry.shown))
        .toHaveAttribute("role", "status")
        .expect(role("alert"))
        .toBeAbsent(),
    ),
  ),
);

it.effect("a failed stop shows why and retries until it works", () =>
  scene.pipe(
    Effect.map((s) =>
      s
        .given(
          UiStruct.evolve(loaded(needsTerms), {
            reminderStop: Model.ReminderStop.Failed({ problem: Model.Problem.Unavailable() }),
          }),
        )
        .expect(role("alert"))
        .toHaveText(
          /We could not turn off reminder emails\. Onboarding is unavailable right now\. Try again in a moment\./u,
        )
        .click(role("button", { name: "Try again" }))
        .expectExact(OnboardingCommand.StopReminders.make({ userId }))
        .expect(Locator.text("Turning off reminder emails..."))
        .toHaveAttribute("role", "status")
        .resolve(OnboardingCommand.StopReminders, Message.FailedStopReminders({ problem: Model.Problem.Forbidden() }))
        .expect(role("alert"))
        .toHaveText(/We could not turn off reminder emails\. This onboarding belongs to another account\./u)
        .click(role("button", { name: "Try again" }))
        .resolve(OnboardingCommand.StopReminders, Message.SucceededStopReminders({ progress: needsTerms }))
        .expect(Locator.text("Reminder emails are off. You can still finish onboarding whenever you like."))
        .toHaveAttribute("role", "status")
        .expect(role("alert"))
        .toBeAbsent()
        .expect(role("heading", { name: "Accept the terms" }))
        .toExist(),
    ),
  ),
);

describe("account setup outcomes", () => {
  const waiting = "We are setting up your account. This takes a moment.";

  const needsAttention =
    "Your onboarding is saved, but we could not finish setting up your account. It is on hold until the problem is resolved, and this page updates when it is.";

  const stopped = "Your onboarding is saved, but setting up your account has stopped and will not continue on its own.";

  it.effect("a finishing frame without an account write, or with a pending one, keeps the waiting screen", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(finishing))
          .expect(role("heading", { name: "Finishing your account" }))
          .toExist()
          .expect(announcer)
          .toHaveText(waiting)
          .subscription(watchKey, watchShows(pendingAccount))
          .expectNone()
          .expect(role("heading", { name: "Finishing your account" }))
          .toExist()
          .expect(announcer)
          .toHaveText(waiting),
      ),
    ),
  );

  it.effect(
    "an account that needs resolution shows a lasting notice and keeps watching, and later frames return to waiting and the dashboard",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(loaded(finishing))
            .subscription(watchKey, watchShows(resolutionRequired))
            .pipe(focused)
            .expect(role("heading", { name: "Your account setup needs attention" }))
            .toExist()
            .expect(Locator.text(needsAttention, { exact: true }))
            .toExist()
            .expect(announcer)
            .toHaveText(needsAttention)
            .expect(role("alert"))
            .toBeAbsent()
            .expect(role("button"))
            .toBeAbsent()
            .expectNone()
            .pipe(watching)
            .subscription(watchKey, watchShows(resolutionRequired))
            .expectNone()
            .expect(role("heading", { name: "Your account setup needs attention" }))
            .toExist()
            .subscription(watchKey, watchShows(pendingAccount))
            .pipe(focused)
            .expect(role("heading", { name: "Finishing your account" }))
            .toExist()
            .expect(announcer)
            .toHaveText(waiting)
            .subscription(watchKey, watchShows(completed))
            .pipe(focused)
            .expect(role("heading", { name: "Welcome, Sam!" }))
            .toExist(),
        ),
      ),
  );

  it.effect(
    "an abandoned account setup says it stopped, sends nothing and keeps watching, so a later frame still replaces it",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(loaded(resolutionRequired))
            .subscription(watchKey, watchShows(abandoned))
            .pipe(focused)
            .expect(role("heading", { name: "Account setup stopped" }))
            .toExist()
            .expect(Locator.text(stopped, { exact: true }))
            .toExist()
            .expect(announcer)
            .toHaveText(stopped)
            .expect(role("alert"))
            .toBeAbsent()
            .expect(role("button"))
            .toBeAbsent()
            .expectNone()
            .pipe(watching)
            .subscription(watchKey, watchShows(completed))
            .pipe(focused)
            .expect(role("heading", { name: "Welcome, Sam!" }))
            .toExist(),
        ),
      ),
  );

  it.effect(
    "a submit whose watch reaches a resolution notice before its reply keeps the notice when the reply lands",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(loaded(ready))
            .click(role("button", { name: "Finish onboarding" }))
            .pipe(focused)
            .keepPending(send(Model.Intent.Submit()))
            .expect(role("heading", { name: "Finishing your account" }))
            .toExist()
            .subscription(watchKey, watchShows(resolutionRequired))
            .pipe(focused)
            .expect(role("heading", { name: "Your account setup needs attention" }))
            .toExist()
            .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
            .expectNone()
            .expect(role("heading", { name: "Your account setup needs attention" }))
            .toExist()
            .expect(role("alert"))
            .toBeAbsent(),
        ),
      ),
  );

  it.effect(
    "a submit reply before its frame shows the waiting prediction only until the watch shows the abandoned notice",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(loaded(ready))
            .click(role("button", { name: "Finish onboarding" }))
            .pipe(focused)
            .resolve(OnboardingCommand.SendStep, Message.SucceededStep())
            .expect(role("heading", { name: "Finishing your account" }))
            .toExist()
            .subscription(watchKey, watchShows(abandoned))
            .pipe(focused)
            .expect(role("heading", { name: "Account setup stopped" }))
            .toExist()
            .expectNone(),
        ),
      ),
  );

  it.effect("a lost submit reply after the watch showed an abandoned setup leaves the notice without a warning", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .click(role("button", { name: "Finish onboarding" }))
          .pipe(focused)
          .keepPending(send(Model.Intent.Submit()))
          .subscription(watchKey, watchShows(abandoned))
          .pipe(focused)
          .resolve(OnboardingCommand.SendStep, failed(Model.Intent.Submit(), Model.Problem.Unavailable()))
          .expect(role("heading", { name: "Account setup stopped" }))
          .toExist()
          .expect(role("alert"))
          .toBeAbsent()
          .expectNone(),
      ),
    ),
  );

  it.effect("a submit refused after the watch moved past the notice to completion leaves the dashboard", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .click(role("button", { name: "Finish onboarding" }))
          .pipe(focused)
          .keepPending(send(Model.Intent.Submit()))
          .subscription(watchKey, watchShows(resolutionRequired))
          .pipe(focused)
          .subscription(watchKey, watchShows(completed))
          .pipe(focused)
          .resolve(
            OnboardingCommand.SendStep,
            failed(Model.Intent.Submit(), Model.Problem.StepNotAllowed({ step: "submit" })),
          )
          .expect(role("heading", { name: "Welcome, Sam!" }))
          .toExist()
          .expect(role("heading", { name: "Your account setup needs attention" }))
          .toBeAbsent()
          .expectNone(),
      ),
    ),
  );
});

describe("a deleted account", () => {
  it.effect("a watch that sees the account deleted leaves the page for the deleted notice, not the expired one", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .subscription(watchKey, Message.ReceivedDeletion())
          .emitted(OnboardingPageEvents.DeletedAccount())
          .expect(role("heading", { name: "Your onboarding has expired" }))
          .toBeAbsent()
          .expectNone(),
      ),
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
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(ready))
          .subscription(watchKey, watchShows(resolutionRequired))
          .pipe(focused)
          .subscription(watchKey, watchShows(expired))
          .pipe(focused)
          .expect(role("heading", { name: "Your onboarding has expired" }))
          .toExist()
          .expect(Locator.text(expiredNotice, { exact: true }))
          .toExist()
          .expect(announcer)
          .toHaveText(expiredNotice)
          .expect(role("form"))
          .toBeAbsent()
          .expect(role("button"))
          .toBeAbsent()
          .expect(role("alert"))
          .toBeAbsent()
          .expectNone()
          .pipe(watching)
          .subscription(watchKey, watchShows(notStarted))
          .pipe(focused)
          .expect(role("heading", { name: "Tell us about you" }))
          .toExist()
          .expect(label("Display name"))
          .toHaveValue("")
          .expect(role("button", { name: "Continue" }))
          .toHaveAttribute(ariaDisabled, "true")
          .expect(announcer)
          .toHaveText(""),
      ),
    ),
  );

  it.effect("a stop answered while the case is erased confirms it without offering to finish onboarding", () =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(UiStruct.evolve(loaded(expired), { reminderStop: Model.ReminderStop.Stopped() }))
          .expect(Locator.text("Reminder emails are off.", { exact: true }))
          .toHaveAttribute("role", "status")
          .expect(Locator.text(remindersOff))
          .toBeAbsent()
          .expect(role("heading", { name: "Your onboarding has expired" }))
          .toExist()
          .subscription(watchKey, watchShows(notStarted))
          .pipe(focused)
          .expect(Locator.text(remindersOff))
          .toHaveAttribute("role", "status"),
      ),
    ),
  );

  it.effect(
    "a submit in flight when the case expires shows the notice, and its refusal leaves it until the watch moves on",
    () =>
      scene.pipe(
        Effect.map((s) =>
          s
            .given(loaded(ready))
            .click(role("button", { name: "Finish onboarding" }))
            .pipe(focused)
            .keepPending(send(Model.Intent.Submit()))
            .expect(role("heading", { name: "Finishing your account" }))
            .toExist()
            .subscription(watchKey, watchShows(expired))
            .pipe(focused)
            .expect(role("heading", { name: "Your onboarding has expired" }))
            .toExist()
            .resolve(
              OnboardingCommand.SendStep,
              failed(Model.Intent.Submit(), Model.Problem.StepNotAllowed({ step: "submit" })),
            )
            .expect(role("heading", { name: "Your onboarding has expired" }))
            .toExist()
            .expect(role("button"))
            .toBeAbsent()
            .expectNone()
            .subscription(watchKey, watchShows(notStarted))
            .pipe(focused)
            .expect(role("heading", { name: "Tell us about you" }))
            .toExist()
            .expect(role("alert"))
            .toBeAbsent(),
        ),
      ),
  );
});

describe("what the page announces", () => {
  it.effect.each([
    { name: "finishing", progress: finishing, text: "We are setting up your account. This takes a moment." },
    {
      name: "resolution required",
      progress: resolutionRequired,
      text: "Your onboarding is saved, but we could not finish setting up your account. It is on hold until the problem is resolved, and this page updates when it is.",
    },
    {
      name: "abandoned",
      progress: abandoned,
      text: "Your onboarding is saved, but setting up your account has stopped and will not continue on its own.",
    },
    { name: "completed", progress: completed, text: "Your onboarding is complete." },
    {
      name: "expired",
      progress: { state: "not-started", next: [] } satisfies Progress,
      text: "We are removing the onboarding details you gave us, your display name and country. Your account stays. You can start onboarding again soon, and this page updates when you can.",
    },
  ])("announces the $name screen in its status region", (entry) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(loaded(entry.progress))
          .expect(announcer)
          .toHaveText(entry.text)
          .expect(announcer)
          .toHaveAttribute("role", "status"),
      ),
    ),
  );

  it.effect.each([
    { problem: Model.Problem.SignedOut(), text: "Your session has ended. Sign in again." },
    { problem: Model.Problem.Forbidden(), text: "This onboarding belongs to another account." },
  ])("a page stopped by $problem._tag says why in an alert", (entry) =>
    scene.pipe(
      Effect.map((s) =>
        s
          .given(UiStruct.evolve(initial, { workflow: Model.Workflow.Failed({ problem: entry.problem }) }))
          .expect(role("alert"))
          .toHaveText(entry.text),
      ),
    ),
  );
});
