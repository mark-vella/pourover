import { clsx } from "clsx";
import * as Array from "effect/Array";
import * as DateTime from "effect/DateTime";
import * as Match from "effect/Match";
import * as Option from "effect/Option";
import type * as Html from "effect/ui/html/Html";

import { CountryCode } from "@pourover/onboarding/CountryCode";
import type { Progress } from "@pourover/onboarding/Progress";
import { Button } from "@pourover/ui-www/Button";
import { isInvalid, match } from "@pourover/ui-www/Field";
import { Input } from "@pourover/ui-www/Input";

import { SCREEN_HEADING_ID, ScreenHeading } from "./command.ts";
import { OnboardingPageMessage } from "./message.ts";
import * as Model from "./model.ts";
import { isProfileComplete } from "./profileForm.ts";
import * as ScreenModule from "./screen.ts";

type H = Html.H<OnboardingPageMessage>;

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

const countryName = (code: string): string => regionNames.of(code) ?? code;

const formatDate = (maybeDateTime: Option.Option<DateTime.Utc>): string =>
  Option.match(maybeDateTime, {
    onNone: () => "",
    onSome: DateTime.formatIsoDateUtc,
  });

const problemText = (problem: Model.Problem): string =>
  Model.Problem.match(problem, {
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

const announcement = (screen: ScreenModule.PageScreen): string =>
  Match.value(screen).pipe(
    Match.when("Loading", () => LOADING_TEXT),
    Match.when("Finishing", () => FINISHING_TEXT),
    Match.when("ResolutionRequired", () => RESOLUTION_REQUIRED_TEXT),
    Match.when("Abandoned", () => ABANDONED_TEXT),
    Match.when("Expired", () => EXPIRED_TEXT),
    Match.when("Completed", () => "Your onboarding is complete."),
    Match.orElse(() => ""),
  );

const Announcer = (h: H, screen: ScreenModule.PageScreen) =>
  h.p.attr("id", "onboarding-announcer").attr("role", "status").class("sr-only").children(announcement(screen));

const ReminderStopStatus = (h: H, text: string) =>
  h.p
    .attr("role", "status")
    .class("mb-6 p-3 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-800")
    .children(text);

const ReminderStopNotice = (
  h: H,
  state: { readonly reminderStop: Model.ReminderStop; readonly screen: ScreenModule.PageScreen },
) =>
  Model.ReminderStop.match(state.reminderStop, {
    NotAsked: () => null,
    Stopping: () => ReminderStopStatus(h, "Turning off reminder emails..."),
    Stopped: () =>
      ReminderStopStatus(
        h,
        state.screen === "Expired"
          ? "Reminder emails are off."
          : "Reminder emails are off. You can still finish onboarding whenever you like.",
      ),
    NotNeeded: () =>
      ReminderStopStatus(h, "You have already submitted your onboarding, so there are no reminder emails to turn off."),
    Failed: (failed) =>
      h.div
        .attr("role", "alert")
        .class(
          "mb-6 p-3 border rounded-lg text-sm bg-red-50 border-red-200 text-red-700 flex justify-between items-center",
        )
        .children(
          h.p.children(`We could not turn off reminder emails. ${problemText(failed.problem)}`),
          h.button
            .attr("type", "button")
            .on("click", OnboardingPageMessage.ClickedRetryStopReminders())
            .class("font-medium underline cursor-pointer")
            .children("Try again"),
        ),
  });

const Card = (h: H) => h.div.class("bg-white rounded-xl shadow-lg p-8");

const ScreenHeadingView = (h: H, options: { readonly className: string; readonly text: string }) =>
  h.h1
    .ref(ScreenHeading)
    .attr("id", SCREEN_HEADING_ID)
    .attr("tabindex", "-1")
    .class(clsx(options.className, "focus:outline-none"))
    .children(options.text);

const Heading = (h: H, text: string) =>
  ScreenHeadingView(h, { className: "text-3xl font-bold text-gray-800 mb-6", text });

const primaryButtonClass = (isEnabled: boolean) =>
  clsx(
    "w-full py-3 font-medium rounded-lg transition",
    isEnabled
      ? "bg-blue-600 text-white hover:bg-blue-700 cursor-pointer"
      : "bg-gray-300 text-gray-500 cursor-not-allowed",
  );

const PrimaryButton = (
  h: H,
  options: { readonly label: string; readonly isEnabled: boolean; readonly onClick: OnboardingPageMessage },
) =>
  Button(h, { isDisabled: !options.isEnabled, onClick: options.onClick })
    .class(primaryButtonClass(options.isEnabled))
    .children(options.label);

const sends = (action: Model.Action, isIntent: (intent: Model.Intent) => boolean): boolean =>
  (Model.Action.guards.Predicting(action) || Model.Action.guards.Sending(action)) && isIntent(action.intent);

const Alert = (h: H, text: string) =>
  h.div
    .attr("role", "alert")
    .class("mb-6 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700")
    .children(text);

const ActionNotice = (h: H, model: Model.OnboardingPageModel) =>
  Model.Action.match(model.action, {
    Idle: () => null,
    Predicting: () => null,
    Sending: () => null,
    Confirming: () => null,
    Refused: (refused) => Alert(h, problemText(refused.problem)),
    Unconfirmed: () => Alert(h, "We could not confirm that step. Try it again in a moment."),
  });

const DisplayNameField = (h: H, model: Model.OnboardingPageModel) => {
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
      onInvalid: (invalid) =>
        input.description(h.div).class("text-red-600 text-sm mt-1").children(Array.headNonEmpty(invalid.errors)),
    }),
  );
};

