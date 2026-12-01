import * as Array from "effect/Array";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { Valid } from "foldkit/fieldValidation";
import { Command, given, message, model, story, withBlock } from "foldkit/story";
import { modifyFields } from "foldkit/struct";
import * as Url from "foldkit/url";
import { describe, expect } from "vitest";

import { it } from "@effect/vitest";

import type { Progress } from "@pourover/onboarding/Progress";
import { UserId } from "@pourover/onboarding/UserId";

import { StopReminders } from "./blocks/loggedIn/blocks/onboarding/command.ts";
import { OnboardingBlock } from "./blocks/loggedIn/blocks/onboarding/index.ts";
import { ReminderStop } from "./blocks/loggedIn/blocks/onboarding/model.ts";
import { Model as LoggedInModel } from "./blocks/loggedIn/model.ts";
import { initModel as initLoginModel } from "./blocks/loggedOut/blocks/login/init.ts";
import { Submission } from "./blocks/loggedOut/blocks/login/model.ts";
import { Model as LoggedOutModel } from "./blocks/loggedOut/model.ts";
import { RedirectToLogin, RedirectToOnboarding, RedirectToResetPassword } from "./command.ts";
import { redactPassword } from "./domain/Password.ts";
import { ApplicationBlock, layer } from "./index.ts";
import { Message } from "./message.ts";
import { ApplicationRoute } from "./route.ts";

type ApplicationModel = typeof ApplicationBlock.Model.Type;

const application = { block: ApplicationBlock, layer };

const userId = UserId.make("u-sam");

const sam = { userId, role: "client", status: "created" } as const;

const needsProfile: Progress = { state: "in-progress", next: ["profile"] };

const url = (path: string) => Option.getOrThrow(Url.fromString(`https://app.test${path}`));

const changedUrl = (path: string) => Message.ChangedUrl({ url: url(path) });

const isLoggedIn = Schema.is(LoggedInModel);

const isLoggedOut = Schema.is(LoggedOutModel);

const reminderStopOf = (next: ApplicationModel) =>
  isLoggedIn(next) ? Option.some(next.onboardingModel.reminderStop) : Option.none();

const loginStopsRemindersOf = (next: ApplicationModel) =>
  isLoggedOut(next) ? Option.some(next.loginModel.stopReminders) : Option.none();

const signedInAtOnboarding = withBlock(
  application,
  (app) => app.init({ maybeActor: Option.some(sam) }, url("/onboarding")).model,
);

const signedOutAtHome = withBlock(application, (app) => app.init({ maybeActor: Option.none() }, url("/")).model);

/** The token the login form holds, unwrapped, or none when it shows no new-password form. */
const resetTokenOf = (next: ApplicationModel) =>
  isLoggedOut(next) && Predicate.isTagged(next.loginModel.mode, "ChooseNewPassword")
    ? Option.some(next.loginModel.mode.token).pipe(Option.map(Redacted.value))
    : Option.none();

const stopped = OnboardingBlock.Message.SucceededStopReminders({ progress: needsProfile });

