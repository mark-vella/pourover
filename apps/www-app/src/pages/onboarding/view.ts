import { clsx } from "clsx";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";

import type * as Html from "@effect/ui/html/Html";

import { CountryCode } from "@pourover/onboarding/CountryCode";
import type { Progress } from "@pourover/onboarding/Progress";
import { Button } from "@pourover/ui-www/Button";
import { isInvalid, match } from "@pourover/ui-www/Field";
import { Input } from "@pourover/ui-www/Input";

import { SCREEN_HEADING_ID, ScreenHeading } from "./command.ts";
import { OnboardingPageMessage } from "./message.ts";
import { Action, type Intent, type OnboardingPageModel, Problem, ReminderStop, Workflow, canTake } from "./model.ts";
import { isProfileComplete } from "./profileForm.ts";
import { type PageScreen, Screen, pageScreenOf, shownScreen } from "./screen.ts";

type H = Html.H<OnboardingPageMessage>;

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

const Announcer = (h: H, screen: PageScreen) =>
  h.p.attr("id", "onboarding-announcer").attr("role", "status").class("sr-only").children(announcement(screen));

const ReminderStopStatus = (h: H, text: string) =>
  h.p
    .attr("role", "status")
    .class("mb-6 p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-800")
    .children(text);

const ReminderStopNotice = (h: H, reminderStop: ReminderStop, screen: PageScreen) =>
  ReminderStop.match(reminderStop, {
    NotAsked: () => null,
    Stopping: () => ReminderStopStatus(h, "Turning off reminder emails..."),
    Stopped: () =>
      ReminderStopStatus(
        h,
        screen === "Expired"
          ? "Reminder emails are off."
          : "Reminder emails are off. You can still finish onboarding whenever you like.",
      ),
    NotNeeded: () =>
      ReminderStopStatus(h, "You have already submitted your onboarding, so there are no reminder emails to turn off."),
    Failed: ({ problem }) =>
      h.div
        .attr("role", "alert")
        .class(
          "mb-6 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center",
        )
        .children(
          h.p.children(`We could not turn off reminder emails. ${problemText(problem)}`),
          h.button
            .attr("type", "button")
            .on("click", OnboardingPageMessage.ClickedRetryStopReminders())
            .class("font-medium underline cursor-pointer")
            .children("Try again"),
        ),
  });

const Card = (h: H) => h.div.class("bg-white rounded-xl shadow-lg p-8");

const ScreenHeadingView = (h: H, className: string, text: string) =>
  h.h1
    .ref(ScreenHeading)
    .attr("id", SCREEN_HEADING_ID)
    .attr("tabindex", "-1")
    .class(clsx(className, "focus:outline-none"))
    .children(text);

const Heading = (h: H, text: string) => ScreenHeadingView(h, "text-3xl font-bold text-gray-800 mb-6", text);

const primaryButtonClass = (isEnabled: boolean) =>
  clsx(
    "w-full py-3 font-medium rounded-lg transition",
    isEnabled
      ? "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
      : "bg-gray-300 text-gray-500 cursor-not-allowed",
  );

const PrimaryButton = (h: H, label: string, isEnabled: boolean, onClick: OnboardingPageMessage) =>
  Button(h, { isDisabled: !isEnabled, onClick }).class(primaryButtonClass(isEnabled)).children(label);

const sends = (action: Action, tag: Intent["_tag"]): boolean =>
  (Action.guards.Predicting(action) || Action.guards.Sending(action)) && action.intent._tag === tag;

const Alert = (h: H, text: string) =>
  h.div
    .attr("role", "alert")
    .class("mb-6 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700")
    .children(text);

const ActionNotice = (h: H, model: OnboardingPageModel) =>
  Action.match(model.action, {
    Idle: () => null,
    Predicting: () => null,
    Sending: () => null,
    Confirming: () => null,
    Refused: ({ problem }) => Alert(h, problemText(problem)),
    Unconfirmed: () => Alert(h, "We could not confirm that step. Try it again in a moment."),
  });

const DisplayNameField = (h: H, model: OnboardingPageModel) => {
  const input = Input(h, {
    id: "display-name",
    value: model.displayName.value,
    placeholder: "How should we call you?",
    onInput: (value) => OnboardingPageMessage.ChangedDisplayName({ value }),
    isInvalid: isInvalid(model.displayName),
    hasDescription: isInvalid(model.displayName),
  });

  return h.div.children(
    input.label(h.label).class("block text-sm font-medium text-gray-700 mb-1").children("Display name"),
    input.input.class(
      "w-full px-4 py-2 border border-gray-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500",
    ),
    match(model.displayName, {
      onNotValidated: () => null,
      onValidating: () => null,
      onValid: () => null,
      onInvalid: ({ errors }) =>
        input.description(h.div).class("text-red-600 text-sm mt-1").children(Array.headNonEmpty(errors)),
    }),
  );
};

const CountryField = (h: H, model: OnboardingPageModel) =>
  h.div.children(
    h.label.attr("for", "country").class("block text-sm font-medium text-gray-700 mb-1").children("Country"),
    h.select
      .attr("id", "country")
      .value(model.countryCode.value)
      .on("change", ({ value }) => OnboardingPageMessage.ChangedCountryCode({ value }))
      .class(
        "w-full px-4 py-2 border border-gray-300 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500",
      )
      .children(
        h.option
          .attr("value", "")
          .selected(model.countryCode.value === "")
          .children("Choose a country"),
        ...Array.map(CountryCode.literals, (code) =>
          h.option
            .attr("value", code)
            .selected(model.countryCode.value === code)
            .children(countryName(code)),
        ),
      ),
  );

