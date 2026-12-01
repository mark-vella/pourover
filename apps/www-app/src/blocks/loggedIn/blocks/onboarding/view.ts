import { clsx } from "clsx";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import { FieldValidation } from "foldkit";
import type { Html } from "foldkit/html";

import { Button, Input } from "@foldkit/ui";

import { CountryCode } from "@pourover/onboarding/CountryCode";
import type { Progress } from "@pourover/onboarding/Progress";

import { SCREEN_HEADING_ID } from "./command.ts";
import { OnboardingComposition, type OnboardingViewBuilder } from "./composition.ts";
import { Message } from "./message.ts";
import { Action, type Intent, type Model, Problem, ReminderStop, Workflow, canTake } from "./model.ts";
import { isProfileComplete } from "./profileForm.ts";
import { type PageScreen, Screen, pageScreenOf, shownScreen } from "./screen.ts";

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

const countryName = (code: string): string => regionNames.of(code) ?? code;

const formatDate = (dateTime: DateTime.Utc | undefined): string =>
  dateTime === undefined ? "" : DateTime.formatIsoDateUtc(dateTime);

const problemText = (problem: Problem): string =>
  Problem.match(problem, {
    StepNotAllowed: () => "That step is no longer open. Here is your latest progress.",
    Forbidden: () => "This onboarding belongs to another account.",
    SignedOut: () => "Your session has ended. Sign in again.",
    Unavailable: () => "Onboarding is unavailable right now. Try again in a moment.",
  });

const LOADING_TEXT = "Loading your onboarding...";

const FINISHING_TEXT = "We are setting up your account. This takes a moment.";

const RESOLUTION_REQUIRED_TEXT =
  "Your onboarding is saved, but we could not finish setting up your account. It is on hold until the problem is resolved, and this page updates when it is.";

const ABANDONED_TEXT =
  "Your onboarding is saved, but setting up your account has stopped and will not continue on its own.";

const EXPIRED_TEXT =
  "We are removing the onboarding details you gave us, your display name and country. Your account stays. You can start onboarding again soon, and this page updates when you can.";

const announcement = (screen: PageScreen): string =>
  Match.value(screen).pipe(
    Match.when("Loading", () => LOADING_TEXT),
    Match.when("Finishing", () => FINISHING_TEXT),
    Match.when("ResolutionRequired", () => RESOLUTION_REQUIRED_TEXT),
    Match.when("Abandoned", () => ABANDONED_TEXT),
    Match.when("Expired", () => EXPIRED_TEXT),
    Match.when("Completed", () => "Your onboarding is complete."),
    Match.orElse(() => ""),
  );

const announcer = (screen: PageScreen, h: OnboardingViewBuilder): Html =>
  h.p([h.Id("onboarding-announcer"), h.Role("status"), h.Class("sr-only")], [announcement(screen)]);

const reminderStopStatus = (text: string, h: OnboardingViewBuilder): Html =>
  h.p(
    [h.Role("status"), h.Class("mb-6 p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-800")],
    [text],
  );

const reminderStopNotice = (reminderStop: ReminderStop, screen: PageScreen, h: OnboardingViewBuilder): Html =>
  ReminderStop.match(reminderStop, {
    NotAsked: () => h.empty,
    Stopping: () => reminderStopStatus("Turning off reminder emails...", h),
    Stopped: () =>
      reminderStopStatus(
        screen === "Expired"
          ? "Reminder emails are off."
          : "Reminder emails are off. You can still finish onboarding whenever you like.",
        h,
      ),
    NotNeeded: () =>
      reminderStopStatus("You have already submitted your onboarding, so there are no reminder emails to turn off.", h),
    Failed: ({ problem }) =>
      h.div(
        [
          h.Role("alert"),
          h.Class(
            "mb-6 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center",
          ),
        ],
        [
          h.p([], [`We could not turn off reminder emails. ${problemText(problem)}`]),
          h.button(
            [
              h.Type("button"),
              h.OnClick(Message.ClickedRetryStopReminders()),
              h.Class("font-medium underline cursor-pointer"),
            ],
            ["Try again"],
          ),
        ],
      ),
  });

const card = (children: ReadonlyArray<Html>, h: OnboardingViewBuilder): Html =>
  h.div([h.Class("bg-white rounded-xl shadow-lg p-8")], children);

const screenHeading = (className: string, text: string, h: OnboardingViewBuilder): Html =>
  h.h1([h.Id(SCREEN_HEADING_ID), h.Tabindex(-1), h.Class(clsx(className, "focus:outline-none"))], [text]);