describe("application route changes", () => {
  it.effect(
    "stops reminders once for a signed-in visitor who follows the stop link inside the app, then clears the link",
    () =>
      Effect.flatMap(signedInAtOnboarding, (fixture) =>
        story(
          application,
          given(fixture),
          message(changedUrl("/onboarding?stop-reminders")),
          model((next) => {
            expect({ route: next.route, reminderStop: reminderStopOf(next) }).toStrictEqual({
              route: ApplicationRoute.Onboarding({ stopReminders: true }),
              reminderStop: Option.some(ReminderStop.Stopping()),
            });
          }),
          Command.expectExact(StopReminders({ userId }), RedirectToOnboarding),
          Command.resolve(RedirectToOnboarding, Message.CompletedRedirectToOnboarding()),
          message(changedUrl("/onboarding")),
          model((next) => {
            expect({ route: next.route, reminderStop: reminderStopOf(next) }).toStrictEqual({
              route: ApplicationRoute.Onboarding({ stopReminders: false }),
              reminderStop: Option.some(ReminderStop.Stopping()),
            });
          }),
          Command.expectExact(StopReminders({ userId })),
          Command.resolve(StopReminders, stopped),
          model((next) => {
            expect(reminderStopOf(next)).toStrictEqual(Option.some(ReminderStop.Stopped()));
          }),
        ),
      ),
  );

  it.effect("sends no second stop when the link is followed again while the first stop runs", () =>
    Effect.flatMap(signedInAtOnboarding, (fixture) =>
      story(
        application,
        given(fixture),
        message(changedUrl("/onboarding?stop-reminders")),
        Command.resolve(RedirectToOnboarding, Message.CompletedRedirectToOnboarding()),
        message(changedUrl("/onboarding?stop-reminders")),
        Command.expectExact(StopReminders({ userId }), RedirectToOnboarding),
        model((next) => {
          expect(reminderStopOf(next)).toStrictEqual(Option.some(ReminderStop.Stopping()));
        }),
        Command.resolveAll([RedirectToOnboarding, Message.CompletedRedirectToOnboarding()], [StopReminders, stopped]),
      ),
    ),
  );

  it.effect("stops reminders for a signed-in visitor sent to the login page the link led to", () =>
    Effect.flatMap(signedInAtOnboarding, (fixture) =>
      story(
        application,
        given(fixture),
        message(changedUrl("/login?stop-reminders=")),
        model((next) => {
          expect(next.route).toStrictEqual(ApplicationRoute.Onboarding({ stopReminders: true }));
        }),
        Command.expectExact(StopReminders({ userId }), RedirectToOnboarding),
        Command.resolveAll([RedirectToOnboarding, Message.CompletedRedirectToOnboarding()], [StopReminders, stopped]),
      ),
    ),
  );

  it.effect("sends no stop for a signed-in visitor who moves to /onboarding without the link", () =>
    Effect.flatMap(signedInAtOnboarding, (fixture) =>
      story(
        application,
        given(fixture),
        message(changedUrl("/onboarding")),
        Command.expectNone(),
        model((next) => {
          expect(reminderStopOf(next)).toStrictEqual(Option.some(ReminderStop.NotAsked()));
        }),
      ),
    ),
  );

  it.effect("keeps the stop through a signed-out visitor's redirect to the login page", () =>
    Effect.flatMap(signedOutAtHome, (fixture) =>
      story(
        application,
        given(fixture),
        message(changedUrl("/onboarding?stop-reminders")),
        model((next) => {
          expect({ route: next.route, stopReminders: loginStopsRemindersOf(next) }).toStrictEqual({
            route: ApplicationRoute.Login({ stopReminders: true }),
            stopReminders: Option.some(true),
          });
        }),
        Command.expectExact(RedirectToLogin({ stopReminders: true })),
        Command.resolve(RedirectToLogin, Message.CompletedRedirectToLogin()),
        message(changedUrl("/login?stop-reminders=")),
        Command.expectNone(),
        model((next) => {
          expect({ route: next.route, stopReminders: loginStopsRemindersOf(next) }).toStrictEqual({
            route: ApplicationRoute.Login({ stopReminders: true }),
            stopReminders: Option.some(true),
          });
        }),
      ),
    ),
  );

  it.effect("keeps a reset link's token for the form through the redirect that takes it out of the address", () =>
    Effect.flatMap(
      withBlock(application, (app) => app.init({ maybeActor: Option.none() }, url("/reset-password?token=Rk8sWz4y"))),
      (landed) =>
        story(
          application,
          given(landed.model),
          model((next) => {
            expect({
              commands: Array.map(landed.commands ?? [], ({ name }) => name),
              token: resetTokenOf(next),
            }).toStrictEqual({
              commands: [RedirectToResetPassword.name],
              token: Option.some("Rk8sWz4y"),
            });
          }),
          message(changedUrl("/reset-password")),
          Command.expectNone(),
          model((next) => {
            expect({ route: next.route, token: resetTokenOf(next) }).toStrictEqual({
              route: ApplicationRoute.ResetPassword({ token: Option.none() }),
              token: Option.some("Rk8sWz4y"),
            });
          }),
        ),
    ),
  );

  it.effect(
    "asks for a new link on the reset page without a token, as after a reload once the address is cleared",
    () =>
      withBlock(application, (app) => {
        const init_ = app.init({ maybeActor: Option.none() }, url("/reset-password"));

        expect({
          commands: init_.commands ?? [],
          mode: isLoggedOut(init_.model) ? init_.model.loginModel.mode._tag : "signed in",
        }).toStrictEqual({ commands: [], mode: "RequestReset" });
      }),
  );

  it.effect("hands the stop to a sign-in in flight without restarting it or lifting its guard", () => {
    const signingIn = LoggedOutModel({
      route: ApplicationRoute.Login({ stopReminders: false }),
      maybeNotice: Option.none(),
      loginModel: modifyFields(initLoginModel(), {
        email: () => Valid({ value: "sam@example.com" }),
        password: () => Valid({ value: redactPassword("correct horse") }),
        submission: () => Submission.Submitting(),
      }),
    });

    return story(
      application,
      given(signingIn),
      message(changedUrl("/login?stop-reminders=")),
      Command.expectNone(),
      model((next) => {
        expect(
          Option.liftPredicate(next, isLoggedOut).pipe(
            Option.map(({ loginModel }) => ({
              email: loginModel.email.value,
              password: Redacted.value(loginModel.password.value),
              submission: loginModel.submission,
              stopReminders: loginModel.stopReminders,
            })),
          ),
        ).toStrictEqual(
          Option.some({
            email: "sam@example.com",
            password: "correct horse",
            submission: Submission.Submitting(),
            stopReminders: true,
          }),
        );
      }),
    );
  });
});