const CountryField = (h: H, model: Model.OnboardingPageModel) =>
  h.div.children(
    h.label.attr("for", "country").class("block text-sm font-medium text-gray-700 mb-1").children("Country"),
    h.select
      .attr("id", "country")
      .value(model.countryCode.value)
      .on("change", (change) => OnboardingPageMessage.ChangedCountryCode({ value: change.value }))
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

const ProfileView = (h: H, model: Model.OnboardingPageModel) => {
  const canSave = isProfileComplete(model) && Model.canTake(model, "profile");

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
          .children(sends(model.action, Model.Intent.guards.SaveProfile) ? "Saving..." : "Continue"),
      ),
  );
};

const TermsView = (h: H, model: Model.OnboardingPageModel) =>
  Card(h).children(
    Heading(h, "Accept the terms"),
    ActionNotice(h, model),
    h.p
      .class("text-gray-600 mb-6")
      .children("Pourover keeps your profile to run your account. You can ask us to delete it at any time."),
    PrimaryButton(h, {
      label: sends(model.action, Model.Intent.guards.AcceptTerms) ? "Accepting..." : "I accept the terms",
      isEnabled: Model.canTake(model, "terms"),
      onClick: OnboardingPageMessage.ClickedAcceptTerms(),
    }),
  );

const InfoRow = (h: H, row: { readonly label: string; readonly value: string }) =>
  h.div
    .class("flex justify-between items-center py-2 border-b border-gray-100")
    .children(
      h.p.class("text-gray-600").children(row.label),
      h.p.class("font-medium text-gray-800").children(row.value),
    );

type LoadedState = { readonly model: Model.OnboardingPageModel; readonly progress: Progress };

const SubmitView = (h: H, state: LoadedState) => {
  const maybeTermsAcceptedAt = Option.fromNullishOr(state.progress.termsAcceptedAt);

  return Card(h).children(
    Heading(h, "Ready to go"),
    ActionNotice(h, state.model),
    h.div.class("space-y-4 mb-6").children(
      InfoRow(h, { label: "Display name", value: state.progress.profile?.displayName ?? "" }),
      InfoRow(h, { label: "Country", value: countryName(state.progress.profile?.countryCode ?? "") }),
      InfoRow(h, {
        label: "Terms accepted",
        value: Option.match(maybeTermsAcceptedAt, {
          onNone: () => "Just now",
          onSome: DateTime.formatIsoDateUtc,
        }),
      }),
    ),
    PrimaryButton(h, {
      label: sends(state.model.action, Model.Intent.guards.Submit) ? "Submitting..." : "Finish onboarding",
      isEnabled: Model.canTake(state.model, "submit"),
      onClick: OnboardingPageMessage.ClickedSubmit(),
    }),
  );
};