const heading = (text: string, h: OnboardingViewBuilder): Html =>
  screenHeading("text-3xl font-bold text-gray-800 mb-6", text, h);

const primaryButtonClass = (isEnabled: boolean) =>
  clsx(
    "w-full py-3 font-medium rounded-lg transition",
    isEnabled
      ? "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
      : "bg-gray-300 text-gray-500 cursor-not-allowed",
  );

const primaryButton = (
  label: string,
  isEnabled: boolean,
  onClick: typeof Message.Type,
  h: OnboardingViewBuilder,
): Html =>
  Button.view(
    {
      isDisabled: !isEnabled,
      onClick,
      toView: (attributes) => h.button([...attributes.button, h.Class(primaryButtonClass(isEnabled))], [label]),
    },
    h,
  );

const sends = (action: Action, tag: Intent["_tag"]): boolean =>
  (Action.guards.Predicting(action) || Action.guards.Sending(action)) && action.intent._tag === tag;

const alert = (text: string, h: OnboardingViewBuilder): Html =>
  h.div([h.Role("alert"), h.Class("mb-6 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700")], [text]);

const actionNotice = (model: Model, h: OnboardingViewBuilder): Html =>
  Action.match(model.action, {
    Idle: () => h.empty,
    Predicting: () => h.empty,
    Sending: () => h.empty,
    Confirming: () => h.empty,
    Refused: ({ problem }) => alert(problemText(problem), h),
    Unconfirmed: () => alert("We could not confirm that step. Try it again in a moment.", h),
  });

const profileView = (model: Model, h: OnboardingViewBuilder): Html => {
  const canSave = isProfileComplete(model) && canTake(model, "profile");

  return card(
    [
      heading("Tell us about you", h),
      actionNotice(model, h),
      h.form(
        [h.Class("space-y-6"), h.OnSubmit(Message.SubmittedProfileForm())],
        [
          Input.view(
            {
              id: "display-name",
              value: model.displayName.value,
              placeholder: "How should we call you?",
              onInput: (value) => Message.ChangedDisplayName({ value }),
              isInvalid: FieldValidation.isInvalid(model.displayName),
              hasDescription: FieldValidation.isInvalid(model.displayName),
              toView: (attributes) =>
                h.div(
                  [],
                  [
                    h.label(
                      [...attributes.label, h.Class("block text-sm font-medium text-gray-700 mb-1")],
                      ["Display name"],
                    ),
                    h.input([
                      ...attributes.input,
                      h.Class(
                        "w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
                      ),
                    ]),
                    FieldValidation.match(model.displayName, {
                      onNotValidated: () => h.empty,
                      onValidating: () => h.empty,
                      onValid: () => h.empty,
                      onInvalid: ({ errors }) =>
                        h.div(
                          [...attributes.description, h.Class("text-red-600 text-sm mt-1")],
                          [Array.headNonEmpty(errors)],
                        ),
                    }),
                  ],
                ),
            },
            h,
          ),
          h.div(
            [],
            [
              h.label([h.For("country"), h.Class("block text-sm font-medium text-gray-700 mb-1")], ["Country"]),
              h.select(
                [
                  h.Id("country"),
                  h.OnChange((value) => Message.ChangedCountryCode({ value })),
                  h.Class(
                    "w-full px-4 py-2 border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500",
                  ),
                ],
                [
                  h.option([h.Value(""), h.Selected(model.countryCode.value === "")], ["Choose a country"]),
                  ...Array.map(CountryCode.literals, (code) =>
                    h.option([h.Value(code), h.Selected(model.countryCode.value === code)], [countryName(code)]),
                  ),
                ],
              ),
            ],
          ),
          Button.view(
            {
              type: "submit",
              isDisabled: !canSave,
              toView: (attributes) =>
                h.button(
                  [...attributes.button, h.Class(primaryButtonClass(canSave))],
                  [sends(model.action, "SaveProfile") ? "Saving..." : "Continue"],
                ),
            },
            h,
          ),
        ],
      ),
    ],
    h,
  );
};

const termsView = (model: Model, h: OnboardingViewBuilder): Html =>
  card(
    [
      heading("Accept the terms", h),
      actionNotice(model, h),
      h.p(
        [h.Class("text-gray-600 mb-6")],
        ["Pourover keeps your profile to run your account. You can ask us to delete it at any time."],
      ),
      primaryButton(
        sends(model.action, "AcceptTerms") ? "Accepting..." : "I accept the terms",
        canTake(model, "terms"),
        Message.ClickedAcceptTerms(),
        h,
      ),
    ],
    h,
  );