const ProfileView = (h: H, model: OnboardingPageModel) => {
  const canSave = isProfileComplete(model) && canTake(model, "profile");

  return Card(h).children(
    Heading(h, "Tell us about you"),
    ActionNotice(h, model),
    h.form
      .class("space-y-6")
      .on("submit", OnboardingPageMessage.SubmittedProfileForm())
      .children(
        DisplayNameField(h, model),
        CountryField(h, model),
        Button(h, { type: "submit", isDisabled: !canSave })
          .class(primaryButtonClass(canSave))
          .children(sends(model.action, "SaveProfile") ? "Saving..." : "Continue"),
      ),
  );
};

const TermsView = (h: H, model: OnboardingPageModel) =>
  Card(h).children(
    Heading(h, "Accept the terms"),
    ActionNotice(h, model),
    h.p
      .class("text-gray-600 mb-6")
      .children("Pourover keeps your profile to run your account. You can ask us to delete it at any time."),
    PrimaryButton(
      h,
      sends(model.action, "AcceptTerms") ? "Accepting..." : "I accept the terms",
      canTake(model, "terms"),
      OnboardingPageMessage.ClickedAcceptTerms(),
    ),
  );

const InfoRow = (h: H, label: string, value: string) =>
  h.div
    .class("flex justify-between items-center py-2 border-b border-gray-100")
    .children(h.p.class("text-gray-600").children(label), h.p.class("font-medium text-gray-800").children(value));

const SubmitView = (h: H, model: OnboardingPageModel, progress: Progress) =>
  Card(h).children(
    Heading(h, "Ready to go"),
    ActionNotice(h, model),
    h.div
      .class("space-y-4 mb-6")
      .children(
        InfoRow(h, "Display name", progress.profile?.displayName ?? ""),
        InfoRow(h, "Country", countryName(progress.profile?.countryCode ?? "")),
        InfoRow(
          h,
          "Terms accepted",
          progress.termsAcceptedAt === undefined ? "Just now" : formatDate(progress.termsAcceptedAt),
        ),
      ),
    PrimaryButton(
      h,
      sends(model.action, "Submit") ? "Submitting..." : "Finish onboarding",
      canTake(model, "submit"),
      OnboardingPageMessage.ClickedSubmit(),
    ),
  );

const FinishingView = (h: H, model: OnboardingPageModel) =>
  Card(h).children(
    Heading(h, "Finishing your account"),
    ActionNotice(h, model),
    h.p.class("text-gray-600").children(FINISHING_TEXT),
  );

const AccountNoticeView = (h: H, title: string, text: string, model: OnboardingPageModel) =>
  Card(h).children(
    Heading(h, title),
    ActionNotice(h, model),
    h.p.class("p-4 bg-amber-50 border border-amber-200 rounded-lg text-amber-900").children(text),
  );

const StatCard = (h: H, title: string, value: string) =>
  h.div
    .class("bg-white rounded-lg shadow-md p-6")
    .children(
      h.h2.class("text-sm font-medium text-gray-500 uppercase mb-1").children(title),
      h.p.class("text-3xl font-bold text-gray-800").children(value),
    );

const CompletedView = (h: H, progress: Progress) =>
  h.div.children(
    ScreenHeadingView(
      h,
      "text-4xl font-bold text-gray-800 mb-6",
      `Welcome, ${progress.profile?.displayName ?? "friend"}!`,
    ),
    h.p.class("text-lg text-gray-600 mb-8").children("Your onboarding is complete. Here is your dashboard."),
    h.div
      .class("grid grid-cols-1 md:grid-cols-3 gap-6")
      .children(
        StatCard(h, "Country", countryName(progress.profile?.countryCode ?? "")),
        StatCard(h, "Terms accepted", formatDate(progress.termsAcceptedAt)),
        StatCard(h, "Submitted", formatDate(progress.submittedAt)),
      ),
  );

const LoadedView = (h: H, model: OnboardingPageModel, progress: Progress) =>
  Screen.match(shownScreen(model.action, progress), {
    Profile: () => ProfileView(h, model),
    Terms: () => TermsView(h, model),
    Submit: () => SubmitView(h, model, progress),
    Finishing: () => FinishingView(h, model),
    ResolutionRequired: () =>
      AccountNoticeView(h, "Your account setup needs attention", RESOLUTION_REQUIRED_TEXT, model),
    Abandoned: () => AccountNoticeView(h, "Account setup stopped", ABANDONED_TEXT, model),
    Completed: () => CompletedView(h, progress),
    Expired: () => AccountNoticeView(h, "Your onboarding has expired", EXPIRED_TEXT, model),
  });

export const view = (h: H, model: OnboardingPageModel) => {
  const screen = pageScreenOf(model);

  return h.div.class(clsx("mx-auto px-4", Workflow.guards.Loaded(model.workflow) ? "max-w-4xl" : "max-w-md")).children(
    Announcer(h, screen),
    ReminderStopNotice(h, model.reminderStop, screen),
    Workflow.match(model.workflow, {
      Loading: () => h.p.class("text-center text-gray-600").children(LOADING_TEXT),
      Loaded: ({ progress }) => LoadedView(h, model, progress),
      Failed: ({ problem }) =>
        Card(h).children(
          Heading(h, "Something went wrong"),
          h.p.attr("role", "alert").class("text-gray-600 mb-6").children(problemText(problem)),
          PrimaryButton(h, "Try again", true, OnboardingPageMessage.ClickedRetry()),
        ),
    }),
  );
};