const FinishingView = (h: H, model: Model.OnboardingPageModel) =>
  Card(h).children(
    Heading(h, "Finishing your account"),
    ActionNotice(h, model),
    h.p.class("text-gray-600").children(FINISHING_TEXT),
  );

const AccountNoticeView = (
  h: H,
  options: { readonly title: string; readonly text: string; readonly model: Model.OnboardingPageModel },
) =>
  Card(h).children(
    Heading(h, options.title),
    ActionNotice(h, options.model),
    h.p.class("p-4 bg-amber-50 border border-amber-200 rounded-lg text-amber-900").children(options.text),
  );

const StatCard = (h: H, card: { readonly title: string; readonly value: string }) =>
  h.div
    .class("bg-white rounded-lg shadow-md p-6")
    .children(
      h.h2.class("text-sm font-medium text-gray-500 uppercase mb-1").children(card.title),
      h.p.class("text-3xl font-bold text-gray-800").children(card.value),
    );

const CompletedView = (h: H, progress: Progress) =>
  h.div.children(
    ScreenHeadingView(h, {
      className: "text-4xl font-bold text-gray-800 mb-6",
      text: `Welcome, ${progress.profile?.displayName ?? "friend"}!`,
    }),
    h.p.class("text-lg text-gray-600 mb-8").children("Your onboarding is complete. Here is your dashboard."),
    h.div
      .class("grid grid-cols-1 md:grid-cols-3 gap-6")
      .children(
        StatCard(h, { title: "Country", value: countryName(progress.profile?.countryCode ?? "") }),
        StatCard(h, { title: "Terms accepted", value: formatDate(Option.fromNullishOr(progress.termsAcceptedAt)) }),
        StatCard(h, { title: "Submitted", value: formatDate(Option.fromNullishOr(progress.submittedAt)) }),
      ),
  );

const LoadedView = (h: H, state: LoadedState) =>
  ScreenModule.Screen.match(ScreenModule.shownScreen(state.model.action, state.progress), {
    Profile: () => ProfileView(h, state.model),
    Terms: () => TermsView(h, state.model),
    Submit: () => SubmitView(h, state),
    Finishing: () => FinishingView(h, state.model),
    ResolutionRequired: () =>
      AccountNoticeView(h, {
        title: "Your account setup needs attention",
        text: RESOLUTION_REQUIRED_TEXT,
        model: state.model,
      }),
    Abandoned: () => AccountNoticeView(h, { title: "Account setup stopped", text: ABANDONED_TEXT, model: state.model }),
    Completed: () => CompletedView(h, state.progress),
    Expired: () =>
      AccountNoticeView(h, { title: "Your onboarding has expired", text: EXPIRED_TEXT, model: state.model }),
  });

/** Renders the active onboarding workflow screen, reminder-stop status, and screen-reader announcements. */
export const view = (h: H, model: Model.OnboardingPageModel) => {
  const screen = ScreenModule.pageScreenOf(model);

  return h.div
    .class(clsx("mx-auto px-4", Model.Workflow.guards.Loaded(model.workflow) ? "max-w-4xl" : "max-w-md"))
    .children(
      Announcer(h, screen),
      ReminderStopNotice(h, { reminderStop: model.reminderStop, screen }),
      Model.Workflow.match(model.workflow, {
        Loading: () => h.p.class("text-center text-gray-600").children(LOADING_TEXT),
        Loaded: (loaded) => LoadedView(h, { model, progress: loaded.progress }),
        Failed: (failed) =>
          Card(h).children(
            Heading(h, "Something went wrong"),
            h.p.attr("role", "alert").class("text-gray-600 mb-6").children(problemText(failed.problem)),
            PrimaryButton(h, { label: "Try again", isEnabled: true, onClick: OnboardingPageMessage.ClickedRetry() }),
          ),
      }),
    );
};