const infoRow = (label: string, value: string, h: OnboardingViewBuilder): Html =>
  h.div(
    [h.Class("flex justify-between items-center py-2 border-b border-gray-100")],
    [h.p([h.Class("text-gray-600")], [label]), h.p([h.Class("font-medium text-gray-800")], [value])],
  );

const submitView = (model: Model, progress: Progress, h: OnboardingViewBuilder): Html =>
  card(
    [
      heading("Ready to go", h),
      actionNotice(model, h),
      h.div(
        [h.Class("space-y-4 mb-6")],
        [
          infoRow("Display name", progress.profile?.displayName ?? "", h),
          infoRow("Country", countryName(progress.profile?.countryCode ?? ""), h),
          infoRow(
            "Terms accepted",
            progress.termsAcceptedAt === undefined ? "Just now" : formatDate(progress.termsAcceptedAt),
            h,
          ),
        ],
      ),
      primaryButton(
        sends(model.action, "Submit") ? "Submitting..." : "Finish onboarding",
        canTake(model, "submit"),
        Message.ClickedSubmit(),
        h,
      ),
    ],
    h,
  );

const finishingView = (model: Model, h: OnboardingViewBuilder): Html =>
  card(
    [heading("Finishing your account", h), actionNotice(model, h), h.p([h.Class("text-gray-600")], [FINISHING_TEXT])],
    h,
  );

const accountNoticeView = (title: string, text: string, model: Model, h: OnboardingViewBuilder): Html =>
  card(
    [
      heading(title, h),
      actionNotice(model, h),
      h.p([h.Class("p-4 bg-amber-50 border border-amber-200 rounded-lg text-amber-900")], [text]),
    ],
    h,
  );

const statCard = (title: string, value: string, h: OnboardingViewBuilder): Html =>
  h.div(
    [h.Class("bg-white rounded-lg shadow-md p-6")],
    [
      h.h2([h.Class("text-sm font-medium text-gray-500 uppercase mb-1")], [title]),
      h.p([h.Class("text-3xl font-bold text-gray-800")], [value]),
    ],
  );

const completedView = (progress: Progress, h: OnboardingViewBuilder): Html =>
  h.div(
    [],
    [
      screenHeading(
        "text-4xl font-bold text-gray-800 mb-6",
        `Welcome, ${progress.profile?.displayName ?? "friend"}!`,
        h,
      ),
      h.p([h.Class("text-lg text-gray-600 mb-8")], ["Your onboarding is complete. Here is your dashboard."]),
      h.div(
        [h.Class("grid grid-cols-1 md:grid-cols-3 gap-6")],
        [
          statCard("Country", countryName(progress.profile?.countryCode ?? ""), h),
          statCard("Terms accepted", formatDate(progress.termsAcceptedAt), h),
          statCard("Submitted", formatDate(progress.submittedAt), h),
        ],
      ),
    ],
  );

const loadedView = (model: Model, progress: Progress, h: OnboardingViewBuilder): Html =>
  Screen.match(shownScreen(model.action, progress), {
    Profile: () => profileView(model, h),
    Terms: () => termsView(model, h),
    Submit: () => submitView(model, progress, h),
    Finishing: () => finishingView(model, h),
    ResolutionRequired: () =>
      accountNoticeView("Your account setup needs attention", RESOLUTION_REQUIRED_TEXT, model, h),
    Abandoned: () => accountNoticeView("Account setup stopped", ABANDONED_TEXT, model, h),
    Completed: () => completedView(progress, h),
    Expired: () => accountNoticeView("Your onboarding has expired", EXPIRED_TEXT, model, h),
  });

export const view = OnboardingComposition.makeView((model, h) => {
  const screen = pageScreenOf(model);

  return h.div(
    [h.Class(clsx("mx-auto px-4", Workflow.guards.Loaded(model.workflow) ? "max-w-4xl" : "max-w-md"))],
    [
      announcer(screen, h),
      reminderStopNotice(model.reminderStop, screen, h),
      Workflow.match(model.workflow, {
        Loading: () => h.p([h.Class("text-center text-gray-600")], [LOADING_TEXT]),
        Loaded: ({ progress }) => loadedView(model, progress, h),
        Failed: ({ problem }) =>
          card(
            [
              heading("Something went wrong", h),
              h.p([h.Role("alert"), h.Class("text-gray-600 mb-6")], [problemText(problem)]),
              primaryButton("Try again", true, Message.ClickedRetry(), h),
            ],
            h,
          ),
      }),
    ],
  );
});
